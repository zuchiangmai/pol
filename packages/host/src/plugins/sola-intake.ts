// sola-intake: the automatic intake of Social Layer events (V0.2's
// server/solaauto.py, SOCIAL-LAYER.md "自动收入"), run by the city's host
// under a reviewer's standing grant and signed by the city itself.
//
// A coordinator or curator turns a followed group's intake on by signing
// sola/auto (key: the group's id) with `key` set to the city's DID: the grant
// hands the intake to this city. A grant and a follow count by the office
// their signer held when signing them, judged on the city's governance chain
// at their `at` (zumind 0152): they keep counting after the signer leaves
// office, until a newer one by someone who could review when they signed it
// takes their place; one signed by someone who could not review then never
// counts. Every round (config `pullMs`, V0.2's EVERY), for each group whose
// newest sola/auto that counts is on and names this city, and whose newest
// sola/follow that counts is on, the host:
//
//   1. reads the group's coming events from Social Layer's public listing
//      (no key), and when `since` is before today those from the day before
//      `since` to the day after today; only the grant's tags when it has any;
//   2. takes in, oldest first and at most `maxNew` a round, each one not
//      taken before (an ev/event with this source by the city or a reviewer,
//      deleted ones included; the city's reading of a V0.2 event is not one:
//      the city takes the event in as its own record and follows it), not skipped (sola/skip, by a reviewer or by
//      the city: the import signs one for each event V0.2's reviewers deleted or skipped), not one the city sent
//      out itself (sola/sent, or, sent by V0.2, its link back names a V0.2 record the city keeps), not in a series
//      deleted from here on (ev/trash with `series`, or a city's sola/skip
//      with `series`), not cancelled there, on or after `since` in its own
//      time zone, and, when the grant leaves out weekly events, in no series:
//      it reads the event whole and signs ev/event as the city, to the city,
//      at key `sola-<its id>`;
//   3. follows each event it took in from the group and still lists: what
//      changed there since it last looked (title, times, place, time zone,
//      plan, cover, hosts) and differs here is written again, as the city, on
//      top of the event as its hosts last left it, so a change made here that
//      Social Layer did not change again stays; cancelled or restored there is
//      carried too (a restore only undoes a cancellation that followed it);
//   4. signs how the round went in sola/host (key "host"), as the city.
//
// What it last saw of each event is kept in the host's data folder beside the
// city's Social Layer login (sola/<city>.intake.json), not in records. When a
// grant goes off or the city stops following the group, nothing more is signed
// for it, and (kinds/events.ts takenInNow) the events it took in leave the
// calendar until a grant holds again. Its granter leaving office changes
// neither.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareCid } from "@pol/contract/projection";
import { decode, resolvePath, type ValueMap } from "@pol/zu";
import type { Stat } from "../deliver.ts";
import type { Storage } from "../storage.ts";
import { asObject, ProviderError } from "./svc-kit.ts";

export const FROM = "Social Layer";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SID = /^[\w.:-]{1,80}$/;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS = /^https:\/\/[^\s]{1,500}$/;
/** V0.2's IMAGE_PREFIXES: only pictures Social Layer keeps itself, and no odd characters. */
const IMAGE = /^https:\/\/datastore\.sola\.day\/[^\s\\"'<>]{1,474}$/;
/** The most whole events read a round only to work out an event's hosts again (V0.2's HOSTS_MAX). */
const HOSTS_MAX = 60;
/** How often the status is signed again when nothing about it changed. */
const STATUS_EVERY = HOUR;

/** Social Layer's public listing, as Social Layer answers it. */
export interface SolaReader {
  listRaw(query: { group: string; from?: number; to?: number; tags?: readonly string[] }): Promise<unknown[]>;
  /** One event, whole (with its hosts); throws ProviderError 404 when there is none. */
  get(id: string): Promise<unknown>;
}

/** A record to the city as the host holds it now: what its path refers to. */
export interface Rec {
  readonly cid: string;
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly body: Record<string, unknown>;
}

/** The records of one type written to `to`, what each path refers to now, newest first. */
/** Whether a body is the city's reading of a V0.2 record: its v02 names the author's V0.2 identity (kinds/v02.ts). */
const isReadingBody = (body: Record<string, unknown>): boolean => {
  const v02 = body.v02;
  return v02 !== null && typeof v02 === "object" && !Array.isArray(v02) && typeof (v02 as Record<string, unknown>).by === "string";
};

export function currentRecords(storage: Storage, to: string, type: string): Rec[] {
  const out: Rec[] = [];
  for (const store of storage.holders({ type, to })) {
    const paths = new Set<string>();
    for (const { header } of store.select({ type, to })) paths.add(header.key);
    for (const key of paths) {
      const top = resolvePath(store.atPath(type, key), storage.lookup).refersTo;
      if (!top || top.header.to !== to || top.header.body === null) continue;
      const bytes = store.getBody(top.header.body);
      const body = bytes && decode(bytes);
      if (!body || typeof body !== "object" || Array.isArray(body) || body instanceof Uint8Array) continue;
      // The city's reading of a V0.2 record (its v02 names the author; packages/upgrade, zumind 0165) is its author's,
      // not the city's: the intake and the sending take no part in it, as V0.2's archive.
      if (top.header.by === to && isReadingBody(body as Record<string, unknown>)) continue;
      out.push({ cid: top.cid.toString(), by: top.header.by, key, at: Number(top.header.at), body: body as Record<string, unknown> });
    }
  }
  return out.sort((a, b) => b.at - a.at || compareCid(b.cid, a.cid));
}

/** A host of an event on Social Layer, as an event carries it (kinds/events.ts SourceHost). */
export interface SourceHost {
  id: string;
  name: string;
  image: string;
  url: string;
  own?: boolean;
}

/** An event on Social Layer as the intake reads it (V0.2's solaauto.py event_of). */
export interface Remote {
  id: string;
  title: string;
  about: string;
  start: number;
  end: number | null;
  tz: string;
  place: string;
  url: string;
  host: string;
  group: { id: string; name: string; nickname: string };
  series: string;
  cancelled: boolean;
  image: string;
  plan: number | null;
  hosts: SourceHost[];
  /** Read whole: with its co-hosts. */
  full: boolean;
  /** The account that made it as the listing shows it: when it changes, the hosts are worked out again. */
  owner: string;
  /** Its link back (external_url): V0.2 wrote its own event page there when it sent one. */
  external?: string;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
/** Social Layer's ids come as numbers or strings; kept as strings. */
const ident = (v: unknown): string => (typeof v === "number" && Number.isSafeInteger(v) ? String(v) : typeof v === "string" ? v : "");
const account = (v: unknown): string => {
  const s = ident(v);
  return SID.test(s) ? s : "";
};
const imageOf = (v: unknown): string => (typeof v === "string" && v.length <= 500 && IMAGE.test(v) ? v : "");
const https = (v: unknown): string => (typeof v === "string" && HTTPS.test(v) ? v : "");

/** An ISO time as Social Layer writes it; one without a zone is UTC (V0.2's _ms). */
function msOf(v: unknown): number | undefined {
  const s = str(v);
  if (s === "") return undefined;
  const t = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(s) || !s.includes("T") ? s : `${s}Z`);
  return Number.isFinite(t) ? t : undefined;
}

function zoneOk(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The day (YYYY-MM-DD) a moment falls on in a time zone. */
export function dayIn(ms: number, tz: string): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: zoneOk(tz) ? tz : "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(ms);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** A host list as an event keeps it (V0.2's cleanSrcHosts): named, each account once, at most eight. */
export function cleanHosts(list: readonly SourceHost[]): SourceHost[] {
  const out: SourceHost[] = [];
  const seen = new Set<string>();
  for (const h of list) {
    const name = h.name.slice(0, 120).trim();
    const id = SID.test(h.id) ? h.id : "";
    const k = id ? `i:${id}` : `n:${name}`;
    if (!name || seen.has(k)) continue;
    seen.add(k);
    out.push({ id, name, image: https(h.image), url: https(h.url), ...(h.own === true && id ? { own: true } : {}) });
    if (out.length === 8) break;
  }
  return out;
}

/** The event's hosts there (V0.2's hosts_of): the named host, else the group as host, else its maker (own); then its co-hosts. */
function hostsOf(x: Record<string, unknown>, web: string): SourceHost[] {
  const roles = (Array.isArray(x.event_roles) ? x.event_roles : []).map(asObject).filter((r) => r !== undefined);
  const named =
    roles.find((r) => r.role === "custom_host" && str(r.display_name)) ?? roles.find((r) => r.role === "group_host" && str(r.display_name));
  const o = asObject(x.owner);
  const profile = (id: string) => `${web.replace(/\/$/, "")}/profile/${encodeURIComponent(id)}`;
  const out: SourceHost[] = [];
  if (named) out.push({ id: "", name: str(named.display_name), image: imageOf(named.image_url), url: "" });
  else if (o && (str(o.nickname) || str(o.name))) {
    const id = account(o.id);
    out.push({ id, name: str(o.nickname) || str(o.name), image: imageOf(o.image_url), url: id ? profile(id) : "", own: true });
  }
  for (const r of roles) {
    const id = r.role === "co_host" && r.item_type === "User" ? account(r.item_id) : "";
    if (id && str(r.display_name)) out.push({ id, name: str(r.display_name), image: imageOf(r.image_url), url: profile(id) });
  }
  return cleanHosts(out);
}

/** An event as Social Layer answers it, read as the intake uses it (V0.2's event_of); undefined when it is not one. */
export function remoteOf(v: unknown, web: string): Remote | undefined {
  const x = asObject(asObject(v)?.data ?? v);
  if (!x) return undefined;
  const id = ident(x.id);
  const start = msOf(x.start_time);
  if (!SID.test(id) || start === undefined) return undefined;
  const end = msOf(x.end_time);
  const roles = (Array.isArray(x.event_roles) ? x.event_roles : []).map(asObject).filter((r) => r !== undefined);
  const owner = asObject(x.owner) ?? {};
  const host =
    str(roles.find((r) => r.role === "custom_host" && str(r.display_name))?.display_name) ||
    str(roles.find((r) => r.role === "group_host" && str(r.display_name))?.display_name) ||
    str(owner.nickname) ||
    str(owner.name);
  const venue = asObject(x.venue) ?? {};
  const place = asObject(x.place) ?? {};
  const g = asObject(x.group) ?? {};
  const tz = str(x.timezone) && zoneOk(str(x.timezone)) ? str(x.timezone) : "UTC";
  const cap = x.max_participant;
  return {
    id,
    title: str(x.title).slice(0, 120),
    about: str(x.content).slice(0, 4000),
    start,
    end: end !== undefined && end > start ? end : null,
    tz,
    place: (str(venue.name) || str(venue.title) || str(place.name)).slice(0, 200),
    url: `${web.replace(/\/$/, "")}/event/detail/${encodeURIComponent(id)}`,
    host: host.slice(0, 120),
    group: { id: ident(g.id), name: str(g.name), nickname: str(g.nickname) || str(g.name) },
    series: x.recurring_id ? ident(x.recurring_id) : "",
    cancelled: x.status === "cancelled",
    image: imageOf(x.image_url),
    plan: typeof cap === "number" && Number.isSafeInteger(cap) && cap >= 1 ? cap : null,
    hosts: hostsOf(x, web),
    full: Array.isArray(x.event_roles),
    owner: [account(owner.id), str(owner.nickname) || str(owner.name), imageOf(owner.image_url)].join("|"),
    ...(str(x.external_url) ? { external: str(x.external_url).slice(0, 2000) } : {}),
  };
}

/** A link back to an event page of V0.2 (V0.2's solaauto.py OURS): the V0.2 id it names. */
const V02_PAGE = /\/events\/([0-9a-f]{64})\/?$/;

/** The fields followed, as an event body writes them. */
const FIELDS = ["title", "start", "end", "place", "tz", "plan", "image"] as const;
type Field = (typeof FIELDS)[number];
type Form = { title: string; start: number; end: number; place: string; tz: string; plan: number | null; image: string };

/** What the intake last saw of an event there: the followed fields, its maker, and whether it was cancelled. */
export type Seen = Form & { owner?: string; cancelled: boolean };

const titleOf = (t: string): string => (t || FROM).trim().slice(0, 80) || FROM;
/** A remote event in the form an event body has. */
const formOf = (x: Remote): Form => ({
  title: titleOf(x.title),
  start: x.start,
  end: x.end ?? x.start + 3 * HOUR,
  place: x.place.slice(0, 120),
  tz: x.tz,
  plan: x.plan,
  image: x.image,
});
/** An event body's followed fields. */
const bodyForm = (b: Record<string, unknown>): Form => ({
  title: str(b.title),
  start: Number(b.start),
  end: Number(b.end),
  place: str(b.place),
  tz: str(b.tz) || "UTC",
  plan: typeof b.plan === "number" ? b.plan : null,
  image: str(b.image),
});
const placeKey = (p: unknown): string => str(p).trim().replace(/\s+/g, " ").toLowerCase();
const same = (k: Field, a: unknown, b: unknown): boolean => (k === "place" ? placeKey(a) === placeKey(b) : a === b);
const seenOf = (x: Remote | "gone", was: Seen | undefined): Seen =>
  x === "gone" ? { ...(was as Seen), cancelled: true } : { ...formOf(x), owner: x.owner, cancelled: x.cancelled };

/** The ev/event body for an event taken in (V0.2's snapshot, pol's fields: market/sola layer.ts snapshot). */
export function snapshot(x: Remote, group: { id: string; name: string }, now: number): ValueMap {
  const f = formOf(x);
  const hosts = cleanHosts(x.hosts);
  return {
    title: f.title,
    start: f.start,
    end: f.end,
    place: f.place,
    about: x.about,
    tz: f.tz,
    scope: "public",
    ...(f.plan !== null ? { plan: f.plan } : {}),
    ...(f.image ? { image: f.image } : {}),
    ...(hosts.length
      ? {
          srcHosts: hosts.map(
            (h): ValueMap => ({
              id: h.id,
              name: h.name,
              image: h.image,
              url: h.url,
              ...(h.own === undefined ? {} : { own: h.own }),
            }),
          ),
        }
      : {}),
    src: {
      from: FROM,
      id: x.id,
      url: x.url.slice(0, 2000),
      group: (group.name || x.group.nickname || x.group.name).slice(0, 200),
      host: x.host.slice(0, 200),
      seen: now,
      gid: group.id,
      ...(x.series ? { series: x.series } : {}),
    },
  };
}

/** The key the city takes an event in at: the same Social Layer event is one record (market/sola layer.ts takenKey). */
export const takenKey = (sid: string): string => `sola-${sid}`;

/** What the intake keeps in the host's data folder. */
export interface IntakeState {
  seen: Record<string, Seen>;
  /** The status last signed, to sign it again only when it changed or is old. */
  signed?: { ok: boolean; said: string; broken: boolean; at: number };
}

export interface IntakeStore {
  read(): IntakeState;
  write(s: IntakeState): void;
}

/** The intake's state in `<dir>/<city>.intake.json`, mode 0600, beside the city's Social Layer login. */
export function fileIntakeStore(dir: string, city: string): IntakeStore {
  const file = join(dir, `${city.replace(/[^A-Za-z0-9._-]/g, "_")}.intake.json`);
  return {
    read() {
      if (!existsSync(file)) return { seen: {} };
      try {
        const j = JSON.parse(readFileSync(file, "utf8")) as IntakeState;
        return { ...j, seen: j.seen && typeof j.seen === "object" ? j.seen : {} };
      } catch {
        return { seen: {} };
      }
    },
    write(s) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file, `${JSON.stringify(s)}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
    },
  };
}

export interface IntakeOptions {
  /** The city: it signs, and the records are to it. */
  readonly city: string;
  readonly web: string;
  readonly reader: SolaReader;
  /** The city's curators and coordinators now. */
  reviewers(): ReadonlySet<string>;
  /** Whether `did` was a curator or coordinator once the city's governance records signed at or before `at` were applied. */
  reviewerAt(did: string, at: number): boolean;
  /** The records of a type to the city, current at their paths. */
  records(type: string): readonly Rec[];
  /** Signs a record as the city, to the city, replacing what it holds at the key. */
  sign(type: string, key: string, body: ValueMap): Promise<Stat>;
  readonly store: IntakeStore;
  /** Whether the city's Social Layer login is broken (sola/host carries it). */
  broken(): boolean;
  /** Whether the city keeps this V0.2 record (v02/record, the import's): an event V0.2 sent names one in its link back. */
  kept?(v02Id: string): boolean;
  readonly maxNew: number;
  readonly pullMs: number;
  now?: () => number;
  log?: (message: string) => void;
}

/** One group whose intake holds now. */
interface Active {
  id: string;
  name: string;
  since: string;
  weekly: boolean;
  tags: string[];
}

/** What one round did. */
export interface Round {
  readonly groups: number;
  readonly took: number;
  readonly fixed: number;
  readonly ok: boolean;
  readonly said: string;
}

/** The newest record of each key among those `counts` lets through. `recs` is newest first. */
function newestBy(recs: readonly Rec[], counts: (r: Rec) => boolean): Map<string, Rec> {
  const out = new Map<string, Rec>();
  for (const r of recs) if (!out.has(r.key) && counts(r)) out.set(r.key, r);
  return out;
}

/** Signed by someone in `office`. */
const inOffice =
  (office: ReadonlySet<string>) =>
  (r: Rec): boolean =>
    office.has(r.by);

const srcOf = (b: Record<string, unknown>) => {
  const s = asObject(b.src);
  return s && s.from === FROM && typeof s.id === "string" && SID.test(s.id) ? s : undefined;
};

/**
 * The groups whose intake holds: the grant on and naming this city, and the group followed, each by the newest record
 * whose signer could review when they signed it, in office now or not.
 */
export function activeGroups(o: Pick<IntakeOptions, "city" | "reviewerAt" | "records">): Active[] {
  const counts = (r: Rec): boolean => o.reviewerAt(r.by, r.at);
  const follows = newestBy(o.records("sola/follow"), counts);
  const out: Active[] = [];
  for (const [gid, g] of newestBy(o.records("sola/auto"), counts)) {
    const b = g.body;
    const since = str(b.since);
    if (!SID.test(gid) || b.on !== true || b.key !== o.city || !DAY_KEY.test(since) || follows.get(gid)?.body.on !== true) continue;
    out.push({
      id: gid,
      name: str(b.nickname) || str(b.name),
      since,
      weekly: b.weekly !== false,
      tags: (Array.isArray(b.tags) ? b.tags : []).filter((t): t is string => typeof t === "string" && t.length <= 60).slice(0, 8),
    });
  }
  return out;
}

/** The event as its hosts last left it (kinds/events.ts hostsOf and bodyOf): its own record, or a later edit by one who hosted it then. */
function currentBody(event: Rec, edits: readonly Rec[], lists: readonly Rec[], office: ReadonlySet<string>): Record<string, unknown> {
  const ref = `${event.by}~${event.key}`;
  const turns: { at: number; hosts: readonly string[] }[] = [{ at: Number.NEGATIVE_INFINITY, hosts: [event.by] }];
  let cur: readonly string[] = [event.by];
  for (const l of lists.filter((x) => x.key === ref).sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid))) {
    const named = [
      ...new Set((Array.isArray(l.body.hosts) ? l.body.hosts : []).filter((x): x is string => typeof x === "string" && x !== "")),
    ];
    if (l.by === event.by && cur.includes(event.by)) cur = [...new Set([event.by, ...named])];
    else if (office.has(l.by)) cur = named;
    else continue;
    turns.push({ at: l.at, hosts: cur });
  }
  const hostAt = (who: string, at: number): boolean => {
    let list: readonly string[] = [];
    for (const t of turns) {
      if (t.at > at) break;
      list = t.hosts;
    }
    return list.includes(who);
  };
  let best = { body: event.body, at: event.at };
  for (const e of edits) if (e.key === ref && e.by !== event.by && hostAt(e.by, e.at) && e.at > best.at) best = { body: e.body, at: e.at };
  return best.body;
}

/** The automatic intake: `round()` does one round; `start()` runs one now and then every `pullMs`, until what it returns is called. */
export function intake(o: IntakeOptions) {
  const now = o.now ?? Date.now;
  const log = o.log ?? (() => undefined);
  let running: Promise<Round> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = true;

  const fetchPool = async (g: Active): Promise<Map<string, Remote>> => {
    const raw = await o.reader.listRaw({ group: g.id, tags: g.tags });
    const today = new Date(now()).toISOString().slice(0, 10);
    if (g.since < today) {
      // Social Layer cuts days in the group's zone: a day more on each side (V0.2).
      raw.push(...(await o.reader.listRaw({ group: g.id, tags: g.tags, from: Date.parse(`${g.since}T00:00:00Z`) - DAY, to: now() + DAY })));
    }
    const pool = new Map<string, Remote>();
    for (const v of raw) {
      const x = remoteOf(v, o.web);
      // An event the listing names no group for is the asked group's.
      if (x && !pool.has(x.id) && (x.group.id === "" || x.group.id === g.id)) pool.set(x.id, x);
    }
    return pool;
  };

  /** Reads one event whole; "gone" when Social Layer has none. */
  const whole = async (id: string): Promise<Remote | "gone"> => {
    try {
      return remoteOf(await o.reader.get(id), o.web) ?? "gone";
    } catch (err) {
      if (err instanceof ProviderError && err.status === 404) return "gone";
      throw err;
    }
  };

  const once = async (): Promise<Round> => {
    const office = o.reviewers();
    const groups = activeGroups(o);
    if (groups.length === 0) return { groups: 0, took: 0, fixed: 0, ok: true, said: "" };
    const state = o.store.read();
    const seen = state.seen;
    let took = 0;
    let fixed = 0;
    let ok = true;
    let said = "";
    try {
      const budget = { hosts: HOSTS_MAX };
      for (const g of groups) {
        const pool = await fetchPool(g);
        // Read again for each group: what the last group took in counts.
        const events = o.records("ev/event");
        const trash = newestBy(o.records("ev/trash"), inOffice(office));
        const binned = new Set([...trash].filter(([, t]) => t.body.on === true).map(([ref]) => ref));
        const taken = new Set<string>();
        const stoppedSeries = new Set<string>();
        for (const e of events) {
          const src = srcOf(e.body);
          if (!src || (e.by !== o.city && !office.has(e.by))) continue;
          taken.add(src.id as string);
          const t = trash.get(`${e.by}~${e.key}`);
          if (t?.body.on === true && t.body.series === true && typeof src.series === "string" && src.series) stoppedSeries.add(src.series);
        }
        // A skip by the city (the import's, for what V0.2's reviewers deleted or skipped) counts as a reviewer's.
        const skipped = newestBy(o.records("sola/skip"), inOffice(new Set([...office, o.city])));
        const skips = new Set(skipped.keys());
        for (const k of skipped.values())
          if (typeof k.body.series === "string" && SID.test(k.body.series)) stoppedSeries.add(k.body.series);
        /** Sent out by V0.2: its link back names an event page of V0.2 whose record the city keeps. */
        const sentByV02 = (x: Remote): boolean => {
          const id = x.external ? V02_PAGE.exec(x.external)?.[1] : undefined;
          return id !== undefined && (o.kept?.(id) ?? false);
        };
        const ours = new Set<string>();
        for (const s of o.records("sola/sent"))
          if ((s.by === o.city || office.has(s.by)) && typeof s.body.id === "string") ours.add(s.body.id);

        const todo = [...pool.values()]
          .filter(
            (x) =>
              !taken.has(x.id) &&
              !skips.has(x.id) &&
              !ours.has(x.id) &&
              !sentByV02(x) &&
              !(x.series && stoppedSeries.has(x.series)) &&
              !x.cancelled &&
              dayIn(x.start, x.tz) >= g.since &&
              (g.weekly || !x.series),
          )
          .sort((a, b) => a.start - b.start);
        for (const x of todo.slice(0, Math.max(0, o.maxNew - took))) {
          const full = await whole(x.id);
          if (full === "gone" || full.cancelled || (full.group.id !== "" && full.group.id !== g.id)) continue;
          const word = await o.sign("ev/event", takenKey(full.id), snapshot(full, g, now()));
          if (word !== "ok") {
            log(`the city did not keep the event taken in from ${full.id}: ${word}`);
            continue;
          }
          seen[full.id] = seenOf(full, undefined);
          took++;
        }

        // Follow what the city took in from this group and still lists.
        const edits = o.records("ev/edit");
        const lists = o.records("ev/hosts");
        for (const e of o.records("ev/event")) {
          const src = srcOf(e.body);
          if (e.by !== o.city || !src || src.gid !== g.id || binned.has(`${e.by}~${e.key}`)) continue;
          const body = currentBody(e, edits, lists, office);
          if (body.state === "removed") continue;
          const sid = src.id as string;
          const cancelledHere = body.cancelled === true || body.state === "cancelled";
          let x: Remote | "gone" | undefined = pool.get(sid);
          if (x === undefined) {
            // No longer listed: ask for the coming ones (deleted or cancelled there); not the past ones, nor those cancelled here.
            if (Number(body.start) < now() - DAY || cancelledHere) continue;
            x = await whole(sid);
          }
          const was: Seen = seen[sid] ?? { ...bodyForm(e.body), cancelled: false };
          const here = bodyForm(body);
          const saw = seenOf(x, was);
          const change: Record<string, unknown> = {};
          let cancel = false;
          let restore = false;
          if (saw.cancelled && !was.cancelled && !cancelledHere) cancel = true;
          else {
            if (!saw.cancelled && was.cancelled && cancelledHere && body.stateFrom === FROM) restore = true;
            if (!saw.cancelled)
              for (const k of FIELDS) {
                const v = saw[k];
                if ((k !== "title" || v) && !same(k, v, was[k]) && !same(k, v, here[k])) change[k] = v;
              }
          }
          if (x !== "gone" && saw.owner !== was.owner) {
            // The maker changed (or was never seen): work the hosts out again, from the whole event.
            let hosts: SourceHost[] | undefined;
            if (!saw.cancelled && !cancel) {
              let full: Remote | "gone" | undefined = x.full ? x : undefined;
              if (full === undefined && budget.hosts > 0) {
                budget.hosts--;
                full = await whole(sid);
              }
              if (full !== undefined && full !== "gone") hosts = full.hosts;
            }
            if (hosts === undefined) {
              if (was.owner === undefined) delete saw.owner;
              else saw.owner = was.owner;
            } else if (JSON.stringify(hosts) !== JSON.stringify(body.srcHosts ?? [])) change.srcHosts = hosts;
          }
          if (!cancel && !restore && Object.keys(change).length === 0) {
            seen[sid] = saw;
            continue;
          }
          const next: Record<string, unknown> = { ...body, src: body.src ?? e.body.src };
          if (cancel) Object.assign(next, { cancelled: true, state: "cancelled", stateFrom: FROM });
          else {
            if (restore) {
              Object.assign(next, { cancelled: false, stateFrom: FROM });
              if (next.state === "cancelled") delete next.state;
            }
            for (const [k, v] of Object.entries(change)) {
              if (v === null || v === "" || (Array.isArray(v) && v.length === 0)) {
                if (k !== "title" && k !== "place") delete next[k];
                else next[k] = v;
              } else next[k] = k === "srcHosts" ? (v as SourceHost[]).map((h) => ({ ...h })) : v;
            }
          }
          const word = await o.sign("ev/event", e.key, next as ValueMap);
          if (word !== "ok") {
            log(`the city did not keep the change to ${sid}: ${word}`);
            continue;
          }
          seen[sid] = saw;
          fixed++;
        }
      }
    } catch (err) {
      ok = false;
      if (err instanceof ProviderError) said = (err.said || String(err.status)).slice(0, 400);
      else log(`the intake failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    // How the round went, signed when it changed, when something was taken in or followed, or once an hour.
    const at = now();
    const broken = o.broken();
    const last = state.signed;
    let signed = last;
    if (!last || last.ok !== ok || last.said !== said || last.broken !== broken || took + fixed > 0 || at - last.at >= STATUS_EVERY) {
      const word = await o.sign("sola/host", "host", {
        broken,
        auto: { key: o.city, at, ok, ...(said ? { said } : {}), ...(ok ? {} : { next: at + o.pullMs }) },
      });
      if (word === "ok") signed = { ok, said, broken, at };
      else log(`the city did not keep the intake's status: ${word}`);
    }
    o.store.write({ seen, ...(signed ? { signed } : {}) });
    return { groups: groups.length, took, fixed, ok, said };
  };

  /** One round; a round asked for while one runs waits for it, then runs. */
  const round = async (): Promise<Round> => {
    while (running) await running.catch(() => undefined);
    running = once();
    try {
      return await running;
    } finally {
      running = undefined;
    }
  };

  const schedule = (ms: number): void => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void round()
        .catch((err: unknown) => log(`the intake failed: ${err instanceof Error ? err.message : String(err)}`))
        .finally(() => {
          if (timer === undefined) schedule(o.pullMs);
        });
    }, ms);
  };

  return {
    round,
    /** Runs a round now and then every `pullMs`; the answer stops it. */
    start(): () => void {
      stopped = false;
      schedule(0);
      return () => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
      };
    },
    /** A grant or a follow changed: a round soon. */
    soon(): void {
      schedule(1_000);
    },
  };
}
