import type { ImageInfo, Plane } from "./image.ts";

export interface Slice<T> {
  src: T;
  info: ImageInfo;
  frame: number;
  plane: Plane;
}

export interface Series<T> {
  key: string;
  study: string;
  modality: string;
  title: string;
  part: string;
  date: string;
  no: number;
  slices: Slice<T>[];
}

const same = (a: readonly number[] | null, b: readonly number[] | null): boolean =>
  !!a && !!b && a.every((x, i) => Math.abs(x - (b[i] as number)) < 1e-3);

function depth(p: Plane): number | null {
  const o = p.orientation;
  const at = p.position;
  if (!o || !at) return null;
  const [a, b, c, d, e, f] = o as [number, number, number, number, number, number];
  const [x, y, z] = at as [number, number, number];
  return (b * f - c * e) * x + (c * d - a * f) * y + (a * e - b * d) * z;
}

function order<T>(slices: Slice<T>[]): Slice<T>[] {
  const first = slices[0] as Slice<T>;
  const deep = slices.map((s) => (same(s.plane.orientation, first.plane.orientation) ? depth(s.plane) : null));
  const distinct = new Set(deep.map((d) => d?.toFixed(2))).size === slices.length && !deep.includes(null);
  const at = new Map(slices.map((s, i) => [s, deep[i] ?? 0]));
  return [...slices].sort((a, b) =>
    distinct
      ? (at.get(a) as number) - (at.get(b) as number)
      : a.info.instance - b.info.instance || (a.info.uid < b.info.uid ? -1 : a.info.uid > b.info.uid ? 1 : 0) || a.frame - b.frame,
  );
}

export function groupSeries<T>(images: readonly { src: T; info: ImageInfo }[]): Series<T>[] {
  const groups = new Map<string, Series<T>>();
  const seen = new Set<string>();
  for (const { src, info } of images) {
    if (info.uid) {
      if (seen.has(info.uid)) continue;
      seen.add(info.uid);
    }
    const key = [info.study, info.series, info.format.rows, info.format.cols].join("|");
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        study: info.study,
        modality: info.modality,
        title: info.title,
        part: info.part,
        date: info.date,
        no: info.seriesNo,
        slices: [],
      };
      groups.set(key, g);
    }
    for (const [frame, plane] of info.planes.entries()) g.slices.push({ src, info, frame, plane });
  }
  return [...groups.values()]
    .map((g) => ({ ...g, slices: order(g.slices) }))
    .sort(
      (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0) || (a.study < b.study ? -1 : a.study > b.study ? 1 : 0) || a.no - b.no,
    );
}
