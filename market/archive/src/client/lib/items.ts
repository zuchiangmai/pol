import { fmt } from "@pol/locale/words";
import type { Block, Chan } from "../../model.ts";
import type { WallCell } from "./wall.ts";

/** How a shelf of items is laid out: tiles, or a table of rows. */
export type Layout = "grid" | "list";
/** The order a shelf stands in: newest added first, oldest first, or by name. */
export type Sort = "new" | "old" | "name";

/** All of a block's files' bytes; 0 when it holds none. */
export const bytesOf = (b: Block): number => (b.files ?? []).reduce((n, f) => n + f.size, 0);

/** Bytes as a list says them: KB under a megabyte, MB with one decimal from there. */
export const sizeText = (n: number): string =>
  n >= 1048576 ? `${fmt.number(Math.round(n / 104857.6) / 10)} MB` : `${fmt.number(Math.max(1, Math.round(n / 1024)))} KB`;

/** The event a block came from: the one it names, else the first event it was placed into. */
export function eventOf(w: { readonly chans: ReadonlyMap<string, Chan> }, b: Block): Chan | undefined {
  const own = b.event ? w.chans.get(b.event) : undefined;
  if (own?.kind === "event") return own;
  for (const x of b.in) {
    const c = w.chans.get(x.chan);
    if (c?.kind === "event") return c;
  }
  return undefined;
}

/** The cells a search finds: by name, words, site, file names, and whatever `more` adds (who shared it, its event); all of them for an empty `q`. */
export function findIn(cells: readonly WallCell[], q: string, more: (b: Block) => string): WallCell[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...cells];
  return cells.filter(({ b }) => {
    const hay = [b.title, b.body, b.site, b.url, b.desc, ...(b.files ?? []).map((f) => f.name), more(b)].join("\n").toLowerCase();
    return words.every((x) => hay.includes(x));
  });
}

/** Cells in the order chosen; ties keep the order they came in. */
export function sortCells(cells: readonly WallCell[], sort: Sort, name: (b: Block) => string): WallCell[] {
  const out = [...cells];
  if (sort === "new") out.sort((x, y) => y.b.at - x.b.at);
  else if (sort === "old") out.sort((x, y) => x.b.at - y.b.at);
  else out.sort((x, y) => name(x.b).localeCompare(name(y.b), "zh-Hans-CN", { numeric: true }));
  return out;
}
