// The events method: the facts of a city's events (kinds/events.ts) from its
// public log, folded in the city's order. Per event ref it keeps the content
// as the hosts left it, the host list over time, where the event stands, the
// taking-off flag, sign-ups, the hosts' decisions on them, and check-ins.
//
// The rules (zumind 0149, 整理/2026-11-19-公共数据怎么算.md):
// - Offices are judged at each record's place in the city's order: by the
//   governance records before it (CityAt) and by the host list the records
//   before it produced, never by who holds what now. A review counts when its
//   reviewer held the office when it came; a later dismissal does not undo it.
// - Facts are not erased by later display decisions: an event taken off
//   (ev/trash) keeps its sign-ups and check-ins, and `binned` is a flag.
// - A check-in by someone on the host list at its place means the person
//   came, signed up or not. The first check-in is kept; removing it, or a
//   legacy `undo`, takes it back.
// - Ties are broken by time, then CID; the time is the effective one
//   (method.ts effectiveAt).
// - Where the shared functions of kinds/events.ts and the events app's fold
//   (market/events) differed otherwise, this follows the app's fold: an event
//   only for those with the link needs no review; signing up closes when the
//   event begins; who is going follows the cap, approval, the hosts' decisions
//   and their guests; a decline's reason is kept only for a decline.
//
// What the city keeps from V0.2 (kinds/v02.ts: its readings of ev/ records,
// which are ev/ records of the city's whose v02 names an author, and
// v02/link) is read as readV02 reads it, through the same pure reading
// (v02ArchiveOf):
// - An entry counts only when the city signed it to itself. An archived event
//   stands as V0.2 left it: on the calendar when V0.2 listed it, nobody's to
//   edit, review or take off, its host list the archive's own. It gives way
//   once its author signs it again, or the city takes the same event in from
//   where it came (then the author's own copy gives way too): `here` leads its
//   ref to that record, and `was` leads back.
// - A stand-in counts as the DID the city's newest v02/link names for it
//   where it signs up, decides or checks in, and where a sign-up, a decision,
//   a check-in or a guest names it; who continues whom is read from the links
//   in the log so far, not at a place: it is no office. A host list shows its
//   stand-ins as the city kept them, as calendar() does.
// - The entries came all at once, in the order the upgrade wrote them, so
//   their place in the city's order says nothing about V0.2. A decision or a
//   check-in of the archive is judged within the archive instead, as V0.2's
//   host list (the archive's ev/hosts) stood at its V0.2 time, and keeps that
//   judgment wherever its event is now. An entry's time is V0.2's, as the city
//   kept it; a record its author signed again in an entry's place keeps that
//   time too, so a sign-up signed again is not late for an event that is over.
// - An archived review decides nothing: a stand-in holds no office in the
//   city, and V0.2's verdict is what the city wrote as `listed`. A real event
//   that took the place of one V0.2 listed is on without a review (listedBefore).
// - Sign-ups, decisions, check-ins and reviews keyed by a ref that now leads
//   elsewhere (an archived event's ref, a copy that gave way) count for the
//   event it leads to, judged as they were where they came. Host lists, edits
//   and takings-off stay with the record they were about.
// - The archive's check-ins count as any check-in does (the person came);
//   kinds/events.ts calendar() does not read them.
//
// The state keeps, per path, the records that may be current there and what
// was judged of each when it came; the facts are read from what each path
// refers to now. Each record touches the one event it is about; a record that
// can change what the archive says (a reading or a v02/link, a record carrying
// a V0.2 id, the city's own event from elsewhere) touches them all.

import {
  type Binned,
  Decisions,
  Edits,
  type EventBody,
  type EventSource,
  Events,
  type Happening,
  HostLists,
  type HostTurn,
  hostAt,
  IntakeGrants,
  Joins,
  parseRef,
  Reviews,
  ref,
  Seen,
  type Standing,
  Trash,
} from "../kinds/events.ts";
import {
  isReadingBody,
  LINK_TYPE,
  type RealRecord,
  readEntry,
  standIn,
  type V02Archive,
  type V02Entry,
  type V02Held,
  type V02Links,
  v02ArchiveOf,
  v02IdOf,
} from "../kinds/v02.ts";
import { byTime, type CityAt, compareCid, effectiveAt, type LogRecord, type Method } from "./method.ts";
import { addAt, clonePath, newPath, type Path, pathOf, refersTo } from "./paths.ts";

/** What the method noted of a record when it came. */
interface Noted {
  /** Its place in the fold: the how-manyth record the method stepped (-1 for an archive entry). */
  readonly n: number;
  readonly type: string;
  readonly seq: number | undefined;
  readonly cid: string;
  readonly by: string;
  readonly key: string;
  /** Effective time. */
  readonly at: number;
  /** The `at` its signer wrote. */
  readonly signed: number;
  /** The body when it has its type's shape; undefined for a removal, a body not held, or one that does not fit. */
  readonly body: Readonly<Record<string, unknown>> | undefined;
  /** Whether its signer's standing at its place lets it count (a host for edits, check-ins and decisions; a reviewer for reviews, takings-off and grants). */
  readonly ok: boolean;
  /** For ev/hosts that counts: the list it sets. */
  readonly hosts?: readonly string[];
  /** The V0.2 record its body says it carries (v02.id), read from the body as signed, fitting or not. */
  readonly v02?: string;
  /** For the city's own ev/event: where its body says it was taken in from (src), as signed. */
  readonly src?: Readonly<Record<string, unknown>>;
  /** An entry of what the city keeps from V0.2: `by` is its author's stand-in. */
  readonly archived?: true;
}

/** One change to an event's host list, at its place in the city's order. */
export interface HostChange extends HostTurn {
  /** The city's number of the record that made it; absent for the first host alone, and for a pending record. */
  readonly seq?: number;
}

interface Bucket {
  readonly ref: string;
  /** The paths of the records about this event, by type. */
  readonly paths: Map<string, Set<string>>;
  /** Who hosts it at this point of the fold. */
  hosts: readonly string[];
  readonly turns: HostChange[];
  /** Some ev/event of its came while its host held a reviewer's office: on without a review. */
  byReviewer: boolean;
}

export interface EventsState {
  /** The city's DID, once a record has been stepped. */
  city: string;
  /** Records stepped so far. */
  n: number;
  readonly paths: Map<string, Path<Noted>>;
  /** Which event each path is about. */
  readonly routes: Map<string, string>;
  readonly events: Map<string, Bucket>;
  /** The paths of the intake grants (sola/auto). */
  readonly grants: Set<string>;
  /** Facts read since their event last changed. */
  readonly cache: Map<string, EventFacts>;
  /** The city's readings (of ev/ records) and v02/link records, by path: what it keeps from V0.2, and who continues whom. */
  readonly kept: Map<string, Path<Kept>>;
  /** The paths of records whose body says which V0.2 record they carry, by its id (v02.id). */
  readonly carried: Map<string, Set<string>>;
  /** The paths of the city's own ev/event records that say where they were taken in from. */
  readonly own: Set<string>;
  /** Paths a record carrying a V0.2 id, or the city's own event from elsewhere, was ever at. */
  readonly marked: Set<string>;
  /** What the archive says now; worked out again when first read after it may have changed. */
  view: View | undefined;
}

/** A reading or a v02/link record as the reading takes it, and the city's number of it. */
interface Kept {
  readonly held: V02Held;
  readonly seq: number | undefined;
}

/** What the archive says, worked out from the records so far. */
interface View {
  readonly v02: V02Archive;
  /** The archived events no record took the place of, by the ref the city kept them at. */
  readonly events: Map<string, { readonly entry: V02Entry; readonly seq: number | undefined }>;
  /** The archive's sign-ups, decisions and check-ins no record took the place of, by the event they lead to now. */
  readonly joins: Map<string, Noted[]>;
  readonly decisions: Map<string, Noted[]>;
  readonly seen: Map<string, Noted[]>;
  /** The archive's host list over time, by the ref the city kept its event at. */
  readonly turns: Map<string, HostChange[]>;
  /** Records signed again in an entry's place, by CID: the entry's time. */
  readonly retimed: Map<string, number>;
}

/** Someone on an event's list, and where they stand. */
export interface Signup {
  readonly who: string;
  /**
   * going; pending (waiting for a host); rejected (a host said no); late (signed
   * up once it had begun: not taken); full (no room when they signed up: not taken).
   */
  readonly status: "going" | "pending" | "rejected" | "late" | "full";
  /** When they signed up, or when a host put them on the list. */
  readonly at: number;
  /** Who signed what put them there: the person, or the host who listed them as a guest. */
  readonly by: string;
  readonly cid: string;
  /** A host put them on the list (body.guests) rather than they signing up. */
  readonly guest: boolean;
  /** From what the city keeps from V0.2. */
  readonly archived?: true;
}

/** A host's word on someone's sign-up (ev/ok). */
export interface SignupDecision {
  readonly who: string;
  readonly ok: boolean;
  /** The reason the person sees, for a no. */
  readonly why: string | undefined;
  readonly by: string;
  readonly at: number;
  readonly cid: string;
  /** From what the city keeps from V0.2. */
  readonly archived?: true;
}

/** Someone a host saw there (ev/seen). */
export interface CheckIn {
  readonly who: string;
  readonly at: number;
  /** The host who checked them in. */
  readonly by: string;
  readonly how: "scan" | "manual";
  readonly cid: string;
  /** From what the city keeps from V0.2. */
  readonly archived?: true;
}

/** The review that decides an event's standing. */
export interface ReviewFact {
  readonly ok: boolean;
  readonly why: string | undefined;
  readonly by: string;
  readonly at: number;
  readonly cid: string;
}

/** What the city's records say about one event; nothing in it depends on who reads it or when. */
export interface EventFacts {
  readonly ref: string;
  /** Its first host, who signed its ev/event. */
  readonly host: string;
  readonly key: string;
  /** Its ev/event record as its path refers to it now (`at` as signed); undefined when there is none (never came, or its host removed it). */
  readonly record: { readonly cid: string; readonly at: number; readonly seq: number | undefined } | undefined;
  /** The event as its hosts last left it; undefined without its record. */
  readonly content: EventBody | undefined;
  /** Who left it so, when, in which record. */
  readonly contentBy: string | undefined;
  readonly contentAt: number | undefined;
  readonly contentCid: string | undefined;
  /** Who hosts it now, the first host first when still on it. */
  readonly hosts: readonly string[];
  /** The host list over time, from the first host alone. */
  readonly turns: readonly HostChange[];
  readonly standing: Standing;
  readonly review: ReviewFact | undefined;
  /** Taken off every app: a flag for views, the facts stay. */
  readonly binned: Binned | undefined;
  readonly signups: readonly Signup[];
  readonly decisions: readonly SignupDecision[];
  readonly checkins: readonly CheckIn[];
  readonly scope: "public" | "polis" | "link";
  /** Where it was taken in from, for an event from another platform. */
  readonly source: EventSource | undefined;
  /** What the city keeps from V0.2 in its author's place (its reading of an ev/event), its author has not signed again. */
  readonly archived?: true;
  /** For an archived event: whether V0.2 listed it on the city's calendar (it is on the calendar only then). */
  readonly listed?: boolean;
  /** A real event that took the place of one V0.2 listed: on without a review. */
  readonly listedBefore?: true;
  /** What led to this event before it took their place (V02Archive.was): refs the city kept, V0.2 ids, refs of copies that gave way. */
  readonly was: readonly string[];
}

const SCHEMAS: Readonly<Record<string, { fits(body: unknown): boolean }>> = {
  "ev/event": Events,
  "ev/edit": Edits,
  "ev/hosts": HostLists,
  "ev/join": Joins,
  "ev/ok": Decisions,
  "ev/seen": Seen,
  "ev/review": Reviews,
  "ev/trash": Trash,
  "sola/auto": IntakeGrants,
};

const reviewer = (city: CityAt, did: string): boolean => city.holds(did, "curator") || city.holds(did, "coordinator");

/** The event a record is about, from the record itself; undefined for a removal or a body that does not say. */
function eventOf(rec: Pick<LogRecord, "type" | "by" | "key">, body: Readonly<Record<string, unknown>> | undefined): string | undefined {
  switch (rec.type) {
    case "ev/event":
      return ref(rec.by, rec.key);
    case "ev/edit":
    case "ev/hosts":
    case "ev/join":
    case "ev/review":
    case "ev/trash":
      return parseRef(rec.key) ? rec.key : undefined;
    case "ev/ok":
      return typeof body?.event === "string" ? body.event : undefined;
    case "ev/seen": {
      if (typeof body?.event === "string") return body.event;
      if (typeof body?.who !== "string") return undefined;
      // Written before co-hosts: the key is <event key>~<who>, and the first host signed it.
      const tail = `~${body.who}`;
      const key = rec.key.endsWith(tail) ? rec.key.slice(0, -tail.length) : rec.key.slice(0, Math.max(0, rec.key.indexOf("~")));
      return key === "" ? undefined : ref(rec.by, key);
    }
    default:
      return undefined;
  }
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

function currentAt(state: EventsState, keys: Iterable<string> | undefined): Noted[] {
  const out: Noted[] = [];
  for (const key of keys ?? []) {
    const held = refersTo(state.paths.get(key));
    if (held?.data.body !== undefined) out.push(held.data);
  }
  return out;
}

/** The host list now: the list set by the last (in the city's order) ev/hosts that counted and is current at its path; else the first host alone. */
function hostsNow(state: EventsState, bucket: Bucket): readonly string[] {
  let last: Noted | undefined;
  for (const x of currentAt(state, bucket.paths.get("ev/hosts"))) if (x.ok && x.hosts && (!last || x.n > last.n)) last = x;
  return last?.hosts ?? [parseRef(bucket.ref)?.by ?? ""];
}

const isMap = (x: unknown): x is Readonly<Record<string, unknown>> => x !== null && typeof x === "object" && !Array.isArray(x);

/** What the archive says may have changed: every event's facts are read again. */
function unsettle(state: EventsState): void {
  state.view = undefined;
  state.cache.clear();
}

/** One event changed: its facts, and those of the event its ref leads to now, are read again. */
function touch(state: EventsState, id: string): void {
  state.cache.delete(id);
  if (state.view) state.cache.delete(state.view.v02.here(id));
}

/** A reading or a v02/link record: only the city's own, to itself, is read (kinds/v02.ts). */
function keep(state: EventsState, rec: LogRecord, city: CityAt): void {
  if (rec.by !== city.did || rec.to !== city.did) return;
  const key = pathOf(rec);
  // A reading of a type that takes no part in an event's facts (ev/places) is left alone.
  if (rec.type !== LINK_TYPE && !Object.hasOwn(ARCHIVED, rec.type)) return;
  const held: V02Held = {
    cid: { toString: () => rec.cid },
    header: { type: rec.type, by: rec.by, to: rec.to, key: rec.key, at: rec.at },
    body: rec.body ?? undefined,
  };
  state.kept.set(key, addAt(state.kept.get(key) ?? newPath<Kept>(), rec, { held, seq: rec.seq }));
  unsettle(state);
}

function step(state: EventsState, rec: LogRecord, city: CityAt): void {
  state.city = city.did;
  if (rec.to !== undefined && rec.to !== city.did) return;
  // A reading is a record of the city's whose v02 names an author (kinds/v02.ts); a later record at its path, a
  // removal included, goes with it.
  if (rec.type === LINK_TYPE || (rec.by === city.did && (isReadingBody(rec.body) || state.kept.has(pathOf(rec))))) {
    keep(state, rec, city);
    return;
  }
  const schema = SCHEMAS[rec.type];
  if (!schema) return;
  const n = state.n++;
  const key = pathOf(rec);
  const body = rec.body !== null && rec.body !== undefined && schema.fits(rec.body) ? rec.body : undefined;
  const v02 = v02IdOf(rec.body);
  const src = rec.type === "ev/event" && rec.by === city.did && isMap(rec.body) && isMap(rec.body.src) ? rec.body.src : undefined;
  const base = {
    n,
    type: rec.type,
    seq: rec.seq,
    cid: rec.cid,
    by: rec.by,
    key: rec.key,
    at: effectiveAt(rec),
    signed: rec.at,
    body,
    ...(v02 === undefined ? {} : { v02 }),
    ...(src === undefined ? {} : { src }),
  };

  if (rec.type === "sola/auto") {
    state.grants.add(key);
    state.paths.set(key, addAt(state.paths.get(key) ?? newPath<Noted>(), rec, { ...base, ok: reviewer(city, rec.by) }));
    state.cache.clear();
    return;
  }

  const id = eventOf(rec, body) ?? state.routes.get(key);
  if (id === undefined || !parseRef(id)) return;
  state.routes.set(key, id);
  let bucket = state.events.get(id);
  if (!bucket) {
    const first = parseRef(id)?.by ?? "";
    bucket = {
      ref: id,
      paths: new Map(),
      hosts: [first],
      turns: [{ at: Number.NEGATIVE_INFINITY, by: first, hosts: [first] }],
      byReviewer: false,
    };
    state.events.set(id, bucket);
  }
  const paths = bucket.paths.get(rec.type) ?? new Set<string>();
  paths.add(key);
  bucket.paths.set(rec.type, paths);

  const first = parseRef(id)?.by ?? "";
  const onList = bucket.hosts.includes(rec.by);
  let noted: Noted;
  switch (rec.type) {
    case "ev/event":
      noted = { ...base, ok: true };
      if (body && reviewer(city, rec.by)) bucket.byReviewer = true;
      break;
    case "ev/edit":
      noted = { ...base, ok: rec.by !== first && onList };
      break;
    case "ev/hosts": {
      const named = body ? [...new Set((body.hosts as readonly string[]).filter((x) => x !== ""))] : [];
      if (body && rec.by === first && onList) noted = { ...base, ok: true, hosts: [...new Set([first, ...named])] };
      else if (body && reviewer(city, rec.by)) noted = { ...base, ok: true, hosts: named };
      else noted = { ...base, ok: false };
      break;
    }
    case "ev/ok":
    case "ev/seen":
      noted = { ...base, ok: onList };
      break;
    case "ev/review":
    case "ev/trash":
      noted = { ...base, ok: reviewer(city, rec.by) };
      break;
    default:
      noted = { ...base, ok: true };
  }
  const path = addAt(state.paths.get(key) ?? newPath<Noted>(), rec, noted);
  state.paths.set(key, path);

  if (rec.type === "ev/hosts") {
    const now = hostsNow(state, bucket);
    const became = refersTo(path)?.data.cid === rec.cid && noted.ok;
    if (became || !sameList(now, bucket.hosts)) {
      bucket.turns.push({ at: noted.at, by: rec.by, hosts: now, ...(rec.seq === undefined ? {} : { seq: rec.seq }) });
    }
    bucket.hosts = now;
  }

  // A record that carries a V0.2 id may take an entry's place, and the city's own event from elsewhere may take an
  // archived event's; so may whatever comes after either at its path. It matters only once the city keeps something.
  if (v02 !== undefined) state.carried.set(v02, (state.carried.get(v02) ?? new Set()).add(key));
  if (src !== undefined) state.own.add(key);
  if (v02 !== undefined || src !== undefined) state.marked.add(key);
  if (state.marked.has(key) && state.kept.size > 0) unsettle(state);
  else touch(state, id);
}

function clone(state: EventsState): EventsState {
  const paths = new Map<string, Path<Noted>>();
  for (const [key, path] of state.paths) paths.set(key, clonePath(path));
  const events = new Map<string, Bucket>();
  for (const [id, b] of state.events) {
    const byType = new Map<string, Set<string>>();
    for (const [type, keys] of b.paths) byType.set(type, new Set(keys));
    events.set(id, { ref: b.ref, paths: byType, hosts: b.hosts, turns: [...b.turns], byReviewer: b.byReviewer });
  }
  const kept = new Map<string, Path<Kept>>();
  for (const [key, path] of state.kept) kept.set(key, clonePath(path));
  const carried = new Map<string, Set<string>>();
  for (const [id, keys] of state.carried) carried.set(id, new Set(keys));
  return {
    city: state.city,
    n: state.n,
    paths,
    routes: new Map(state.routes),
    events,
    grants: new Set(state.grants),
    cache: new Map(state.cache),
    kept,
    carried,
    own: new Set(state.own),
    marked: new Set(state.marked),
    // A view is never changed once worked out; the copy works out its own once it changes.
    view: state.view,
  };
}

export const eventsMethod: Method<EventsState> = {
  name: "events",
  // 2: what the city keeps from V0.2 is read. 3: its readings are of the types v02-ev/* (zumind 0159), not v02/as.
  // 4: its readings are of their records' own types, ev/* (zumind 0165).
  version: 4,
  // v02 for v02/link; the readings of ev/ records come with ev. Those of other classes are never handed over.
  classes: ["ev", "sola", "v02"],
  init: () => ({
    city: "",
    n: 0,
    paths: new Map(),
    routes: new Map(),
    events: new Map(),
    grants: new Set(),
    cache: new Map(),
    kept: new Map(),
    carried: new Map(),
    own: new Set(),
    marked: new Set(),
    view: undefined,
  }),
  step,
  clone,
};

// ------------------------------------------------------------------ the archive

/** The archive's types whose entries take part in an event's facts, and their schemas. */
const ARCHIVED: Readonly<Record<string, { fits(body: unknown): boolean }>> = {
  "ev/event": Events,
  "ev/hosts": HostLists,
  "ev/join": Joins,
  "ev/ok": Decisions,
  "ev/seen": Seen,
  "ev/review": Reviews,
};

/** The current record at a path, when its body has its type's shape. */
const currentOf = (state: EventsState, key: string): Noted | undefined => {
  const held = refersTo(state.paths.get(key))?.data;
  return held?.body === undefined ? undefined : held;
};

/** The record the person who continues an entry's author signed in its place: of its type, saying its V0.2 id. */
function signedAgain(state: EventsState, links: V02Links, e: V02Entry): Noted | undefined {
  const by = links.did(standIn(e.author));
  for (const key of state.carried.get(e.id) ?? []) {
    const x = currentOf(state, key);
    if (x && x.type === e.type && x.by === by && x.v02 === e.id) return x;
  }
  return undefined;
}

function viewOf(state: EventsState): View {
  if (state.view) return state.view;
  const city = state.city;
  const held: V02Held[] = [];
  const seqOf = new Map<string, number | undefined>();
  for (const path of state.kept.values()) {
    const kept = refersTo(path)?.data;
    if (!kept) continue;
    held.push(kept.held);
    seqOf.set(kept.held.cid.toString(), kept.seq);
  }
  // The real events the archive is compared with: those that carry a V0.2 id, and the city's own from elsewhere.
  // The reading reads nothing else of them (kinds/v02.ts again), so their v02 and src are enough.
  const real: RealRecord[] = [];
  if (held.length > 0) {
    const keys = new Set(state.own);
    for (const set of state.carried.values()) for (const key of set) keys.add(key);
    for (const key of keys) {
      const x = refersTo(state.paths.get(key));
      if (x?.data.type !== "ev/event") continue;
      real.push({
        by: x.data.by,
        key: x.data.key,
        body: {
          ...(x.data.v02 === undefined ? {} : { v02: { id: x.data.v02 } }),
          ...(x.data.src === undefined ? {} : { src: x.data.src }),
        },
      });
    }
  }
  const v02 = v02ArchiveOf(held, new Map([["ev/event", real]]), city, ["ev/event"]);
  const links = v02.links;

  const entries: V02Entry[] = [];
  for (const h of held) {
    const e = readEntry(h, city);
    if (e && Object.hasOwn(ARCHIVED, e.type) && ARCHIVED[e.type]?.fits(e.body) === true) entries.push(e);
  }
  entries.sort(byTime);

  // The archived events still standing; and the archive's host lists, as V0.2's own: from the event's first host
  // while on the list, at V0.2's time (no stand-in holds a reviewer's office).
  const events = new Map<string, { entry: V02Entry; seq: number | undefined }>();
  const turns = new Map<string, HostChange[]>();
  for (const e of entries) {
    if (e.type === "ev/event") {
      const kept = ref(standIn(e.author), e.key);
      if (v02.here(kept) === kept) events.set(kept, { entry: e, seq: seqOf.get(e.cid) });
    } else if (e.type === "ev/hosts" && parseRef(e.key)) {
      const first = parseRef(e.key)?.by ?? "";
      const list = turns.get(e.key) ?? [{ at: Number.NEGATIVE_INFINITY, by: first, hosts: [first] }];
      const by = standIn(e.author);
      if (by === first && list.at(-1)?.hosts.includes(first)) {
        const named = (e.body.hosts as readonly string[]).filter((x) => x !== "");
        const seq = seqOf.get(e.cid);
        list.push({ at: e.at, by, hosts: [...new Set([first, ...named])], ...(seq === undefined ? {} : { seq }) });
      }
      turns.set(e.key, list);
    }
  }

  const joins = new Map<string, Noted[]>();
  const decisions = new Map<string, Noted[]>();
  const seen = new Map<string, Noted[]>();
  const retimed = new Map<string, number>();
  const put = (map: Map<string, Noted[]>, at: string, x: Noted): void => {
    const list = map.get(at);
    if (list) list.push(x);
    else map.set(at, [x]);
  };
  for (const e of entries) {
    if (e.type === "ev/event" || e.type === "ev/hosts") continue;
    const again = signedAgain(state, links, e);
    if (again) {
      // Its author signed it again: the record stands for the same V0.2 record, at the time the city kept for it.
      retimed.set(again.cid, e.at);
      continue;
    }
    if (e.type === "ev/review") continue;
    const by = standIn(e.author);
    const kept = eventOf({ type: e.type, by, key: e.key }, e.body);
    if (kept === undefined || !parseRef(kept)) continue;
    const first = parseRef(kept)?.by ?? "";
    const list = turns.get(kept) ?? [{ at: Number.NEGATIVE_INFINITY, by: first, hosts: [first] }];
    const seq = seqOf.get(e.cid);
    const x: Noted = {
      n: -1,
      type: e.type,
      seq,
      cid: e.cid,
      by,
      key: e.key,
      at: e.at,
      signed: e.at,
      body: e.body,
      ok: e.type === "ev/join" || hostAt(list, by, e.at),
      v02: e.id,
      archived: true,
    };
    const now = v02.here(kept);
    put(e.type === "ev/join" ? joins : e.type === "ev/ok" ? decisions : seen, now, x);
  }
  state.view = { v02, events, joins, decisions, seen, turns, retimed };
  return state.view;
}

/** Where the event a ref names is now: the record that took its place, or the ref itself. */
export function hereOf(state: EventsState, id: string): string {
  return viewOf(state).v02.here(id);
}

/** Who continues which V0.2 identity, as the city's v02/link records so far say. */
export function v02Links(state: EventsState): V02Links {
  return viewOf(state).v02.links;
}

// ------------------------------------------------------------------ reading

const newest = (list: readonly Noted[]): Noted | undefined =>
  list.reduce<Noted | undefined>((a, b) => (!a || byTime(b, a) > 0 ? b : a), undefined);

/** Whether the city took the event in under an intake grant that holds: the newest grant for its group that counted is on and names the city. */
function takenIn(state: EventsState, event: Noted): boolean {
  const gid = (event.body as EventBody | undefined)?.src?.gid;
  if (event.by !== state.city || gid === undefined || gid === "") return false;
  const grant = newest(currentAt(state, state.grants).filter((g) => g.ok && g.key === gid));
  const body = grant?.body as { on?: boolean; key?: string } | undefined;
  return body?.on === true && body.key === state.city;
}

interface Act {
  readonly kind: "join" | "add" | "ok" | "no";
  readonly who: string;
  readonly at: number;
  readonly cid: string;
  readonly by: string;
  readonly why?: string;
  readonly archived?: true;
}
const RANK: Readonly<Record<Act["kind"], number>> = { add: 0, join: 0, ok: 1, no: 1 };

/** Who is on the list and where they stand: the events app's fold (market/events fold.ts), in time order. */
function signupsOf(
  content: EventBody | undefined,
  contentBy: string,
  contentCid: string,
  joins: readonly Noted[],
  decisions: readonly SignupDecision[],
  who: (did: string) => string,
): Signup[] {
  const acts: Act[] = [];
  for (const j of joins)
    acts.push({ kind: "join", who: who(j.by), at: j.at, cid: j.cid, by: who(j.by), ...(j.archived ? { archived: true } : {}) });
  for (const g of content?.guests ?? []) acts.push({ kind: "add", who: who(g.who), at: g.at, cid: contentCid, by: who(contentBy) });
  for (const d of decisions)
    acts.push({
      kind: d.ok ? "ok" : "no",
      who: d.who,
      at: d.at,
      cid: d.cid,
      by: d.by,
      ...(d.ok ? {} : { why: d.why ?? "" }),
      ...(d.archived ? { archived: true } : {}),
    });
  acts.sort((a, b) => a.at - b.at || RANK[a.kind] - RANK[b.kind] || compareCid(a.cid, b.cid));

  const start = content?.start ?? Number.POSITIVE_INFINITY;
  const approveAt = (t: number): boolean => content?.approve === true && t >= (content.approveSince ?? 0);
  interface Life {
    state: "" | "going" | "pending" | "rejected";
    lastOk: boolean | null;
    act: Act | undefined;
  }
  const lives = new Map<string, Life>();
  let going = 0;
  for (const x of acts) {
    // Signing up closes when it begins; a host may still put someone on the list.
    if (x.kind === "join" && x.at >= start) continue;
    let p = lives.get(x.who);
    if (!p) {
      p = { state: "", lastOk: null, act: undefined };
      lives.set(x.who, p);
    }
    const was = p.state;
    if (x.kind === "join") {
      if (p.state === "going" || p.state === "pending") continue;
      const next = p.lastOk === true ? "going" : p.lastOk === false || approveAt(x.at) ? "pending" : "going";
      // A full event takes no more sign-ups of its own accord.
      if (next === "going" && content?.cap !== undefined && going >= content.cap) continue;
      p.state = next;
      if (p.lastOk === false) p.lastOk = null;
      p.act = x;
    } else if (x.kind === "add") {
      if (p.state !== "going") {
        p.state = "going";
        p.act = x;
      }
    } else if (x.kind === "ok") {
      p.lastOk = true;
      if (p.state === "pending" || p.state === "rejected") p.state = "going";
    } else {
      p.lastOk = false;
      if (p.state) p.state = "rejected";
    }
    if (was !== "going" && p.state === "going") going++;
    if (was === "going" && p.state !== "going") going--;
  }

  const out: Signup[] = [];
  for (const [person, p] of lives) {
    if (p.state !== "" && p.act)
      out.push({
        who: person,
        status: p.state,
        at: p.act.at,
        by: p.act.by,
        cid: p.act.cid,
        guest: p.act.kind === "add",
        ...(p.act.archived ? { archived: true } : {}),
      });
  }
  // A sign-up that was not taken stays a fact: after it began, or with no room. One per person: the first.
  const told = new Set<string>();
  for (const j of [...joins].sort(byTime)) {
    const person = who(j.by);
    if (lives.get(person)?.state || told.has(person)) continue;
    told.add(person);
    out.push({
      who: person,
      status: j.at >= start ? "late" : "full",
      at: j.at,
      by: person,
      cid: j.cid,
      guest: false,
      ...(j.archived ? { archived: true } : {}),
    });
  }
  return out.sort(byTime);
}

/** Who came: per person, the first check-in by a host at its place that stands; an undo takes back those before it. */
function checkinsOf(seen: readonly Noted[], who: (did: string) => string): CheckIn[] {
  const out = new Map<string, CheckIn>();
  for (const x of [...seen].sort(byTime)) {
    const body = x.body as { who: string; how?: "scan" | "manual"; undo?: boolean };
    const person = who(body.who);
    if (body.undo === true) out.delete(person);
    else if (!out.has(person))
      out.set(person, {
        who: person,
        at: x.at,
        by: who(x.by),
        how: body.how ?? "manual",
        cid: x.cid,
        ...(x.archived ? { archived: true } : {}),
      });
  }
  return [...out.values()].sort(byTime);
}

function decisionsOf(list: readonly Noted[], who: (did: string) => string): SignupDecision[] {
  return list
    .map((x) => {
      const d = x.body as { who: string; ok: boolean; why?: string };
      return {
        who: who(d.who),
        ok: d.ok,
        why: d.ok ? undefined : (d.why ?? "").trim() || undefined,
        by: who(x.by),
        at: x.at,
        cid: x.cid,
        ...(x.archived ? { archived: true as const } : {}),
      };
    })
    .sort(byTime);
}

/** The types whose records follow a ref to where its event is now (a sign-up, a decision, a check-in, a review). */
const FOLLOW = ["ev/join", "ev/ok", "ev/seen", "ev/review"] as const;

function work(state: EventsState, id: string): EventFacts | undefined {
  const view = viewOf(state);
  const bucket = state.events.get(id);
  const kept = view.events.get(id);
  const own = bucket ? currentAt(state, bucket.paths.get("ev/event"))[0] : undefined;
  if (!bucket && !kept) return undefined;
  const who = (did: string): string => view.v02.links.did(did);
  const timed = (x: Noted): Noted => {
    const at = view.retimed.get(x.cid);
    return at === undefined ? x : { ...x, at };
  };
  const was = view.v02.was(id);
  // The records about this event: its own, and those keyed by a ref that leads here now.
  const from = [bucket, ...was.map((r) => state.events.get(r))].filter((b): b is Bucket => b !== undefined);
  const about = (type: (typeof FOLLOW)[number]): Noted[] => from.flatMap((b) => currentAt(state, b.paths.get(type))).map(timed);
  const archive = (map: Map<string, Noted[]>): Noted[] => map.get(id) ?? [];
  const { by: host, key } = parseRef(id) ?? { by: "", key: "" };

  const decisions = decisionsOf(
    [...about("ev/ok"), ...archive(view.decisions)].filter((x) => x.ok),
    who,
  );
  const joins = [...about("ev/join"), ...archive(view.joins)];
  const checkins = checkinsOf(
    [...about("ev/seen"), ...archive(view.seen)].filter((x) => x.ok),
    who,
  );

  if (own === undefined && kept !== undefined) {
    // What the city keeps from V0.2 stands as V0.2 left it: no edit, review or taking-off is read for it.
    const { entry, seq } = kept;
    const content = entry.body as EventBody;
    const turns = view.turns.get(id) ?? [{ at: Number.NEGATIVE_INFINITY, by: host, hosts: [host] }];
    const cancelled = content.cancelled === true || content.state === "cancelled";
    const standing: Standing = entry.listed !== true ? "pending" : cancelled ? "cancelled" : "on";
    return {
      ref: id,
      host,
      key,
      record: { cid: entry.cid, at: entry.at, seq },
      content,
      contentBy: host,
      contentAt: entry.at,
      contentCid: entry.cid,
      hosts: turns.at(-1)?.hosts ?? [host],
      turns: [...turns],
      standing,
      review: undefined,
      binned: undefined,
      signups: signupsOf(content, host, entry.cid, joins, decisions, who),
      decisions,
      checkins,
      scope: content.scope ?? "public",
      source: content.src,
      archived: true,
      listed: entry.listed === true,
      was,
    };
  }
  if (!bucket) return undefined;

  const event = own;
  const edits = currentAt(state, bucket.paths.get("ev/edit")).filter((x) => x.ok);
  const shown = event ? newest([event, ...edits]) : undefined;
  const content = shown?.body as EventBody | undefined;

  const review = newest(about("ev/review").filter((x) => x.ok));
  const reviewBody = review?.body as { ok: boolean; why?: string } | undefined;
  const trash = newest(currentAt(state, bucket.paths.get("ev/trash")).filter((x) => x.ok));
  const binned = trash && (trash.body as { on: boolean }).on ? { by: trash.by, at: trash.at } : undefined;
  const listedBefore = event !== undefined && view.v02.listedBefore({ by: event.by, body: { v02: { id: event.v02 } } });

  const scope = content?.scope ?? "public";
  const cancelled = content?.cancelled === true || content?.state === "cancelled";
  let standing: Standing;
  // An event only for those with the link is not on any calendar to review.
  if (scope === "link") standing = "on";
  else if (reviewBody) standing = reviewBody.ok ? "on" : "declined";
  else standing = bucket.byReviewer || listedBefore || (event !== undefined && takenIn(state, event)) ? "on" : "pending";
  if (standing === "on" && cancelled) standing = "cancelled";

  return {
    ref: id,
    host,
    key,
    record: event ? { cid: event.cid, at: event.signed, seq: event.seq } : undefined,
    content,
    contentBy: shown?.by,
    contentAt: shown?.at,
    contentCid: shown?.cid,
    hosts: bucket.hosts,
    turns: [...bucket.turns],
    standing,
    review: review && reviewBody ? { ok: reviewBody.ok, why: reviewBody.why, by: review.by, at: review.at, cid: review.cid } : undefined,
    binned,
    signups: signupsOf(content, shown?.by ?? host, shown?.cid ?? "", joins, decisions, who),
    decisions,
    checkins,
    scope,
    source: content?.src,
    ...(listedBefore ? { listedBefore: true as const } : {}),
    was,
  };
}

/**
 * The facts of one event, by ref; undefined when no record about it has come. A ref that leads elsewhere now (an
 * archived event its author signed again, a copy that gave way to the city's own record) gives the facts of where
 * it leads, under that ref.
 */
export function eventFacts(state: EventsState, id: string): EventFacts | undefined {
  const now = viewOf(state).v02.here(id);
  const cached = state.cache.get(now);
  if (cached) return cached;
  const facts = work(state, now);
  if (facts) state.cache.set(now, facts);
  return facts;
}

/** The facts of every event some record is about, those whose own record is gone and the archived ones included; once each, under the ref it has now. */
export function allEvents(state: EventsState): EventFacts[] {
  const view = viewOf(state);
  const ids = new Set<string>();
  for (const id of state.events.keys()) if (view.v02.here(id) === id) ids.add(id);
  for (const id of view.events.keys()) ids.add(id);
  return [...ids].map((id) => eventFacts(state, id)).filter((f): f is EventFacts => f !== undefined);
}

/**
 * The calendar as kinds/events.ts calendar() gives it, read from the facts: an
 * event its host took away (state removed) is left out, and so is one taken off
 * every app unless `keepBinned`, and an archived one V0.2 did not list. `joined`
 * is who signed up and was taken (going, waiting or turned down), in the order
 * they signed up; `seen` who came.
 */
export function happenings(state: EventsState, opts: { readonly keepBinned?: boolean } = {}): Happening[] {
  const out: Happening[] = [];
  for (const f of allEvents(state)) {
    if (!f.record || !f.content || f.content.state === "removed") continue;
    if (f.archived && f.listed !== true) continue;
    if (f.binned && !opts.keepBinned) continue;
    out.push({
      ref: f.ref,
      host: f.host,
      key: f.key,
      at: f.record.at,
      body: f.content,
      standing: f.standing,
      why: f.review && !f.review.ok ? f.review.why?.trim() || undefined : undefined,
      joined: f.signups
        .filter((x) => !x.guest && (x.status === "going" || x.status === "pending" || x.status === "rejected"))
        .map((x) => x.who),
      seen: f.checkins.map((x) => x.who),
      hosts: f.hosts,
      ...(f.binned ? { binned: f.binned } : {}),
      ...(f.archived ? { archived: true as const } : {}),
    });
  }
  return out.sort((a, b) => a.body.start - b.body.start);
}
