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
import { carryMore, MORE_CONVERTED } from "./convert-more.ts";
import { avatarOf, cardBlocksOf, carrySites, SITE_CONVERTED } from "./convert-site.ts";
import { convertSola, SOLA_CONVERTED } from "./convert-sola.ts";
import { carryTapesAndFiles, TAPE_TYPES, type TapeFile } from "./convert-tape.ts";
import { bodyOf, byTime, type Corpus, type Kept, linkOf, ofType, type Withheld } from "./corpus.ts";
import type { Prepared } from "./prepared.ts";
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
  /**
   * The city's events V0.2 had deleted (the roster's `trashed`, V0.2's own
   * verdict): never converted, as V0.2 showed them nowhere. Without it, an
   * event whose latest polis/trash says on is left out whoever signed it
   * (V0.2 counted one only from someone who could review then).
   */
  readonly trashed?: ReadonlySet<string>;
  /** The city's Social Layer records V0.2 counted (the roster's `sola`): convert-sola.ts. */
  readonly sola?: ReadonlySet<string>;
  /** The city's reading of its archive (v02-<class>/<kind>): settings, which count only from a person in office, are left out. */
  readonly reading?: boolean;
  /** The size of a file V0.2 kept (KEEP/files/<sha-256>), by its hash; without it no file is known to be kept. */
  readonly kept?: (hash: string) => number | undefined;
  /** The roster's coordinators: V0.2 showed the transcripts they filled in of a take (lib/tape.js mayFill). */
  readonly coordinators?: ReadonlySet<string>;
  /**
   * The gardens V0.2's operator prepared that V0.2 showed, by owner (prepared.ts `shownPrepared`): each is its person's
   * garden in place of their own root plot. "unknown" when the host could not be asked: no root plot is carried then.
   * None: there were none.
   */
  readonly prepared?: ReadonlyMap<string, Prepared> | "unknown";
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
  /** Files the record names that come with it (a take's transcript and translations): the city's host keeps them. */
  readonly files?: readonly TapeFile[];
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
  "ev/hosts",
  "ev/ok",
  "polis/review",
  "polis/places",
  "arc/block",
  "arc/edit",
  "arc/mark",
  "arc/comment",
  "id/profile",
  "site/card",
  ...SITE_CONVERTED,
  ...SOLA_CONVERTED,
  ...TAPE_TYPES,
  ...MORE_CONVERTED,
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

const HEX = /^[0-9a-f]{64}$/;
/** V0.2's poster colours and patterns (src/lib/ev.js TINTS, MOTIFS), its keepsake frames and picture. */
const TINTS = ["wine", "brick", "amber", "olive", "pine", "teal", "ocean", "plum"];
const MOTIFS = ["rings", "stripes", "dots", "grid", "waves", "colonnade"];
const FRAMES = ["stamp", "badge"];
const MEDAL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const USES = ["ask", "say", "poll", "group"];
/** A field of a V0.2 event that needs V0.2's offices at the time to mean anything (an event recorded for a resident); V0.3 has no place for it. */
const OFFICE_FIELDS = ["host"];
/** V0.2's ids on another platform (src/lib/ev.js SRC_ID), and its addresses there (https). */
const SRC_ID = /^[\w.:-]{1,80}$/;
const HTTPS = /^https:\/\/[^\s]{1,500}$/;
const https = (v: unknown): string => (typeof v === "string" && HTTPS.test(v) ? v : "");
const cut120 = (v: unknown): string => (typeof v === "string" ? v.slice(0, 120) : "");

/** Where an event taken in from another platform came from, as V0.2's ev.js cleanSrc reads it; undefined when it does not read. */
function cleanSrc(v: unknown): ValueMap | undefined {
  const x = v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  if (!x || typeof x.from !== "string" || typeof x.id !== "string" || !SRC_ID.test(x.id)) return undefined;
  const out: ValueMap = { from: x.from.slice(0, 40), id: x.id };
  const sid = (y: unknown): string => (typeof y === "string" && SRC_ID.test(y) ? y : "");
  const fields: [string, string][] = [
    ["url", https(x.url)],
    ["group", cut120(x.group)],
    ["host", cut120(x.host)],
    ["gid", sid(x.gid)],
    ["series", sid(x.series)],
  ];
  for (const [k, value] of fields) if (value !== "") out[k] = value;
  const seen = whole(x.seen);
  if (seen !== undefined && seen !== 0) out.seen = seen;
  return out;
}

/** The hosts on that platform (V0.2's ev.js cleanSrcHosts): at most 8, each with a name, an account once. */
function cleanSrcHosts(list: unknown[]): ValueMap[] {
  const out: ValueMap[] = [];
  const seen = new Set<string>();
  for (const v of list) {
    if (v === null || typeof v !== "object" || Array.isArray(v)) continue;
    const x = v as Record<string, unknown>;
    const name = cut120(x.name).trim();
    const id = typeof x.id === "string" && SRC_ID.test(x.id) ? x.id : "";
    const k = id ? `i:${id}` : `n:${name}`;
    if (!name || seen.has(k)) continue;
    seen.add(k);
    out.push({ id, name, image: https(x.image), url: https(x.url), ...(x.own === true && id ? { own: true } : {}) });
    if (out.length === 8) break;
  }
  return out;
}

const validTz = (tz: unknown): tz is string => {
  if (typeof tz !== "string" || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
const people = (list: unknown, max: number): string[] =>
  [...new Set((Array.isArray(list) ? list : []).filter((x): x is string => typeof x === "string" && HEX.test(x)))].slice(0, max);

/** V0.2's tags (src/lib/ev.js cleanTags): trimmed, at most 20 characters, no case-insensitive repeats, at most 3. */
function cleanTags(list: unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    let t = typeof x === "string" ? [...x.trim()].slice(0, 20).join("").trim() : "";
    // V0.3 counts UTF-16 units: a tag of 20 characters outside the BMP is cut further.
    while (t.length > 20) t = [...t].slice(0, -1).join("");
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length === 3) break;
  }
  return out;
}

interface AgendaPart {
  readonly at: number;
  readonly title: string;
  readonly who: string;
  readonly by?: string;
  readonly use?: string;
}

/** V0.2's agenda (src/lib/ev.js cleanAgenda): parts with a time, at most 50, in time order. */
function cleanAgenda(list: unknown[]): AgendaPart[] {
  return list
    .filter(
      (x): x is Record<string, unknown> => x !== null && typeof x === "object" && whole((x as Record<string, unknown>).at) !== undefined,
    )
    .slice(0, 50)
    .map((x) => ({
      at: whole(x.at) as number,
      title: typeof x.title === "string" ? x.title.slice(0, 120) : "",
      who: typeof x.who === "string" ? x.who.slice(0, 80) : "",
      ...(typeof x.by === "string" && HEX.test(x.by) ? { by: x.by } : {}),
      ...(typeof x.use === "string" && USES.includes(x.use) ? { use: x.use } : {}),
    }))
    .sort((a, b) => a.at - b.at);
}

/** An event as its author last left it, field by field as V0.2's ev.js `apply` reads its record and the author's edits. */
function eventState(r: Kept, edits: readonly Kept[]) {
  const e = {
    title: "",
    about: "",
    place: "",
    start: Math.round(r.rec.e.at),
    end: undefined as number | undefined,
    tz: "UTC",
    agenda: [] as AgendaPart[],
    cover: "",
    tint: "",
    motif: "",
    crew: [] as string[],
    mods: [] as string[],
    guests: [] as { who: string; at: number }[],
    plan: null as number | null,
    approve: false,
    approveSince: 0,
    tags: [] as string[],
    medal: "",
    frame: "stamp",
    // Where it was taken in from: only the event's own record says (V0.2 reads src there alone); its cover there
    // and its hosts there follow the edits.
    src: cleanSrc(bodyOf(r).src),
    image: "",
    srcHosts: [] as ValueMap[],
    cut: new Set<string>(),
  };
  if (bodyOf(r).src !== undefined && e.src === undefined) e.cut.add("src");
  for (const x of [r, ...edits]) {
    const b = bodyOf(x);
    const at = Math.round(x.rec.e.at);
    for (const k of ["title", "about", "place"] as const) if (typeof b[k] === "string") e[k] = b[k] as string;
    if (whole(b.start) !== undefined) e.start = whole(b.start) as number;
    if (b.end === null) e.end = undefined;
    else if (whole(b.end) !== undefined) e.end = whole(b.end);
    if (validTz(b.tz)) e.tz = b.tz;
    if (e.end !== undefined && !(e.end > e.start)) e.end = undefined;
    if (Array.isArray(b.agenda)) e.agenda = cleanAgenda(b.agenda);
    if (b.cover === "" || b.cover === null) e.cover = "";
    else if (typeof b.cover === "string" && HEX.test(b.cover)) e.cover = b.cover;
    if (typeof b.tint === "string" && TINTS.includes(b.tint)) e.tint = b.tint;
    if (typeof b.motif === "string" && MOTIFS.includes(b.motif)) e.motif = b.motif;
    if (Array.isArray(b.crew)) e.crew = people(b.crew, 8);
    if (Array.isArray(b.mods)) e.mods = people(b.mods, 8);
    if (Array.isArray(b.guests)) {
      // Each guest since the record that put them on the list.
      const was = new Map(e.guests.map((g) => [g.who, g.at]));
      e.guests = people(b.guests, 200).map((who) => ({ who, at: was.get(who) ?? at }));
    }
    if (b.plan === null || (Number.isSafeInteger(b.plan) && (b.plan as number) >= 1)) e.plan = b.plan as number | null;
    if (typeof b.approve === "boolean") {
      if (b.approve && !e.approve) e.approveSince = at;
      e.approve = b.approve;
    }
    if (Array.isArray(b.tags)) e.tags = cleanTags(b.tags);
    if (b.image === "" || b.image === null) e.image = "";
    else if (https(b.image) !== "") e.image = b.image as string;
    if (Array.isArray(b.srcHosts)) e.srcHosts = cleanSrcHosts(b.srcHosts);
    if (b.medal === "" || b.medal === null) {
      e.medal = "";
      e.frame = "stamp";
    } else if (typeof b.medal === "string" && b.medal.length <= 120_000 && MEDAL.test(b.medal)) {
      e.medal = b.medal;
      e.frame = typeof b.frame === "string" && FRAMES.includes(b.frame) ? b.frame : "stamp";
    }
    for (const k of OFFICE_FIELDS) if (b[k] !== undefined && b[k] !== null && b[k] !== "") e.cut.add(k);
  }
  // V0.2 keeps a cover address and hosts there only on an event taken in from elsewhere (ev.js `events`).
  if (e.src === undefined) {
    if (e.image !== "") e.cut.add("image");
    if (e.srcHosts.length > 0) e.cut.add("srcHosts");
    e.image = "";
    e.srcHosts = [];
  }
  return e;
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
  const add = (
    r: Kept,
    author: string,
    type: string,
    key: string,
    body: ValueMap,
    from: readonly string[] = [r.id],
    files?: readonly TapeFile[],
  ): void => {
    if (mine(author)) done.push({ author, type, key, to: ctx.cityDid, body, from, ...(files && files.length > 0 ? { files } : {}) });
  };
  const put = (author: string, type: string, key: string, body: ValueMap, from: readonly string[]): void => {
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
  // V0.2's polis/trash: links [city, event], body { on }; the latest about an event decides (src/lib/ev.js `events`).
  const trash = groups(
    open(ofType(corpus, "polis/trash")).filter((r) => linkOf(r, 0) === ctx.city),
    (r) => linkOf(r, 1),
  );
  const trashed = (id: string): boolean => {
    if (ctx.trashed) return ctx.trashed.has(id);
    const last = trash.get(id)?.at(-1);
    return last !== undefined && bodyOf(last).on === true;
  };
  for (const r of open(ofType(corpus, "ev/event"))) {
    const b = bodyOf(r);
    const scope = typeof b.scope === "string" && ["public", "polis", "link"].includes(b.scope) ? b.scope : "public";
    if (b.polis !== ctx.city) continue;
    // Deleted by the city's reviewers: V0.2 showed it nowhere, and neither does V0.3 (it stays in the archive).
    if (trashed(r.id)) continue;
    // Only the author signs again, so only the author's own edits and states count (V0.2's ev.js `apply`, field by field).
    const own = (list: Kept[] | undefined): Kept[] => (list ?? []).filter((x) => x.author === r.author);
    const e = eventState(r, own(edits.get(r.id)));
    let state = "";
    let stateFrom = "";
    for (const st of own(states.get(r.id))) {
      const to = bodyOf(st).to;
      if (to === "removed") state = "removed";
      if (state !== "removed" && typeof to === "string" && ["live", "ended", "cancelled", "upcoming"].includes(to)) {
        state = to;
        // Who the state followed: the platform it came from, when it followed one (V0.2's ev/state `from`).
        stateFrom = typeof bodyOf(st).from === "string" ? (bodyOf(st).from as string).slice(0, 40) : "";
      }
    }
    if (state === "removed") continue;
    const cut = new Set<string>(e.cut);
    const title = text(e.title, 80, "title", cut);
    if (title === "") continue;
    const start = e.start;
    let end = e.end;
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
      // V0.2 shows an event's times in its zone, UTC when it named none; V0.3 reads them the same way.
      tz: e.tz,
    };
    if (state === "cancelled") body.cancelled = true;
    if (state === "live" || state === "ended" || state === "cancelled") body.state = state;
    const people = (list: readonly string[], field: string): string[] => {
      const dids = list.map((id) => ctx.successor(id));
      if (dids.some((d) => d === undefined)) cut.add(field);
      return dids.filter((d): d is string => d !== undefined);
    };
    if (e.agenda.length > 0) {
      body.agenda = e.agenda.map((part) => {
        const out: ValueMap = { at: part.at, title: part.title, who: part.who };
        const did = part.by === undefined ? undefined : ctx.successor(part.by);
        if (did !== undefined) out.by = did;
        else if (part.by !== undefined) cut.add("agenda");
        if (part.use !== undefined) out.use = part.use;
        return out;
      });
    }
    if (e.cover !== "") body.cover = e.cover;
    if (e.tint !== "") body.tint = e.tint;
    if (e.motif !== "") body.motif = e.motif;
    const crew = people(e.crew, "crew");
    if (crew.length > 0) body.crew = crew;
    const mods = people(e.mods, "mods");
    if (mods.length > 0) body.mods = mods;
    const guests = e.guests.flatMap((g) => {
      const did = ctx.successor(g.who);
      if (did === undefined) cut.add("guests");
      return did === undefined ? [] : [{ who: did, at: g.at }];
    });
    if (guests.length > 0) body.guests = guests;
    if (e.plan !== null) body.plan = e.plan;
    if (e.approve) {
      body.approve = true;
      body.approveSince = e.approveSince;
    }
    if (e.tags.length > 0) body.tags = e.tags;
    if (e.medal !== "") {
      body.medal = e.medal;
      body.frame = e.frame;
    }
    if (e.src !== undefined) {
      body.src = e.src;
      if (e.srcHosts.length > 0) body.srcHosts = e.srcHosts;
      if (e.image !== "") body.image = e.image;
    }
    if (body.state !== undefined && stateFrom !== "") body.stateFrom = stateFrom;
    // Who V0.2 showed it to: residents only (polis) or those with its link; V0.3's events say it the same way.
    if (scope !== "public") body.scope = scope;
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

  convertSola(corpus, ctx, { open, add, wait, eventRef, provenance });
  carryMore({ corpus, ctx, open, add, wait, eventRef, provenance });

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
    const seen: ValueMap = { who: whoDid, how: bodyOf(last).ticket !== undefined ? "scan" : "manual" };
    const ev = eventRef(event.id);
    if (ev && "ref" in ev) seen.event = ev.ref;
    seen.v02 = provenance(last, new Set());
    add(last, event.author as string, "ev/seen", `${keyOf(event.id)}~${whoDid}`, seen);
  }

  // Host lists: each signer's latest list for each event (V0.2's ev/hosts: links [event], body { hosts }). Whether it
  // counts (the first host while on the list, or someone who may review then) is judged where V0.3 reads it.
  const lists = groups(open(ofType(corpus, "ev/hosts")), (r) => (linkOf(r, 0) ? `${r.author} ${linkOf(r, 0)}` : undefined));
  for (const list of lists.values()) {
    const last = list.at(-1) as Kept;
    const raw = bodyOf(last).hosts;
    const ev = eventRef(linkOf(last, 0));
    if (!ev || !Array.isArray(raw)) continue;
    if ("needs" in ev) {
      wait(last.author as string, "ev/hosts", [last.id], [ev.needs]);
      continue;
    }
    const cut = new Set<string>();
    const named = people(raw, 100);
    if (people(raw, Number.POSITIVE_INFINITY).length > 100) cut.add("hosts");
    const hosts = named.flatMap((id) => {
      const did = ctx.successor(id);
      if (did === undefined) cut.add("hosts");
      return did === undefined ? [] : [did];
    });
    add(last, last.author as string, "ev/hosts", ev.ref, { hosts, v02: provenance(last, cut) });
  }

  // Sign-ups let in or not: each signer's latest about each person at each event (V0.2's ev/ok: links [event, who],
  // body { ok, why }). Only a host's counts; that is judged where V0.3 reads it.
  const decisions = groups(open(ofType(corpus, "ev/ok")), (r) =>
    linkOf(r, 0) && linkOf(r, 1) ? `${r.author} ${linkOf(r, 0)} ${linkOf(r, 1)}` : undefined,
  );
  for (const list of decisions.values()) {
    const last = list.at(-1) as Kept;
    const b = bodyOf(last);
    const ev = eventRef(linkOf(last, 0));
    const who = linkOf(last, 1) as string;
    if (!ev || typeof b.ok !== "boolean") continue;
    const whoDid = ctx.successor(who);
    if ("needs" in ev || whoDid === undefined) {
      wait(last.author as string, "ev/ok", [last.id], [...("needs" in ev ? [ev.needs] : []), ...(whoDid === undefined ? [who] : [])]);
      continue;
    }
    const body: ValueMap = { event: ev.ref, who: whoDid, ok: b.ok };
    // V0.2's whyOf: trimmed, at most 200 characters, else as if none was given; only a refusal carries one.
    const why = typeof b.why === "string" ? b.why.trim() : "";
    if (!b.ok && why !== "" && [...why].length <= 200) body.why = why;
    body.v02 = provenance(last, new Set());
    add(last, last.author as string, "ev/ok", `${ev.ref}~${whoDid}`, body);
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
  // Into which channels each item's author put it (V0.2's arc/connect: [channel, item]; off takes it out).
  const connects = new Map<string, string[]>();
  for (const c of open(ofType(corpus, "arc/connect"))) {
    const [chan, item] = [linkOf(c, 0), linkOf(c, 1)];
    if (!chan || !item || corpus.records.get(item)?.author !== c.author) continue;
    const list = (connects.get(item) ?? []).filter((x) => x !== chan);
    connects.set(item, bodyOf(c).off === true ? list : [...list, chan]);
  }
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
    const f: Record<string, unknown> = { title: b.title, body: b.body, url: b.url, desc: b.desc, site: b.site, sharer: b.sharer };
    for (const ed of (itemEdits.get(r.id) ?? []).filter((x) => x.author === r.author)) {
      const eb = bodyOf(ed);
      for (const k of ["title", "body", "url", "desc", "site"] as const) if (typeof eb[k] === "string") f[k] = eb[k];
      if ("sharer" in eb) f.sharer = eb.sharer;
    }
    const cut = new Set<string>();
    let body: ValueMap;
    if (b.kind === "link") {
      const url = typeof f.url === "string" ? f.url.trim() : "";
      if (!/^https?:\/\//i.test(url) || url.length > 2000) continue;
      body = { kind: "link", title: text(f.title, 120, "title", cut) || text(url, 120, "title", cut), url };
      // A link's caption (V0.2's body of a link) and the card its page gave: V0.3 has them as about, desc and site.
      const about = text(f.body, 1000, "about", cut);
      if (about !== "") body.about = about;
      const desc = text(f.desc, 400, "desc", cut);
      if (desc !== "") body.desc = desc;
      const site = text(f.site, 80, "site", cut);
      if (site !== "") body.site = site;
    } else {
      const raw = typeof f.body === "string" ? f.body.trim() : "";
      const given = text(f.title, 120, "title", cut);
      const [first = "", ...rest] = raw.split("\n");
      // V0.2's 档案馆 takes a note's title from its first line and keeps the whole text in the body; the title is
      // not said twice here.
      const title = given || text(first, 120, "title", cut);
      const note = text(first.trim() === title ? rest.join("\n").trim() : raw, 20_000, "body", cut);
      if (title === "" || (note === "" && raw === "")) continue;
      body = { kind: "note", title };
      if (note !== "") body.text = note;
    }
    // Who shared it: a person of the city by their new DID, or a name (V0.2's arc.js cleanSharer); only the author's word counts here.
    const sharer = f.sharer !== null && typeof f.sharer === "object" ? (f.sharer as Record<string, unknown>) : undefined;
    if (sharer && typeof sharer.by === "string" && HEX.test(sharer.by)) {
      if (sharer.by !== r.author) {
        const did = ctx.successor(sharer.by);
        if (did) body.sharer = { by: did };
        else cut.add("sharer");
      }
    } else if (sharer && typeof sharer.who === "string" && sharer.who.trim() !== "") {
      const url = typeof sharer.url === "string" ? sharer.url.trim() : "";
      body.sharer = {
        who: sharer.who.trim().slice(0, 40),
        ...(url.length <= 500 && !/\s/.test(url) && /^https?:\/\//i.test(url) ? { url } : {}),
      };
    }
    // The event it was put into by its author (arc/connect into the event's own channel), when that event came over.
    const into = [...(connects.get(r.id) ?? [])].reverse().find((c) => events.has(c));
    if (into !== undefined) {
      const ev = eventRef(into);
      if (ev && "ref" in ev) body.event = ev.ref;
      else cut.add("event");
    }
    // The items it was made from (V0.2's links of a link or a note), by their new refs once their authors came over.
    const made = r.rec.e.links.filter((x) => corpus.records.get(x)?.rec.e.type === "arc/block");
    const from = made.flatMap((x) => {
      const src = corpus.records.get(x) as Kept;
      const did = src.author === null ? undefined : ctx.successor(src.author);
      return did ? [v3ref(did, keyOf(x))] : [];
    });
    if (from.length < made.length) cut.add("from");
    if (from.length > 0) body.from = from.slice(0, 60);
    if (b.pic !== undefined || b.src !== undefined) cut.add("pic");
    body.v02 = provenance(r, cut);
    items.set(r.id, r);
    add(r, r.author as string, "arc/item", keyOf(r.id), body);
  }
  carryTapesAndFiles({ corpus, ctx, open, add, leave, events, eventRef, cityTags, connects, marks, itemEdits });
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
      if (bl.type !== "links") continue;
      for (const l of Array.isArray(bl.links) ? bl.links : []) {
        const x = (l ?? {}) as Record<string, unknown>;
        const url = typeof x.url === "string" ? x.url.trim() : "";
        const label = text(x.title, 40, "links", cut);
        if (!/^https:\/\//.test(url) || label === "") continue;
        if (links.length === 8) cut.add("links");
        else links.push({ label, url });
      }
    }
    // The rest of V0.2's card rides in fields of its own: the avatar, the direction, its blocks as they were.
    const avatar = avatarOf(cb.avatar);
    if (cb.avatar !== undefined && avatar === undefined) cut.add("avatar");
    const blocks = cardBlocksOf(cb.blocks, cut);
    const direction = typeof cb.direction === "string" ? cb.direction.trim().slice(0, 200) : "";
    const from = card ? [profile.id, card.id] : [profile.id];
    add(
      profile,
      author,
      "site/card",
      "card",
      {
        name,
        bio: text(bodyOf(profile).bio, 400, "bio", cut),
        links,
        ...(avatar ? { avatar } : {}),
        ...(direction !== "" ? { direction } : {}),
        ...(blocks.length > 0 ? { blocks } : {}),
        v02: provenance(profile, cut),
      },
      from,
    );
  }

  // ---------------------------------------------------------------- sites and names (convert-site.ts)
  carrySites({
    corpus,
    ctx,
    open,
    add,
    put,
    provenance,
    nameOf: (author) => {
      const p = profiles.get(author)?.at(-1);
      const n = p ? bodyOf(p).name : undefined;
      return typeof n === "string" ? n.trim().slice(0, 40) : "";
    },
  });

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
