const GAP = 0.08;
const FLOOR = 0.56;
const QUIET = 0.8;
const TURNS = 24;
const NEAR = 1e-9;

/** One group to draw as a bubble: `n` people in it. `quiet` is the group that leans to no view: placed last, and always drawn smaller than the largest view. */
export interface Bubble<K> {
  readonly key: K;
  readonly n: number;
  readonly quiet?: boolean;
}

interface Spot<K> {
  readonly key: K;
  readonly n: number;
  readonly x: number;
  readonly y: number;
  readonly d: number;
}

/**
 * The bubbles laid out: the box's width over its height, and each bubble's spot, the largest view first. A spot is the
 * bubble's centre (`x` across, `y` down) in percent of the box's width and height, and its diameter `d` in percent of
 * the box's width.
 */
export interface Cloud<K> {
  readonly ratio: number;
  readonly spots: readonly Spot<K>[];
}

/** How a cloud grows: `stretch` is how much wider than tall the cluster may spread, `most` the largest diameter as a share of the box's width. */
export interface Shape {
  readonly stretch: number;
  readonly most: number;
}

/** The cloud on a phone: a little wider than tall, so each bubble is as large as the width allows. */
export const NARROW: Shape = { stretch: 1.25, most: 0.42 };
/** The cloud on a wide page: spread sideways. */
export const WIDE: Shape = { stretch: 2.3, most: 0.28 };

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Disc extends Point {
  readonly r: number;
}

function around(placed: readonly Disc[], r: number): Point[] {
  const out: Point[] = [];
  for (const p of placed) {
    const reach = p.r + r + GAP;
    for (let k = 0; k < TURNS; k++) {
      const a = (2 * Math.PI * k) / TURNS;
      out.push({ x: p.x + reach * Math.cos(a), y: p.y + reach * Math.sin(a) });
    }
  }
  placed.forEach((p, i) => {
    for (const q of placed.slice(i + 1)) {
      const a = p.r + r + GAP;
      const b = q.r + r + GAP;
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d === 0 || d > a + b || d < Math.abs(a - b)) continue;
      const along = (a * a - b * b + d * d) / (2 * d);
      const off = Math.sqrt(Math.max(0, a * a - along * along));
      const mx = p.x + (along * dx) / d;
      const my = p.y + (along * dy) / d;
      out.push({ x: mx - (off * dy) / d, y: my + (off * dx) / d }, { x: mx + (off * dy) / d, y: my - (off * dx) / d });
    }
  });
  return out;
}

/**
 * Lays bubbles out in a box, with no physics: a pure function of the counts. A bubble's area follows its count (its
 * radius never under FLOOR of the largest's, so its words can be read; the quiet one never over QUIET of it). The
 * largest view sits in the middle; each next one takes the free spot touching those placed that is nearest the middle,
 * sideways counting `shape.stretch` times less than up and down. Groups of no one are left out.
 */
export function cloud<K>(items: readonly Bubble<K>[], shape: Shape): Cloud<K> {
  const shown = items.filter((x) => x.n > 0);
  if (!shown.length) return { ratio: 1, spots: [] };
  const views = shown.filter((x) => !x.quiet);
  const top = Math.max(...(views.length ? views : shown).map((x) => x.n));
  const sized = (x: Bubble<K>): number => {
    const r = Math.max(FLOOR, Math.sqrt(Math.min(x.n, top) / top));
    return x.quiet && views.length ? Math.min(r, QUIET) : r;
  };
  const ordered = [
    ...views.map((x, i) => ({ x, i })).sort((a, b) => b.x.n - a.x.n || a.i - b.i),
    ...shown.filter((x) => x.quiet).map((x) => ({ x })),
  ];
  const placed: (Disc & { readonly of: Bubble<K> })[] = [];
  for (const { x: of } of ordered) {
    const r = sized(of);
    let best: Point = { x: 0, y: 0 };
    let least = Number.POSITIVE_INFINITY;
    for (const c of around(placed, r)) {
      if (placed.some((p) => Math.hypot(p.x - c.x, p.y - c.y) < p.r + r + GAP - NEAR)) continue;
      const cost = (c.x / shape.stretch) ** 2 + c.y ** 2;
      if (cost < least - NEAR) {
        least = cost;
        best = c;
      }
    }
    placed.push({ ...best, r, of });
  }
  const left = Math.min(...placed.map((p) => p.x - p.r));
  const right = Math.max(...placed.map((p) => p.x + p.r));
  const up = Math.min(...placed.map((p) => p.y - p.r));
  const down = Math.max(...placed.map((p) => p.y + p.r));
  const h = down - up;
  const w = Math.max(right - left, (2 * Math.max(...placed.map((p) => p.r))) / shape.most);
  const pad = (w - (right - left)) / 2;
  return {
    ratio: w / h,
    spots: placed.map((p) => ({
      key: p.of.key,
      n: p.of.n,
      x: (100 * (p.x - left + pad)) / w,
      y: (100 * (p.y - up)) / h,
      d: (200 * p.r) / w,
    })),
  };
}
