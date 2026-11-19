/* pol: the parts of V0.2's src/lib/ev.js that the curate view draws with (time on the wall, an event's phase, places,
   search), copied as they were. The fold of the records (events(), hostLists, roster) is not here: the app does that
   (market/curate/src/desk.ts) and hands the view events already folded. Two things are pol's, marked where they are:
   an event with no zone is shown in the viewer's own, and an id that is not a fingerprint still gets a colour. */
import { domain, locale } from "../../../v02/lib/i18n.js";

const t = domain("os");
export const HOUR = 3600e3;
/* 谁看得到：键是记录里存的，名字按现在的语言，用的时候再取 */
export const SCOPES = () => ({
  public: t("公开", { $key: true, $ctx: "活动的日历范围：进城的日历和公告栏" }),
  polis: t("仅本城居民", { $key: true, $ctx: "活动的日历范围" }),
  link: t("不公开 · 凭链接", { $key: true, $ctx: "活动的日历范围：不进任何列表，有链接才打得开" }),
});
export const WHY_MAX = 200;

/* ---------- 时间：存的是时刻（毫秒）加一个时区名，显示时按那个时区的墙上时间 ---------- */
export const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (e) { return "UTC"; } };
const tzSeen = new Map();
const validTz = (tz) => {
  let ok = tzSeen.get(tz);
  if (ok === undefined) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); ok = true; } catch (e) { ok = false; }
    if (tzSeen.size >= 512) tzSeen.clear();
    tzSeen.set(tz, ok);
  }
  return ok;
};
/* pol: an event with no zone (pol's events carry none yet) is shown in the viewer's own */
const zoneOf = (tz) => (tz && validTz(tz) ? tz : localTz());
const fmts = new Map();
const fmt = (tz) => {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }));
  return fmts.get(tz);
};
/* 某个时刻在某个时区的墙上时间 */
export function wall(ts, tz) {
  const p = Object.fromEntries(fmt(zoneOf(tz)).formatToParts(ts).map((x) => [x.type, x.value]));
  const y = +p.year, mo = +p.month, d = +p.day, h = +p.hour % 24, mi = +p.minute;
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}
const offsetOf = (ts, tz) => { const w = wall(ts, tz); return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ts / 60000) * 60000; };
const two = (n) => String(n).padStart(2, "0");
export const hm = (w) => two(w.h) + ":" + two(w.mi);
/* 星期、月、日按现在的语言排（Intl）。墙上时间已经换好了时区，这里把那一天当 UTC 的那一天排，不再换 */
const labels = new Map();
const df = (opts) => {
  const loc = locale(), k = loc + JSON.stringify(opts);
  if (!labels.has(k)) { let f; try { f = new Intl.DateTimeFormat(loc, { ...opts, timeZone: "UTC" }); } catch (e) { f = new Intl.DateTimeFormat("en", { ...opts, timeZone: "UTC" }); } labels.set(k, f); }
  return labels.get(k);
};
/* 一个墙上时间（至少有 y、mo，d 没有就是那个月的 1 号）按 Intl 的选项排 */
export const wallFmt = (w, opts) => df(opts).format(Date.UTC(w.y, w.mo - 1, w.d ?? 1));
/* 给人看的钟点，按语言的习惯 */
const cycles = new Map();
const twelve = () => {
  const loc = locale();
  if (!cycles.has(loc)) { let c = "h23"; try { c = new Intl.DateTimeFormat(loc, { hour: "numeric" }).resolvedOptions().hourCycle || "h23"; } catch (e) { /* 认不得的语言按 24 小时 */ } cycles.set(loc, c === "h11" || c === "h12"); }
  return cycles.get(loc);
};
export const clock = (w) => (twelve() ? df({ hour: "numeric", minute: "2-digit" }).format(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi)) : hm(w));
/* 9月28日周一 / Mon, Sep 28 */
export const dayLabel = (w) => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });
/* 2026年10月 / October 2026：过往、以后的列表按月分组时的月份标题 */
export const monthLabel = (w) => wallFmt(w, { year: "numeric", month: "long" });
export function gmt(ts, tz) {
  const o = Math.round(offsetOf(ts, tz) / 60000), h = Math.trunc(Math.abs(o) / 60), m = Math.abs(o) % 60;
  return "GMT" + (o < 0 ? "-" : "+") + h + (m ? ":" + two(m) : "");
}

/* ---------- 一场活动的现状 ---------- */
export const endOf = (e) => (e.end ?? e.start + 3 * HOUR);
export const LIVE_GRACE = 12 * HOUR;
/* 到 now 为止最后一条「下一环节」（按时间排，同一刻按指纹） */
function lastStep(e, now) {
  let cur = null;
  for (const x of e.steps || []) if (x.at <= now && (!cur || x.at > cur.at)) cur = x;
  return cur;
}
export function phase(e, now = Date.now()) {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  const st = lastStep(e, now);
  if (st && st.at >= (e.stateAt || 0)) {
    if (st.i >= e.agenda.length) return "ended";
    return now > Math.max(endOf(e), st.at) + LIVE_GRACE ? "past" : "live";
  }
  if (e.state === "live" && now > Math.max(endOf(e), e.stateAt || 0) + LIVE_GRACE) return "past";
  if (e.state === "live") return e.state;
  if (now > endOf(e)) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}
export const over = (e, now = Date.now()) => ["ended", "past"].includes(phase(e, now)) || (e.state === "cancelled" && now > endOf(e));

/* 搜活动（策展的待审核和日历）：标题、地点、主办的名字里有这几个字，不分大小写 */
export function findEvents(list, q, name) {
  const s = q.trim().toLowerCase();
  if (!s) return list;
  const has = (x) => String(x || "").toLowerCase().includes(s);
  return list.filter((e) => has(e.title) || has(e.place) || (e.src ? has(e.src.host) || has(e.src.group) || (e.srcHosts || []).some((x) => has(x.name)) : (e.hosts?.length ? e.hosts : [e.host]).some((id) => has(name(id)))));
}

/* pol: an id is a ref (<did>~<key>), not a hex fingerprint: its colour is a hash of the text */
export const hue = (id) => { const h = parseInt(id.slice(0, 4), 16); if (/^[0-9a-f]{4}/.test(id)) return h % 360; let n = 0; for (const ch of id) n = (n * 31 + ch.charCodeAt(0)) >>> 0; return n % 360; };
export const TINTS = { wine: 345, brick: 12, amber: 36, olive: 75, pine: 150, teal: 185, ocean: 212, plum: 272 };
/* 一场活动的海报色相：选了底色用它，没选照指纹算 */
export const hueOf = (e) => (e.tint && Object.hasOwn(TINTS, e.tint) ? TINTS[e.tint] : hue(e.id));

/* ---------- 城的日历上的几样整体的事（策展用） ---------- */
/* 地点的写法：去掉两头的空白、连着的空白并成一个、不分大小写 */
export const placeKey = (p) => String(p || "").trim().replace(/\s+/g, " ").toLowerCase();
/* 在地图上找这个地点：地点只是一句字，没有坐标，就拿这句字去搜。写的是一个网址（线上的）就不给 */
export function mapLinks(p) {
  const q = String(p || "").trim().replace(/\s+/g, " ");
  if (!q || /^[a-z][\w+.-]*:\/\//i.test(q)) return [];
  const s = encodeURIComponent(q);
  return [{ name: "OpenStreetMap", href: "https://www.openstreetmap.org/search?query=" + s }, { name: "Google Maps", href: "https://www.google.com/maps/search/?api=1&query=" + s }];
}
/* 主办们写过的地点：每个地方写过几次（同一个地方按 placeKey 算，名字取写得最多的那种），多的在前；收进来的不算 */
export function placeCounts(list) {
  const by = new Map();
  for (const e of list) {
    const k = placeKey(e.place);
    if (!k || e.src) continue;
    if (!by.has(k)) by.set(k, { n: 0, names: new Map() });
    const x = by.get(k), name = String(e.place).trim().replace(/\s+/g, " ");
    x.n++;
    x.names.set(name, (x.names.get(name) || 0) + 1);
  }
  return [...by.entries()].map(([key, x]) => ({ key, n: x.n, name: [...x.names.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0] }))
    .sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1));
}
