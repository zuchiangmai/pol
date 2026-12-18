import { type DataSet, DicomError, itemOf, type Parsed, parseDicom, reader } from "./parse.ts";

export interface Format {
  syntax: string;
  big: boolean;
  rows: number;
  cols: number;
  samples: number;
  planar: boolean;
  allocated: number;
  stored: number;
  signed: boolean;
  photometric: string;
}

export interface Plane {
  slope: number;
  intercept: number;
  window: { center: number; width: number } | null;
  position: number[] | null;
  orientation: number[] | null;
  spacing: [number, number] | null;
}

export interface ImageInfo {
  format: Format;
  modality: string;
  series: string;
  study: string;
  uid: string;
  instance: number;
  seriesNo: number;
  title: string;
  part: string;
  date: string;
  planes: Plane[];
  pixels: NonNullable<Parsed["pixels"]>;
}

const MAX_SIDE = 8192;
const MAX_FRAMES = 20_000;

const finite = (xs: number[], n: number): number[] | null => {
  const ok = xs.slice(0, n);
  return ok.length === n && ok.every(Number.isFinite) ? ok : null;
};

export function readInfo(b: Uint8Array): ImageInfo {
  const p = parseDicom(b);
  const r = reader(b, p);
  const s = p.set;
  const rows = r.u16(s, 0x00280010) ?? 0;
  const cols = r.u16(s, 0x00280011) ?? 0;
  if (!p.pixels || !rows || !cols) throw new DicomError("no_image");
  const allocated = r.u16(s, 0x00280100) ?? 16;
  const samples = r.u16(s, 0x00280002) ?? 1;
  if (rows > MAX_SIDE || cols > MAX_SIDE || (allocated !== 8 && allocated !== 16) || (samples !== 1 && samples !== 3))
    throw new DicomError("syntax");
  const stored = Math.min(allocated, r.u16(s, 0x00280101) || allocated);
  const frames = Math.max(1, Math.min(MAX_FRAMES, Math.trunc(r.nums(s, 0x00280008)[0] ?? 1) || 1));
  const charset = r.text(s, 0x00080005);
  const shared = itemOf(s, 0x52009229);

  const plane = (i: number): Plane => {
    const own = itemOf(s, 0x52009230, i);
    const find = (seq: number, tag: number): number[] => {
      for (const where of [itemOf(own, seq), itemOf(shared, seq), s] as (DataSet | undefined)[]) {
        const got = where ? r.nums(where, tag) : [];
        if (got.length) return got;
      }
      return [];
    };
    const slope = find(0x00289145, 0x00281053)[0];
    const intercept = find(0x00289145, 0x00281052)[0];
    const center = find(0x00289132, 0x00281050)[0];
    const width = find(0x00289132, 0x00281051)[0];
    const spacing = finite(find(0x00289110, 0x00280030), 2);
    return {
      slope: slope && Number.isFinite(slope) ? slope : 1,
      intercept: intercept !== undefined && Number.isFinite(intercept) ? intercept : 0,
      window:
        center !== undefined && width !== undefined && Number.isFinite(center) && Number.isFinite(width) && width >= 1
          ? { center, width }
          : null,
      position: finite(find(0x00209113, 0x00200032), 3),
      orientation: finite(find(0x00209116, 0x00200037), 6),
      spacing: spacing && (spacing[0] as number) > 0 && (spacing[1] as number) > 0 ? (spacing as [number, number]) : null,
    };
  };

  const whole = (tag: number): number => {
    const n = r.nums(s, tag)[0];
    return n !== undefined && Number.isFinite(n) ? n : 0;
  };
  return {
    format: {
      syntax: p.syntax,
      big: p.big,
      rows,
      cols,
      samples,
      planar: (r.u16(s, 0x00280006) ?? 0) === 1,
      allocated,
      stored,
      signed: (r.u16(s, 0x00280103) ?? 0) === 1,
      photometric: r.text(s, 0x00280004) || "MONOCHROME2",
    },
    modality: r.text(s, 0x00080060),
    series: r.text(s, 0x0020000e),
    study: r.text(s, 0x0020000d),
    uid: r.text(s, 0x00080018),
    instance: whole(0x00200013),
    seriesNo: whole(0x00200011),
    title: r.words(s, 0x0008103e, charset),
    part: r.words(s, 0x00180015, charset),
    date: r.text(s, 0x00080020),
    planes: Array.from({ length: frames }, (_, i) => plane(i)),
    pixels: p.pixels,
  };
}
