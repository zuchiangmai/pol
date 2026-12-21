import type { Archive, Block, Chan } from "../../model.ts";
import { type WallKind, wallKindOf } from "../../query.ts";
import { itemsOf, onShelf, type Shelf } from "./shelf.ts";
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

function timelineEvent(w: Pick<Archive, "chans" | "here">, b: Block) {
  const origin = b.event && w.chans.get(b.event);
  if (origin && onShelf(origin, w.here)) return origin.ev;
  let latest: Chan["ev"];
  for (const { chan } of b.in) {
    const c = w.chans.get(chan);
    if (!c?.ev || !onShelf(c, w.here)) continue;
    const ev = c.ev;
    if (!latest || ev.start > latest.start || (ev.start === latest.start && ev.id < latest.id)) latest = ev;
  }
  return latest;
}

export function cityWall(w: Pick<Archive, "chans" | "here">, blocks: readonly Block[], selected?: Chan): WallCell[] {
  const entries = blocks.map((b) => {
    const ev = selected ? selected.ev : timelineEvent(w, b);
    const cell = wallCell(b, selected);
    return { cell, time: ev?.start ?? b.at, group: ev?.id ?? "", rank: ev || selected ? eventRank[cell.kind] : 0 };
  });
  entries.sort(
    (a, b) =>
      b.time - a.time ||
      a.group.localeCompare(b.group) ||
      a.rank - b.rank ||
      b.cell.b.at - a.cell.b.at ||
      a.cell.b.id.localeCompare(b.cell.b.id),
  );
  return entries.map((entry) => entry.cell);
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
