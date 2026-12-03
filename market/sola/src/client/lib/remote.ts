import type { SolaHost, SolaRemote } from "../../model.ts";
import type { SolaFace } from "../face.ts";
import type { Group, MemberGroup, Peeked, Publish } from "./sola.ts";

const API = "https://api.sola.day/api/v1";
const WEB = "https://sola.day";

const SID = /^[\w.:-]{1,80}$/;
const HTTPS = /^https:\/\/[^\s]{1,500}$/;
const https = (v: unknown): string => (typeof v === "string" && HTTPS.test(v) ? v : "");
const IMAGE_PREFIXES = ["https://datastore.sola.day/"];
const ODD = /[\s\\"'<>]/;
const imageOf = (v: unknown): string =>
  typeof v === "string" && v.length <= 500 && !ODD.test(v) && IMAGE_PREFIXES.some((p) => v.startsWith(p)) ? v : "";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined);
const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");

async function get(path: string, timeout = 15_000): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(API + path, { headers: { accept: "application/json" }, signal: ctl.signal });
    if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}
const list = (j: unknown): unknown[] => {
  const o = obj(j);
  return Array.isArray(o?.data) ? o.data : Array.isArray(j) ? j : [];
};
const one = (j: unknown): unknown => {
  const o = obj(j);
  return o && obj(o.data) ? o.data : j;
};

const groupOf = (g: Json): Group => {
  const can = g.can_publish_event;
  return {
    id: str(g.id),
    name: str(g.name),
    nickname: str(g.nickname || g.name),
    image: imageOf(g.image_url),
    publish: can === "everyone" || can === "member" || can === "manager" ? (can as Publish) : can ? "member" : "everyone",
    approval: g.require_event_approval === true,
    count: typeof g.events_count === "number" ? g.events_count : null,
    timezone: typeof g.timezone === "string" ? g.timezone : "",
    venues: Array.isArray(g.venues)
      ? g.venues
          .map(obj)
          .filter((v): v is Json => !!v && !!v.id && !v.archived)
          .map((v) => ({ id: str(v.id), name: str(v.title || v.name) }))
      : [],
  };
};

async function group(idOrName: string): Promise<Group | null> {
  const g = obj(one(await get(`/groups/${encodeURIComponent(idOrName)}`)));
  return g ? groupOf(g) : null;
}

async function tagsOf(gid: string): Promise<string[]> {
  try {
    const g = obj(one(await get(`/groups/${encodeURIComponent(gid)}`)));
    return Array.isArray(g?.event_tag_list)
      ? g.event_tag_list.filter((x): x is string => typeof x === "string" && x.length <= 60).slice(0, 40)
      : [];
  } catch {
    return [];
  }
}

async function searchGroups(q: string): Promise<Group[]> {
  const j = obj(await get(`/search?keyword=${encodeURIComponent(q)}`));
  const dataGroups = obj(j?.data)?.groups;
  const raw: readonly unknown[] = Array.isArray(j?.groups) ? j.groups : Array.isArray(dataGroups) ? dataGroups : [];
  const gs = raw
    .map(obj)
    .filter((g): g is Json => !!g?.id)
    .map(groupOf);
  if (gs.length || !SID.test(q)) return gs;
  try {
    const g = await group(q.toLowerCase());
    return g?.id ? [g] : [];
  } catch {
    return [];
  }
}

const ROLES = ["owner", "manager", "member"] as const;

async function accountGroups(account: { readonly id?: string; readonly name?: string } | null): Promise<MemberGroup[]> {
  for (const key of [account?.id, account?.name]) {
    if (typeof key !== "string" || !SID.test(key)) continue;
    let j: unknown;
    try {
      j = await get(`/users/${encodeURIComponent(key)}/groups`);
    } catch (e) {
      if ((e as { status?: number }).status === 404) continue;
      throw e;
    }
    const rank = (r: string): number => {
      const i = (ROLES as readonly string[]).indexOf(r);
      return i < 0 ? ROLES.length : i;
    };
    const now = Date.now();
    const best = new Map<string, MemberGroup & { i: number }>();
    list(j).forEach((raw, i) => {
      const m = obj(raw);
      const g0 = obj(m?.group);
      if (!m || !g0?.id || m.active === false || (typeof m.expires_at === "string" && Date.parse(m.expires_at) <= now)) return;
      const g = { ...groupOf(g0), role: typeof m.role === "string" ? m.role : "member", i };
      const had = best.get(g.id);
      if (!had || rank(g.role) < rank(had.role)) best.set(g.id, had ? { ...g, i: had.i } : g);
    });
    return [...best.values()].sort((a, b) => rank(a.role) - rank(b.role) || a.i - b.i).map(({ i: _i, ...g }) => g);
  }
  return [];
}

async function upcoming(groupId: string, tags: readonly string[] = [], limit = 200): Promise<SolaRemote[]> {
  const q = new URLSearchParams({ group_id: groupId, collection: "upcoming", limit: String(limit) });
  for (const x of tags) q.append("tags[]", x);
  return list(await get(`/events?${q}`))
    .map(eventOf)
    .filter((x): x is SolaRemote => x !== null);
}

async function between(groupId: string, from: string, to: string, tags: readonly string[] = [], limit = 200): Promise<SolaRemote[]> {
  const out: SolaRemote[] = [];
  for (let page = 1; page && page <= 10; ) {
    const q = new URLSearchParams({ group_id: groupId, start_date: from, end_date: to, limit: String(limit), page: String(page) });
    for (const x of tags) q.append("tags[]", x);
    const j = await get(`/events?${q}`);
    out.push(...list(j).flatMap((x) => eventOf(x) ?? []));
    const next = Number(obj(obj(j)?.meta)?.next_page);
    page = Number.isInteger(next) && next > page ? next : 0;
  }
  return out;
}

/** One event, read whole: what changed there, whether it was cancelled, or that it is gone. */
export async function event(id: string): Promise<Peeked | null> {
  if (!SID.test(id)) return null;
  try {
    return eventOf(one(await get(`/events/${encodeURIComponent(id)}?include_participants=false`)));
  } catch (e) {
    if ((e as { status?: number }).status === 404) return { id, gone: true };
    throw e;
  }
}

const profileUrl = (id: string): string => `${WEB}/profile/${encodeURIComponent(id)}`;

function cleanHosts(list: readonly SolaHost[], fallback = ""): SolaHost[] {
  const out: SolaHost[] = [];
  const seen = new Set<string>();
  const fb = fallback.slice(0, 120).trim();
  for (const x of list) {
    const id = SID.test(x.id) ? x.id : "";
    const name = (x.name.slice(0, 120).trim() || (id ? fb : "")).slice(0, 120).trim();
    const k = id ? `i:${id}` : `n:${name}`;
    if ((!name && !id) || seen.has(k)) continue;
    seen.add(k);
    out.push({ id, name, image: https(x.image), url: https(x.url), ...(x.own === true && id ? { own: true } : {}) });
    if (out.length === 8) break;
  }
  return out;
}

function hostsOf(x: Json, fallback = ""): SolaHost[] {
  const roles = Array.isArray(x.event_roles) ? x.event_roles.map(obj).filter((r): r is Json => !!r) : [];
  const acct = (v: unknown): string => (SID.test(str(v)) ? str(v) : "");
  const named =
    roles.find((r) => r.role === "custom_host" && r.display_name) ?? roles.find((r) => r.role === "group_host" && r.display_name);
  const o = obj(x.owner);
  const oid = o ? acct(o.id) : "";
  const out: SolaHost[] = [];
  if (named) out.push({ id: "", name: str(named.display_name), image: imageOf(named.image_url), url: "" });
  else if (o) {
    const name = str(o.nickname || o.name);
    if (name || oid) out.push({ id: oid, name: name || fallback, image: imageOf(o.image_url), url: oid ? profileUrl(oid) : "", own: true });
  }
  for (const r of roles) {
    const id = r.role === "co_host" && r.item_type === "User" ? acct(r.item_id) : "";
    const name = str(r.display_name);
    if (id && (name || fallback)) out.push({ id, name: name || fallback, image: imageOf(r.image_url), url: profileUrl(id) });
  }
  return cleanHosts(out, fallback);
}

function eventOf(raw: unknown): SolaRemote | null {
  const x = obj(raw);
  if (!x || !SID.test(str(x.id))) return null;
  const ms = (v: unknown): number => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : Number.NaN);
  const start = ms(x.start_time);
  const end = ms(x.end_time);
  if (!Number.isFinite(start)) return null;
  const roles = Array.isArray(x.event_roles) ? x.event_roles.map(obj) : [];
  const owner = obj(x.owner);
  const g = obj(x.group);
  const groupLabel = str(g?.nickname || g?.name);
  const host =
    roles.find((r) => r?.role === "custom_host")?.display_name ||
    roles.find((r) => r?.role === "group_host")?.display_name ||
    owner?.nickname ||
    owner?.name ||
    groupLabel ||
    "";
  const venue = obj(x.venue);
  const place = obj(x.place);
  const max = x.max_participant;
  return {
    id: str(x.id),
    title: str(x.title).slice(0, 120),
    about: typeof x.content === "string" ? x.content.slice(0, 4000) : "",
    start,
    end: Number.isFinite(end) && end > start ? end : null,
    tz: typeof x.timezone === "string" && x.timezone ? x.timezone : "UTC",
    place: str(venue?.name || venue?.title || place?.name).slice(0, 200),
    ...(SID.test(str(venue?.id)) ? { venueId: str(venue?.id) } : {}),
    url: `${WEB}/event/detail/${encodeURIComponent(str(x.id))}`,
    external: typeof x.external_url === "string" ? x.external_url : "",
    host: str(host).slice(0, 120),
    group: { id: str(g?.id), name: str(g?.name), nickname: groupLabel },
    series: x.recurring_id ? str(x.recurring_id) : "",
    cancelled: x.status === "cancelled",
    image: imageOf(x.image_url),
    plan: typeof max === "number" && Number.isInteger(max) && max >= 1 ? max : null,
    hosts: hostsOf(x, groupLabel),
    full: Array.isArray(x.event_roles),
  };
}

const KEEP = 5 * 60_000;

/** What the parts read of Social Layer's public interface, with what was read kept by the one who asked for it. */
export function reader(): Pick<
  SolaFace,
  "group" | "searchGroups" | "accountGroups" | "upcoming" | "between" | "month" | "peek" | "tagsOf"
> {
  const groups = new Map<string, Promise<Group | null>>();
  const peeked = new Map<string, { readonly at: number; readonly p: Promise<Peeked | null> }>();
  const months = new Map<string, { readonly at: number; readonly p: Promise<readonly SolaRemote[]> }>();
  return {
    group(id) {
      const had = groups.get(id);
      if (had) return had;
      const asked = group(id).catch(() => {
        groups.delete(id);
        return null;
      });
      groups.set(id, asked);
      return asked;
    },
    searchGroups,
    accountGroups,
    upcoming: (gid, tags) => upcoming(gid, tags),
    between: (gid, from, to, tags) => between(gid, from, to, tags),
    month(gid, from, to, tags) {
      const k = `${gid}|${from}|${to}|${tags.join(",")}`;
      const hit = months.get(k);
      if (hit && Date.now() - hit.at < KEEP) return hit.p;
      const p = between(gid, from, to, tags);
      p.catch(() => {
        if (months.get(k)?.p === p) months.delete(k);
      });
      months.set(k, { at: Date.now(), p });
      return p;
    },
    peek(id) {
      const hit = peeked.get(id);
      if (hit && Date.now() - hit.at < KEEP) return hit.p;
      const p = event(id);
      p.catch(() => {});
      peeked.set(id, { at: Date.now(), p });
      return p;
    },
    tagsOf,
  };
}
