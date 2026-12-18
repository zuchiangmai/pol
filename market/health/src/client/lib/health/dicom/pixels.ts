import type { Format, ImageInfo } from "./image.ts";
import { decodeLossless } from "./lossless.ts";
import { DicomError, SYNTAX } from "./parse.ts";

type Samples = Int16Array | Uint16Array | Uint8Array | Uint8ClampedArray;
export type JpegDecoder = (bytes: Uint8Array) => Promise<{ data: Uint8ClampedArray; width: number; height: number }>;

export interface Frame {
  rows: number;
  cols: number;
  color: boolean;
  data: Samples;
}

const RAW = new Set<string>([SYNTAX.implicit, SYNTAX.explicit, SYNTAX.big]);
const READS = new Set<string>(Object.values(SYNTAX));
const COLORS = new Set(["RGB", "YBR_FULL"]);

export function readable(f: Format): boolean {
  if (!READS.has(f.syntax)) return false;
  if (f.syntax === SYNTAX.big && f.allocated === 8) return false;
  if (f.syntax === SYNTAX.jpeg) return f.allocated === 8;
  return f.samples === 1 ? /^MONOCHROME[12]$/.test(f.photometric) : f.allocated === 8 && COLORS.has(f.photometric);
}

function fragments(b: Uint8Array, at: number): { offsets: number[]; parts: { at: number; bytes: Uint8Array }[] } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts: { at: number; bytes: Uint8Array }[] = [];
  let offsets: number[] = [];
  let base = 0;
  let p = at;
  for (let i = 0; p + 8 <= b.length; i++) {
    const tag = v.getUint16(p, true) * 0x10000 + v.getUint16(p + 2, true);
    const len = v.getUint32(p + 4, true);
    if (tag === 0xfffee0dd) break;
    if (tag !== 0xfffee000 || p + 8 + len > b.length) throw new DicomError("broken");
    if (i === 0) {
      offsets = Array.from({ length: len >> 2 }, (_, k) => v.getUint32(p + 8 + k * 4, true));
      base = p + 8 + len;
    } else parts.push({ at: p - base, bytes: b.subarray(p + 8, p + 8 + len) });
    p += 8 + len;
  }
  return { offsets, parts };
}

const join = (parts: readonly Uint8Array[]): Uint8Array => {
  if (parts.length === 1) return parts[0] as Uint8Array;
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of parts) {
    out.set(x, at);
    at += x.length;
  }
  return out;
};

function wrappedFrame(b: Uint8Array, at: number, i: number, frames: number): Uint8Array {
  const { offsets, parts } = fragments(b, at);
  if (!parts.length) throw new DicomError("broken");
  if (frames === 1) return join(parts.map((x) => x.bytes));
  if (parts.length === frames) return (parts[i] as { bytes: Uint8Array }).bytes;
  const from = offsets[i];
  if (offsets.length !== frames || from === undefined) throw new DicomError("syntax");
  const to = offsets[i + 1] ?? Number.POSITIVE_INFINITY;
  const own = parts.filter((x) => x.at >= from && x.at < to).map((x) => x.bytes);
  if (!own.length) throw new DicomError("broken");
  return join(own);
}

function packbits(b: Uint8Array, out: Uint8Array): void {
  let o = 0;
  for (let p = 0; p < b.length && o < out.length; ) {
    const n = b[p++] as number;
    if (n < 128) {
      const take = Math.min(n + 1, out.length - o, b.length - p);
      out.set(b.subarray(p, p + take), o);
      o += take;
      p += n + 1;
    } else if (n > 128) {
      const run = Math.min(257 - n, out.length - o);
      out.fill(b[p++] ?? 0, o, o + run);
      o += run;
    }
  }
  if (o < out.length) throw new DicomError("broken");
}

function unrle(b: Uint8Array, f: Format): Uint8Array {
  if (b.length < 64) throw new DicomError("broken");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const size = f.rows * f.cols;
  const width = f.allocated >> 3;
  const want = width * f.samples;
  if (v.getUint32(0, true) !== want) throw new DicomError("broken");
  const out = new Uint8Array(size * want);
  const plane = new Uint8Array(size);
  for (let s = 0; s < want; s++) {
    const from = v.getUint32(4 + s * 4, true);
    const to = s + 1 < want ? v.getUint32(8 + s * 4, true) : b.length;
    if (from < 64 || to > b.length || from >= to) throw new DicomError("broken");
    packbits(b.subarray(from, to), plane);
    const sample = Math.floor(s / width);
    const byte = width - 1 - (s % width);
    for (let i = 0; i < size; i++) out[(i * f.samples + sample) * width + byte] = plane[i] as number;
  }
  return out;
}

function words(b: Uint8Array, count: number, big: boolean): Uint16Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = new Uint16Array(count);
  for (let i = 0; i < count; i++) out[i] = v.getUint16(i * 2, !big);
  return out;
}

function settle(raw: Uint16Array | Uint8Array, f: Format): Samples {
  const spare = 32 - f.stored;
  if (!f.signed) {
    if (f.stored === f.allocated) return raw;
    const mask = (1 << f.stored) - 1;
    for (let i = 0; i < raw.length; i++) raw[i] = (raw[i] as number) & mask;
    return raw;
  }
  const out = new Int16Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = ((raw[i] as number) << spare) >> spare;
  return out;
}

function rgba(src: Uint8Array | Uint16Array, f: Format, planar: boolean): Uint8ClampedArray {
  const size = f.rows * f.cols;
  const out = new Uint8ClampedArray(size * 4);
  const ybr = f.photometric === "YBR_FULL";
  for (let i = 0; i < size; i++) {
    const a = src[planar ? i : i * 3] as number;
    const b = src[planar ? i + size : i * 3 + 1] as number;
    const c = src[planar ? i + size * 2 : i * 3 + 2] as number;
    out[i * 4] = ybr ? a + 1.402 * (c - 128) : a;
    out[i * 4 + 1] = ybr ? a - 0.344136 * (b - 128) - 0.714136 * (c - 128) : b;
    out[i * 4 + 2] = ybr ? a + 1.772 * (b - 128) : c;
    out[i * 4 + 3] = 255;
  }
  return out;
}

export async function readFrame(
  b: Uint8Array,
  info: Pick<ImageInfo, "format" | "pixels" | "planes">,
  i: number,
  jpeg: JpegDecoder,
): Promise<Frame> {
  const f = info.format;
  const { rows, cols } = f;
  const count = rows * cols * f.samples;
  if (!readable(f)) throw new DicomError("syntax");
  const gray = (data: Samples): Frame => ({ rows, cols, color: false, data });
  const color = (data: Uint8ClampedArray): Frame => ({ rows, cols, color: true, data });

  if (RAW.has(f.syntax)) {
    if (info.pixels.wrapped) throw new DicomError("broken");
    const size = count * (f.allocated >> 3);
    const at = info.pixels.at + i * size;
    if (at + size > b.length || (i + 1) * size > info.pixels.len) throw new DicomError("broken");
    const raw = b.slice(at, at + size);
    if (f.samples === 3) return color(rgba(raw, f, f.planar));
    return gray(settle(f.allocated === 8 ? raw : words(raw, count, f.big), f));
  }

  if (!info.pixels.wrapped) throw new DicomError("broken");
  const body = wrappedFrame(b, info.pixels.at, i, info.planes.length);
  if (f.syntax === SYNTAX.rle) {
    const raw = unrle(body, f);
    if (f.samples === 3) return color(rgba(raw, f, false));
    return gray(settle(f.allocated === 8 ? raw : words(raw, count, false), f));
  }
  if (f.syntax === SYNTAX.jpeg) {
    const pic = await jpeg(body).catch(() => {
      throw new DicomError("broken");
    });
    if (pic.width !== cols || pic.height !== rows) throw new DicomError("broken");
    if (f.samples === 3) return color(pic.data);
    const one = new Uint8Array(rows * cols);
    for (let k = 0; k < one.length; k++) one[k] = pic.data[k * 4] as number;
    return gray(settle(one, f));
  }
  const got = decodeLossless(body, f);
  if (f.samples === 3) return color(rgba(got.data, f, false));
  return gray(settle(got.data, f));
}
