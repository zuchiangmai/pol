/* The part of V0.2's src/lib/ev.js that Social Layer's views use, carried over as it was: wall time in a zone,
   labels for days and months, a place's key, and Social Layer's host lists. What ev.js computed from records
   (events, isHost, the review rules) is the app's side in pol (market/sola), and is not here.
   When the 活动 app's port brings ev.js into packages/ui/src/v02/lib/, these views should read it from there.
   Two changes, both marked: an event with no zone name is shown in the viewer's zone, and `over` reads only the
   clock, as pol's events have no "started" or "ended" step yet. */
import { locale } from "../../../v02/lib/i18n.js";

export const HOUR = 3600e3;
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : undefined);
const SRC_ID = /^[\w.:-]{1,80}$/;

/* 那边的地址（封面、头像、个人页）：只认 https，最多 500 个字。server/evstate.py 的 _https 同一条 */
const HTTPS = /^https:\/\/[^\s]{1,500}$/;
export const https = (v) => (typeof v === "string" && HTTPS.test(v) ? v : "");
/* 收进来的一场那边的主办名单（srcHosts）：最多 8 位，每位 { id, name, image, url }。id 是那边的账号编号（只写了名字、没有账号的是空的），
   没有名字的不要；同一个账号、没有账号的同一个名字只留头一个。建这一场的那个账号多带一个 own: true。server/evstate.py 的 src_hosts 同一条 */
export const SRC_HOSTS_MAX = 8;
export function cleanSrcHosts(list) {
  const out = [], seen = new Set();
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x !== "object") continue;
    const name = (str(x.name, 120) || "").trim(), id = typeof x.id === "string" && SRC_ID.test(x.id) ? x.id : "", k = id ? "i:" + id : "n:" + name;
    if (!name || seen.has(k)) continue;
    seen.add(k);
    out.push({ id, name, image: https(x.image), url: https(x.url), ...(x.own === true && id ? { own: true } : {}) });
    if (out.length === SRC_HOSTS_MAX) break;
  }
  return out;
}

/* ---------- 时间：存的是时刻（毫秒）加一个时区名，显示时按那个时区的墙上时间 ---------- */
export const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (e) { return "UTC"; } };
const fmts = new Map();
const fmt = (tz) => {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }));
  return fmts.get(tz);
};
/* 某个时刻在某个时区的墙上时间。pol: an event with no zone name (tz "") is shown in the viewer's zone. */
export function wall(ts, tz) {
  const p = Object.fromEntries(fmt(tz || localTz()).formatToParts(ts).map((x) => [x.type, x.value]));
  const y = +p.year, mo = +p.month, d = +p.day, h = +p.hour % 24, mi = +p.minute;
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}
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
/* 星期几：0 是周日（2023-01-01 是周日） */
export const weekday = (wd, style = "short") => df({ weekday: style }).format(Date.UTC(2023, 0, 1 + wd));
/* 一周从哪天排起跟着语言走（简体、德、法、俄从周一，英、日、繁体从周日）；浏览器说不出来就从周日。活动的月历、Social Layer 的月历都用 */
export function weekStart() {
  try { const l = new Intl.Locale(locale()), w = l.getWeekInfo ? l.getWeekInfo() : l.weekInfo; return w ? w.firstDay % 7 : 0; } catch (x) { return 0; }
}
/* 给人看的钟点，按语言的习惯：用 24 小时制的（简体、德、日、俄…）照旧写 08:00、19:30；
   用 12 小时制的（英文 7:30 PM、繁体 下午7:30、韩文 오후 7:30）交给 Intl。填进 <input type="time"> 的值、比大小还用 hm */
const cycles = new Map();
const twelve = () => {
  const loc = locale();
  if (!cycles.has(loc)) { let c = "h23"; try { c = new Intl.DateTimeFormat(loc, { hour: "numeric" }).resolvedOptions().hourCycle || "h23"; } catch (e) { /* 认不得的语言按 24 小时 */ } cycles.set(loc, c === "h11" || c === "h12"); }
  return cycles.get(loc);
};
export const clock = (w) => (twelve() ? df({ hour: "numeric", minute: "2-digit" }).format(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi)) : hm(w));
/* 9月28日 / Sep 28 */
export const mdLabel = (w) => wallFmt(w, { month: "short", day: "numeric" });
/* 9月28日周一 / Mon, Sep 28 */
export const dayLabel = (w) => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });

export const endOf = (e) => (e.end ?? e.start + 3 * HOUR);
/* pol: whether an event is over, by the clock alone (V0.2 also read the host's "started" and "ended" steps). */
export const over = (e, now = Date.now()) => now > endOf(e);

export const placeKey = (p) => String(p || "").trim().replace(/\s+/g, " ").toLowerCase();
