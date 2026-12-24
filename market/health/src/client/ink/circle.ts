const RADIUS = 0.36;
const WIDTH = 0.1;
const START = -118;
const TILT = 16;
const CUTS = 60;
export const SWEEP = 326;

export interface Mark {
  key: string;
  turn: number;
  to: number;
  width: (x: number) => number;
  ink: (x: number) => number;
}

interface Hair {
  u: number;
  thick: number;
  load: number;
  dry: number;
  first: number;
  last: number;
  cut: number[];
  drop: number[];
}

export interface Brush {
  size: number;
  start: number;
  wobble: readonly [number, number];
  hairs: Hair[];
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const smooth = (a: number, b: number, x: number): number => {
  const k = clamp((x - a) / (b - a), 0, 1);
  return k * k * (3 - 2 * k);
};

function seedOf(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ (c.codePointAt(0) ?? 0), 16777619);
  return h >>> 0;
}

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let n = Math.imul(a ^ (a >>> 15), 1 | a);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

function cutsOf(r: () => number): number[] {
  const out = [0];
  let at = 0;
  for (let i = 0; i < CUTS; i++) {
    at += 0.018 + r() * 0.05;
    out.push(at);
  }
  return out;
}

export function brushOf(id: string, size: number): Brush {
  const r = rng(seedOf(id));
  const count = clamp(Math.round(size / 2.6), 18, 110);
  const wet = r() * 6.28;
  return {
    size,
    start: START + (r() - 0.5) * TILT,
    wobble: [r() * 6.28, r() * 6.28],
    hairs: Array.from({ length: count }, (_, i) => {
      const u = clamp(((i + 0.5) / count) * 2 - 1 + (r() - 0.5) * (2.4 / count), -1, 1);
      const edge = u * u;
      return {
        u: u * (0.94 + r() * 0.1),
        thick: 0.6 + r() * 1.5,
        load: 0.5 + 0.5 * r() ** 0.5,
        dry: 0.3 + 0.5 * (0.5 + 0.5 * Math.sin(u * 5.2 + wet)) + r() * 0.45,
        first: 0.004 + 0.022 * edge + r() * 0.008,
        last: 1 - r() ** 2 * 0.1 - 0.05 * edge,
        cut: cutsOf(r),
        drop: Array.from({ length: CUTS + 1 }, () => r()),
      };
    }),
  };
}

export function paint(ctx: CanvasRenderingContext2D, brush: Brush, mark: Mark, color: string): void {
  const { size, hairs, wobble } = brush;
  const unit = (WIDTH * size) / hairs.length;
  const wide = (x: number) =>
    WIDTH * size * mark.width(x) * (0.72 + 0.42 * smooth(0, 0.03, x) - 0.14 * smooth(0.03, 0.14, x)) * (1 - 0.3 * smooth(0.8, 1, x));
  const radius = (x: number) => RADIUS * size * (1 + 0.012 * Math.sin(x * 6.28 + wobble[0]) + 0.008 * Math.sin(x * 12.56 + wobble[1]));
  const point = (x: number, u: number): [number, number] => {
    const angle = ((brush.start + mark.turn + SWEEP * x) * Math.PI) / 180;
    const d = radius(x) + (u * wide(x)) / 2;
    return [size / 2 + Math.cos(angle) * d, size / 2 + Math.sin(angle) * d];
  };
  ctx.strokeStyle = color;
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  for (const h of hairs) {
    ctx.lineWidth = Math.max(0.6, unit * 1.25 * h.thick);
    h.cut.forEach((cut, k) => {
      const from = Math.max(h.first, cut);
      const to = Math.min(h.last, h.cut[k + 1] ?? 0);
      if (to <= from || to > mark.to) return;
      const over = from - h.dry;
      if (over > 0 && (h.drop[k] ?? 0) < smooth(0, 0.5, over) * 0.92) return;
      ctx.globalAlpha = clamp(mark.ink((from + to) / 2) * h.load * (over > 0 ? 0.82 : 1), 0, 1);
      ctx.beginPath();
      ctx.moveTo(...point(from, h.u));
      for (let x = from + 0.006; x < to; x += 0.006) ctx.lineTo(...point(x, h.u));
      ctx.lineTo(...point(to, h.u));
      ctx.stroke();
    });
  }
  ctx.globalAlpha = 1;
}
