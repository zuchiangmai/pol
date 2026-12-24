import {
  type AppContext,
  type CallInput,
  type CityHold,
  cell,
  classifyServiceFailure,
  createServiceClient,
  derive,
  EVENT_SPAN_MS,
  type EventBody,
  Events,
  eventSpaceStatus,
  type FoldedSpaces,
  type Happening,
  type Item,
  isCreatorDid,
  localReady,
  newestByReviewers,
  type PAGE_SERVICES,
  recordSlug,
  reservedNameOf,
  resolveCityDid,
  resolvePersonSlug,
  SEAT_RELEASE_TYPE,
  type Source,
  sameData,
  seatDid,
} from "@pol/app-kit";
import type { SolaCommandOps } from "./commands.ts";
import {
  FROM,
  inferSolaKind,
  NO_EVENT,
  SERVICE_MISSING,
  type SolaAccount,
  type SolaAccountRow,
  type SolaBind,
  type SolaCity,
  type SolaEvent,
  type SolaFollow,
  type SolaGrant,
  type SolaHost,
  type SolaLayer,
  type SolaPicks,
  type SolaRemote,
  type SolaRule,
  type SolaScope,
  type SolaSent,
  type SolaSource,
  type SolaSpace,
  type SolaStatus,
  SPACE_FIRST,
} from "./model.ts";
import type { Group, MemberGroup, Publish } from "./pull.ts";
import { Accounts, Autos, Binds, Follows, Picks, Rules, Sent, Skips } from "./records.ts";
import { solaLayerUnit } from "./units.ts";

export const OPTIONAL = ["svc.sola", "domain.services"] as const;
type Ctx = AppContext<(typeof PAGE_SERVICES)[number], (typeof OPTIONAL)[number]>;
type City = Awaited<ReturnType<Ctx["city"]["refresh"]>>;

const SID = /^[\w.:-]{1,80}$/;
const DID_PATTERN = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/i;
const isValidLinkDid = (value: string): boolean => isCreatorDid(value) || DID_PATTERN.test(value);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS = /^https:\/\/[^\s]{1,500}$/;
const HTTP = /^https?:\/\/[^\s]{1,500}$/;
const IMAGE = /^https:\/\/datastore\.sola\.day\/[^\s\\"'<>]{1,470}$/;
const SRC_HOSTS_MAX = 8;
const REVIEWERS_ONLY = "Only coordinators and curators can do this.";
const COORDINATORS_ONLY = "Only coordinators can connect Social Layer.";

const placeKey = (place: string): string =>
  String(place || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const https = (v: unknown): string => (typeof v === "string" && HTTPS.test(v) ? v : "");

function cleanEventTags(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length < 1 || trimmed.length > 20) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length === 3) break;
  }
  return out;
}

function cleanRemoteTags(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length < 1 || trimmed.length > 60) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length === 8) break;
  }
  return out;
}

function cleanHosts(list: unknown, fallback = ""): SolaHost[] {
  const out: SolaHost[] = [];
  const seen = new Set<string>();
  const fb = fallback.slice(0, 120).trim();
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x !== "object") continue;
    const h = x as Record<string, unknown>;
    const id = typeof h.id === "string" && SID.test(h.id) ? h.id : "";
    const name = (str(h.name, 120).trim() || (id ? fb : "")).slice(0, 120).trim();
    const k = id ? `i:${id}` : `n:${name}`;
    if ((!name && !id) || seen.has(k)) continue;
    seen.add(k);
    out.push({ id, name, image: https(h.image), url: https(h.url), ...(h.own === true && id ? { own: true } : {}) });
    if (out.length === SRC_HOSTS_MAX) break;
  }
  return out;
}

function resolvedHostsOf(list: unknown, fallback: string): SolaHost[] {
  const cleaned = cleanHosts(list, fallback);
  if (cleaned.length > 0) return cleaned;
  const fb = fallback.slice(0, 120).trim();
  return fb ? [{ id: "", name: fb, image: "", url: "" }] : [];
}

function sourceOf(v: unknown): SolaSource | null {
  if (!v || typeof v !== "object") return null;
  const x = v as Record<string, unknown>;
  if (typeof x.from !== "string" || typeof x.id !== "string" || !SID.test(x.id)) return null;
  const sid = (y: unknown): string => (typeof y === "string" && SID.test(y) ? y : "");
  return {
    from: x.from.slice(0, 40),
    id: x.id,
    url: https(x.url),
    group: str(x.group, 120),
    host: str(x.host, 120),
    seen: typeof x.seen === "number" ? x.seen : 0,
    gid: sid(x.gid),
    series: sid(x.series),
    ...(sid(x.venueId) ? { venueId: sid(x.venueId) } : {}),
  };
}

function eventOf(h: Happening, city: string, pending: boolean, space: SolaSpace | null): SolaEvent {
  const extra = h.body;
  return {
    id: h.ref,
    polis: city,
    host: h.host,
    title: h.body.title,
    about: h.body.about,
    start: h.body.start,
    end: h.body.end,
    tz: str(extra.tz, 64),
    place: h.body.place,
    ...(typeof extra.space === "string" && extra.space ? { spaceId: extra.space } : {}),
    ...(typeof extra.link === "string" && extra.link ? { link: extra.link } : {}),
    ...(Array.isArray(extra.agenda) && extra.agenda.length > 0
      ? {
          agenda: extra.agenda.map((a) => ({ at: a.at, title: a.title, who: a.who })).sort((a, b) => a.at - b.at),
        }
      : {}),
    scope: (extra.scope ?? "public") satisfies SolaScope,
    review: h.standing === "pending" ? "" : h.standing === "declined" ? "no" : "ok",
    state: h.standing === "cancelled" || extra.cancelled === true || extra.state === "cancelled" ? "cancelled" : "upcoming",
    stateFrom: str(extra.stateFrom, 40),
    src: sourceOf(extra.src),
    srcHosts: cleanHosts(extra.srcHosts),
    trash: h.binned !== undefined,
    plan: extra.plan !== undefined && extra.plan >= 1 ? extra.plan : null,
    image: https(extra.image),
    tags: cleanEventTags(extra.tags),
    pending,
    space,
  };
}

function spacesByEvent(folded: FoldedSpaces): (ref: string) => SolaSpace | null {
  const by = new Map<string, CityHold[]>();
  for (const h of folded.holds) if (h.ref !== "") by.set(h.ref, [...(by.get(h.ref) ?? []), h]);
  return (ref) => {
    const holds = by.get(ref);
    const st = holds ? eventSpaceStatus({ spaces: folded.spaces, holds }, ref) : undefined;
    if (!st || (st.rule === "direct" && st.standing !== "no")) return null;
    return { name: st.spaceName, standing: st.standing, why: st.why ?? "", ...(st.lost ? { lost: true as const } : {}) };
  };
}

const spaceHolds = (e: SolaEvent): boolean => e.space !== null && e.space.standing !== "ok";
const goesOut = (e: SolaEvent): boolean => !e.src && e.state !== "cancelled" && !e.trash;

function resolveRemoteSpace(
  x: SolaRemote,
  rule: SolaRule,
  spaces: readonly { readonly id: string; readonly name: string }[],
): { readonly space?: string; readonly place: string } {
  const byId = new Map(spaces.map((sp) => [sp.id, sp]));
  const byName = new Map<string, { readonly id: string; readonly name: string }>();
  for (const sp of spaces) {
    const k = placeKey(sp.name);
    if (k && !byName.has(k)) byName.set(k, sp);
  }
  if (x.venueId) {
    const entry = Object.entries(rule.venues).find(([, vid]) => vid === x.venueId);
    if (entry) {
      const mappedKey = placeKey(entry[0]);
      const sp = byId.get(entry[0]) ?? byId.get(mappedKey) ?? byName.get(mappedKey);
      if (sp) return { space: sp.id, place: sp.name };
    }
  }
  const pk = placeKey(x.place);
  if (pk) {
    const sp = byName.get(pk);
    if (sp) return { space: sp.id, place: sp.name };
  }
  return { place: x.place };
}

function snapshot(
  x: SolaRemote,
  now: number,
  rule: SolaRule,
  spaces: readonly { readonly id: string; readonly name: string }[],
): EventBody & Record<string, unknown> {
  const start = x.start;
  const title = (x.title || FROM).trim().slice(0, 80) || FROM;
  const resolved = resolveRemoteSpace(x, rule, spaces);
  const groupLabel = (x.group.nickname || x.group.name).slice(0, 200);
  const fallback = groupLabel || FROM;
  const hosts = resolvedHostsOf(x.hosts, fallback);
  const hostLabel = (x.host || hosts[0]?.name || fallback).slice(0, 200);
  const tags = cleanEventTags(x.tags);
  return {
    title,
    start,
    end: x.end ?? start + EVENT_SPAN_MS,
    place: resolved.place.slice(0, 120),
    ...(resolved.space ? { space: resolved.space } : {}),
    about: x.about.slice(0, 4000),
    ...(x.tz ? { tz: x.tz.slice(0, 64) } : {}),
    ...(x.plan != null ? { plan: x.plan } : {}),
    ...(x.image ? { image: x.image } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(hosts.length ? { srcHosts: hosts.map((h) => ({ ...h })) } : {}),
    src: {
      from: FROM,
      id: x.id,
      url: x.url.slice(0, 2000),
      group: groupLabel,
      host: hostLabel,
      seen: now,
      ...(x.group.id ? { gid: x.group.id } : {}),
      ...(x.series ? { series: x.series } : {}),
      ...(x.venueId ? { venueId: x.venueId } : {}),
    },
  };
}

const takenKey = (sid: string): string => `sola-${sid}`;

function want(e: SolaEvent, rule: SolaRule, picks: SolaPicks): "publish" | "unlist" | "cancel" | "hold" {
  if (e.src) return "hold";
  if (e.state === "cancelled" || e.trash) return "cancel";
  if (!e.polis || e.scope !== "public" || e.review !== "ok" || e.space?.standing === "no") return "unlist";
  if (rule.policy === "off") return "hold";
  if (picks.host === false || !(picks.city ?? rule.policy === "auto")) return "unlist";
  return spaceHolds(e) ? "hold" : "publish";
}

type Outgoing = CallInput<"svc.sola", "push">["event"];

function clockIn(ms: number, tz: string): string {
  const zone = (() => {
    if (!tz) return "UTC";
    try {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      return tz;
    } catch {
      return "UTC";
    }
  })();
  const parts = new Intl.DateTimeFormat("en", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(ms);
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}:${m}`;
}

function outgoing(e: SolaEvent, kind: string, venue: string | undefined, via = ""): Outgoing {
  const lines: string[] = [];
  const trimmedAbout = e.about.trim();
  if (trimmedAbout) lines.push(trimmedAbout);
  if (e.agenda && e.agenda.length > 0) {
    lines.push(e.agenda.map((a) => `${clockIn(a.at, e.tz)} ${a.title}${a.who ? ` · ${a.who}` : ""}`).join("\n"));
  }
  const meetingLink = e.link && HTTP.test(e.link) ? e.link : "";
  if (meetingLink && !trimmedAbout.includes(meetingLink)) lines.push(meetingLink);
  const backlink = via && HTTPS.test(via) ? `${via.replace(/\/$/, "")}/events/${recordSlug(e.id, e.title)}` : "";
  if (backlink) lines.push(backlink);
  const place = e.place.trim().slice(0, 120);
  const tags = e.tags ?? [];
  return {
    title: e.title,
    about: lines.join("\n\n").slice(0, 4000),
    start: e.start,
    ...(e.end !== null && e.end > e.start ? { end: e.end } : {}),
    ...(e.tz ? { tz: e.tz } : {}),
    ...(kind ? { kind } : {}),
    ...(tags.length > 0 ? { tags: [...tags] } : {}),
    ...(place ? { place } : {}),
    ...(venue ? { venue } : {}),
    ...(backlink ? { url: backlink } : {}),
    ...(e.image && IMAGE.test(e.image) ? { image: e.image } : {}),
  };
}

function markOf(out: Outgoing): string {
  let h = 0;
  for (const ch of JSON.stringify(out)) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

function remoteOf(x: Record<string, unknown>, group: string): SolaRemote | undefined {
  const s = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
  const id = s(x.id, 80);
  const start = Number(x.start);
  if (!SID.test(id) || !Number.isSafeInteger(start)) return undefined;
  const end = Number(x.end);
  const groupId = s(x.groupId, 80) || group;
  const groupName = s(x.groupName, 120) || groupId;
  const groupNickname = s(x.groupNickname, 120) || groupName;
  const plan = typeof x.plan === "number" && Number.isSafeInteger(x.plan) && x.plan >= 1 ? x.plan : null;
  const hosts = cleanHosts(x.hosts, groupNickname);
  return {
    id,
    title: s(x.title, 120),
    about: s(x.about, 4000),
    start,
    end: Number.isSafeInteger(end) && end > start ? end : null,
    tz: s(x.tz, 64),
    place: s(x.place, 200),
    ...(typeof x.venueId === "string" && SID.test(x.venueId) ? { venueId: x.venueId } : {}),
    url: https(x.url),
    external: s(x.external, 500),
    host: s(x.host, 120),
    group: { id: groupId, name: groupName, nickname: groupNickname },
    series: s(x.series, 80),
    cancelled: x.status === "cancelled",
    image: https(x.image),
    plan,
    hosts,
    ...(Array.isArray(x.tags) ? { tags: cleanRemoteTags(x.tags) } : {}),
    full: x.full === true,
  };
}

function remoteGroupOf(raw: Record<string, unknown>): Group {
  const s = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
  const publish: Publish = raw.publish === "everyone" || raw.publish === "member" || raw.publish === "manager" ? raw.publish : "everyone";
  const venues = Array.isArray(raw.venues)
    ? raw.venues
        .filter((v): v is Record<string, unknown> => Boolean(v) && typeof v === "object")
        .map((v) => ({ id: s(v.id, 80), name: s(v.name, 120) }))
        .filter((v) => v.id !== "")
    : [];
  const tags = Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string" && t.length <= 60).slice(0, 40) : [];
  return {
    id: s(raw.id, 80),
    name: s(raw.name, 120),
    nickname: s(raw.nickname, 120) || s(raw.name, 120),
    image: https(raw.image),
    publish,
    approval: raw.approval === true,
    count: typeof raw.count === "number" && Number.isSafeInteger(raw.count) ? raw.count : null,
    timezone: s(raw.timezone, 64),
    venues,
    tags,
  };
}

interface Read {
  readonly city: City;
  readonly coordinators: ReadonlySet<string>;
  readonly reviewers: ReadonlySet<string>;
  readonly hosting: ReadonlySet<string>;
  readonly world: ReadonlyMap<string, SolaEvent>;
  readonly bodies: ReadonlyMap<string, EventBody & Record<string, unknown>>;
  readonly bind: SolaBind | null;
  readonly rule: SolaRule;
  readonly picks: ReadonlyMap<string, readonly Item<{ send: boolean; venue?: string; kind?: string }>[]>;
  readonly follows: readonly SolaFollow[];
  readonly skips: ReadonlySet<string>;
  readonly autos: ReadonlyMap<string, SolaGrant>;
  readonly links: ReadonlyMap<string, string>;
  readonly status: SolaStatus | null;
  readonly sent: ReadonlyMap<string, SolaSent & { readonly mark?: string }>;
  readonly senders: ReadonlyMap<string, string>;
  readonly binned: readonly SolaEvent[];
  readonly spaces: readonly { readonly id: string; readonly name: string }[];
}

interface Login {
  readonly on: boolean;
  readonly broken: boolean;
  readonly account: SolaAccount | null;
}

const NO_RULE: SolaRule = { rec: "", policy: "auto", kind: "other", venues: {}, names: {} };
const NO_PICKS: SolaPicks = { host: null, city: null, venue: null, kind: null, pending: false };
const groupOf = (id: string, b: { name?: string; nickname?: string }) => ({
  id,
  name: b.name ?? "",
  nickname: b.nickname || b.name || id,
});

function newest<T>(items: readonly Item<T>[], ok: (by: string) => boolean): Map<string, Item<T>> {
  const out = new Map<string, Item<T>>();
  for (const item of items) if (ok(item.by) && !out.has(item.key)) out.set(item.key, item);
  return out;
}

const EMPTY_LAYER: SolaLayer = {
  city: null,
  me: "",
  reviewer: false,
  coordinator: false,
  reviewers: new Set(),
  residents: [],
  served: false,
  events: new Map(),
  bind: null,
  rule: NO_RULE,
  picks: new Map(),
  follows: [],
  skips: new Set(),
  autos: new Map(),
  accounts: [],
  status: null,
  spaces: [],
};

const same = sameData;

function keptMap<V>(was: ReadonlyMap<string, V>, next: ReadonlyMap<string, V>): ReadonlyMap<string, V> {
  const out = new Map<string, V>();
  let changed = was.size !== next.size;
  for (const [key, value] of next) {
    const had = was.get(key);
    const keep = had !== undefined && same(had, value);
    out.set(key, keep ? had : value);
    if (!keep) changed = true;
  }
  return changed ? out : was;
}

function keptLayer(was: SolaLayer, next: SolaLayer): SolaLayer {
  const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
  const layer: SolaLayer = {
    city: keep(was.city, next.city),
    me: next.me,
    reviewer: next.reviewer,
    coordinator: next.coordinator,
    reviewers: keep(was.reviewers, next.reviewers),
    residents: keep(was.residents, next.residents),
    served: next.served,
    events: keptMap(was.events, next.events),
    bind: keep(was.bind, next.bind),
    rule: keep(was.rule, next.rule),
    picks: keptMap(was.picks, next.picks),
    follows: keep(was.follows, next.follows),
    skips: keep(was.skips, next.skips),
    autos: keptMap(was.autos, next.autos),
    accounts: keep(was.accounts, next.accounts),
    status: keep(was.status, next.status),
    spaces: keep(was.spaces ?? [], next.spaces ?? []),
  };
  return (Object.keys(layer) as (keyof SolaLayer)[]).every((k) => layer[k] === was[k]) ? was : layer;
}

type LayerPart = Omit<SolaCommandOps, "readLayer" | "readBoard" | "save" | "choose"> & {
  refresh(): Promise<void>;
  readonly layer: Source<SolaLayer>;
  readLayer(): Promise<SolaLayer>;
};

export function layerOf(ctx: Ctx): LayerPart {
  let lastLayer: SolaLayer = EMPTY_LAYER;
  let read: Read | undefined;
  const loginCell = cell<Login | undefined>(undefined);
  let askLogin = true;
  let askingLogin: Promise<void> | undefined;
  const sending = new Set<string>();

  const solaClient = createServiceClient(ctx, "svc.sola");
  const me = (): string => ctx.city.now().me ?? "";
  const here = (cid: string): boolean => read !== undefined && cid === read.city.did;
  const reviews = (cid: string, who: string = me()): boolean => here(cid) && who !== "" && (read?.reviewers.has(who) ?? false);
  const manages = (cid: string, who: string = me()): boolean => here(cid) && who !== "" && (read?.coordinators.has(who) ?? false);
  const bindOf = (cid: string): SolaBind | null => (here(cid) ? (read?.bind ?? null) : null);
  const ruleOf = (cid: string): SolaRule => (here(cid) ? (read?.rule ?? NO_RULE) : NO_RULE);
  const autos = (cid: string): ReadonlyMap<string, SolaGrant> => (here(cid) ? (read?.autos ?? new Map()) : new Map());
  const picksOf = (r: Read, e: SolaEvent): SolaPicks => {
    const out: { -readonly [K in keyof SolaPicks]: SolaPicks[K] } = { ...NO_PICKS };
    for (const p of r.picks.get(e.id) ?? []) {
      if (p.by === e.host) {
        out.host = p.body.send;
        out.pending = p.pending;
      }
      if (e.polis === r.city.did && r.reviewers.has(p.by)) {
        out.city = p.body.send;
        if (typeof p.body.venue === "string") out.venue = p.body.venue;
        if (typeof p.body.kind === "string") out.kind = p.body.kind;
      }
    }
    return out;
  };
  const mustReview = (c: SolaCity): void => {
    if (!reviews(c.id)) throw new Error(REVIEWERS_ONLY);
  };
  const mustManage = (c: SolaCity): void => {
    if (!manages(c.id)) throw new Error(COORDINATORS_ONLY);
  };
  const mustServe = (): NonNullable<Ctx["svc.sola"]> => {
    const sola = solaClient.bridge();
    if (!sola) throw new Error(SERVICE_MISSING);
    return sola;
  };

  const accountsOf = (r: Read): SolaAccountRow[] => {
    const by = new Map<string, { id: string; name: string; image: string; url: string; n: number; last: number }>();
    for (const e of r.world.values()) {
      if (e.src?.from !== FROM) continue;
      const x = e.srcHosts.find((h) => h.own && h.id);
      if (!x) continue;
      const a = by.get(x.id) ?? { id: x.id, name: x.name, image: x.image, url: x.url, n: 0, last: Number.NEGATIVE_INFINITY };
      a.n += 1;
      if (e.start >= a.last) Object.assign(a, { name: x.name, image: x.image, url: x.url, last: e.start });
      by.set(x.id, a);
    }
    return [...by.values()]
      .map(({ last: _last, ...a }): SolaAccountRow => ({ ...a, who: r.links.get(a.id) ?? "" }))
      .sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  };

  const snapshotOf = (r: Read): SolaLayer => {
    const who = me();
    const picks = new Map<string, SolaPicks>();
    for (const e of r.world.values()) if (r.picks.has(e.id)) picks.set(e.id, picksOf(r, e));
    const sees = who !== "" && (r.reviewers.has(who) || r.hosting.has(who));
    return {
      city: { id: r.city.did, name: r.city.label },
      me: who,
      reviewer: who !== "" && r.reviewers.has(who),
      coordinator: who !== "" && r.coordinators.has(who),
      reviewers: r.reviewers,
      residents: [...r.city.residents],
      served: solaClient.status().ready,
      events: r.world,
      bind: sees || r.bind === null ? r.bind : { ...r.bind, account: null },
      rule: r.rule,
      picks,
      follows: r.follows,
      skips: r.skips,
      autos: r.autos,
      accounts: accountsOf(r),
      status: sees || r.status === null ? r.status : { ...r.status, account: null },
      spaces: r.spaces,
    };
  };

  const cityDid = ctx.city.now().did;
  const records = ctx.projections.register(solaLayerUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const syncLogin = (): void => {
    const sola = solaClient.bridge();
    if (!sola) {
      askLogin = true;
      if (loginCell.getSnapshot() !== undefined) loginCell.set(undefined);
      return;
    }
    if (!askLogin || askingLogin) return;
    askLogin = false;
    const p = sola
      .call("state", {})
      .then(
        (st): void => {
          const a = st.account;
          const next: Login = {
            on: st.on === true,
            broken: st.broken === true,
            account: a
              ? {
                  id: String(a.id ?? ""),
                  name: String(a.name ?? ""),
                  ...(typeof a.address === "string" && a.address !== "" ? { address: a.address } : {}),
                }
              : null,
          };
          if (!same(next, loginCell.getSnapshot())) loginCell.set(next);
        },
        () => undefined,
      )
      .finally(() => {
        if (askingLogin === p) askingLogin = undefined;
      });
    askingLogin = p;
  };

  const layer = derive(
    [records, records.status, ctx.city.source, loginCell, solaClient.source],
    (slice, statusObj, city, login, solaAccess): SolaLayer => {
      if (!statusObj.ready) return lastLayer;
      const to = city.did;
      const coordinators = new Set(city.holders.coordinator);
      const reviewers = new Set([...city.holders.coordinator, ...city.holders.curator]);
      const { held, binds, rules, picks, follows, skips, grants, accounts, sent, hosts, reviewsSigned, trash } = slice;
      const folded = slice.spaces(city);
      const spaces = folded.spaces.map((sp) => ({ id: sp.id, name: sp.name }));
      const calendar = slice.calendar(city);
      const spaceOf = spacesByEvent(folded);
      const hosting = new Set(calendar.flatMap((h) => h.hosts ?? [h.host]));
      const pending = new Set(held.filter((e) => e.pending).map((e) => `${e.by}~${e.key}`));
      const world = new Map<string, SolaEvent>();
      const binned: SolaEvent[] = [];
      const bodies = new Map<string, EventBody & Record<string, unknown>>();
      for (const h of calendar) {
        const e = eventOf(h, to, pending.has(h.ref), spaceOf(h.ref));
        if (e.trash) {
          binned.push(e);
          continue;
        }
        world.set(h.ref, e);
        bodies.set(h.ref, h.body as EventBody & Record<string, unknown>);
      }

      const b = binds.find((x) => coordinators.has(x.by));
      const bind: SolaBind | null =
        b?.body.on && b.body.group !== ""
          ? {
              rec: b.cid,
              by: b.by,
              at: b.at,
              group: groupOf(b.body.group, b.body),
              account: b.body.account ? { id: b.body.account.id, name: b.body.account.name } : null,
              via: b.body.via ?? "",
            }
          : null;

      const r = rules.find((x) => reviewers.has(x.by));
      const rule: SolaRule = r
        ? {
            rec: r.cid,
            policy: r.body.policy,
            kind: r.body.kind || "other",
            venues: Object.fromEntries(r.body.venues.map((v) => [v.place, v.id])),
            names: Object.fromEntries(r.body.venues.filter((v) => v.name !== "").map((v) => [v.id, v.name])),
          }
        : NO_RULE;

      const byEvent = new Map<string, Item<{ send: boolean; venue?: string; kind?: string }>[]>();
      for (const p of [...picks].reverse()) byEvent.set(p.key, [...(byEvent.get(p.key) ?? []), p]);

      const followed = [...newestByReviewers(city, follows).values()]
        .sort((x, y) => x.at - y.at)
        .map(
          (f): SolaFollow => ({
            group: groupOf(f.key, f.body),
            on: f.body.on,
            tags: [...(f.body.tags ?? [])],
            rec: f.cid,
            at: f.at,
          }),
        )
        .filter((f) => f.on);

      const granted = new Map<string, SolaGrant>();
      for (const [gid, g] of newestByReviewers(city, grants)) {
        const on = g.body.on && typeof g.body.key === "string" && g.body.key !== "" && DAY.test(g.body.since ?? "");
        granted.set(gid, {
          id: g.cid,
          by: g.by,
          at: g.at,
          on,
          auto: on ? { key: g.body.key as string, since: g.body.since as string, weekly: g.body.weekly !== false } : null,
          tags: [...(g.body.tags ?? [])],
          host: g.body.host ?? "",
          group: groupOf(gid, g.body),
        });
      }

      const links = new Map<string, string>();
      for (const [id, a] of newest(accounts, (by) => reviewers.has(by)))
        if (a.body.on && a.body.from === FROM && a.body.who !== "") links.set(id, a.body.who);

      const host = hosts[0];
      const standing = new Map<string, SolaSent & { readonly mark?: string }>();
      for (const x of sent) if ((x.by === to || reviewers.has(x.by)) && !standing.has(x.key)) standing.set(x.key, { ...x.body });
      const events: Record<string, SolaSent> = {};
      for (const [key, body] of standing) {
        const { mark: _mark, ...shown } = body;
        events[key] = shown;
      }
      const served = solaAccess.ready;
      const status: SolaStatus | null =
        served || host || standing.size > 0
          ? {
              on: served || host !== undefined,
              here: true,
              broken: login ? !login.on || login.broken : (host?.body.broken ?? false),
              account: login?.account ?? (host?.body.account ? { ...host.body.account } : null),
              host: host?.body.host ?? "",
              events,
              auto: host?.body.auto ? { ...host.body.auto } : null,
            }
          : null;

      const senders = new Map<string, string>();
      const acts = new Map<string, { by: string; at: number }>();
      const act = (key: string, by: string, at: number): void => {
        const had = acts.get(key);
        if (!had || at > had.at) acts.set(key, { by, at });
      };
      for (const x of reviewsSigned) if (reviewers.has(x.by)) act(x.key, x.by, x.at);
      for (const p of picks) if (reviewers.has(p.by)) act(p.key, p.by, p.at);
      for (const x of trash) if (reviewers.has(x.by)) act(x.key, x.by, x.at);
      for (const e of [...world.values(), ...binned]) {
        const who = acts.get(e.id)?.by ?? (reviewers.has(e.host) ? e.host : undefined);
        if (who !== undefined) senders.set(e.id, who);
      }

      read = {
        city,
        coordinators,
        reviewers,
        hosting,
        world,
        bodies,
        bind,
        rule,
        picks: byEvent,
        follows: followed,
        skips: new Set(newest(skips, (by) => reviewers.has(by) || by === to).keys()),
        autos: granted,
        links,
        status,
        sent: standing,
        senders,
        binned,
        spaces,
      };
      lastLayer = keptLayer(lastLayer, snapshotOf(read));
      return lastLayer;
    },
  );

  let sendingRun: Promise<void> | undefined;
  let sendingQueued = false;
  const scheduleSendDue = (): void => {
    if (sendingRun) {
      sendingQueued = true;
      return;
    }
    const run = (async () => {
      do {
        sendingQueued = false;
        await sendDue();
      } while (sendingQueued);
    })().finally(() => {
      if (sendingRun === run) sendingRun = undefined;
    });
    sendingRun = run;
  };

  const load = async (): Promise<void> => {
    await localReady(records);
    syncLogin();
    layer.getSnapshot();
    scheduleSendDue();
  };
  const reload = (): void => void load().catch(() => undefined);

  const stopRecords = records.subscribe(reload);
  const stopCity = ctx.city.source.subscribe(reload);
  const stopServices = solaClient.source.subscribe(() => {
    askLogin = true;
    reload();
  });
  ctx.effect(
    () => () => {
      stopRecords();
      stopCity();
      stopServices();
    },
    "sola.layer",
  );
  void localReady(records).then(reload, () => undefined);

  const fresh = async (): Promise<Read | undefined> => {
    await localReady(records);
    layer.getSnapshot();
    return read;
  };
  const eventIn = (r: Read | undefined, id: string): SolaEvent | undefined => r?.world.get(id) ?? r?.binned.find((x) => x.id === id);

  const send = async (id: string, by: "hand" | "self", novenue = false): Promise<boolean> => {
    const r = await fresh();
    const sola = solaClient.bridge();
    if (!r || !sola || sending.has(id)) return false;
    if (by === "self" && r.senders.get(id) !== me()) return false;
    const e = eventIn(r, id);
    if (!e) return false;
    const b = bindOf(e.polis);
    if (!b) return false;
    const rule = ruleOf(e.polis);
    const picks = picksOf(r, e);
    const was = r.sent.get(e.id);
    if (by === "self" && was === undefined && r.bodies.get(e.id)?.v02 !== undefined) return false;
    const what = want(e, rule, picks);
    const autoKind = inferSolaKind(e.title, e.tags ?? []);
    const fallbackKind = rule.kind && rule.kind !== "other" ? rule.kind : "";
    const kind = picks.kind || autoKind || fallbackKind;
    const spaceName = e.spaceId ? r.spaces.find((sp) => sp.id === e.spaceId)?.name : undefined;
    const matchedVenue =
      rule.venues[placeKey(e.place)] ||
      (e.spaceId ? rule.venues[e.spaceId] || (spaceName ? rule.venues[placeKey(spaceName)] : undefined) : undefined) ||
      undefined;
    const venue = picks.venue === null ? matchedVenue : picks.venue || undefined;
    const mark = markOf(outgoing(e, kind, venue, b.via));
    const out = outgoing(e, kind, novenue ? undefined : venue, b.via);
    const live = was?.id !== undefined && (was.state === "sent" || was.state === "pending");
    let next: (SolaSent & { mark?: string }) | undefined;
    if (what === "publish") {
      if (by === "self" && (was?.state === "failed" || (live && was?.mark === mark))) return false;
    } else if (what === "unlist" || what === "cancel") {
      if (!live) return false;
    } else return false;
    sending.add(e.id);
    try {
      if (what === "publish") {
        const done = await sola.call("push", { group: b.group.id, event: out, ...(was?.id ? { id: was.id } : {}) });
        const id = String(done.id ?? "");
        next = {
          state: done.status === "pending" ? "pending" : "sent",
          ...(id ? { id } : {}),
          ...(typeof done.url === "string" && done.url ? { url: done.url.slice(0, 500) } : {}),
          at: ctx.clock.now(),
          mark,
        };
      } else {
        await sola.call("cancel", { id: was?.id ?? "" });
        next = {
          state: what === "cancel" ? "cancelled" : "unlisted",
          ...(was?.id ? { id: was.id } : {}),
          ...(was?.url ? { url: was.url } : {}),
          at: ctx.clock.now(),
        };
      }
    } catch (err) {
      const failure = classifyServiceFailure(err, { dispatched: true });
      const word = failure.word;
      if (word === "offline" || word === "timeout" || failure.kind === "preflight_offline") throw err;
      askLogin = true;
      const message = err instanceof Error ? err.message : String(err);
      const detail = String((err as { detail?: unknown }).detail ?? message);
      const said = (word === "refused" ? detail : message).slice(0, 400);
      next = {
        state: "failed",
        ...(was?.id ? { id: was.id } : {}),
        ...(was?.url ? { url: was.url } : {}),
        at: ctx.clock.now(),
        ...(failure.kind === "auth_expired" || /sign/i.test(detail) ? { why: "auth" } : {}),
        said,
      };
      throw err;
    } finally {
      sending.delete(e.id);
      if (next) await Sent.put(ctx.store, { key: e.id, to: e.polis, body: next });
    }
    return true;
  };

  const sendDue = async (): Promise<void> => {
    const r = read;
    const who = me();
    if (!r || who === "" || !solaClient.status().ready || !r.reviewers.has(who)) return;
    let signed = false;
    for (const id of [...r.world.keys(), ...r.binned.map((e) => e.id)]) {
      if (r.senders.get(id) !== who) continue;
      signed =
        (await send(id, "self").catch((err: unknown) => {
          const failure = classifyServiceFailure(err, { dispatched: true });
          return failure.word !== "offline" && failure.word !== "timeout" && failure.kind !== "preflight_offline";
        })) || signed;
    }
    if (signed) {
      await localReady(records);
      layer.getSnapshot();
    }
  };

  const putAuto = async (c: SolaCity, f: SolaFollow, on: false): Promise<void> => {
    await Autos.put(ctx.store, { key: f.group.id, to: c.id, body: { name: f.group.name, nickname: f.group.nickname, on } });
  };
  const tagOk = (t: string): boolean => t.length >= 1 && t.length <= 60 && !/\p{Cc}/u.test(t);

  return {
    layer,
    async readLayer() {
      await localReady(records);
      return layer.getSnapshot();
    },
    async setRule(c, patch) {
      mustReview(c);
      const cur = ruleOf(c.id);
      const venues = patch.venues ?? cur.venues;
      const names = patch.names ?? cur.names;
      await Rules.put(ctx.store, {
        key: "rule",
        to: c.id,
        body: {
          policy: patch.policy ?? cur.policy,
          kind: patch.kind ?? cur.kind,
          venues: Object.entries(venues).map(([place, id]) => ({ place, id, name: names[id] ?? "" })),
        },
      });
      await load();
    },
    async pick(e, on, extra = {}) {
      const who = me();
      const isReviewer = reviews(e.polis, who);
      const isHost = who !== "" && who === e.host;
      if (!isReviewer && !isHost) throw new Error(REVIEWERS_ONLY);
      if (!isReviewer && (extra.venue !== undefined || extra.kind !== undefined)) throw new Error(REVIEWERS_ONLY);
      await Picks.put(ctx.store, {
        key: e.id,
        to: e.polis,
        body: {
          send: on,
          ...(extra.venue === undefined ? {} : { venue: extra.venue }),
          ...(extra.kind === undefined ? {} : { kind: extra.kind }),
        },
      });
      await load();
    },
    async bindGroup(c, group, account, via) {
      mustManage(c);
      await Binds.put(ctx.store, {
        key: "bind",
        to: c.id,
        body: {
          group: group.id,
          on: true,
          name: group.name,
          nickname: group.nickname,
          ...(account ? { account: { id: account.id, name: account.name } } : {}),
          ...(via ? { via } : {}),
        },
      });
      await load();
    },
    async unbindGroup(c) {
      mustManage(c);
      const cur = bindOf(c.id);
      await Binds.put(ctx.store, { key: "bind", to: c.id, body: { group: cur?.group.id ?? "", on: false } });
      await load();
    },
    async follow(c, group, on) {
      mustReview(c);
      await Follows.put(ctx.store, { key: group.id, to: c.id, body: { name: group.name, nickname: group.nickname, on } });
      await load();
    },
    async unfollow(c, f) {
      mustReview(c);
      if (autos(c.id).get(f.group.id)?.auto) await putAuto(c, f, false);
      await Follows.put(ctx.store, { key: f.group.id, to: c.id, body: { name: f.group.name, nickname: f.group.nickname, on: false } });
      await load();
    },
    async skip(c, ids) {
      mustReview(c);
      for (const id of ids) if (SID.test(id)) await Skips.put(ctx.store, { key: id, to: c.id, body: {} });
      await load();
    },
    async take(c, list, enrich = false) {
      mustReview(c);
      const rule = ruleOf(c.id);
      const spaces = here(c.id) ? (read?.spaces ?? []) : [];
      const sola = enrich ? solaClient.bridge() : undefined;
      for (const x of list) {
        if (!SID.test(x.id)) continue;
        let next = x;
        if (sola && !x.full) {
          try {
            const got = await sola.call("event", { id: x.id });
            if (got.event && !got.gone) {
              const full = remoteOf(got.event, x.group.id);
              if (full) next = { ...x, ...full, group: full.group.id ? full.group : x.group };
            }
          } catch {}
        }
        await Events.put(ctx.store, { key: takenKey(next.id), to: c.id, body: snapshot(next, ctx.clock.now(), rule, spaces) });
      }
      await load();
    },
    async follow2(c, fixes) {
      mustReview(c);
      const mine = me();
      for (const [e, d] of fixes) {
        const body = read?.bodies.get(e.id);
        if (!body || e.host !== mine) throw new Error(REVIEWERS_ONLY);
        const { cancelled, restore, ...edit } = d;
        const next: Record<string, unknown> = { ...body };
        if (cancelled) Object.assign(next, { cancelled: true, stateFrom: FROM });
        else {
          if (restore) Object.assign(next, { cancelled: false, stateFrom: FROM });
          const fallback = (e.src?.group || FROM).slice(0, 200);
          for (const [k, v] of Object.entries(edit)) {
            if (v === null || v === undefined) delete next[k];
            else if (k === "srcHosts") {
              const hosts = resolvedHostsOf(v, fallback);
              next[k] = hosts.map((h) => ({ ...h }));
              if (next.src && typeof next.src === "object" && hosts[0]?.name) {
                next.src = { ...(next.src as Record<string, unknown>), host: hosts[0].name.slice(0, 200) };
              }
            } else next[k] = v;
          }
          if (next.end === undefined) next.end = (next.start as number) + EVENT_SPAN_MS;
        }
        await Events.put(ctx.store, { key: e.id.slice(e.host.length + 1), to: c.id, body: next as EventBody });
      }
      await load();
    },
    async autoOn(c, f, settings) {
      mustReview(c);
      if (!DAY.test(settings.since)) throw new Error("Enter a start date first.");
      await Autos.put(ctx.store, {
        key: f.group.id,
        to: c.id,
        body: {
          name: f.group.name,
          nickname: f.group.nickname,
          on: true,
          key: c.id,
          since: settings.since,
          weekly: settings.weekly,
          tags: [...new Set(settings.tags.filter(tagOk))].slice(0, 8),
        },
      });
      await load();
    },
    async autoOff(c, f) {
      mustReview(c);
      await putAuto(c, f, false);
      await load();
    },
    async resolveWho(c, raw) {
      const trimmed = raw.trim();
      if (trimmed === "") return undefined;
      const view = ctx.city.source.getSnapshot();
      if (trimmed.startsWith("did:")) {
        if (!isValidLinkDid(trimmed)) return undefined;
        const resolved = resolveCityDid(view, trimmed);
        return resolved !== c.id && isValidLinkDid(resolved) ? resolved : undefined;
      }
      const hasSettledSeats = view.seatDids !== undefined && Object.keys(view.seatDids).length > 0;
      const [held, invites, releases] = await Promise.all([
        ctx.store.query({ to: c.id, type: "garden/name" }).catch(() => []),
        hasSettledSeats ? ctx.store.query({ to: c.id, type: "id/invite" }).catch(() => []) : Promise.resolve([]),
        hasSettledSeats ? ctx.store.query({ to: c.id, type: SEAT_RELEASE_TYPE }).catch(() => []) : Promise.resolve([]),
      ]);
      const handles = new Map<string, string>();
      const atBy = new Map<string, number>();
      for (const r of held) {
        if (r.header.body === null) continue;
        const by = resolveCityDid(view, r.header.by);
        const at = Number(r.header.at);
        const prev = atBy.get(by);
        if (prev !== undefined && prev >= at) continue;
        atBy.set(by, at);
        handles.set(by, r.header.key);
      }
      for (const [did, name] of Object.entries(view.openSeats ?? {})) {
        if (![...handles.values()].includes(name)) handles.set(did, name);
      }
      if (hasSettledSeats && view.seatDids) {
        const released = new Set(releases.map((r) => `${r.header.key}\u0000${r.header.by}`));
        const sortedInvites = [...invites].sort(
          (a, b) => Number(a.header.at) - Number(b.header.at) || a.cid.toString().localeCompare(b.cid.toString()),
        );
        for (const inv of sortedInvites) {
          const name = reservedNameOf(inv.header.key);
          if (!name) continue;
          const cid = inv.cid.toString();
          const person = view.seatDids[seatDid(cid)];
          if (!person || released.has(`${cid}\u0000${person}`)) continue;
          if (!handles.has(person) && ![...handles.values()].includes(name)) handles.set(person, name);
        }
      }
      const byHandle = new Map<string, string>();
      for (const [did, h] of handles) {
        const clean = h.trim().replace(/^@+/, "").toLowerCase();
        if (clean !== "") byHandle.set(clean, did);
      }
      const candidates = new Set<string>([...handles.keys(), ...view.residents]);
      const slugged = resolvePersonSlug(trimmed, candidates, {
        handleOf: (did) => handles.get(did),
        didOfHandle: (h) => byHandle.get(h),
      });
      const resolved = slugged ?? byHandle.get(trimmed.replace(/^@+/, "").toLowerCase());
      if (!resolved) return undefined;
      const finalDid = resolveCityDid(view, resolved);
      return finalDid !== c.id && isValidLinkDid(finalDid) ? finalDid : undefined;
    },
    async linkAccount(c, a, who) {
      mustReview(c);
      const trimmed = who.trim();
      if (!isValidLinkDid(trimmed) || trimmed === c.id) throw new Error("Enter a valid resident DID or @handle.");
      await Accounts.put(ctx.store, { key: a.id, to: c.id, body: { from: FROM, who: trimmed, on: true } });
      await load();
    },
    async unlinkAccount(c, a) {
      mustReview(c);
      await Accounts.put(ctx.store, { key: a.id, to: c.id, body: { from: FROM, who: "", on: false } });
      await load();
    },

    async connectWallet(c) {
      const sola = mustServe();
      mustManage(c);
      const got = await sola.call("connect", {});
      const a = got.account;
      const account: SolaAccount | null = a
        ? {
            id: String(a.id ?? ""),
            name: String(a.name ?? ""),
            ...(typeof a.address === "string" && a.address !== "" ? { address: a.address } : {}),
          }
        : null;
      loginCell.set({ on: true, broken: false, account });
      const cur = bindOf(c.id);
      if (cur && account) {
        await Binds.put(ctx.store, {
          key: "bind",
          to: c.id,
          body: {
            group: cur.group.id,
            on: true,
            name: cur.group.name,
            nickname: cur.group.nickname,
            account: { id: account.id, name: account.name },
            ...(cur.via ? { via: cur.via } : {}),
          },
        });
      }
      askLogin = true;
      await load();
      return { account };
    },
    async requestCode(c, email) {
      const sola = mustServe();
      mustManage(c);
      await sola.call("code", { email: email.trim() });
    },
    async login(c, email, code) {
      const sola = mustServe();
      mustManage(c);
      const got = await sola.call("login", { email: email.trim(), code: code.trim() });
      const a = got.account;
      const account = a ? { id: String(a.id ?? ""), name: String(a.name ?? "") } : null;
      loginCell.set({ on: true, broken: false, account });
      askLogin = true;
      await load();
      return { account };
    },
    async logout(c) {
      const sola = mustServe();
      mustManage(c);
      await sola.call("logout", {});
      loginCell.set({ on: false, broken: false, account: null });
      askLogin = true;
      await load();
    },
    async retry(e, novenue = false) {
      mustServe();
      if (!reviews(e.polis)) throw new Error(REVIEWERS_ONLY);
      const x = eventIn(await fresh(), e.id);
      if (!x) throw new Error(NO_EVENT);
      const done = await send(x.id, "hand", novenue);
      if (!done && goesOut(x) && spaceHolds(x)) throw new Error(SPACE_FIRST);
      await load();
    },
    async pull(c, group, between, tags) {
      const sola = mustServe();
      if (!SID.test(group)) throw new Error("Check the Social Layer group link and enter it again.");
      const cleanTags = tags ? [...new Set(tags.filter(tagOk))].slice(0, 8) : [];
      const got = await sola.call("pull", {
        group,
        ...(between ? { from: between.from, to: between.to } : {}),
        ...(cleanTags.length > 0 ? { tags: cleanTags } : {}),
      });
      return got.events.map((x) => remoteOf(x, group)).filter((x): x is SolaRemote => x !== undefined && here(c.id));
    },
    async peek(_c, id) {
      const sola = mustServe();
      if (!SID.test(id)) return null;
      const got = await sola.call("event", { id });
      if (got.gone) return { id, gone: true };
      return got.event ? (remoteOf(got.event, "") ?? null) : null;
    },
    async group(_c, id) {
      const sola = mustServe();
      if (!SID.test(id)) return null;
      const got = await sola.call("group", { id });
      return got.group ? remoteGroupOf(got.group) : null;
    },
    async searchGroups(_c, query) {
      const sola = mustServe();
      const q = query.trim();
      if (q === "") return [];
      const got = await sola.call("search-groups", { query: q });
      return got.groups.map((g) => remoteGroupOf(g));
    },
    async accountGroups(_c, account) {
      const id = account?.id?.trim() ?? "";
      const name = account?.name?.trim() ?? "";
      if (id === "" && name === "") return [];
      const sola = mustServe();
      const got = await sola.call("user-groups", {
        ...(id !== "" ? { id } : {}),
        ...(name !== "" ? { name } : {}),
      });
      return got.groups.map(
        (g): MemberGroup => ({
          ...remoteGroupOf(g),
          role: typeof g.role === "string" && g.role !== "" ? g.role : "member",
        }),
      );
    },
    async refresh() {
      askLogin = true;
      await load();
    },
  };
}
