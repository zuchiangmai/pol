/* The part of V0.2's lib/ev.js the recorder's view reads (sibian-os src/lib/ev.js), kept as it was where it could be:
   an event's wall time and clock label, its phase, who hosts it, and where in its running order it is.
   The event is the shape 录制 hands over (@pol/app-kit/views/tape, TapeEvent). pol's events have no host lists
   that change over time, so isHost reads the event's hosts as they are now. */
import { locale } from "../../../v02/lib/i18n.js";

export const HOUR = 3600e3;

const fmts = new Map();
const fmt = (tz) => {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }));
  return fmts.get(tz);
};
/* 某个时刻在某个时区的墙上时间（tz 没有就是这台设备的时区） */
export function wall(ts, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(ts).map((x) => [x.type, x.value]));
  const y = +p.year, mo = +p.month, d = +p.day, h = +p.hour % 24, mi = +p.minute;
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}
const two = (n) => String(n).padStart(2, "0");
export const hm = (w) => two(w.h) + ":" + two(w.mi);
const labels = new Map();
const df = (opts) => {
  const loc = locale(), k = loc + JSON.stringify(opts);
  if (!labels.has(k)) { let f; try { f = new Intl.DateTimeFormat(loc, { ...opts, timeZone: "UTC" }); } catch (e) { f = new Intl.DateTimeFormat("en", { ...opts, timeZone: "UTC" }); } labels.set(k, f); }
  return labels.get(k);
};
const cycles = new Map();
const twelve = () => {
  const loc = locale();
  if (!cycles.has(loc)) { let c = "h23"; try { c = new Intl.DateTimeFormat(loc, { hour: "numeric" }).resolvedOptions().hourCycle || "h23"; } catch (e) { /* 认不得的语言按 24 小时 */ } cycles.set(loc, c === "h11" || c === "h12"); }
  return cycles.get(loc);
};
/* 给人看的钟点，按语言的习惯 */
export const clock = (w) => (twelve() ? df({ hour: "numeric", minute: "2-digit" }).format(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi)) : hm(w));

export const endOf = (e) => (e.end ?? e.start + 3 * HOUR);
export const LIVE_GRACE = 12 * HOUR;
/* 到 now 为止最后一条「下一环节」 */
function lastStep(e, now) {
  let cur = null;
  for (const x of e.steps || []) if (x.at <= now && (!cur || x.at > cur.at)) cur = x;
  return cur;
}
/* 这一场现在处在哪一步：主办的人按过的为准，没按过就看时间 */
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
/* 谁算主办（pol: the event's hosts as they are now） */
export const isHost = (e, who) => !!who && (e.hosts || [e.host]).includes(who);
/* 议程里现在讲到哪一段：进行中（或者到点了）才算 */
export function nowIn(e, now = Date.now()) {
  if (!["live", "due"].includes(phase(e, now))) return -1;
  const st = lastStep(e, now);
  if (st && st.i < e.agenda.length) return st.i;
  let at = -1;
  e.agenda.forEach((x, i) => { if (x.at <= now) at = i; });
  return at;
}
