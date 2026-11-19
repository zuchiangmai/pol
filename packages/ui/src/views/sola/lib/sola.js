/* Social Layer（设计见 SOCIAL-LAYER.md）：插件（src/apps/sola）和测试都用的几样。
   - 读那边的公开接口：读不用登录、允许任何网页跨域来取（2026-09-29 查的），所以找组、列场地、挑活动都在页面里做，不经服务器。
     往那边写（建、改、取消活动）要城的登录凭证，只在服务器上做（server/sola.py）。
   - 从签名记录算：城连着哪个组（sola/bind，协调者签）、发哪些和场地怎么对（sola/rule，能审的人签）、这一场主办和城各说发不发（sola/pick）、
     订了哪些组（sola/follow）、不要哪几场（sola/skip）。谁在那一刻能管、能审，由调用的人给一个 can(什么, 谁, 时刻)（插件里就是 os.city.can）。
     规矩和服务器的 server/sola.py 一样：want() 和那边的 want 同一张表。
   这个文件在 node 里也能跑（测试）：碰 fetch 之前都先看在不在。 */
import { placeKey, wall, https, cleanSrcHosts } from "./ev.js";

export const API = "https://api.sola.day/api/v1";
export const WEB = "https://sola.day";
export const FROM = "Social Layer";
/* 那边的封面、头像只认它自己存图的地址（2026-11-13 抽那个组接下来的 200 场，图全在这里）：收进来的图是看页面的人的浏览器直接去取的，
   组里谁都能发活动，别的地址不带进来，免得有人借一张图记下来看的人的 IP。
   不解析地址，只看开头那一段对不对得上、里面有没有古怪的字符：解析器各有各的脾气——`https://evil.example\@datastore.sola.day/x.png`
   浏览器把 \ 当 /，主机是 evil.example，Python 的 urlsplit 却说是 datastore.sola.day，两边各解析一次就有一边放行、另一边去取别处。
   顺带挡掉引号、尖括号：头像要拼进 CSS 的 url("…")。server/sola_api.py 的 image_of 同一条 */
export const IMAGE_PREFIXES = ["https://datastore.sola.day/"];
const ODD = /[\s\\"'<>]/;
export const imageOf = (v) => (typeof v === "string" && v.length <= 500 && !ODD.test(v) && IMAGE_PREFIXES.some((p) => v.startsWith(p)) ? v : "");
/* 那边活动的类型（sola-sdk 的 types.ts） */
export const KINDS = ["talk", "panel", "workshop", "activity", "seminar", "conference", "meetup", "networking", "training", "exhibition", "other", "hackathon", "demoday", "social", "openmic", "wellness"];
export const POLICIES = ["auto", "pick", "off"];
const SID = /^[\w.:-]{1,80}$/;

/* ---------- 读那边的公开接口 ---------- */
async function get(path, { timeout = 15000 } = {}) {
  if (typeof fetch !== "function") throw new Error("no fetch");
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeout) : 0;
  try {
    const r = await fetch(API + path, { headers: { accept: "application/json" }, ...(ctl ? { signal: ctl.signal } : {}) });
    if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
    return await r.json();
  } finally { clearTimeout(timer); }
}
const list = (j) => (Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : []);
const one = (j) => (j && typeof j === "object" && j.data && !Array.isArray(j.data) ? j.data : j);

/* 一个组：名字、介绍、谁能发（can_publish_event：everyone、member、manager）、要不要审、场地、分组 */
export async function group(idOrName) {
  const g = one(await get("/groups/" + encodeURIComponent(idOrName)));
  return g && typeof g === "object" ? groupOf(g) : null;
}
export const groupOf = (g) => ({
  /* 组的头像也只认那边存图的地址（imageOf）：它拼进 CSS 的 url("…")，也是看页面的人的浏览器直接去取的 */
  id: String(g.id || ""), name: String(g.name || ""), nickname: String(g.nickname || g.name || ""), image: imageOf(g.image_url),
  publish: ["everyone", "member", "manager"].includes(g.can_publish_event) ? g.can_publish_event : g.can_publish_event ? "member" : "everyone",
  approval: g.require_event_approval === true, count: typeof g.events_count === "number" ? g.events_count : null, timezone: typeof g.timezone === "string" ? g.timezone : "",
  venues: Array.isArray(g.venues) ? g.venues.filter((v) => v && v.id && !v.archived).map((v) => ({ id: String(v.id), name: String(v.title || v.name || "") })) : [],
});
/* 按名字找组。那边 2026-10 起搜索的参数叫 keyword（带 q 一律回空，连上、订组都找不到组）；
   搜不到时再把它当组名（4seas 这样的，那边只认小写）直接取一次，搜索再变也还能连上 */
export async function searchGroups(q) {
  const j = await get("/search?keyword=" + encodeURIComponent(q));
  const gs = (Array.isArray(j?.groups) ? j.groups : Array.isArray(j?.data?.groups) ? j.data.groups : []).filter((g) => g && g.id).map(groupOf);
  if (gs.length || !SID.test(q)) return gs;
  try { const g = await group(q.toLowerCase()); return g?.id ? [g] : []; } catch (e) { return []; }
}
/* 登录的账号在那边所在的组（公开的 /users/<编号或名字>/groups，2026-10 查的）：每条带 group（只有编号、名字、昵称、头像）、role、active、expires_at。
   先按编号取（名字能改），取不到再按名字；过期、停用的不要，同一个组只留一条；owner、manager 排前面，同一种照那边的先后 */
export const ROLES = ["owner", "manager", "member"];
export async function accountGroups(account) {
  for (const key of [account?.id, account?.name]) {
    if (typeof key !== "string" || !SID.test(key)) continue;
    let j;
    try { j = await get("/users/" + encodeURIComponent(key) + "/groups"); } catch (e) { if (e.status === 404) continue; throw e; }
    const rank = (r) => (ROLES.includes(r) ? ROLES.indexOf(r) : ROLES.length), now = Date.now(), best = new Map();
    list(j).forEach((m, i) => {
      if (!m?.group?.id || m.active === false || (typeof m.expires_at === "string" && Date.parse(m.expires_at) <= now)) return;
      const g = { ...groupOf(m.group), role: typeof m.role === "string" ? m.role : "member", i };
      const had = best.get(g.id);
      if (!had || rank(g.role) < rank(had.role)) best.set(g.id, had ? { ...g, i: had.i } : g);
    });
    return [...best.values()].sort((a, b) => rank(a.role) - rank(b.role) || a.i - b.i).map(({ i, ...g }) => g);
  }
  return [];
}
/* 一个组接下来的活动（最多 500 场，一页够了）；tags 只要带这几个标签的 */
export async function upcoming(groupId, { tags = [], limit = 200 } = {}) {
  const q = new URLSearchParams({ group_id: groupId, collection: "upcoming", limit: String(limit) });
  for (const x of tags) q.append("tags[]", x);
  return list(await get("/events?" + q)).map(eventOf).filter(Boolean);
}
/* 一个组在 from 到 to 这几天（YYYY-MM-DD，含两头）的全部活动，过去的也有（2026-10 查的：一个月 90 到 120 场，一页取完）。
   那边按组的时区切日子，这边按每场自己的时区分到哪一天（dayOf），所以叫的人前后各多取一天。跟着 meta.next_page 翻，最多 10 页 */
export async function between(groupId, from, to, { tags = [], limit = 200 } = {}) {
  const out = [];
  for (let page = 1; page && page <= 10;) {
    const q = new URLSearchParams({ group_id: groupId, start_date: from, end_date: to, limit: String(limit), page: String(page) });
    for (const x of tags) q.append("tags[]", x);
    const j = await get("/events?" + q);
    out.push(...list(j).map(eventOf).filter(Boolean));
    const next = Number(j?.meta?.next_page);
    page = Number.isInteger(next) && next > page ? next : 0;
  }
  return out;
}
/* 那边的一场落在哪一天：按它自己的时区（YYYY-MM-DD） */
export const dayOf = (x) => wall(x.start, x.tz).key;
/* 一个月的格子（key 是 YYYY-MM）：从 ws 那天（0 周日、1 周一）排起，整周；out 是前后月的那几天。
   from、to 是要向那边取的范围：比格子前后各多一天 */
export function monthCells(key, ws = 1) {
  const [y, m] = key.split("-").map(Number);
  const two = (n) => String(n).padStart(2, "0"), at = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`; };
  const DAY = 86400000, first = Date.UTC(y, m - 1, 1), lead = (new Date(first).getUTCDay() - ws + 7) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate(), weeks = Math.ceil((lead + days) / 7), start = first - lead * DAY;
  const cells = Array.from({ length: weeks * 7 }, (_, i) => { const k = at(start + i * DAY); return { key: k, d: +k.slice(8), out: k.slice(0, 7) !== key }; });
  return { cells, from: at(start - DAY), to: at(start + weeks * 7 * DAY) };
}
/* 往前、往后挪几个月（YYYY-MM） */
export const shiftMonth = (key, n) => { const [y, m] = key.split("-").map(Number), d = new Date(Date.UTC(y, m - 1 + n, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };
/* 订的组里的一场对这座城是什么样：taken 已收入、ours 本城发出的、cancelled 那边取消了、skipped 跳过过、open 还没收。
   taken 是收进来的（那边的编号 → 城里的那一场），ours(x) 认本城发出去的，skips 是跳过过的编号 */
export function pullState(x, { taken, ours, skips }) {
  if (taken.has(x.id)) return "taken";
  if (ours(x)) return "ours";
  if (x.cancelled) return "cancelled";
  return skips.has(x.id) ? "skipped" : "open";
}
/* 同系列在这一场之后、还没处理过的几场（没收过、没跳过、不是本城发出、没取消）。pool 里同一场可能出现几次（接下来的、这个月的），按编号只留一场 */
export function seriesRest(x, pool, ctx) {
  if (!x.series) return [];
  const out = new Map();
  for (const y of pool) if (y.series === x.series && y.id !== x.id && y.start > x.start && !out.has(y.id) && pullState(y, ctx) === "open") out.set(y.id, y);
  return [...out.values()].sort((a, b) => a.start - b.start);
}

/* 一场：那边改过、取消了，都从这里看 */
export async function event(id) {
  if (!SID.test(id)) return null;
  try { return eventOf(one(await get("/events/" + encodeURIComponent(id) + "?include_participants=false"))); } catch (e) { if (e.status === 404) return { id, gone: true }; throw e; }
}
/* 那边一个账号的个人页（按账号编号，名字改了也打得开） */
export const profileUrl = (id) => WEB + "/profile/" + encodeURIComponent(id);
/* 那边的一场的主办名单（进 ev/event、ev/edit 的 srcHosts）：头一位是那边写的主办——有只写了名字的（custom_host）用它，没有看组（group_host），
   都没有就是建这一场的账号（这一位带 own: true，那边验过登录的就是他；那边写了 custom_host 时没有这一位）；
   后面跟联合主办（co_host，是账号的才算，是建的人随手填的，不带 own）。是账号的带编号、头像和个人页地址，只有名字的编号是空的。
   列表里的一场不带 event_roles，只有建的账号这一位。server/solaauto.py 的 hosts_of 同一条 */
export function hostsOf(x) {
  const roles = Array.isArray(x?.event_roles) ? x.event_roles.filter((r) => r && typeof r === "object") : [];
  const sid = (v) => (typeof v === "string" || typeof v === "number" ? String(v) : ""), acct = (v) => (SID.test(sid(v)) ? sid(v) : "");
  const named = roles.find((r) => r.role === "custom_host" && r.display_name) || roles.find((r) => r.role === "group_host" && r.display_name);
  const o = x?.owner && typeof x.owner === "object" ? x.owner : null, oid = o ? acct(o.id) : "";
  const out = [];
  if (named) out.push({ id: "", name: String(named.display_name), image: imageOf(named.image_url), url: "" });
  else if (o && (o.nickname || o.name)) out.push({ id: oid, name: String(o.nickname || o.name), image: imageOf(o.image_url), url: oid ? profileUrl(oid) : "", own: true });
  for (const r of roles) {
    const id = r.role === "co_host" && r.item_type === "User" ? acct(r.item_id) : "";
    if (id && r.display_name) out.push({ id, name: String(r.display_name), image: imageOf(r.image_url), url: profileUrl(id) });
  }
  return cleanSrcHosts(out);
}
/* 那边的一场，换成这边要的样子。image 是封面地址，plan 是那边的人数上限（这边只当计划人数），hosts 是主办名单；
   full 是这一份带没带 event_roles（单场取的带，列表里的不带：不带的主办名单不全，不拿去比） */
export function eventOf(x) {
  if (!x || typeof x !== "object" || !SID.test(String(x.id || ""))) return null;
  const ms = (v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : NaN);
  const start = ms(x.start_time), end = ms(x.end_time);
  if (!Number.isFinite(start)) return null;
  const roles = Array.isArray(x.event_roles) ? x.event_roles : [];
  const host = roles.find((r) => r?.role === "custom_host")?.display_name || roles.find((r) => r?.role === "group_host")?.display_name || x.owner?.nickname || x.owner?.name || "";
  return {
    id: String(x.id), title: String(x.title || "").slice(0, 120), about: typeof x.content === "string" ? x.content.slice(0, 4000) : "",
    start, end: Number.isFinite(end) && end > start ? end : null, tz: typeof x.timezone === "string" && x.timezone ? x.timezone : "UTC",
    place: String(x.venue?.name || x.venue?.title || x.place?.name || "").slice(0, 200), url: WEB + "/event/detail/" + encodeURIComponent(x.id),
    external: typeof x.external_url === "string" ? x.external_url : "", host: String(host).slice(0, 120),
    group: { id: String(x.group?.id || ""), name: String(x.group?.name || ""), nickname: String(x.group?.nickname || x.group?.name || "") },
    series: x.recurring_id ? String(x.recurring_id) : "", cancelled: x.status === "cancelled", image: imageOf(x.image_url),
    plan: Number.isInteger(x.max_participant) && x.max_participant >= 1 ? x.max_participant : null, hosts: hostsOf(x), full: Array.isArray(x.event_roles),
  };
}

/* ---------- 从签名记录算（query 是 os.query） ---------- */
/* 同一种、指着这座城的，签的那一刻 can 得过的，按时间取最新的一条 */
function latest(recs, cid, ok) {
  let best = null;
  for (const r of recs) if (r.links?.[0] === cid && ok(r.by, r.at) && (!best || r.at > best.at || (r.at === best.at && r.id > best.id))) best = r;
  return best;
}
/* 城连着哪个组：协调者签的最新一条；group 空是断开了 */
export function bindOf(query, cid, can) {
  const r = latest(query("sola/bind"), cid, (by, at) => can("manage", by, at));
  const b = r?.body || {};
  if (!b.group || typeof b.group.id !== "string" || !b.group.id) return null;
  return { rec: r.id, by: r.by, at: r.at, group: { id: b.group.id, name: String(b.group.name || ""), nickname: String(b.group.nickname || b.group.name || "") },
    account: b.account && typeof b.account === "object" ? { id: String(b.account.id || ""), name: String(b.account.name || "") } : null, via: typeof b.via === "string" ? b.via : "" };
}
/* 发哪些、场地怎么对、默认的类型：能审的人签的最新一条 */
export function ruleOf(query, cid, can) {
  const r = latest(query("sola/rule"), cid, (by, at) => can("review", by, at));
  const b = r?.body || {};
  return { rec: r?.id || "", policy: POLICIES.includes(b.policy) ? b.policy : "auto", kind: KINDS.includes(b.kind) ? b.kind : "other",
    venues: b.venues && typeof b.venues === "object" ? Object.fromEntries(Object.entries(b.venues).filter(([k, v]) => typeof k === "string" && typeof v === "string")) : {},
    names: b.names && typeof b.names === "object" ? Object.fromEntries(Object.entries(b.names).filter(([k, v]) => typeof k === "string" && typeof v === "string")) : {} };
}
/* 这一场主办、城各说发不发（sola/pick 指着这一场和城）：主办那边 isHost 签的那一刻，城那边能审的人。都没说是 null */
export function picksOf(query, e, can, isHostAt) {
  const out = { host: null, city: null, venue: null, kind: null };
  const mine = query("sola/pick").filter((r) => r.links?.[0] === e.id && typeof r.body?.on === "boolean").sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  for (const r of mine) {
    if (isHostAt(r.by, r.at)) out.host = r.body.on;
    if (e.polis && can("review", r.by, r.at)) {
      out.city = r.body.on;
      if (typeof r.body.venue === "string") out.venue = r.body.venue;
      if (typeof r.body.kind === "string") out.kind = r.body.kind;
    }
  }
  return out;
}
/* 该不该发（和 server/sola.py 的 want 同一张表）：publish 发、unlist 不列出、cancel 取消、hold 不动。
   不看时间：结束了的照样发、照样跟着改，历史上的活动也同步 */
export function want(e, rule, picks) {
  if (!e || e.src) return "hold";
  if (e.state === "cancelled" || e.trash) return "cancel";
  if (!e.polis || e.scope !== "public" || e.review !== "ok") return "unlist";
  if (rule.policy === "off") return "hold";
  const host = picks.host !== false, city = picks.city ?? rule.policy === "auto";
  return host && city ? "publish" : "unlist";
}
/* 还没审的：通过以后会不会发（审一场、建一场的纸上写一句去向） */
export function willGo(e, rule, picks) {
  if (!e || e.src || !e.polis || e.scope !== "public" || rule.policy === "off") return false;
  return picks.host !== false && (picks.city ?? rule.policy === "auto");
}
/* 订了哪些组：每个组最新的一条（on 是订着） */
export function followsOf(query, cid, can) {
  const by = new Map();
  for (const r of query("sola/follow").filter((x) => x.links?.[0] === cid && can("review", x.by, x.at)).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))) {
    const g = r.body?.group;
    if (!g || typeof g.id !== "string") continue;
    by.set(g.id, { group: { id: g.id, name: String(g.name || ""), nickname: String(g.nickname || g.name || "") }, on: r.body.on !== false, tags: Array.isArray(r.body.tags) ? r.body.tags.filter((x) => typeof x === "string").slice(0, 8) : [], rec: r.id, at: r.at });
  }
  return [...by.values()].filter((x) => x.on);
}
/* 不要的那几场（那边的编号） */
export function skipsOf(query, cid, can) {
  const out = new Set();
  for (const r of query("sola/skip")) if (r.links?.[0] === cid && can("review", r.by, r.at) && Array.isArray(r.body?.ids)) for (const id of r.body.ids) if (typeof id === "string") out.add(id);
  return out;
}
/* 收进来：那边的一场换成这边 ev/event 的内容（带着来源；gid 是组的编号，自动收入按它认钥匙；series 是那边的系列） */
export function snapshot(x, cid, now = Date.now()) {
  /* 那边的人数上限当计划人数（plan），封面地址（image）、主办名单（srcHosts）有才写（#456） */
  return { title: x.title || FROM, about: x.about, place: x.place, start: x.start, end: x.end, tz: x.tz, scope: "public", polis: cid,
    ...(x.plan != null ? { plan: x.plan } : {}), ...(x.image ? { image: x.image } : {}), ...(x.hosts?.length ? { srcHosts: x.hosts } : {}),
    src: { from: FROM, id: x.id, url: x.url, group: x.group.nickname || x.group.name, host: x.host, seen: now,
      ...(x.group.id ? { gid: x.group.id } : {}), ...(x.series ? { series: x.series } : {}) } };
}
/* 收进来的一场和那边现在的样子差在哪（跟着改）：回要签的 ev/edit 内容，那边取消了是 { cancelled: true }，一样就是 null。
   结束了的也照样比。这边是跟着那边取消的（stateFrom），那边又恢复了，带上 restore: true；城里自己取消的不替人恢复 */
export function drift(e, x) {
  if (!x) return null;
  if (x.gone || x.cancelled) return e.state === "cancelled" ? null : { cancelled: true };
  if (e.state === "cancelled" && e.stateFrom !== FROM) return null;
  const d = e.state === "cancelled" ? { restore: true } : {};
  if (x.title && x.title !== e.title) d.title = x.title;
  if (x.start !== e.start) d.start = x.start;
  if ((x.end ?? null) !== (e.end ?? null)) d.end = x.end;
  if (placeKey(x.place) !== placeKey(e.place)) d.place = x.place;
  if (x.tz && x.tz !== e.tz) d.tz = x.tz;
  /* 计划人数、封面地址跟着那边（那边去掉了这边也去掉）；主办名单只在取到整场时比（列表里的一场不带联合主办） */
  if (x.plan !== undefined && (x.plan ?? null) !== (e.plan ?? null)) d.plan = x.plan ?? null;
  if (x.image !== undefined && (x.image || "") !== (e.image || "")) d.image = x.image || "";
  if (x.full && JSON.stringify(x.hosts || []) !== JSON.stringify(e.srcHosts || [])) d.srcHosts = x.hosts || [];
  return Object.keys(d).length ? d : null;
}
/* 场地对应：常用地点（按 placeKey）→ 那边的场地 */
export const venueOf = (rule, place) => rule.venues[placeKey(place)] || "";
