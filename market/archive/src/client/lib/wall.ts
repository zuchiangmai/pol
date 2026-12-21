import type { Block, Chan } from "../../model.ts";
import { type WallKind, wallKindOf } from "../../query.ts";
import { itemsOf, type Shelf } from "./shelf.ts";
import { type WallRole, wallRank, wallRoleOf } from "./wall-rank.ts";

const WALL_KINDS: readonly WallKind[] = [
  "deck",
  "recap",
  "article",
  "audio",
  "video",
  "image",
  "file",
  "post",
  "link",
  "transcript",
  "questions",
  "text",
];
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

export const kindOf = wallKindOf;

export function roleOf(b: Block, c: Chan): WallRole {
  return wallRoleOf(b, c);
}

function wallCell(b: Block, c?: Chan): WallCell {
  const role = c ? roleOf(b, c) : "plain";
  return { b, role, kind: kindOf(b), wide: role !== "plain" && role !== "replay" };
}

export function wallOf(w: Shelf, c: Chan): WallCell[] {
  const cells = itemsOf(w, c).map((b) => wallCell(b, c));
  return c.ordered ? cells : cells.sort((x, y) => wallRank(x.role) - wallRank(y.role));
}

const eventRank: Record<WallKind, number> = {
  recap: 0,
  deck: 1,
  article: 2,
  audio: 3,
  video: 4,
  file: 5,
  post: 6,
  link: 7,
  transcript: 8,
  questions: 9,
  text: 10,
  image: 11,
};

export function cityWall(blocks: readonly Block[], selected?: Chan): WallCell[] {
  const cells = blocks.map((b) => wallCell(b, selected));
  return cells.sort(
    (a, b) =>
      (selected ? eventRank[a.kind] - eventRank[b.kind] : 0) ||
      (b.b.addedAt ?? b.b.at) - (a.b.addedAt ?? a.b.at) ||
      a.b.id.localeCompare(b.b.id),
  );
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
