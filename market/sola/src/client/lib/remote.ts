// Social Layer's public interface (api.sola.day), read from the page as V0.2
// read it: reading needs no login and the interface lets any page read it
// (checked 2026-09-29), so finding a group, listing its venues and its
// events is done here, not through the city's host. Writing there (making,
// changing, cancelling an event) needs the city's login and is the host's
// (the city's sola service). Only the interface plugin's apply calls these
// (dsh's interface adapter): a component is handed what they read.

import type { SolaHost, SolaRemote } from "../../model.ts";
import type { SolaFace } from "../face.ts";
import type { Group, MemberGroup, Peeked, Publish } from "./sola.ts";

export const API = "https://api.sola.day/api/v1";
export const WEB = "https://sola.day";

const SID = /^[\w.:-]{1,80}$/;
const HTTPS = /^https:\/\/[^\s]{1,500}$/;
const https = (v: unknown): string => (typeof v === "string" && HTTPS.test(v) ? v : "");
/*
 * Pictures (covers, avatars) only from where Social Layer keeps them: the person's browser fetches them, and anyone in
 * a group can post an event, so no other address is taken in (it could note who looks). The address is not parsed,
 * only its start compared and odd characters refused: `https://evil.example\@datastore.sola.day/x.png` is evil.example
 * to a browser and datastore.sola.day to other parsers; quotes and angle brackets are refused too, as an avatar goes
 * into CSS's url("…"). The host's sola_api image_of is the same rule.
 */
const IMAGE_PREFIXES = ["https://datastore.sola.day/"];
const ODD = /[\s\\"'<>]/;
const imageOf = (v: unknown): string =>
  typeof v === "string" && v.length <= 500 && !ODD.test(v) && IMAGE_PREFIXES.some((p) => v.startsWith(p)) ? v : "";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined);
const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");

/** Reads a path of the interface; an answer that is not 2xx throws, with its status. */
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

/** A group: its names, who may post (can_publish_event), whether it reviews, its venues. */
export const groupOf = (g: Json): Group => {
  const can = g.can_publish_event;
  return {
    id: str(g.id),
    name: str(g.name),
    nickname: str(g.nickname || g.name),
    // The group's picture, too, only from where Social Layer keeps them (imageOf): it goes into CSS's url("…").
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

/** A group by its id or name. */
export async function group(idOrName: string): Promise<Group | null> {
  const g = obj(one(await get(`/groups/${encodeURIComponent(idOrName)}`)));
  return g ? groupOf(g) : null;
}

/** The tags a group's events carry (event_tag_list, checked 2026-11); none where it cannot be read. */
export async function tagsOf(gid: string): Promise<string[]> {
  try {
    const g = obj(one(await get(`/groups/${encodeURIComponent(gid)}`)));
    return Array.isArray(g?.event_tag_list)
      ? g.event_tag_list.filter((x): x is string => typeof x === "string" && x.length <= 60).slice(0, 40)
      : [];
  } catch {
    return [];
  }
}

/**
 * Groups found by name. The search takes `keyword` since 2026-10 (with `q` it answers nothing); found none, the words
 * are tried as a group's name (4seas, which Social Layer knows in lower case), so a group can be found if the search changes again.
 */
export async function searchGroups(q: string): Promise<Group[]> {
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

export const ROLES = ["owner", "manager", "member"] as const;

/**
 * The groups an account is in (the public /users/<id or name>/groups, checked 2026-10): by its id first (a name can
 * change), then its name. Those expired or stopped are left out, each group once; owners' and managers' first, each
 * kind in Social Layer's order.
 */
export async function accountGroups(account: { readonly id?: string; readonly name?: string } | null): Promise<MemberGroup[]> {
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

/** A group's coming events (one page is enough); with `tags`, only those carrying them. */
export async function upcoming(groupId: string, tags: readonly string[] = [], limit = 200): Promise<SolaRemote[]> {
  const q = new URLSearchParams({ group_id: groupId, collection: "upcoming", limit: String(limit) });
  for (const x of tags) q.append("tags[]", x);
  return list(await get(`/events?${q}`))
    .map(eventOf)
    .filter((x): x is SolaRemote => x !== null);
}

/**
 * A group's events from `from` to `to` (YYYY-MM-DD, both days in), past ones too (90 to 120 a month, checked
 * 2026-10). Social Layer cuts days in the group's zone and the page in each event's own (dayOf), so the caller asks
 * a day more on each side. Follows meta.next_page, at most 10 pages.
 */
export async function between(groupId: string, from: string, to: string, tags: readonly string[] = [], limit = 200): Promise<SolaRemote[]> {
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

/** An account's page there (by its id: it opens after a change of name too). */
const profileUrl = (id: string): string => `${WEB}/profile/${encodeURIComponent(id)}`;

/** A host list as V0.2 kept it: named, each account once, at most eight. */
function cleanHosts(list: readonly SolaHost[]): SolaHost[] {
  const out: SolaHost[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    const name = x.name.slice(0, 120).trim();
    const id = SID.test(x.id) ? x.id : "";
    const k = id ? `i:${id}` : `n:${name}`;
    if (!name || seen.has(k)) continue;
    seen.add(k);
    out.push({ id, name, image: https(x.image), url: https(x.url), ...(x.own === true && id ? { own: true } : {}) });
    if (out.length === 8) break;
  }
  return out;
}

/**
 * An event's hosts there: first the host it names (a name alone, custom_host, else the group, group_host), or
 * else the account that made it (own: true, the one Social Layer checked the login of); then its co-hosts that are
 * accounts. An event in a list carries no event_roles: only the account that made it. The host's solaauto hosts_of is the same.
 */
function hostsOf(x: Json): SolaHost[] {
  const roles = Array.isArray(x.event_roles) ? x.event_roles.map(obj).filter((r): r is Json => !!r) : [];
  const acct = (v: unknown): string => (SID.test(str(v)) ? str(v) : "");
  const named =
    roles.find((r) => r.role === "custom_host" && r.display_name) ?? roles.find((r) => r.role === "group_host" && r.display_name);
  const o = obj(x.owner);
  const oid = o ? acct(o.id) : "";
  const out: SolaHost[] = [];
  if (named) out.push({ id: "", name: str(named.display_name), image: imageOf(named.image_url), url: "" });
  else if (o && (o.nickname || o.name))
    out.push({ id: oid, name: str(o.nickname || o.name), image: imageOf(o.image_url), url: oid ? profileUrl(oid) : "", own: true });
  for (const r of roles) {
    const id = r.role === "co_host" && r.item_type === "User" ? acct(r.item_id) : "";
    if (id && r.display_name) out.push({ id, name: str(r.display_name), image: imageOf(r.image_url), url: profileUrl(id) });
  }
  return cleanHosts(out);
}

/** An event there in the page's shape: `plan` is its places, `hosts` its hosts, `full` whether it carried its roles. */
export function eventOf(raw: unknown): SolaRemote | null {
  const x = obj(raw);
  if (!x || !SID.test(str(x.id))) return null;
  const ms = (v: unknown): number => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : Number.NaN);
  const start = ms(x.start_time);
  const end = ms(x.end_time);
  if (!Number.isFinite(start)) return null;
  const roles = Array.isArray(x.event_roles) ? x.event_roles.map(obj) : [];
  const owner = obj(x.owner);
  const host =
    roles.find((r) => r?.role === "custom_host")?.display_name ||
    roles.find((r) => r?.role === "group_host")?.display_name ||
    owner?.nickname ||
    owner?.name ||
    "";
  const g = obj(x.group);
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
    url: `${WEB}/event/detail/${encodeURIComponent(str(x.id))}`,
    external: typeof x.external_url === "string" ? x.external_url : "",
    host: str(host).slice(0, 120),
    group: { id: str(g?.id), name: str(g?.name), nickname: str(g?.nickname || g?.name) },
    series: x.recurring_id ? str(x.recurring_id) : "",
    cancelled: x.status === "cancelled",
    image: imageOf(x.image_url),
    plan: typeof max === "number" && Number.isInteger(max) && max >= 1 ? max : null,
    hosts: hostsOf(x),
    full: Array.isArray(x.event_roles),
  };
}

/** How long an event or a month read is kept: turning back to it soon asks again for nothing. */
const KEEP = 5 * 60_000;

/** What the parts read of Social Layer's public interface, with what was read kept by the one who asked for it. */
export function reader(): Pick<
  SolaFace,
  "group" | "searchGroups" | "accountGroups" | "upcoming" | "between" | "month" | "peek" | "tagsOf"
> {
  // A group read once; one that could not be read is asked again next time.
  const groups = new Map<string, Promise<Group | null>>();
  // An event read whole, kept a few minutes, one that could not be read too: the section is drawn again every half
  // minute, and hundreds taken in are not read again and again.
  const peeked = new Map<string, { readonly at: number; readonly p: Promise<Peeked | null> }>();
  // A month of a group's events, kept a few minutes; one that could not be read is not kept, and is read again.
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
