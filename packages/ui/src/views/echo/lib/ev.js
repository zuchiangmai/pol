/* The part of V0.2's lib/ev.js (sibian-os src/lib/ev.js) that 回声's view, card and lib/echo.js use: wall time, the
   short date label, when an event is over, its colour, and the tally of who came. Copied as it was, with three pol changes,
   each marked "pol:" below. The event comes from the app's api (packages/app-kit/src/views/echo.ts, EchoEvent). */
import { locale } from "../../../v02/lib/i18n.js";

export const HOUR = 3600e3;

const fmts = new Map();
const fmt = (tz) => {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }));
  return fmts.get(tz);
};
/* 某个时刻在某个时区的墙上时间。pol: an event carries no zone (tz undefined): the viewer's own */
export function wall(ts, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(ts).map((x) => [x.type, x.value]));
  const y = +p.year, mo = +p.month, d = +p.day, h = +p.hour % 24, mi = +p.minute;
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}
/* 星期、月、日按现在的语言排（Intl）。墙上时间已经换好了时区，这里把那一天当 UTC 的那一天排，不再换 */
const labels = new Map();
const df = (opts) => {
  const loc = locale(), k = loc + JSON.stringify(opts);
  if (!labels.has(k)) { let f; try { f = new Intl.DateTimeFormat(loc, { ...opts, timeZone: "UTC" }); } catch (e) { f = new Intl.DateTimeFormat("en", { ...opts, timeZone: "UTC" }); } labels.set(k, f); }
  return labels.get(k);
};
export const wallFmt = (w, opts) => df(opts).format(Date.UTC(w.y, w.mo - 1, w.d ?? 1));
/* 9月28日 / Sep 28 */
export const mdLabel = (w) => wallFmt(w, { month: "short", day: "numeric" });

export const endOf = (e) => (e.end ?? e.start + 3 * HOUR);
/* 这一场现在处在哪一步。pol: no host-pressed start, end or agenda steps; it goes by the clock alone */
export function phase(e, now = Date.now()) {
  if (e.state === "cancelled") return e.state;
  if (now > endOf(e)) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}
export const over = (e, now = Date.now()) => ["ended", "past"].includes(phase(e, now)) || (e.state === "cancelled" && now > endOf(e));

/* 签到人数和几样相关的数（V0.2 tally）。pol: the app counts these itself (market/echo/src/metrics.ts seatsOf) and hands
   the seats to the view; this stays for lib/echo.js's seatsOf, which the view does not call */
export function tally(e) {
  let checked = 0, scan = 0, manual = 0, walkIn = 0, pending = 0;
  const registered = e.atStart.size;
  for (const p of e.people.values()) {
    if (p.status === "pending") pending++;
    if (p.status !== "checked") continue;
    checked++;
    if (p.kind === "scan") scan++; else manual++;
    if (!p.start) walkIn++;
  }
  return { checked, scan, manual, registered, walkIn, pending, rate: registered ? (checked - walkIn) / registered : null };
}

/* 活动的颜色：底色（tint）写了用它，没写的照指纹算。pol: an event's id is its ref (<did>~<key>), not a hex fingerprint,
   so the hue is a hash of the whole id */
export const hue = (id) => { let h = 2166136261; for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h % 360; };
export const TINTS = { wine: 345, brick: 12, amber: 36, olive: 75, pine: 150, teal: 185, ocean: 212, plum: 272 };
export const hueOf = (e) => (e.tint && Object.hasOwn(TINTS, e.tint) ? TINTS[e.tint] : hue(e.id));
