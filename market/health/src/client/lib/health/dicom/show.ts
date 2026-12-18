import type { Format, Plane } from "./image.ts";
import type { Frame } from "./pixels.ts";

export interface Window {
  center: number;
  width: number;
}

export function windowOf(frame: Frame, plane: Plane): Window {
  if (plane.window) return plane.window;
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const v of frame.data) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!(hi > lo)) return { center: (Number.isFinite(lo) ? lo : 0) * plane.slope + plane.intercept, width: 1 };
  const a = lo * plane.slope + plane.intercept;
  const b = hi * plane.slope + plane.intercept;
  return { center: (a + b) / 2, width: Math.max(1, Math.abs(b - a)) };
}

export function paint(frame: Frame, plane: Plane, win: Window, photometric: Format["photometric"]): Uint8ClampedArray<ArrayBuffer> {
  if (frame.color) return new Uint8ClampedArray(frame.data);
  const { data } = frame;
  const out = new Uint32Array(data.length);
  const flip = photometric === "MONOCHROME1";
  const c = win.center - 0.5;
  const w = Math.max(1, win.width) - 1;
  const lo = c - w / 2;
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] as number) * plane.slope + plane.intercept;
    const g = v <= lo ? 0 : v > lo + w ? 255 : Math.round(((v - c) / w + 0.5) * 255);
    const s = flip ? 255 - g : g;
    out[i] = 0xff000000 | (s << 16) | (s << 8) | s;
  }
  return new Uint8ClampedArray(out.buffer);
}

interface Edges {
  left: string;
  right: string;
  top: string;
  bottom: string;
}

const facing = (v: readonly number[]): string =>
  v
    .map((x, i) => ({ x, d: (x > 0 ? "LPS" : "RAI")[i] as string }))
    .filter((e) => Math.abs(e.x) > 0.35)
    .sort((a, b) => Math.abs(b.x) - Math.abs(a.x))
    .slice(0, 2)
    .map((e) => e.d)
    .join("");

export function edgesOf(o: readonly number[] | null): Edges | null {
  if (!o || o.length !== 6) return null;
  const row = o.slice(0, 3);
  const col = o.slice(3);
  const back = (v: number[]) => v.map((x) => -x);
  return { left: facing(back(row)), right: facing(row), top: facing(back(col)), bottom: facing(col) };
}
