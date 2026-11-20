// The V0.2 records V0.3 had no type for and that something in V0.3 will show,
// carried as records (zumind 0166, 0168): the live room's thoughts, likes and
// a host's marks, and topics. Part of `convert`, called once with what it has
// worked out of the city's events. The types are V0.3's, declared by the apps
// that own them (market/live, market/archive src/types.ts):
//
//   live/say      { event, text, ask?, named? }: a thought in the live room;
//                 V0.2's questions (live/ask) are thoughts with `ask`
//   live/lean     key: the thought's ref; {}: the latest of each person's
//                 up and lean on a thought, when it is a like (V0.2's live.js:
//                 an up not taken back, a lean of v 1; v -1 and 0 count as none)
//   live/hide     key: the thought's ref; {}: a host's latest mark on a
//                 thought, when it hides it (V0.2's hide and merge)
//   live/answer   key: the thought's ref; {}: when it says the thought was
//                 answered (V0.2's done); whose marks count is judged where
//                 现场 reads them
//   arc/channel   { title, about?, status? }: a topic
//
// What nothing in V0.3 reads stays in the archive alone (v02/record), from
// which it can be carried whenever something comes to read it (zumind 0168):
// the city's governance as V0.2 signed it, V0.2's identity records,
// invitations (their keys were V0.2's), deleted events, the early live room
// (polls, votes, rounds, the stage), an event's steps and self check-ins,
// door sites, the workshop's releases, and where V0.2 said the city's server
// and listing were.

import type { Value, ValueMap } from "@pol/zu";
import type { ConvertContext } from "./convert.ts";
import { bodyOf, byTime, type Corpus, type Kept, linkOf, ofType } from "./corpus.ts";

/** What `convert` has worked out that these need. */
export interface More {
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
  "tape/speaker",
  "tape/translation",
  "tape/turn",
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

/** Text trimmed and cut to `max`; `cut` hears the field's name when it was cut. */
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
  /** The ref of any V0.2 record carried at keyOf(id) by its author, or the identity it waits for. */
  const refOf = (id: string | undefined): { ref: string } | { needs: string } | undefined => {
    const r = id === undefined ? undefined : corpus.records.get(id);
    if (!r || r.author === null || ctx.withheld.has(r.id)) return undefined;
    const did = ctx.successor(r.author);
    return did ? { ref: v3ref(did, keyOf(r.id)) } : { needs: r.author };
  };
  /** Each group's latest record, the groups named by `keyOf`. */
  const latest = (list: readonly Kept[], groupOf: (r: Kept) => string | undefined): Kept[] => {
    const out = new Map<string, Kept>();
    for (const r of [...list].sort(byTime)) {
      const g = groupOf(r);
      if (g !== undefined) out.set(g, r);
    }
    return [...out.values()];
  };
  /** Adds a record that refers to `refs` once each resolves; waits for those who have not upgraded. */
  const withRefs = (
    r: Kept,
    type: string,
    refs: readonly ({ ref: string } | { needs: string } | undefined)[],
    make: (refs: string[]) => { key: string; body: ValueMap },
  ): void => {
    if (refs.some((x) => x === undefined)) return; // something it is about did not come over
    const needs = refs.flatMap((x) => (x && "needs" in x ? [x.needs] : []));
    if (needs.length > 0) {
      wait(r.author as string, type, [r.id], needs);
      return;
    }
    const got = make(refs.map((x) => (x as { ref: string }).ref));
    add(r, r.author as string, type, got.key, got.body);
  };

  // ------------------------------------------------------------ live room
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
  // Ups and leans: each person's latest on a thought; one taken back (off), and a lean that is no like, is none.
  for (const r of latest(open([...ofType(corpus, "live/up"), ...ofType(corpus, "live/lean")]), (x) => `${x.author} ${linkOf(x, 1)}`)) {
    const b = bodyOf(r);
    if (b.off === true || (r.rec.e.type === "live/lean" && b.v !== 1)) continue;
    withRefs(r, "live/lean", [thoughtRef(linkOf(r, 1))], ([say]) => ({ key: say as string, body: { v02: provenance(r, new Set()) } }));
  }
  // A host's marks: each signer's latest on a thought. One that hides is a live/hide, one that says it was answered a
  // live/answer; an open mark is neither.
  for (const r of latest(open(ofType(corpus, "live/mark")), (x) => `${x.author} ${linkOf(x, 1)}`)) {
    const to = bodyOf(r).to;
    const type = to === "hide" || to === "merge" ? "live/hide" : to === "done" ? "live/answer" : undefined;
    if (type === undefined) continue;
    withRefs(r, type, [thoughtRef(linkOf(r, 1))], ([say]) => ({ key: say as string, body: { v02: provenance(r, new Set()) } }));
  }

  // ------------------------------------------------------------ topics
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
