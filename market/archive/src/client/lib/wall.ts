/* The wall of an event's or a topic's page (decided 2026-11-26, after Are.na): all its materials in one grid, not in
   sections by kind. This works out which cells stand on it, in what order, which take two columns, and what 查看
   shows; it draws nothing and reads no records.

   Order: the blocks the person may see, as itemsOf gives them (the order they were put into this page, newest first),
   sorted by the rank of their role (wall-rank.ts). The sort is stable, so cells of one rank keep that order.
   Recordings and minutes are wide: two columns, as tall as one cell. */
import type { Block, Chan } from "../../model.ts";
import { itemsOf, niceTitle, type Shelf } from "./shelf.ts";
import { type WallRole, wallRank } from "./wall-rank.ts";

/** What 查看 can show one of: minutes (texts made from other blocks), and each kind of block; in the order it lists them. */
export type WallKind = "minutes" | "audio" | "image" | "file" | "link" | "text";
export const WALL_KINDS: readonly WallKind[] = ["minutes", "audio", "image", "file", "link", "text"];
/** What 查看 shows: everything, or one kind. */
export type WallView = "all" | WallKind;

export interface WallCell {
  readonly b: Block;
  readonly role: WallRole;
  readonly kind: WallKind;
  /** Two columns wide and one cell tall. */
  readonly wide: boolean;
}

/** How many cells of a kind stand on a wall. */
export interface WallCount {
  readonly kind: WallKind;
  readonly n: number;
}

/** A block's kind as 查看 counts it: a text made from other blocks is minutes. */
export const kindOf = (b: Block): WallKind => (b.kind === "text" && b.from.length > 0 ? "minutes" : b.kind);

/** A block's role on the wall of channel `c`: the recording of the whole event or topic (its name ends in the page's own name), another recording, minutes, or anything else. */
export function roleOf(b: Block, c: Chan): WallRole {
  if (b.kind === "audio") return niceTitle(b.title, b.kind, c.title).whole ? "whole" : "rec";
  return kindOf(b) === "minutes" ? "minutes" : "plain";
}

/** The cells of a channel's wall, in the order they stand. */
export function wallOf(w: Shelf, c: Chan): WallCell[] {
  return itemsOf(w, c)
    .map((b): WallCell => {
      const role = roleOf(b, c);
      return { b, role, kind: kindOf(b), wide: role !== "plain" };
    })
    .sort((x, y) => wallRank(x.role) - wallRank(y.role));
}

/** How many cells of each kind, only the kinds there are, in the order 查看 lists them. */
export function countsOf(cells: readonly WallCell[]): WallCount[] {
  const n = new Map<WallKind, number>();
  for (const x of cells) n.set(x.kind, (n.get(x.kind) ?? 0) + 1);
  return WALL_KINDS.flatMap((kind) => {
    const k = n.get(kind);
    return k ? [{ kind, n: k }] : [];
  });
}

/** The view as chosen; everything when the chosen kind has nothing on this wall any more. */
export const viewOf = (chosen: WallView, counts: readonly WallCount[]): WallView =>
  chosen === "all" || counts.some((x) => x.kind === chosen) ? chosen : "all";

/** The cells a view shows, in the order they stand. */
export const shownOf = (cells: readonly WallCell[], view: WallView): readonly WallCell[] =>
  view === "all" ? cells : cells.filter((x) => x.kind === view);
