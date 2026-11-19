/* pol: the parts of V0.2's src/lib/ev.js that the aide draws with (time on the wall, an event's phase, who hosts it,
   its colour), copied as they were. The fold of the records (events()) is not here: the app does that
   (market/aide/src/assist.ts) and hands the view events already folded (@pol/app-kit/views/aide, AideEvent).
   Three things are pol's, marked where they are: an event's phase knows no host's steps, a host is the one who
   signed the event, and an id that is not a fingerprint still gets a colour. */
import { locale } from "../../../v02/lib/i18n.js";

export const HOUR = 3600e3;
const fmts = new Map();
const fmt = (tz) => {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }));
  return fmts.get(tz);
};
/* 某个时刻在某个时区的墙上时间 */
export function wall(ts, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(ts).map((x) => [x.type, x.value]));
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
/* 给人看的钟点，按语言的习惯：用 24 小时制的照旧写 08:00、19:30；用 12 小时制的交给 Intl */
const cycles = new Map();
const twelve = () => {
  const loc = locale();
  if (!cycles.has(loc)) { let c = "h23"; try { c = new Intl.DateTimeFormat(loc, { hour: "numeric" }).resolvedOptions().hourCycle || "h23"; } catch (e) { /* 认不得的语言按 24 小时 */ } cycles.set(loc, c === "h11" || c === "h12"); }
  return cycles.get(loc);
};
export const clock = (w) => (twelve() ? df({ hour: "numeric", minute: "2-digit" }).format(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi)) : hm(w));
/* 9月28日周一 / Mon, Sep 28 */
export const dayLabel = (w) => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });

export const endOf = (e) => (e.end ?? e.start + 3 * HOUR);
/* 这一场现在处在哪一步。pol: no host presses start, next or end yet (V0.2's ev/state, ev/step), so the time alone says */
export function phase(e, now = Date.now()) {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  if (now > endOf(e)) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}
export const over = (e, now = Date.now()) => ["ended", "past"].includes(phase(e, now)) || (e.state === "cancelled" && now > endOf(e));
/* 谁算主办。pol: an event has one host, the one who signed it */
export const isHost = (e, who) => !!who && e.host === who;
/* pol: an id that is not a fingerprint (pol's refs) still gets a colour */
export const hue = (id) => { if (/^[0-9a-f]{4}/.test(id)) return parseInt(id.slice(0, 4), 16) % 360; let n = 0; for (const ch of id) n = (n * 31 + ch.charCodeAt(0)) >>> 0; return n % 360; };
export const TINTS = { wine: 345, brick: 12, amber: 36, olive: 75, pine: 150, teal: 185, ocean: 212, plum: 272 };
/* 一场活动的海报色相：选了底色用它，没选照指纹算 */
export const hueOf = (e) => (e.tint && Object.hasOwn(TINTS, e.tint) ? TINTS[e.tint] : hue(e.id));
