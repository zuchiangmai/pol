import { type Archive, type Block, type Chan, isCommunityCollection } from "../../model.ts";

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
  readonly community: readonly Chan[];
  readonly others: readonly Chan[];
}

export function placesOf(w: Pick<Archive, "dests" | "chans" | "me">, typed: string): Places {
  const q = typed.trim().toLowerCase();
  const mine: Chan[] = [];
  const events: Chan[] = [];
  const community: Chan[] = [];
  const others: Chan[] = [];
  for (const dest of w.dests) {
    const c = w.chans.get(dest.id);
    if (!c?.title.toLowerCase().includes(q)) continue;
    if (c.kind === "event") events.push(c);
    else if (isCommunityCollection(c)) community.push(c);
    else if ((c.owner ?? c.by) === w.me) mine.push(c);
    else others.push(c);
  }
  return { mine, events, community, others };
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
  const manages = c.kind === "set" ? c.may.add : isCommunityCollection(c) ? c.may.drop : c.by === me;
  let there = 0;
  for (const b of blocks) {
    const conn = b.in.find((x) => x.chan === c.id);
    if (!conn && b.event !== c.id) {
      add.push(b.id);
      continue;
    }
    there++;
    const may = conn !== undefined && ((!conn.auto && conn.by === me) || manages);
    if (b.event !== c.id && may) out.push(b.id);
  }
  const on = there === 0 ? "false" : there === blocks.length ? "true" : "mixed";
  return { on, add, out, locked: on === "true" && out.length === 0 };
}
