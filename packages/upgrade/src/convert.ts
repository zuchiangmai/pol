// From V0.2's records to the V0.3 records their authors sign again, for the
// kinds V0.3 has types for today (README.md "每一类"). Pure: the same V0.2
// records, city and links give the same records, so a run can be repeated.
//
// Each V0.3 record names the V0.2 records it comes from in its body, as
// `v02: { id, at, cut? }`: the id of the V0.2 record it stands for, that
// record's time (a record signed now cannot have an earlier `at`), and the
// fields shortened or left out to fit V0.3's type. Its key comes from the V0.2
// id where the type leaves the key free, so signing it again replaces it.
//
// A record that refers to someone else's (a join of another's event, a
// comment on another's item) needs that person's new DID for the reference;
// until they have upgraded it waits, and says for whom.

import type { ValueMap } from "@pol/zu";
import { bodyOf, byTime, type Corpus, type Kept, linkOf, ofType, type Withheld } from "./corpus.ts";
import type { ItemVerdict } from "./records.ts";
import { isId } from "./v02.ts";

export interface ConvertContext {
  /** The V0.2 city's id. */
  readonly city: string;
  /** The V0.3 city's DID: every record is written to it. */
  readonly cityDid: string;
  /** The did:zu a V0.2 identity has become, once its two-way link holds. */
  readonly successor: (oldId: string) => string | undefined;
  /** What V0.2 did not give to everyone: never converted. */
  readonly withheld: ReadonlyMap<string, Withheld>;
  /** The roster's members: only their own cards are carried. None: everyone's. */
  readonly members?: ReadonlySet<string>;
  /**
   * V0.2's own verdict on each archive item (the roster's `items`). Without
   * it, an item someone other than its author hid or opened is undecided:
   * V0.2 counted such a mark only from people in office then.
   */
  readonly items?: ReadonlyMap<string, ItemVerdict>;
}

/** A record for an old identity's new DID to sign. */
export interface Conversion {
  /** The V0.2 identity whose new DID signs it. */
  readonly author: string;
  readonly type: string;
  readonly key: string;
  readonly to: string;
  readonly body: ValueMap;
  /** The V0.2 records it comes from. */
  readonly from: readonly string[];
}

/** A record that cannot be made yet: someone it refers to has not upgraded. */
export interface Waiting {
  readonly author: string;
  readonly type: string;
  readonly from: readonly string[];
  /** The V0.2 identities whose new DIDs it needs. */
  readonly needs: readonly string[];
}

/** Why an archive item is left out of the conversion. */
export type LeftOut = "hidden" | "private" | "dropped" | "undecided";

/** An archive item of the author's that is not signed again, and why (the report counts them). */
export interface Left {
  readonly author: string;
  readonly type: string;
  readonly from: readonly string[];
  readonly why: LeftOut;
}

export interface Plan {
  readonly done: readonly Conversion[];
  readonly waiting: readonly Waiting[];
  /** Archive items left out for being hidden, private, deleted, or undecided. */
  readonly left?: readonly Left[];
}

/** The V0.2 types read by a converter. Everything else is archived only. */
export const CONVERTED: readonly string[] = [
  "notice/post",
  "notice/off",
  "ev/event",
  "ev/edit",
  "ev/state",
  "ev/join",
  "ev/leave",
  "ev/check",
  "polis/review",
  "polis/places",
  "arc/block",
  "arc/edit",
  "arc/mark",
  "arc/comment",
  "id/profile",
  "site/card",
];

const HOUR = 3_600_000;
const v3ref = (did: string, key: string): string => `${did}~${key}`;
const keyOf = (id: string): string => `v02-${id}`;

/** Text trimmed and cut to `max` UTF-16 units; `cut` hears the field's name when it was cut. */
function text(value: unknown, max: number, field: string, cut: Set<string>): string {
  const s = typeof value === "string" ? value.trim() : "";
  if (s.length <= max) return s;
  cut.add(field);
  return `${s.slice(0, max - 1)}…`;
}

const whole = (n: unknown): number | undefined => (typeof n === "number" && Number.isFinite(n) ? Math.round(n) : undefined);

function provenance(r: Kept, cut: ReadonlySet<string>): ValueMap {
  const v02: ValueMap = { id: r.id, at: Math.round(r.rec.e.at) };
  if (cut.size > 0) v02.cut = [...cut].sort();
  return v02;
}

const latest = <T extends Kept>(list: readonly T[]): T | undefined => [...list].sort(byTime).at(-1);

/** Groups by a key, keeping V0.2's order within each group. */
function groups(list: readonly Kept[], keyOf: (r: Kept) => string | undefined): Map<string, Kept[]> {
  const out = new Map<string, Kept[]>();
  for (const r of [...list].sort(byTime)) {
    const k = keyOf(r);
    if (k === undefined) continue;
    out.set(k, [...(out.get(k) ?? []), r]);
  }
  return out;
}

/** Converts everything, or only what `only` (a V0.2 identity) signs. */
export function convert(corpus: Corpus, ctx: ConvertContext, only?: string): Plan {
  const done: Conversion[] = [];
  const waiting: Waiting[] = [];
  const left: Left[] = [];
  const leave = (r: Kept, why: LeftOut): void => {
    if (r.author !== null && mine(r.author)) left.push({ author: r.author, type: r.rec.e.type, from: [r.id], why });
  };
  const open = (list: readonly Kept[]): Kept[] => list.filter((r) => r.author !== null && !ctx.withheld.has(r.id));
  const mine = (author: string): boolean => only === undefined || author === only;
  const add = (r: Kept, author: string, type: string, key: string, body: ValueMap, from: readonly string[] = [r.id]): void => {
    if (mine(author)) done.push({ author, type, key, to: ctx.cityDid, body, from });
  };
  const wait = (author: string, type: string, from: readonly string[], needs: readonly string[]): void => {
    if (mine(author)) waiting.push({ author, type, from, needs: [...new Set(needs)].sort() });
  };

  // ------------------------------------------------------------ notices
  const offs = new Set(open(ofType(corpus, "notice/off")).flatMap((r) => (linkOf(r, 0) === ctx.city ? [linkOf(r, 1)] : [])));
  for (const r of open(ofType(corpus, "notice/post"))) {
    const b = bodyOf(r);
    if (linkOf(r, 0) !== ctx.city || r.rec.e.links.length !== 1 || offs.has(r.id) || Object.keys(b).join() !== "text") continue;
    const cut = new Set<string>();
    const t = text(b.text, 4000, "text", cut);
    if (t !== "") add(r, r.author as string, "notice/post", keyOf(r.id), { text: t, v02: provenance(r, cut) });
  }

  // ------------------------------------------------------------- events
  const events = new Map<string, Kept>(); // V0.2 event id → the event, for those carried over
  const edits = groups(open(ofType(corpus, "ev/edit")), (r) => linkOf(r, 0));
  const states = groups(open(ofType(corpus, "ev/state")), (r) => linkOf(r, 0));
  for (const r of open(ofType(corpus, "ev/event"))) {
    const b = bodyOf(r);
    const scope = typeof b.scope === "string" && ["public", "polis", "link"].includes(b.scope) ? b.scope : "public";
    if (b.polis !== ctx.city || scope !== "public") continue;
    // Only the author signs again, so only the author's own edits and states count.
    const own = (list: Kept[] | undefined): Kept[] => (list ?? []).filter((x) => x.author === r.author);
    const e: Record<string, unknown> = { title: b.title, about: b.about, place: b.place, start: whole(b.start) ?? r.rec.e.at, end: b.end };
    for (const ed of own(edits.get(r.id))) {
      const eb = bodyOf(ed);
      for (const k of ["title", "about", "place"] as const) if (typeof eb[k] === "string") e[k] = eb[k];
      if (whole(eb.start) !== undefined) e.start = whole(eb.start);
      if (eb.end === null || whole(eb.end) !== undefined) e.end = eb.end;
    }
    let state = "";
    for (const st of own(states.get(r.id))) {
      const to = bodyOf(st).to;
      if (to === "removed") state = "removed";
      if (state !== "removed" && typeof to === "string" && ["live", "ended", "cancelled", "upcoming"].includes(to)) state = to;
    }
    if (state === "removed") continue;
    const cut = new Set<string>();
    const title = text(e.title, 80, "title", cut);
    if (title === "") continue;
    const start = Math.round(e.start as number);
    let end = whole(e.end);
    if (end === undefined || end <= start) {
      // V0.2 draws an event with no end as lasting three hours (src/lib/ev.js endOf).
      end = start + 3 * HOUR;
      cut.add("end");
    }
    const body: ValueMap = {
      title,
      start,
      end,
      place: text(e.place, 120, "place", cut),
      about: text(e.about, 4000, "about", cut),
    };
    if (state === "cancelled") body.cancelled = true;
    body.v02 = provenance(r, cut);
    events.set(r.id, r);
    add(r, r.author as string, "ev/event", keyOf(r.id), body);
  }
  /** The V0.3 ref of a carried event, or the V0.2 identity it waits for. */
  const eventRef = (id: string | undefined): { ref: string } | { needs: string } | undefined => {
    const ev = id === undefined ? undefined : events.get(id);
    if (!ev) return undefined;
    const did = ctx.successor(ev.author as string);
    return did ? { ref: v3ref(did, keyOf(ev.id)) } : { needs: ev.author as string };
  };

  // Joins: the latest of each person's join and leave of an event.
  const going = groups(open([...ofType(corpus, "ev/join"), ...ofType(corpus, "ev/leave")]), (r) =>
    linkOf(r, 0) ? `${r.author} ${linkOf(r, 0)}` : undefined,
  );
  for (const list of going.values()) {
    const last = list.at(-1) as Kept;
    const ev = eventRef(linkOf(last, 0));
    if (!ev || last.rec.e.type !== "ev/join") continue;
    if ("needs" in ev) wait(last.author as string, "ev/join", [last.id], [ev.needs]);
    else add(last, last.author as string, "ev/join", ev.ref, { v02: provenance(last, new Set()) });
  }

  // Check-ins: by the event's author, the latest about each person; an undo takes it back.
  const checks = groups(open(ofType(corpus, "ev/check")), (r) =>
    linkOf(r, 0) && linkOf(r, 1) ? `${linkOf(r, 0)} ${linkOf(r, 1)}` : undefined,
  );
  for (const list of checks.values()) {
    const event = events.get(linkOf(list[0] as Kept, 0) as string);
    const last = latest(list.filter((x) => x.author === event?.author));
    if (!event || !last || bodyOf(last).undo === true) continue;
    const who = linkOf(last, 1) as string;
    const whoDid = ctx.successor(who);
    if (!whoDid) {
      wait(event.author as string, "ev/seen", [last.id], [who]);
      continue;
    }
    add(last, event.author as string, "ev/seen", `${keyOf(event.id)}~${whoDid}`, { who: whoDid, v02: provenance(last, new Set()) });
  }

  // Reviews: each reviewer's latest about each event.
  const reviews = groups(open(ofType(corpus, "polis/review")), (r) =>
    linkOf(r, 0) === ctx.city && linkOf(r, 1) ? `${r.author} ${linkOf(r, 1)}` : undefined,
  );
  for (const list of reviews.values()) {
    const last = list.at(-1) as Kept;
    const b = bodyOf(last);
    const ev = eventRef(linkOf(last, 1));
    if (!ev || typeof b.ok !== "boolean") continue;
    if ("needs" in ev) {
      wait(last.author as string, "ev/review", [last.id], [ev.needs]);
      continue;
    }
    const cut = new Set<string>();
    const body: ValueMap = { ok: b.ok };
    const why = b.ok ? "" : text(b.why, 400, "why", cut);
    if (why !== "") body.why = why;
    body.v02 = provenance(last, cut);
    add(last, last.author as string, "ev/review", ev.ref, body);
  }

  // Usual places: each signer's latest list.
  const places = groups(open(ofType(corpus, "polis/places")), (r) => (linkOf(r, 0) === ctx.city ? (r.author ?? undefined) : undefined));
  for (const list of places.values()) {
    const last = list.at(-1) as Kept;
    const raw = bodyOf(last).list;
    const cut = new Set<string>();
    const names = (Array.isArray(raw) ? raw : []).map((p) => text(p, 120, "list", cut)).filter((p) => p !== "");
    const unique = [...new Set(names)].slice(0, 200);
    add(last, last.author as string, "ev/places", "list", { places: unique, v02: provenance(last, cut) });
  }

  // -------------------------------------------------------------- archive
  const cityTags = new Set([`polis:${ctx.city.slice(0, 16)}`, ...[...events.keys()].map((id) => `ev:${id.slice(0, 16)}`)]);
  for (const r of open(ofType(corpus, "ev/event"))) if (bodyOf(r).polis === ctx.city) cityTags.add(`ev:${r.id.slice(0, 16)}`);
  const marks = groups(
    open(ofType(corpus, "arc/mark")).filter((m) => bodyOf(m).to === "hide" || bodyOf(m).to === "open"),
    (r) => linkOf(r, 0),
  );
  const itemEdits = groups(open(ofType(corpus, "arc/edit")), (r) => linkOf(r, 0));
  const items = new Map<string, Kept>();
  // What V0.2 did not give to everyone is never converted; each of the author's items left out is said.
  for (const r of ofType(corpus, "arc/block")) {
    const why = ctx.withheld.get(r.id);
    if (r.tags.some((t) => cityTags.has(t)) && (why === "private" || why === "dropped" || why === "undecided")) leave(r, why);
  }
  for (const r of open(ofType(corpus, "arc/block"))) {
    const b = bodyOf(r);
    if (!r.tags.some((t) => cityTags.has(t)) || (b.kind !== "link" && b.kind !== "text")) continue;
    // Hidden stays out, as V0.2 shows it (a page would show it again): V0.2's own verdict when it was exported;
    // otherwise the author's latest hide or open (V0.2 always counts the author's), and undecided when anyone
    // else marked it (V0.2 counted that only from people in office then).
    const verdict = ctx.items?.get(r.id);
    const about = marks.get(r.id) ?? [];
    if (verdict) {
      if (verdict.state === "hide") {
        leave(r, "hidden");
        continue;
      }
    } else if (about.some((m) => m.author !== r.author)) {
      leave(r, "undecided");
      continue;
    } else if (bodyOf(latest(about) ?? r).to === "hide") {
      leave(r, "hidden");
      continue;
    }
    const f: Record<string, unknown> = { title: b.title, body: b.body, url: b.url };
    for (const ed of (itemEdits.get(r.id) ?? []).filter((x) => x.author === r.author)) {
      const eb = bodyOf(ed);
      for (const k of ["title", "body", "url"] as const) if (typeof eb[k] === "string") f[k] = eb[k];
    }
    const cut = new Set<string>();
    let body: ValueMap;
    if (b.kind === "link") {
      const url = typeof f.url === "string" ? f.url.trim() : "";
      if (!/^https?:\/\//i.test(url) || url.length > 2000) continue;
      body = { kind: "link", title: text(f.title, 120, "title", cut) || text(url, 120, "title", cut), url };
    } else {
      const note = text(f.body, 20_000, "body", cut);
      const title = text(f.title, 120, "title", cut) || text(note.split("\n")[0], 120, "title", cut);
      if (title === "" || note === "") continue;
      body = { kind: "note", title, text: note };
    }
    body.v02 = provenance(r, cut);
    items.set(r.id, r);
    add(r, r.author as string, "arc/item", keyOf(r.id), body);
  }
  for (const r of open(ofType(corpus, "arc/comment"))) {
    const item = items.get(linkOf(r, 0) ?? "");
    const cut = new Set<string>();
    const said = text(bodyOf(r).text, 2000, "text", cut);
    if (!item || said === "") continue;
    const did = ctx.successor(item.author as string);
    if (!did) wait(r.author as string, "arc/comment", [r.id], [item.author as string]);
    else add(r, r.author as string, "arc/comment", keyOf(r.id), { item: v3ref(did, keyOf(item.id)), text: said, v02: provenance(r, cut) });
  }

  // ---------------------------------------------------------------- cards
  const profiles = groups(open(ofType(corpus, "id/profile")), (r) => r.author ?? undefined);
  const cards = groups(open(ofType(corpus, "site/card")), (r) => r.author ?? undefined);
  for (const [author, list] of profiles) {
    if (ctx.members && !ctx.members.has(author)) continue;
    const profile = list.at(-1) as Kept;
    const card = cards.get(author)?.at(-1);
    const cut = new Set<string>();
    const name = text(bodyOf(profile).name, 40, "name", cut);
    if (name === "") continue;
    const links: ValueMap[] = [];
    const cb = card ? bodyOf(card) : {};
    for (const block of Array.isArray(cb.blocks) ? cb.blocks : []) {
      const bl = (block ?? {}) as Record<string, unknown>;
      if (bl.type !== "links") {
        cut.add("blocks");
        continue;
      }
      for (const l of Array.isArray(bl.links) ? bl.links : []) {
        const x = (l ?? {}) as Record<string, unknown>;
        const url = typeof x.url === "string" ? x.url.trim() : "";
        const label = text(x.title, 40, "links", cut);
        if (!/^https:\/\//.test(url) || label === "") continue;
        if (links.length === 8) cut.add("links");
        else links.push({ label, url });
      }
    }
    if (cb.avatar !== undefined) cut.add("avatar");
    const from = card ? [profile.id, card.id] : [profile.id];
    add(
      profile,
      author,
      "site/card",
      "card",
      { name, bio: text(bodyOf(profile).bio, 400, "bio", cut), links, v02: provenance(profile, cut) },
      from,
    );
  }

  const order = (a: { author: string; type: string; from: readonly string[] }, b: typeof a): number =>
    a.author.localeCompare(b.author) || a.type.localeCompare(b.type) || (a.from[0] ?? "").localeCompare(b.from[0] ?? "");
  return { done: done.sort(order), waiting: waiting.sort(order), left: left.sort(order) };
}

/** The V0.2 identities of a corpus that wrote anything public. */
export function authors(corpus: Corpus, withheld: ReadonlyMap<string, Withheld>): string[] {
  const out = new Set<string>();
  for (const r of corpus.records.values()) if (r.author !== null && isId(r.author) && !withheld.has(r.id)) out.add(r.author);
  return [...out].sort();
}
