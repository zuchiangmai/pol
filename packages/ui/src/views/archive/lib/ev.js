/* Carried from V0.2 (sibian-os src/lib/ev.js) for 档案馆's view: drawing dates in an event's zone. Folding events is the app's logic's. */
import { locale } from "../../../v02/lib/i18n.js";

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
/* Whether a zone is named and Intl knows it: an event's zone is what its host wrote */
export const zoneOk = (tz) => !!tz && validTz(tz);
const fmts = new Map();
const fmt = (tz) => {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }));
  return fmts.get(tz);
};
/* 某个时刻在某个时区的墙上时间. A zone Intl does not know is the device's */
export function wall(ts, tz) {
  const p = Object.fromEntries(fmt(zoneOk(tz) ? tz : undefined).formatToParts(ts).map((x) => [x.type, x.value]));
  const y = +p.year, mo = +p.month, d = +p.day, h = +p.hour % 24, mi = +p.minute;
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}
const two = (n) => String(n).padStart(2, "0");
export const inputValue = (ts, tz) => { const w = wall(ts, tz); return `${w.key}T${two(w.h)}:${two(w.mi)}`; };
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
/* 2026年10月 / October 2026：过往、以后的列表按月分组时的月份标题 */
export const monthLabel = (w) => wallFmt(w, { year: "numeric", month: "long" });

/* 进了城的日历（审过，或不用审） */
export const listed = (e) => e.review === "" || e.review === "ok";
