import type { Archive, Block, Chan } from "../../model.ts";

export const canSelect = (o: { readonly cells: number; readonly add: boolean; readonly dests: number }): boolean =>
  o.cells > 0 && (o.add || o.dests > 0);

export function rangeOf(order: readonly string[], from: string | null, to: string): string[] {
  const b = order.indexOf(to);
  if (b < 0) return [];
  const a = from === null ? -1 : order.indexOf(from);
  if (a < 0) return [to];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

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

interface Places {
  readonly mine: readonly Chan[];
  readonly events: readonly Chan[];
  readonly others: readonly Chan[];
}

export function placesOf(w: Pick<Archive, "dests" | "chans" | "me">, typed: string): Places {
  const q = typed.trim().toLowerCase();
  const all = w.dests.map((d) => w.chans.get(d.id)).filter((c): c is Chan => !!c && (q === "" || c.title.toLowerCase().includes(q)));
  return {
    mine: all.filter((c) => c.kind !== "event" && c.by === w.me),
    events: all.filter((c) => c.kind === "event"),
    others: all.filter((c) => c.kind !== "event" && c.by !== w.me),
  };
}

export interface Mark {
  readonly on: "true" | "mixed" | "false";
  readonly add: readonly string[];
  readonly out: readonly string[];
  readonly locked: boolean;
}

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
