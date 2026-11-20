// The V0.2 records V0.3 had no type for, carried as records of their own
// (zumind 0166): the live room, topics, an event's steps and self check-ins,
// invitations, the city's settings V0.2 kept as records, the early door
// sites and the workshop's releases. Part of `convert`, called once with what
// it has worked out of the city's events.
//
// Where V0.3 has the type, it is V0.3's: live/say, live/lean, live/hide,
// arc/channel. Where it has none, the type is V0.2's own, with V0.3's body
// conventions: refs to other records by `<did>~<key>`, people by DID (a
// stand-in in the city's reading), integers only (a number that is no
// integer is written as text, as specs/data-model.md says), and `v02`
// naming the V0.2 record it stands for.
//
//   live/say      { event, text, ask?, named? }: a thought in the live room;
//                 V0.2's questions (live/ask) are thoughts with `ask`
//   live/lean     key: the thought's ref; {}: the latest of each person's
//                 up and lean on a thought, when it is a like (V0.2's live.js:
//                 an up not taken back, a lean of v 1; v -1 and 0 count as none)
//   live/mark     key: the thought's ref; { to }: the latest mark of each
//                 signer on a thought, as V0.2 kept it (open, done, hide, merge)
//   live/hide     key: the thought's ref; {}: with a mark that hides (hide,
//                 merge, as V0.2's live.js reads them); whose marks count is
//                 judged where 现场 reads them
//   live/poll     { event, q, opts }
//   live/vote     key: the poll's ref; { poll, pick }: each person's latest
//   live/round    { event, on }: a round opened or closed
//   live/stage    { event, on }: who was on the stage
//   arc/channel   { title, about?, status? }: a topic
//   ev/step       { event, i }: the host moved the event to its i-th part
//   ev/here       key: the event's ref; { event }: someone checked themself in
//   polis/invite  { n, until, name?, event? }: an invitation V0.2 made; its
//                 key was V0.2's and stays with V0.2, so it lets nobody in
//   polis/open    { on, slug? }: whether the city was on V0.2's list of cities
//   polis/home    { url }: where V0.2 said the city's server was
//   door/site     { root, pages, style? }: a door site, before 园地
//   app/release   { id, version, ... }: a workshop release, as V0.2 kept it
//
// And the history V0.3 does not replay (HISTORY): the city's governance as
// V0.2 signed it (founding, applications, admissions, offices, votes) and
// the public records of V0.2's identities (inceptions, did:webvh logs). V0.3
// counts only its own chain (city/role), worked out from the roster; these
// are kept in the city's reading alone, as they were: their body, and in
// `v02.links` the V0.2 records and identities they named. Nothing in V0.3
// acts on them.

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
  "ev/trash",
  "arc/hide",
  "tape/who",
  "tape/tr",
  "tape/flip",
  "arc/deck",
  "arc/qa",
  "live/say",
  "live/lean",
  "live/hide",
  "live/mark",
  "live/poll",
  "live/vote",
  "live/round",
  "live/stage",
  "arc/channel",
  "ev/step",
  "ev/here",
  "polis/invite",
  "polis/open",
  "polis/home",
  "door/site",
  "app/release",
] as const;

/** V0.2's history, kept as it was in the city's reading (see above). */
export const HISTORY: readonly string[] = [
  "polis/found",
  "polis/join",
  "polis/admit",
  "polis/coord",
  "polis/curator",
  "polis/inviter",
  "polis/decline",
  "polis/revoke",
  "polis/approve",
  "polis/veto",
  "polis/object",
  "polis/edit",
  "polis/logo",
  "polis/trash",
  "id/inception",
  "id/did",
  "id/whois",
  "id/rkeys",
];

/** The V0.2 types read here. */
export const MORE_CONVERTED: readonly string[] = [
  "live/say",
  "live/ask",
  "live/up",
  "live/lean",
  "live/mark",
  "live/poll",
  "live/vote",
  "live/round",
  "live/stage",
  "arc/channel",
  "ev/step",
  "ev/here",
  "polis/invite",
  "polis/open",
  "polis/home",
  "door/site",
  "app/release",
  ...HISTORY,
];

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
  // A host's marks: each signer's latest on a thought, as it was; one that hides is a live/hide too.
  for (const r of latest(open(ofType(corpus, "live/mark")), (x) => `${x.author} ${linkOf(x, 1)}`)) {
    const to = bodyOf(r).to;
    if (to !== "open" && to !== "done" && to !== "hide" && to !== "merge") continue;
    withRefs(r, "live/mark", [thoughtRef(linkOf(r, 1))], ([say]) => ({ key: say as string, body: { to, v02: provenance(r, new Set()) } }));
    if (to === "hide" || to === "merge") {
      withRefs(r, "live/hide", [thoughtRef(linkOf(r, 1))], ([say]) => ({ key: say as string, body: { v02: provenance(r, new Set()) } }));
    }
  }
  // Polls, votes, rounds and the stage: V0.2's early live room, as it was.
  const polls = new Set<string>();
  for (const r of open(ofType(corpus, "live/poll"))) {
    const b = bodyOf(r);
    const cut = new Set<string>();
    const q = text(b.q, 400, "q", cut);
    const opts = (Array.isArray(b.opts) ? b.opts : []).filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 200));
    if (q === "") continue;
    polls.add(r.id);
    withRefs(r, "live/poll", [eventRef(linkOf(r, 0))], ([event]) => ({
      key: keyOf(r.id),
      body: { event: event as string, q, opts, v02: provenance(r, cut) },
    }));
  }
  for (const r of latest(open(ofType(corpus, "live/vote")), (x) => `${x.author} ${linkOf(x, 1)}`)) {
    const pick = bodyOf(r).pick;
    const poll = linkOf(r, 1);
    if (!Number.isSafeInteger(pick) || poll === undefined || !polls.has(poll)) continue;
    withRefs(r, "live/vote", [refOf(poll)], ([pollRef]) => ({
      key: pollRef as string,
      body: { poll: pollRef as string, pick: pick as number, v02: provenance(r, new Set()) },
    }));
  }
  for (const type of ["live/round", "live/stage"]) {
    for (const r of open(ofType(corpus, type))) {
      const cut = new Set<string>();
      const on = zuValue(bodyOf(r).on, cut);
      if (on === undefined) continue;
      withRefs(r, type, [eventRef(linkOf(r, 0))], ([event]) => ({
        key: keyOf(r.id),
        body: { event: event as string, on, v02: provenance(r, cut) },
      }));
    }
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

  // ------------------------------------------------------------ an event's steps and self check-ins
  for (const r of open(ofType(corpus, "ev/step"))) {
    const i = bodyOf(r).i;
    if (!Number.isSafeInteger(i)) continue;
    withRefs(r, "ev/step", [eventRef(linkOf(r, 0))], ([event]) => ({
      key: keyOf(r.id),
      body: { event: event as string, i: i as number, v02: provenance(r, new Set()) },
    }));
  }
  for (const r of latest(open(ofType(corpus, "ev/here")), (x) => `${x.author} ${linkOf(x, 0)}`)) {
    withRefs(r, "ev/here", [eventRef(linkOf(r, 0))], ([event]) => ({
      key: event as string,
      body: { event: event as string, v02: provenance(r, new Set()) },
    }));
  }

  // ------------------------------------------------------------ the city's invitations and settings
  for (const r of open(ofType(corpus, "polis/invite"))) {
    if (linkOf(r, 0) !== ctx.city) continue;
    const b = bodyOf(r);
    const cut = new Set<string>();
    const body: ValueMap = {};
    if (Number.isSafeInteger(b.n)) body.n = b.n as number;
    if (Number.isSafeInteger(b.until)) body.until = b.until as number;
    const name = text(b.name, 80, "name", cut);
    if (name !== "") body.name = name;
    const about = linkOf(r, 1);
    const ev = about === undefined ? undefined : eventRef(about);
    if (ev && "ref" in ev) body.event = ev.ref;
    else if (ev) cut.add("event");
    body.v02 = provenance(r, cut);
    add(r, r.author as string, "polis/invite", keyOf(r.id), body);
  }
  for (const r of latest(
    open(ofType(corpus, "polis/open")).filter((x) => linkOf(x, 0) === ctx.city),
    () => "open",
  )) {
    const b = bodyOf(r);
    if (typeof b.on !== "boolean") continue;
    const body: ValueMap = { on: b.on };
    if (typeof b.slug === "string" && b.slug !== "") body.slug = b.slug.slice(0, 80);
    body.v02 = provenance(r, new Set());
    add(r, r.author as string, "polis/open", "open", body);
  }
  for (const r of open(ofType(corpus, "polis/home")).filter((x) => linkOf(x, 0) === ctx.city)) {
    const url = typeof bodyOf(r).url === "string" ? (bodyOf(r).url as string).trim().slice(0, 500) : "";
    if (url === "") continue;
    add(r, r.author as string, "polis/home", keyOf(r.id), { url, v02: provenance(r, new Set()) });
  }

  // ------------------------------------------------------------ door sites and the workshop's releases
  for (const r of latest(open(ofType(corpus, "door/site")), (x) => x.author ?? undefined)) {
    const b = bodyOf(r);
    const cut = new Set<string>();
    const pages = zuValue(Array.isArray(b.pages) ? b.pages : [], cut);
    const body: ValueMap = { root: typeof b.root === "string" ? b.root.slice(0, 200) : "", pages: pages ?? [] };
    const style = zuValue(b.style, cut);
    if (style !== undefined) body.style = style;
    body.v02 = provenance(r, cut);
    add(r, r.author as string, "door/site", "door", body);
  }
  // ------------------------------------------------------------ history, in the city's reading only
  if (ctx.reading) {
    for (const type of HISTORY) {
      for (const r of open(ofType(corpus, type))) {
        // A city's history is about that city: its founding is the city's id, the rest name it first. Another V0.2
        // city's is not this one's.
        if (type.startsWith("polis/") && r.id !== ctx.city && linkOf(r, 0) !== ctx.city) continue;
        const cut = new Set<string>();
        const kept = zuValue(bodyOf(r), cut);
        const body: ValueMap =
          kept !== null && typeof kept === "object" && !Array.isArray(kept) && !(kept instanceof Uint8Array)
            ? { ...(kept as ValueMap) }
            : {};
        delete body.v02;
        const v02 = provenance(r, cut);
        if (r.rec.e.links.length > 0) v02.links = [...r.rec.e.links];
        body.v02 = v02;
        add(r, r.author as string, type, keyOf(r.id), body);
      }
    }
  }

  for (const r of open(ofType(corpus, "app/release"))) {
    const cut = new Set<string>();
    const kept = zuValue(bodyOf(r), cut);
    if (kept === null || typeof kept !== "object" || Array.isArray(kept) || kept instanceof Uint8Array) continue;
    const body = { ...(kept as ValueMap) };
    delete body.v02;
    body.v02 = provenance(r, cut);
    add(r, r.author as string, "app/release", keyOf(r.id), body);
  }
}
