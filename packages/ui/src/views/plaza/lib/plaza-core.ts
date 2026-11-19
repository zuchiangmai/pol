// The view's half of V0.2's 广场 core (sibian-os src/lib/plaza-core.ts), kept
// as it was: which bands go on the wall, how wide each piece is, and how the
// pieces are laid out in rows of one height. Pure: the same bands in the same
// width give the same wall. The other half (folding records into bands)
// is the app's, in market/plaza/src/feed.ts.

import type { Band, Material, MatKind, Soon } from "@pol/app-kit/views/plaza";

export type { Band, Material, MatKind, Soon };

/** At most this many bands on the wall, the latest first. */
export const WALL_MAX = 24;
/** A band no one has marked is presented when it has this many pieces (V0.2's default; pol's app marks every band). */
export const SHOW_MIN = 3;
/** The gap between pieces and between rows. */
export const GAP = 8;
/** At most this many rows in a band: taller rows when wide, shorter when narrow. */
export const ROWS_WIDE = 4;
export const ROWS_NARROW = 6;
/** How tall a row would like to be; the first band's first row is taller. */
export const ROW_FIRST = 300;
export const ROW_WIDE = 208;
export const ROW_NARROW = 128;
/** Narrower than this, nothing is laid out (the moment the width cannot be measured). */
export const MIN_WIDTH = 80;

/** Whether a band is on the wall: as marked, else by how much it has. */
export const shown = (b: Band, marks: Map<string, boolean>, min = SHOW_MIN): boolean => marks.get(b.id) ?? b.count >= min;

/** The bands on the wall: the presented ones, at most WALL_MAX. */
export const wallOf = (bands: Band[], marks: Map<string, boolean>, min = SHOW_MIN): Band[] => bands.filter((b) => shown(b, marks, min)).slice(0, WALL_MAX);

/** How wide a piece is for its height: a picture as it is (within bounds), the others a fixed ratio each. */
export function ratioOf(m: Material, wide: boolean): number {
  const own = m.w && m.h ? m.w / m.h : 0;
  if (m.kind === "image") return Math.min(2.1, Math.max(0.62, own || 1));
  if (m.kind === "deck" || m.kind === "file") return m.pic ? Math.min(1.9, Math.max(1.2, own || 16 / 9)) : 1.3;
  if (m.kind === "audio") return wide ? 1 : 1.2;
  if (m.kind === "link") return m.pic ? (wide ? 1.12 : 1.18) : wide ? 0.95 : 1.4;
  return wide ? 1 : 1.5;
}

/** A piece laid out: w and h are its size. */
export type Placed = { m: Material; w: number; h: number };

/** One band laid out: its rows, and how many pieces are not drawn. */
export function layoutOf(b: Band, width: number, wide: boolean, first = false): { rows: { items: Placed[]; h: number }[]; hidden: number } {
  if (!(width >= MIN_WIDTH)) return { rows: [], hidden: b.count };
  const items = b.mats.map((m) => ({ m, ratio: ratioOf(m, wide) }));
  const target = (n: number): number => (wide ? (first && n === 0 ? ROW_FIRST : ROW_WIDE) : ROW_NARROW);
  const rows = rowsOf(items, width, target)
    .slice(0, wide ? ROWS_WIDE : ROWS_NARROW)
    .map((r) => ({ h: r.h, items: r.items.map((x) => ({ m: x.m, w: x.ratio * r.h, h: r.h })) }));
  const laid = rows.reduce((n, r) => n + r.items.length, 0);
  return { rows, hidden: Math.max(0, b.count - laid) };
}

/**
 * Rows of one height each that fill the width (as a photo album lays them
 * out): a row is closed when adding the next piece would make it shorter
 * than wanted. The last row, when not full, keeps the wanted height and sits
 * on the left.
 */
export type Sized = { ratio: number };
export function rowsOf<T extends Sized>(items: T[], width: number, target: (row: number) => number, gap = GAP): { items: T[]; h: number }[] {
  const rows: { items: T[]; h: number }[] = [];
  if (width <= 0) return rows;
  let cur: T[] = [];
  let sum = 0;
  const close = (full: boolean): void => {
    const fit = (width - gap * (cur.length - 1)) / sum;
    const tgt = target(rows.length);
    rows.push({ items: cur, h: full || fit <= tgt * 1.22 ? fit : tgt });
    cur = [];
    sum = 0;
  };
  for (const it of items) {
    const a = Math.max(0.05, it.ratio);
    const tgt = target(rows.length);
    if (cur.length) {
      const withIt = (width - gap * cur.length) / (sum + a);
      const without = (width - gap * (cur.length - 1)) / sum;
      if (withIt < tgt) {
        // Shorter than wanted with this piece: close the row first, or take the piece in, whichever comes nearer.
        if (without <= tgt * 1.3 && Math.abs(without - tgt) <= Math.abs(withIt - tgt)) {
          close(true);
          cur = [it];
          sum = a;
          continue;
        }
        cur.push(it);
        sum += a;
        close(true);
        continue;
      }
    }
    cur.push(it);
    sum += a;
  }
  if (cur.length) close(false);
  return rows;
}
