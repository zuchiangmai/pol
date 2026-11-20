// 回声 draws an event as a half-round theatre (EVENTS.md「回声」, V0.2's
// lib/echo.js): the stage at the middle of the bottom edge, the first row
// those who checked in (an empty seat is someone who signed up and did not
// come); further out is later: before, the day, days 1–3, days 4–7, after.
// Each wedge is where it was said (the city, short posts, picture notes,
// videos, articles and forums, the web); each dot one echo, its colour who,
// its size its engagement. Pure: the same echoes are placed the same by
// anyone, at any size. Also the few counts the page works out from the
// numbers it is given (median, rank), and V0.2's defaults for a listening.

import type { EchoEvent, EchoPoint, EchoSeats } from "../../model.ts";

const DAY = 86_400_000;

/** The wedges, left to right (the model places each dot in one). */
export const WEDGES = ["city", "posts", "notes", "video", "talk", "web"] as const;

/** Ring: before, the day, days 1–3, days 4–7, after; a day not known goes outermost. */
export const rowOf = (day: number | null): number => (day === null ? 4 : day < 0 ? 0 : day === 0 ? 1 : day <= 3 ? 2 : day <= 7 ? 3 : 4);

/** One size of the theatre: its box, the stage's centre, the five rings, the first row, the dots' three sizes, where labels go. */
export interface Geo {
  readonly w: number;
  readonly h: number;
  readonly cx: number;
  readonly cy: number;
  readonly rows: readonly number[];
  readonly seatR: number;
  readonly seatD: number;
  readonly sizes: { readonly s: number; readonly m: number; readonly l: number };
  readonly labelR: number;
  readonly sepIn: number;
  readonly sepOut: number;
  readonly stage: number;
}

export const GEO = {
  /** The big one on a wide screen: 820×452. */
  big: {
    w: 820,
    h: 452,
    cx: 410,
    cy: 415,
    rows: [150, 200, 250, 300, 350],
    seatR: 100,
    seatD: 6,
    sizes: { s: 8, m: 12, l: 18 },
    labelR: 386,
    sepIn: 124,
    sepOut: 372,
    stage: 70,
  },
  /** The big one on a phone: 358×204. */
  phone: {
    w: 358,
    h: 204,
    cx: 179,
    cy: 186,
    rows: [70, 92, 114, 136, 158],
    seatR: 46,
    seatD: 4,
    sizes: { s: 5, m: 7, l: 11 },
    labelR: 173,
    sepIn: 56,
    sepOut: 162,
    stage: 30,
  },
  /** One cell of the wall: 250×132. */
  wall: {
    w: 250,
    h: 132,
    cx: 125,
    cy: 124,
    rows: [48, 62, 76, 90, 104],
    seatR: 32,
    seatD: 4,
    sizes: { s: 4, m: 6, l: 9 },
    labelR: 0,
    sepIn: 0,
    sepOut: 0,
    stage: 0,
  },
  /** The share card's: 936×480. */
  card: {
    w: 936,
    h: 480,
    cx: 468,
    cy: 440,
    rows: [165, 220, 275, 330, 385],
    seatR: 110,
    seatD: 8,
    sizes: { s: 10, m: 15, l: 22 },
    labelR: 420,
    sepIn: 138,
    sepOut: 400,
    stage: 80,
  },
  /** On an event's page, and among its peers: 150×84. */
  mini: {
    w: 150,
    h: 84,
    cx: 75,
    cy: 80,
    rows: [30, 38, 46, 56, 66],
    seatR: 20,
    seatD: 3,
    sizes: { s: 3, m: 4.5, l: 6.5 },
    labelR: 0,
    sepIn: 0,
    sepOut: 0,
    stage: 0,
  },
} as const satisfies Record<string, Geo>;

export interface Dot {
  readonly p: EchoPoint;
  readonly x: number;
  readonly y: number;
  /** Its diameter. */
  readonly d: number;
}

/** Where everything goes in one theatre. */
export interface Placed {
  readonly g: Geo;
  /** The ring drawn dashed (still being listened to); -1 for none. */
  readonly pending: number;
  readonly dots: readonly Dot[];
  /** The angles of the lines between wedges. */
  readonly seps: readonly number[];
  readonly labels: readonly { readonly k: string; readonly x: number; readonly y: number }[];
  readonly seats: readonly { readonly x: number; readonly y: number; readonly on: boolean }[];
  readonly rows: readonly number[];
}

interface Stands {
  readonly cx: number;
  readonly cy: number;
  readonly rows: readonly number[];
  readonly seat: { readonly r: number; readonly n: number; readonly fill: number };
  readonly sizes: Geo["sizes"];
  readonly labelR: number;
  readonly sepIn: number;
  readonly sepOut: number;
  /** Not heard outside yet: only the city's wedge and one wide 网上 one. */
  readonly unheard: boolean;
  readonly minSpan?: number;
}

/**
 * The places: each wedge as wide as its share of the dots, one with too few at least `minSpan` degrees; the dots of
 * one cell spread by time, never at random.
 */
function stands(pts: readonly EchoPoint[], o: Stands): Omit<Placed, "g" | "pending"> {
  const names: readonly string[] = o.unheard ? ["city", "out"] : WEDGES;
  let spans: number[];
  if (o.unheard) spans = [40, 136];
  else {
    const counts = names.map((k) => pts.filter((p) => p.w === k).length);
    const tot = counts.reduce((a, b) => a + b, 0);
    if (!tot) spans = names.map((_, i) => (i === 0 ? 40 : 136 / (names.length - 1)));
    else {
      const SPAN = 176;
      const MIN = o.minSpan ?? 14;
      const raw = counts.map((n) => (n / tot) * SPAN);
      const fixed = raw.map((v) => v > 0 && v < MIN);
      const nFixed = fixed.filter(Boolean).length;
      const rest = raw.reduce((a, v, i) => a + (fixed[i] ? 0 : v), 0) || 1;
      spans = raw.map((v, i) => (v === 0 ? 0 : fixed[i] ? MIN : (v / rest) * (SPAN - nFixed * MIN)));
    }
  }
  let a = 178;
  const ang = spans.map((sp) => {
    const r: [number, number] = [a, a - sp];
    a -= sp;
    return r;
  });
  const rad = (d: number): number => (d * Math.PI) / 180;
  const at = (r: number, deg: number): [number, number] => [o.cx + r * Math.cos(rad(deg)), o.cy - r * Math.sin(rad(deg))];
  const dots: Dot[] = [];
  names.forEach((k, i) => {
    const [a0, a1] = ang[i] ?? [0, 0];
    if (a0 === a1) return;
    for (let ri = 0; ri < o.rows.length; ri++) {
      const cell = pts
        .filter((p) => p.w === k && rowOf(p.day) === ri)
        .sort((x, y) => (x.at ?? Number.NaN) - (y.at ?? Number.NaN) || (x.id < y.id ? -1 : 1));
      const pad = Math.min(2.5, (a0 - a1) / 5);
      cell.forEach((p, j) => {
        const deg = a0 - pad - ((j + 0.5) / cell.length) * (a0 - a1 - 2 * pad);
        const [x, y] = at(o.rows[ri] ?? 0, deg);
        dots.push({ p, x, y, d: o.sizes[p.size] });
      });
    }
  });
  const seps: number[] = [];
  if (o.sepOut)
    for (let i = 0; i < ang.length - 1; i++) if ((spans[i] ?? 0) > 0 && spans.slice(i + 1).some((x) => x > 0)) seps.push(ang[i]?.[1] ?? 0);
  const labels = o.labelR
    ? names.flatMap((k, i) => {
        const [a0, a1] = ang[i] ?? [0, 0];
        if (a0 === a1) return [];
        const [x, y] = at(o.labelR, (a0 + a1) / 2);
        return [{ k, x, y }];
      })
    : [];
  // The first row: filled from the middle outwards.
  const n = o.seat.n;
  const degOf = (k: number): number => 178 - ((k + 0.5) / n) * 176;
  const order = Array.from({ length: n }, (_, k) => k).sort((x, y) => Math.abs(degOf(x) - 90) - Math.abs(degOf(y) - 90));
  const filled = new Set(order.slice(0, o.seat.fill));
  const seats = Array.from({ length: n }, (_, k) => {
    const [x, y] = at(o.seat.r, degOf(k));
    return { x, y, on: filled.has(k) };
  });
  return { dots, seps, labels, seats, rows: o.rows };
}

/** One theatre placed: `pts` and `seats` as the model gives them; more seats than this size holds are scaled down. */
export function geometry(
  pts: readonly EchoPoint[],
  seats: EchoSeats,
  g: Geo,
  { unheard = false, pending = -1 }: { readonly unheard?: boolean; readonly pending?: number } = {},
): Placed {
  const cap = g === GEO.big || g === GEO.card ? 60 : g === GEO.phone ? 30 : g === GEO.wall ? 18 : 12;
  const n = Math.min(seats.n, cap);
  const fill = seats.n ? Math.round((seats.fill / seats.n) * n) : 0;
  return {
    g,
    pending,
    ...stands(pts, {
      cx: g.cx,
      cy: g.cy,
      rows: g.rows,
      seat: { r: g.seatR, n, fill },
      sizes: g.sizes,
      labelR: g.labelR,
      sepIn: g.sepIn,
      sepOut: g.sepOut,
      unheard,
    }),
  };
}

/** Where `v` stands among `vals` (1 is first); `vals` holds it. */
export function rankOf(v: number, vals: readonly number[]): number {
  return [...vals].sort((a, b) => b - a).indexOf(v) + 1;
}

export function median(vals: readonly number[]): number {
  const s = [...vals].sort((a, b) => a - b);
  if (!s.length) return 0;
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

/**
 * What to listen for by default: the event's title, and the half after a colon and the like (「城邦夜谈：身份怎么带走」 →
 * 「身份怎么带走」), but not a series' name another event's title has too: what is heard of it is mostly of the others.
 */
export function termsOf(e: EchoEvent, others: readonly EchoEvent[] = []): string[] {
  const title = String(e.title || "").trim();
  const shared = (x: string): boolean => others.some((o) => o.id !== e.id && String(o.title || "").includes(x));
  const cut = title
    .split(/[：:｜|—–-]/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 3 && x !== title && !shared(x));
  return [...new Set([title, ...cut].filter(Boolean))].slice(0, 6);
}

/** A term too common to tell this event: two or three characters, or only a kind of event (读书会, workshop…). */
const COMMON = /^(读书会|分享会|夜谈|讲座|工作坊|沙龙|市集|聚会|茶话会|开放日|观影会|见面会|meetup|workshop|talk)$/i;
export const tooCommon = (term: string): boolean => term.trim().length <= 3 || COMMON.test(term.trim());

/** How long to listen by default: from 14 days before the start to 31 days after. */
export const windowOf = (e: EchoEvent): [number, number] => [e.start - 14 * DAY, e.start + 31 * DAY];
