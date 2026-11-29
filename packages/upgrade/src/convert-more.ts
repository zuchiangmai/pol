import type { Value, ValueMap } from "@pol/zu";
import type { ConvertContext } from "./convert.ts";
import { bodyOf, byTime, type Corpus, type Kept, linkOf, ofType } from "./corpus.ts";

interface More {
  readonly corpus: Corpus;
  readonly ctx: ConvertContext;
  readonly open: (list: readonly Kept[]) => Kept[];
  readonly add: (r: Kept, author: string, type: string, key: string, body: ValueMap, from?: readonly string[]) => void;
  readonly wait: (author: string, type: string, from: readonly string[], needs: readonly string[]) => void;
  readonly eventRef: (id: string | undefined) => { ref: string } | { needs: string } | undefined;
  readonly provenance: (r: Kept, cut: ReadonlySet<string>) => ValueMap;
}

/** The types the records made here have, and the recordings' and archive's new ones (convert-tape.ts): the upgrade row signs them. */
export const MORE_WRITES = [
  "arc/hide",
  "arc/deck",
  "arc/question",
  "live/say",
  "live/lean",
  "live/hide",
  "live/answer",
  "arc/channel",
] as const;

/** The V0.2 types read here. */
export const MORE_CONVERTED: readonly string[] = ["live/say", "live/ask", "live/up", "live/lean", "live/mark", "arc/channel"];

const keyOf = (id: string): string => `v02-${id}`;
const v3ref = (did: string, key: string): string => `${did}~${key}`;

function text(value: unknown, max: number, field: string, cut: Set<string>): string {
  const s = typeof value === "string" ? value.trim() : "";
  if (s.length <= max) return s;
  cut.add(field);
  return `${s.slice(0, max - 1)}…`;
}

/**
 * A JSON value as a Zu value: integers stay, any other number becomes its text (Zu has no floats), and what is not
 * a JSON value is left out. `cut` hears "numbers" when a number became text.
 */
export function zuValue(v: unknown, cut: Set<string>): Value | undefined {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") {
    if (Number.isSafeInteger(v)) return v;
    if (!Number.isFinite(v)) return undefined;
    cut.add("numbers");
    return String(v);
  }
  if (Array.isArray(v)) return v.map((x) => zuValue(x, cut)).filter((x): x is Value => x !== undefined);
  if (typeof v === "object") {
    const out: ValueMap = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const z = zuValue(x, cut);
      if (z !== undefined) out[k] = z;
    }
    return out;
  }
  return undefined;
}

export function carryMore(m: More): void {
  const { corpus, ctx, open, add, wait, eventRef, provenance } = m;
  const refOf = (id: string | undefined): { ref: string } | { needs: string } | undefined => {
    const r = id === undefined ? undefined : corpus.records.get(id);
    if (!r || r.author === null || ctx.withheld.has(r.id)) return undefined;
    const did = ctx.successor(r.author);
    return did ? { ref: v3ref(did, keyOf(r.id)) } : { needs: r.author };
  };
  const latest = (list: readonly Kept[], groupOf: (r: Kept) => string | undefined): Kept[] => {
    const out = new Map<string, Kept>();
    for (const r of [...list].sort(byTime)) {
      const g = groupOf(r);
      if (g !== undefined) out.set(g, r);
    }
    return [...out.values()];
  };
  const withRefs = (
    r: Kept,
    type: string,
    refs: readonly ({ ref: string } | { needs: string } | undefined)[],
    make: (refs: string[]) => { key: string; body: ValueMap },
  ): void => {
    if (refs.some((x) => x === undefined)) return;
    const needs = refs.flatMap((x) => (x && "needs" in x ? [x.needs] : []));
    if (needs.length > 0) {
      wait(r.author as string, type, [r.id], needs);
      return;
    }
    const got = make(refs.map((x) => (x as { ref: string }).ref));
    add(r, r.author as string, type, got.key, got.body);
  };

  const thoughts = open([...ofType(corpus, "live/say"), ...ofType(corpus, "live/ask")]);
  const carried = new Set<string>();
  for (const r of thoughts) {
    const b = bodyOf(r);
    const cut = new Set<string>();
    const said = text(b.text, 280, "text", cut);
    if (said === "") continue;
    carried.add(r.id);
    withRefs(r, "live/say", [eventRef(linkOf(r, 0))], ([event]) => {
      const body: ValueMap = { event: event as string, text: said };
      if (r.rec.e.type === "live/ask") body.ask = true;
      if (typeof b.named === "boolean") body.named = b.named;
      body.v02 = provenance(r, cut);
      return { key: keyOf(r.id), body };
    });
  }
  const thoughtRef = (id: string | undefined) => (id !== undefined && carried.has(id) ? refOf(id) : undefined);
  for (const r of latest(open([...ofType(corpus, "live/up"), ...ofType(corpus, "live/lean")]), (x) => `${x.author} ${linkOf(x, 1)}`)) {
    const b = bodyOf(r);
    if (b.off === true || (r.rec.e.type === "live/lean" && b.v !== 1)) continue;
    withRefs(r, "live/lean", [thoughtRef(linkOf(r, 1))], ([say]) => ({ key: say as string, body: { v02: provenance(r, new Set()) } }));
  }
  for (const r of latest(open(ofType(corpus, "live/mark")), (x) => `${x.author} ${linkOf(x, 1)}`)) {
    const to = bodyOf(r).to;
    const type = to === "hide" || to === "merge" ? "live/hide" : to === "done" ? "live/answer" : undefined;
    if (type === undefined) continue;
    withRefs(r, type, [thoughtRef(linkOf(r, 1))], ([say]) => ({ key: say as string, body: { v02: provenance(r, new Set()) } }));
  }

  for (const r of open(ofType(corpus, "arc/channel"))) {
    const b = bodyOf(r);
    if (b.polis !== undefined && b.polis !== ctx.city) continue;
    const cut = new Set<string>();
    const title = text(b.title, 80, "title", cut);
    if (title === "") continue;
    const body: ValueMap = { title };
    const about = text(b.about, 400, "about", cut);
    if (about !== "") body.about = about;
    if (b.status === "open" || b.status === "closed") body.status = b.status;
    else if (b.status !== undefined) cut.add("status");
    body.v02 = provenance(r, cut);
    add(r, r.author as string, "arc/channel", keyOf(r.id), body);
  }
}
