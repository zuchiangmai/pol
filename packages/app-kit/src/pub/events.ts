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
// The state keeps, per path, the records that may be current there and what
// was judged of each when it came; the facts are read from what each path
// refers to now. Each record touches the one event it is about.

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
  IntakeGrants,
  Joins,
  parseRef,
  Reviews,
  ref,
  Seen,
  type Standing,
  Trash,
} from "../kinds/events.ts";
import { byTime, type CityAt, compareCid, effectiveAt, type LogRecord, type Method } from "./method.ts";
import { addAt, clonePath, newPath, type Path, pathOf, refersTo } from "./paths.ts";

/** What the method noted of a record when it came. */
interface Noted {
  /** Its place in the fold: the how-manyth record the method stepped. */
  readonly n: number;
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
}

/** Someone a host saw there (ev/seen). */
export interface CheckIn {
  readonly who: string;
  readonly at: number;
  /** The host who checked them in. */
  readonly by: string;
  readonly how: "scan" | "manual";
  readonly cid: string;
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
function eventOf(rec: LogRecord, body: Readonly<Record<string, unknown>> | undefined): string | undefined {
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

function step(state: EventsState, rec: LogRecord, city: CityAt): void {
  state.city = city.did;
  if (rec.to !== undefined && rec.to !== city.did) return;
  const schema = SCHEMAS[rec.type];
  if (!schema) return;
  const n = state.n++;
  const key = pathOf(rec);
  const body = rec.body !== null && rec.body !== undefined && schema.fits(rec.body) ? rec.body : undefined;
  const base = { n, seq: rec.seq, cid: rec.cid, by: rec.by, key: rec.key, at: effectiveAt(rec), signed: rec.at, body };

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
  state.cache.delete(id);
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
  return {
    city: state.city,
    n: state.n,
    paths,
    routes: new Map(state.routes),
    events,
    grants: new Set(state.grants),
    cache: new Map(state.cache),
  };
}

export const eventsMethod: Method<EventsState> = {
  name: "events",
  version: 1,
  classes: ["ev", "sola"],
  init: () => ({ city: "", n: 0, paths: new Map(), routes: new Map(), events: new Map(), grants: new Set(), cache: new Map() }),
  step,
  clone,
};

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
}
const RANK: Readonly<Record<Act["kind"], number>> = { add: 0, join: 0, ok: 1, no: 1 };

/** Who is on the list and where they stand: the events app's fold (market/events fold.ts), in time order. */
function signupsOf(
  content: EventBody | undefined,
  contentBy: string,
  contentCid: string,
  joins: readonly Noted[],
  decisions: readonly SignupDecision[],
): Signup[] {
  const acts: Act[] = [];
  for (const j of joins) acts.push({ kind: "join", who: j.by, at: j.at, cid: j.cid, by: j.by });
  for (const g of content?.guests ?? []) acts.push({ kind: "add", who: g.who, at: g.at, cid: contentCid, by: contentBy });
  for (const d of decisions)
    acts.push({ kind: d.ok ? "ok" : "no", who: d.who, at: d.at, cid: d.cid, by: d.by, ...(d.ok ? {} : { why: d.why ?? "" }) });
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
  for (const [who, p] of lives) {
    if (p.state !== "" && p.act)
      out.push({ who, status: p.state, at: p.act.at, by: p.act.by, cid: p.act.cid, guest: p.act.kind === "add" });
  }
  // A sign-up that was not taken stays a fact: after it began, or with no room.
  for (const j of joins) {
    if (lives.get(j.by)?.state) continue;
    out.push({ who: j.by, status: j.at >= start ? "late" : "full", at: j.at, by: j.by, cid: j.cid, guest: false });
  }
  return out.sort(byTime);
}

/** Who came: per person, the first check-in by a host at its place that stands; an undo takes back those before it. */
function checkinsOf(seen: readonly Noted[]): CheckIn[] {
  const out = new Map<string, CheckIn>();
  for (const x of [...seen].sort(byTime)) {
    const body = x.body as { who: string; how?: "scan" | "manual"; undo?: boolean };
    if (body.undo === true) out.delete(body.who);
    else if (!out.has(body.who)) out.set(body.who, { who: body.who, at: x.at, by: x.by, how: body.how ?? "manual", cid: x.cid });
  }
  return [...out.values()].sort(byTime);
}

function work(state: EventsState, bucket: Bucket): EventFacts {
  const id = bucket.ref;
  const { by: host, key } = parseRef(id) ?? { by: "", key: "" };
  const event = currentAt(state, bucket.paths.get("ev/event"))[0];
  const edits = currentAt(state, bucket.paths.get("ev/edit")).filter((x) => x.ok);
  const shown = event ? newest([event, ...edits]) : undefined;
  const content = shown?.body as EventBody | undefined;

  const review = newest(currentAt(state, bucket.paths.get("ev/review")).filter((x) => x.ok));
  const reviewBody = review?.body as { ok: boolean; why?: string } | undefined;
  const trash = newest(currentAt(state, bucket.paths.get("ev/trash")).filter((x) => x.ok));
  const binned = trash && (trash.body as { on: boolean }).on ? { by: trash.by, at: trash.at } : undefined;

  const scope = content?.scope ?? "public";
  const cancelled = content?.cancelled === true || content?.state === "cancelled";
  let standing: Standing;
  // An event only for those with the link is not on any calendar to review.
  if (scope === "link") standing = "on";
  else if (reviewBody) standing = reviewBody.ok ? "on" : "declined";
  else standing = bucket.byReviewer || (event !== undefined && takenIn(state, event)) ? "on" : "pending";
  if (standing === "on" && cancelled) standing = "cancelled";

  const decisions: SignupDecision[] = currentAt(state, bucket.paths.get("ev/ok"))
    .filter((x) => x.ok)
    .map((x) => {
      const d = x.body as { who: string; ok: boolean; why?: string };
      return { who: d.who, ok: d.ok, why: d.ok ? undefined : (d.why ?? "").trim() || undefined, by: x.by, at: x.at, cid: x.cid };
    })
    .sort(byTime);
  const joins = currentAt(state, bucket.paths.get("ev/join"));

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
    signups: signupsOf(content, shown?.by ?? host, shown?.cid ?? "", joins, decisions),
    decisions,
    checkins: checkinsOf(currentAt(state, bucket.paths.get("ev/seen")).filter((x) => x.ok)),
    scope,
    source: content?.src,
  };
}

/** The facts of one event, by ref; undefined when no record about it has come. */
export function eventFacts(state: EventsState, id: string): EventFacts | undefined {
  const cached = state.cache.get(id);
  if (cached) return cached;
  const bucket = state.events.get(id);
  if (!bucket) return undefined;
  const facts = work(state, bucket);
  state.cache.set(id, facts);
  return facts;
}

/** The facts of every event some record is about, those whose own record is gone included. */
export function allEvents(state: EventsState): EventFacts[] {
  return [...state.events.keys()].map((id) => eventFacts(state, id) as EventFacts);
}

/**
 * The calendar as kinds/events.ts calendar() gives it, read from the facts: an
 * event its host took away (state removed) is left out, and so is one taken off
 * every app unless `keepBinned`. `joined` is who signed up and was taken (going,
 * waiting or turned down), in the order they signed up; `seen` who came.
 */
export function happenings(state: EventsState, opts: { readonly keepBinned?: boolean } = {}): Happening[] {
  const out: Happening[] = [];
  for (const f of allEvents(state)) {
    if (!f.record || !f.content || f.content.state === "removed") continue;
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
    });
  }
  return out.sort((a, b) => a.body.start - b.body.start);
}
