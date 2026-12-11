import type { Block, Chan } from "../../model.ts";
import { itemsOf, niceTitle, type Shelf } from "./shelf.ts";
import { type WallRole, wallRank } from "./wall-rank.ts";

type WallKind = "deck" | "minutes" | "audio" | "video" | "image" | "file" | "post" | "link" | "text";
const WALL_KINDS: readonly WallKind[] = ["deck", "minutes", "audio", "video", "image", "file", "post", "link", "text"];
export type WallView = "all" | WallKind;

export interface WallCell {
  readonly b: Block;
  readonly role: WallRole;
  readonly kind: WallKind;
  readonly wide: boolean;
}

export interface WallCount {
  readonly kind: WallKind;
  readonly n: number;
}

export const kindOf = (b: Block): WallKind => (b.kind === "report" || (b.kind === "text" && b.from.length > 0) ? "minutes" : b.kind);

export function roleOf(b: Block, c: Chan): WallRole {
  if (b.kind === "audio") return niceTitle(b.title, b.kind, c.title).whole ? "whole" : "rec";
  return kindOf(b) === "minutes" ? "minutes" : "plain";
}

export function wallOf(w: Shelf, c: Chan): WallCell[] {
  const cells = itemsOf(w, c).map((b): WallCell => {
    const role = roleOf(b, c);
    return { b, role, kind: kindOf(b), wide: role !== "plain" };
  });
  return c.ordered ? cells : cells.sort((x, y) => wallRank(x.role) - wallRank(y.role));
}

export function countsOf(cells: readonly WallCell[]): WallCount[] {
  const n = new Map<WallKind, number>();
  for (const x of cells) n.set(x.kind, (n.get(x.kind) ?? 0) + 1);
  return WALL_KINDS.flatMap((kind) => {
    const k = n.get(kind);
    return k ? [{ kind, n: k }] : [];
  });
}

export const viewOf = (chosen: WallView, counts: readonly WallCount[]): WallView =>
  chosen === "all" || counts.some((x) => x.kind === chosen) ? chosen : "all";

export const shownOf = (cells: readonly WallCell[], view: WallView): readonly WallCell[] =>
  view === "all" ? cells : cells.filter((x) => x.kind === view);
