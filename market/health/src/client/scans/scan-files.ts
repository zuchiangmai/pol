import { type ImageInfo, readInfo } from "../lib/health/dicom/image.ts";
import { DicomError, type DicomErrorCode, isPart10 } from "../lib/health/dicom/parse.ts";
import { type Frame, type JpegDecoder, readable, readFrame } from "../lib/health/dicom/pixels.ts";
import { groupSeries, type Series, type Slice } from "../lib/health/dicom/series.ts";
import { entryChunks, listEntries } from "../lib/health/import/zip.ts";

export interface Source {
  size: number;
  head(n: number): Promise<Uint8Array>;
  all(): Promise<Uint8Array>;
}

export interface Opened {
  series: Series<Source>[];
  skipped: number;
  unsupported: number;
}

const HEAD = 64 * 1024;
const MAX_FILE = 1024 * 1024 * 1024;

const bytesOf = async (b: Blob): Promise<Uint8Array> => new Uint8Array(await b.arrayBuffer());

const fromFile = (f: Blob): Source => ({ size: f.size, head: (n) => bytesOf(f.slice(0, n)), all: () => bytesOf(f) });

type Entry = Awaited<ReturnType<typeof listEntries>>[number];
type Read = Parameters<typeof listEntries>[0];

function fromEntry(read: Read, e: Entry): Source {
  const take = async (n: number): Promise<Uint8Array> => {
    const out = new Uint8Array(Math.min(n, e.usize));
    let at = 0;
    for await (const c of entryChunks(read, e)) {
      const part = c.subarray(0, out.length - at);
      out.set(part, at);
      at += part.length;
      if (at >= out.length) break;
    }
    return out;
  };
  return { size: e.usize, head: take, all: () => take(e.usize) };
}

async function isZip(f: Blob): Promise<boolean> {
  const b = await bytesOf(f.slice(0, 4));
  return b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5);
}

async function sourcesOf(files: readonly File[]): Promise<{ list: Source[]; bad: number }> {
  const list: Source[] = [];
  let bad = 0;
  for (const f of files) {
    if (f.size > 4 && (await isZip(f))) {
      const read: Read = (at, n) => bytesOf(f.slice(at, at + n));
      try {
        for (const e of await listEntries(read, f.size)) if (!e.name.endsWith("/") && e.usize) list.push(fromEntry(read, e));
      } catch {
        bad++;
      }
    } else list.push(fromFile(f));
  }
  return { list, bad };
}

async function infoOf(s: Source): Promise<ImageInfo> {
  const head = await s.head(HEAD);
  if (!isPart10(head)) throw new DicomError("not_dicom");
  try {
    return readInfo(head);
  } catch (e) {
    if (!(e instanceof DicomError) || e.code !== "short" || s.size <= HEAD) throw e;
    return readInfo(await s.all());
  }
}

export async function openScans(
  files: readonly File[],
  o: { signal?: AbortSignal; onRead?: (done: number, total: number) => void } = {},
): Promise<Opened> {
  const { list, bad } = await sourcesOf(files);
  const images: { src: Source; info: ImageInfo }[] = [];
  let skipped = bad;
  let unsupported = 0;
  for (const [i, src] of list.entries()) {
    if (o.signal?.aborted) break;
    if (i % 20 === 0) o.onRead?.(i, list.length);
    if (src.size > MAX_FILE) {
      skipped++;
      continue;
    }
    try {
      const info = await infoOf(src);
      if (readable(info.format)) images.push({ src, info });
      else unsupported++;
    } catch (e) {
      const code: DicomErrorCode | null = e instanceof DicomError ? e.code : null;
      if (code === "syntax") unsupported++;
      else if (code !== "not_dicom" && code !== "no_image") skipped++;
    }
  }
  return { series: groupSeries(images), skipped, unsupported };
}

const browserJpeg: JpegDecoder = async (bytes) => {
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: "image/jpeg" }));
  const c = document.createElement("canvas");
  c.width = bmp.width;
  c.height = bmp.height;
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("canvas");
  g.drawImage(bmp, 0, 0);
  bmp.close();
  const d = g.getImageData(0, 0, c.width, c.height);
  return { data: d.data, width: d.width, height: d.height };
};

export type Loader = (s: Slice<Source>) => Promise<Frame>;

export function createLoader(keep = 24, jpeg: JpegDecoder = browserJpeg): Loader {
  const kept = new Map<Slice<Source>, Promise<Frame>>();
  let last: { src: Source; bytes: Promise<Uint8Array> } | null = null;
  return (s) => {
    const had = kept.get(s);
    if (had) {
      kept.delete(s);
      kept.set(s, had);
      return had;
    }
    if (last?.src !== s.src) last = { src: s.src, bytes: s.src.all() };
    const got = last.bytes.then((b) => readFrame(b, s.info, s.frame, jpeg));
    kept.set(s, got);
    got.catch(() => kept.delete(s));
    const oldest = kept.keys().next().value;
    if (kept.size > keep && oldest) kept.delete(oldest);
    return got;
  };
}
