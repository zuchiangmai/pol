import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareCid } from "@pol/contract/projection";
import type { Stat, Storage } from "@pol/host";
import { asObject, ProviderError } from "@pol/svc-kit";
import { decode, resolvePath, type ValueMap } from "@pol/zu";

const FROM = "Social Layer";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SID = /^[\w.:-]{1,80}$/;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS = /^https:\/\/[^\s]{1,500}$/;
const IMAGE = /^https:\/\/datastore\.sola\.day\/[^\s\\"'<>]{1,474}$/;
const HOSTS_MAX = 60;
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
      if (top.header.by === to && isReadingBody(body as Record<string, unknown>)) continue;
      out.push({ cid: top.cid.toString(), by: top.header.by, key, at: Number(top.header.at), body: body as Record<string, unknown> });
    }
  }
  return out.sort((a, b) => b.at - a.at || compareCid(b.cid, a.cid));
}

interface SourceHost {
  id: string;
  name: string;
  image: string;
  url: string;
  own?: boolean;
}

interface Remote {
  id: string;
  title: string;
  about: string;
  start: number;
  end: number | null;
  tz: string;
  place: string;
  venueId: string;
  url: string;
  host: string;
  group: { id: string; name: string; nickname: string };
  series: string;
  cancelled: boolean;
  image: string;
  plan: number | null;
  hosts: SourceHost[];
  full: boolean;
  owner: string;
  external?: string;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const ident = (v: unknown): string => (typeof v === "number" && Number.isSafeInteger(v) ? String(v) : typeof v === "string" ? v : "");
const account = (v: unknown): string => {
  const s = ident(v);
  return SID.test(s) ? s : "";
};
const imageOf = (v: unknown): string => (typeof v === "string" && v.length <= 500 && IMAGE.test(v) ? v : "");
const https = (v: unknown): string => (typeof v === "string" && HTTPS.test(v) ? v : "");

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

function dayIn(ms: number, tz: string): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: zoneOk(tz) ? tz : "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(ms);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function cleanHosts(list: readonly SourceHost[], fallback = ""): SourceHost[] {
  const out: SourceHost[] = [];
  const seen = new Set<string>();
  const fb = fallback.slice(0, 120).trim();
  for (const h of list) {
    const id = SID.test(h.id) ? h.id : "";
    const name = (h.name.slice(0, 120).trim() || (id ? fb : "")).slice(0, 120).trim();
    const k = id ? `i:${id}` : `n:${name}`;
    if ((!name && !id) || seen.has(k)) continue;
    seen.add(k);
    out.push({ id, name, image: https(h.image), url: https(h.url), ...(h.own === true && id ? { own: true } : {}) });
    if (out.length === 8) break;
  }
  return out;
}

function hostsOf(x: Record<string, unknown>, web: string, fallback = ""): SourceHost[] {
  const roles = (Array.isArray(x.event_roles) ? x.event_roles : []).map(asObject).filter((r) => r !== undefined);
  const named =
    roles.find((r) => r.role === "custom_host" && str(r.display_name)) ?? roles.find((r) => r.role === "group_host" && str(r.display_name));
  const o = asObject(x.owner);
  const profile = (id: string) => `${web.replace(/\/$/, "")}/profile/${encodeURIComponent(id)}`;
  const out: SourceHost[] = [];
  if (named) out.push({ id: "", name: str(named.display_name), image: imageOf(named.image_url), url: "" });
  else if (o) {
    const id = account(o.id);
    const name = str(o.nickname) || str(o.name);
    if (name || id) out.push({ id, name: name || fallback, image: imageOf(o.image_url), url: id ? profile(id) : "", own: true });
  }
  for (const r of roles) {
    const id = r.role === "co_host" && r.item_type === "User" ? account(r.item_id) : "";
    const name = str(r.display_name);
    if (id && (name || fallback)) out.push({ id, name: name || fallback, image: imageOf(r.image_url), url: profile(id) });
  }
  return cleanHosts(out, fallback);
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
  const g = asObject(x.group) ?? {};
  const groupLabel = str(g.nickname) || str(g.name);
  const host =
    str(roles.find((r) => r.role === "custom_host" && str(r.display_name))?.display_name) ||
    str(roles.find((r) => r.role === "group_host" && str(r.display_name))?.display_name) ||
    str(owner.nickname) ||
    str(owner.name) ||
    groupLabel;
  const venue = asObject(x.venue) ?? {};
  const place = asObject(x.place) ?? {};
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
    venueId: account(venue.id),
    url: `${web.replace(/\/$/, "")}/event/detail/${encodeURIComponent(id)}`,
    host: host.slice(0, 120),
    group: { id: ident(g.id), name: str(g.name), nickname: groupLabel },
    series: x.recurring_id ? ident(x.recurring_id) : "",
    cancelled: x.status === "cancelled",
    image: imageOf(x.image_url),
    plan: typeof cap === "number" && Number.isSafeInteger(cap) && cap >= 1 ? cap : null,
    hosts: hostsOf(x, web, groupLabel),
    full: Array.isArray(x.event_roles),
    owner: [account(owner.id), str(owner.nickname) || str(owner.name), imageOf(owner.image_url)].join("|"),
    ...(str(x.external_url) ? { external: str(x.external_url).slice(0, 2000) } : {}),
  };
}

const V02_PAGE = /\/events\/([0-9a-f]{64})\/?$/;

const FIELDS = ["title", "start", "end", "place", "tz", "plan", "image"] as const;
type Field = (typeof FIELDS)[number];
type Form = { title: string; start: number; end: number; place: string; tz: string; plan: number | null; image: string };

type Seen = Form & { owner?: string; cancelled: boolean };

const titleOf = (t: string): string => (t || FROM).trim().slice(0, 80) || FROM;
const formOf = (x: Remote): Form => ({
  title: titleOf(x.title),
  start: x.start,
  end: x.end ?? x.start + 3 * HOUR,
  place: x.place.slice(0, 120),
  tz: x.tz,
  plan: x.plan,
  image: x.image,
});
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

interface SpaceMatch {
  readonly space?: string;
  readonly place: string;
}

interface SpaceIndex {
  readonly byId: ReadonlyMap<string, { readonly id: string; readonly name: string }>;
  readonly byName: ReadonlyMap<string, { readonly id: string; readonly name: string }>;
  readonly usual: ReadonlyMap<string, string>;
  readonly venueToPlace: ReadonlyMap<string, string>;
}

function buildSpaceIndex(o: Pick<IntakeOptions, "records">, office: ReadonlySet<string>): SpaceIndex {
  const byId = new Map<string, { readonly id: string; readonly name: string }>();
  const byName = new Map<string, { readonly id: string; readonly name: string }>();
  for (const [id, rec] of newestBy(o.records("space/item"), inOffice(office))) {
    const name = str(rec.body.name).trim();
    if (rec.body.off === true || name === "") continue;
    const entry = { id, name };
    byId.set(id, entry);
    const k = placeKey(name);
    if (k !== "" && !byName.has(k)) byName.set(k, entry);
  }
  const usual = new Map<string, string>();
  const placesRec = newestBy(o.records("ev/places"), inOffice(office)).get("list");
  if (placesRec && Array.isArray(placesRec.body.places)) {
    for (const raw of placesRec.body.places) {
      const name = str(raw).trim();
      const k = placeKey(name);
      if (k !== "" && !usual.has(k)) usual.set(k, name);
    }
  }
  const venueToPlace = new Map<string, string>();
  const ruleRec = newestBy(o.records("sola/rule"), inOffice(office)).get("rule");
  if (ruleRec && Array.isArray(ruleRec.body.venues)) {
    for (const raw of ruleRec.body.venues) {
      const v = asObject(raw);
      if (!v) continue;
      const vid = account(v.id);
      const pk = placeKey(v.place);
      if (vid && pk && !venueToPlace.has(vid)) venueToPlace.set(vid, pk);
    }
  }
  return { byId, byName, usual, venueToPlace };
}

function resolveSpace(venueId: string, rawPlace: string, index: SpaceIndex): SpaceMatch {
  const mappedKey = venueId ? index.venueToPlace.get(venueId) : undefined;
  if (mappedKey) {
    const sp = index.byId.get(mappedKey) ?? index.byName.get(mappedKey);
    if (sp) return { space: sp.id, place: sp.name };
    const usual = index.usual.get(mappedKey);
    if (usual) return { place: usual };
  }
  const pk = placeKey(rawPlace);
  if (pk) {
    const sp = index.byName.get(pk);
    if (sp) return { space: sp.id, place: sp.name };
  }
  return { place: rawPlace };
}

function resolvedHostsOf(raw: readonly SourceHost[], fallback: string): SourceHost[] {
  const cleaned = cleanHosts(raw, fallback);
  if (cleaned.length > 0) return cleaned;
  const fb = fallback.slice(0, 120).trim();
  return fb ? [{ id: "", name: fb, image: "", url: "" }] : [];
}

function snapshot(x: Remote, group: { id: string; name: string }, now: number, resolved: SpaceMatch): ValueMap {
  const f = formOf(x);
  const groupLabel = (group.name || x.group.nickname || x.group.name).slice(0, 200);
  const fallback = groupLabel || FROM;
  const hosts = resolvedHostsOf(x.hosts, fallback);
  const hostLabel = (x.host || hosts[0]?.name || fallback).slice(0, 200);
  return {
    title: f.title,
    start: f.start,
    end: f.end,
    place: resolved.place.slice(0, 120),
    ...(resolved.space ? { space: resolved.space } : {}),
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
      group: groupLabel,
      host: hostLabel,
      seen: now,
      gid: group.id,
      ...(x.series ? { series: x.series } : {}),
      ...(x.venueId ? { venueId: x.venueId } : {}),
    },
  };
}

const takenKey = (sid: string): string => `sola-${sid}`;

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
  /** Whether `did` was a coordinator then: a coordinator's edit of an event counts as a host's does (app-kit runsAt). */
  coordinatorAt(did: string, at: number): boolean;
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

interface Active {
  id: string;
  name: string;
  since: string;
  weekly: boolean;
  tags: string[];
}

interface Round {
  readonly groups: number;
  readonly took: number;
  readonly fixed: number;
  readonly ok: boolean;
  readonly said: string;
}

function newestBy(recs: readonly Rec[], counts: (r: Rec) => boolean): Map<string, Rec> {
  const out = new Map<string, Rec>();
  for (const r of recs) if (!out.has(r.key) && counts(r)) out.set(r.key, r);
  return out;
}

const inOffice =
  (office: ReadonlySet<string>) =>
  (r: Rec): boolean =>
    office.has(r.by);

const srcOf = (b: Record<string, unknown>) => {
  const s = asObject(b.src);
  return s && s.from === FROM && typeof s.id === "string" && SID.test(s.id) ? s : undefined;
};

function activeGroups(o: Pick<IntakeOptions, "city" | "reviewerAt" | "records">): Active[] {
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

function linkedAccountsOf(records: readonly Rec[], office: ReadonlySet<string>): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const [id, r] of newestBy(records, inOffice(office))) {
    const who = str(r.body.who);
    if (r.body.on === true && who.startsWith("did:")) out.set(id, who);
  }
  return out;
}

function currentBody(
  event: Rec,
  edits: readonly Rec[],
  lists: readonly Rec[],
  office: ReadonlySet<string>,
  linked: ReadonlyMap<string, string>,
  coordinatorAt: (did: string, at: number) => boolean,
): Record<string, unknown> {
  const ref = `${event.by}~${event.key}`;
  const rawSrcHosts = Array.isArray(event.body.srcHosts) ? event.body.srcHosts : [];
  const initHosts: string[] = [];
  for (const item of rawSrcHosts) {
    const h = asObject(item);
    const id = h ? account(h.id) : "";
    const did = id ? linked.get(id) : undefined;
    if (did && !initHosts.includes(did)) initHosts.push(did);
  }
  let cur: readonly string[] = srcOf(event.body) ? initHosts : [event.by];
  const turns: { at: number; hosts: readonly string[] }[] = [{ at: Number.NEGATIVE_INFINITY, hosts: cur }];
  for (const l of lists.filter((x) => x.key === ref).sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid))) {
    const named = [
      ...new Set((Array.isArray(l.body.hosts) ? l.body.hosts : []).filter((x): x is string => typeof x === "string" && x !== "")),
    ];
    if (office.has(l.by)) cur = named;
    else if (l.by.startsWith("did:") && cur.includes(l.by)) cur = named.some((x) => x.startsWith("did:")) ? named : [l.by, ...named];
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
  const ran = (who: string, at: number): boolean => hostAt(who, at) || coordinatorAt(who, at);
  for (const e of edits) if (e.key === ref && e.by !== event.by && ran(e.by, e.at) && e.at > best.at) best = { body: e.body, at: e.at };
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
      raw.push(...(await o.reader.listRaw({ group: g.id, tags: g.tags, from: Date.parse(`${g.since}T00:00:00Z`) - DAY, to: now() + DAY })));
    }
    const pool = new Map<string, Remote>();
    for (const v of raw) {
      const x = remoteOf(v, o.web);
      if (x && !pool.has(x.id) && (x.group.id === "" || x.group.id === g.id)) pool.set(x.id, x);
    }
    return pool;
  };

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
      const spaces = buildSpaceIndex(o, office);
      for (const g of groups) {
        const pool = await fetchPool(g);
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
        const skipped = newestBy(o.records("sola/skip"), inOffice(new Set([...office, o.city])));
        const skips = new Set(skipped.keys());
        for (const k of skipped.values())
          if (typeof k.body.series === "string" && SID.test(k.body.series)) stoppedSeries.add(k.body.series);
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
          const resolved = resolveSpace(full.venueId, full.place, spaces);
          const word = await o.sign("ev/event", takenKey(full.id), snapshot(full, g, now(), resolved));
          if (word !== "ok") {
            log(`the city did not keep the event taken in from ${full.id}: ${word}`);
            continue;
          }
          seen[full.id] = seenOf(full, undefined);
          took++;
        }

        const edits = o.records("ev/edit");
        const lists = o.records("ev/hosts");
        const linked = linkedAccountsOf(o.records("sola/account"), office);
        for (const e of o.records("ev/event")) {
          const src = srcOf(e.body);
          if (e.by !== o.city || !src || src.gid !== g.id || binned.has(`${e.by}~${e.key}`)) continue;
          const body = currentBody(e, edits, lists, office, linked, o.coordinatorAt);
          if (body.state === "removed") continue;
          const sid = src.id as string;
          const cancelledHere = body.cancelled === true || body.state === "cancelled";
          let x: Remote | "gone" | undefined = pool.get(sid);
          if (x === undefined) {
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
            if (!saw.cancelled) {
              const prevVenueId = account(src.venueId);
              const nextVenueId = x !== "gone" ? x.venueId : prevVenueId;
              const resolved = resolveSpace(nextVenueId, saw.place, spaces);
              const prevResolved = resolveSpace(prevVenueId, was.place, spaces);
              for (const k of FIELDS) {
                const v = k === "place" ? resolved.place.slice(0, 120) : saw[k];
                const prev = k === "place" ? prevResolved.place.slice(0, 120) : was[k];
                if ((k !== "title" || v) && !same(k, v, prev) && !same(k, v, here[k])) change[k] = v;
              }
              const curSpace = str(body.space);
              const nextSpace = resolved.space ?? "";
              if (nextSpace !== curSpace && (nextSpace !== "" || prevVenueId !== nextVenueId)) {
                change.space = nextSpace;
                if (
                  nextSpace !== "" &&
                  !same("place", resolved.place, here.place) &&
                  (same("place", here.place, was.place) || same("place", here.place, prevResolved.place))
                ) {
                  change.place = resolved.place.slice(0, 120);
                }
              }
            }
          }
          let nextHostLabel: string | undefined;
          if (x !== "gone" && saw.owner !== was.owner) {
            let hosts: SourceHost[] | undefined;
            if (!saw.cancelled && !cancel) {
              let full: Remote | "gone" | undefined = x.full ? x : undefined;
              if (full === undefined && budget.hosts > 0) {
                budget.hosts--;
                full = await whole(sid);
              }
              if (full !== undefined && full !== "gone") {
                const groupLabel = (g.name || full.group.nickname || full.group.name).slice(0, 200);
                const fallback = groupLabel || FROM;
                hosts = resolvedHostsOf(full.hosts, fallback);
                nextHostLabel = (full.host || hosts[0]?.name || fallback).slice(0, 200);
              }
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
          const baseSrc = asObject(body.src ?? e.body.src) ?? {};
          const nextSrc: Record<string, unknown> = {
            ...baseSrc,
            ...(x !== "gone" && x.venueId ? { venueId: x.venueId } : {}),
            ...(nextHostLabel !== undefined && change.srcHosts !== undefined ? { host: nextHostLabel } : {}),
          };
          const next: Record<string, unknown> = { ...body, src: nextSrc };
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
    start(): () => void {
      stopped = false;
      schedule(0);
      return () => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
      };
    },
    soon(): void {
      schedule(1_000);
    },
  };
}
