export interface Spot {
  x: number;
  y: number;
}

export interface Slot extends Spot {
  w: number;
  h: number;
}

export interface Grain {
  turn: number;
  lag: number;
  seat: number;
}

export const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
export const clamp = (v: number, low = 0, high = 1): number => Math.min(high, Math.max(low, v));
export const ease = (v: number): number => {
  const k = clamp(v);
  return k * k * (3 - 2 * k);
};

export function randomFrom(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

export function grainsOf(n: number): Grain[] {
  const next = randomFrom(7);
  return Array.from({ length: n }, () => ({ turn: next() * Math.PI * 2, lag: next(), seat: next() }));
}

const THIN = 24;
const MOST = 700;

export function gridOf(slots: readonly Slot[], most = MOST): Spot[] {
  const fill = (loose: number): Spot[] =>
    slots.flatMap(({ x, y, w, h }) => {
      const step = (h <= THIN ? 6 : 10) * loose;
      const cols = Math.max(1, Math.floor(w / step));
      const rows = Math.max(1, Math.floor(h / step));
      const left = x + (w - (cols - 1) * step) / 2;
      const top = y + (h - (rows - 1) * step) / 2;
      return Array.from({ length: cols * rows }, (_, i) => ({ x: left + (i % cols) * step, y: top + Math.floor(i / cols) * step }));
    });
  let loose = 1;
  let out = fill(loose);
  while (out.length > most && loose < 8) {
    loose *= 1.2;
    out = fill(loose);
  }
  return out;
}

export const swell = ({ x, y }: Spot, s: number): number => 0.5 + 0.5 * Math.sin(x * 0.045 - s * 2.6 + y * 0.05);

const HOLD = 2.3;

export function gatherAt(shapes: readonly (readonly Spot[])[], grain: Grain, i: number, s: number): Spot {
  const turn = s / HOLD;
  const at = Math.floor(turn);
  const k = ease((turn - at) * 2.2 - 1.2);
  const here = shapes[at % shapes.length]?.[i] ?? { x: 0, y: 0 };
  const next = shapes[(at + 1) % shapes.length]?.[i] ?? here;
  const loose = 1.2 + Math.sin(k * Math.PI) * 26 * grain.lag;
  return {
    x: mix(here.x, next.x, k) + Math.cos(grain.turn + s) * loose,
    y: mix(here.y, next.y, k) + Math.sin(grain.turn + s * 1.2) * loose,
  };
}

export function flyAt(from: Spot, to: Spot, grain: Grain, k: number): Spot {
  const go = ease(k * 1.5 - grain.lag * 0.5);
  return { x: mix(from.x, to.x, go), y: mix(from.y, to.y, go) };
}

export const LEVELS = 4;
export const TRACK = 112;
export const nightLevel = (along: number, s: number): number => 1.5 - 1.5 * Math.sin(s * 1.5 - along * 8.6);
