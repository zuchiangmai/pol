/* Choosing several materials on a wall and adding them to topics and events at once (the design draft's 「⑤ 选择与
   「添加到…」」, decided 2026-11-26): who is offered 选择, what a click and a Shift-click select, the places the 添加到…
   sheet lists in its three groups, and how each place's checkbox stands for the blocks being added. It draws nothing
   and reads no records. */
import type { Archive, Block, Chan } from "../../model.ts";

/** Whether 选择 is offered: something is on the wall, and the person may add to this page or has some place to add to. */
export const canSelect = (o: { readonly cells: number; readonly add: boolean; readonly dests: number }): boolean =>
  o.cells > 0 && (o.add || o.dests > 0);

/** The ids from `from` to `to` as `order` has them, both included; just `to` when `from` is not in it, none when `to` is not. */
export function rangeOf(order: readonly string[], from: string | null, to: string): string[] {
  const b = order.indexOf(to);
  if (b < 0) return [];
  const a = from === null ? -1 : order.indexOf(from);
  if (a < 0) return [to];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/**
 * The selection after a click on `id`: a range click selects the cells from the one clicked last to this one, in the
 * wall's order; any other click selects it, or lets it go when it was selected.
 */
export function picked(
  sel: ReadonlySet<string>,
  order: readonly string[],
  last: string | null,
  id: string,
  range: boolean,
): ReadonlySet<string> {
  const next = new Set(sel);
  if (range && last !== null && last !== id && order.includes(last)) {
    for (const x of rangeOf(order, last, id)) next.add(x);
    return next;
  }
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** The places the 添加到… sheet lists: the person's own topics, the events, and the other topics; each in `dests` order. */
export interface Places {
  readonly mine: readonly Chan[];
  readonly events: readonly Chan[];
  readonly others: readonly Chan[];
}

/** Where the person may add (`dests`), whose title holds what was typed, in the sheet's three groups. */
export function placesOf(w: Pick<Archive, "dests" | "chans" | "me">, typed: string): Places {
  const q = typed.trim().toLowerCase();
  const all = w.dests.map((d) => w.chans.get(d.id)).filter((c): c is Chan => !!c && (q === "" || c.title.toLowerCase().includes(q)));
  return {
    mine: all.filter((c) => c.kind !== "event" && c.by === w.me),
    events: all.filter((c) => c.kind === "event"),
    others: all.filter((c) => c.kind !== "event" && c.by !== w.me),
  };
}

/** How a place's checkbox stands for the blocks being added. */
export interface Mark {
  /** Every block is there, some are, or none is. */
  readonly on: "true" | "mixed" | "false";
  /** The blocks not there yet: ticking adds these. */
  readonly add: readonly string[];
  /** The blocks there that the person may take out: unticking takes these out, and leaves the others. */
  readonly out: readonly string[];
  /** Every block is there and none can be taken out (its own event, or placed there by someone else): it stays ticked. */
  readonly locked: boolean;
}

/**
 * The checkbox of place `c` for `blocks`. A block may be taken out by the one who placed it, the channel's owner (an
 * event's host) and, in a topic only coordinators add to, a coordinator (archive.ts connect); never out of the event it
 * came from (its `event`).
 */
export function markOf(blocks: readonly Block[], c: Chan, me: string): Mark {
  const add: string[] = [];
  const out: string[] = [];
  let there = 0;
  for (const b of blocks) {
    const conn = b.in.find((x) => x.chan === c.id);
    if (!conn && b.event !== c.id) {
      add.push(b.id);
      continue;
    }
    there++;
    const may = conn !== undefined && (conn.by === me || c.by === me || (c.kind === "set" && c.may.add));
    if (b.event !== c.id && may) out.push(b.id);
  }
  const on = there === 0 ? "false" : there === blocks.length ? "true" : "mixed";
  return { on, add, out, locked: on === "true" && out.length === 0 };
}
