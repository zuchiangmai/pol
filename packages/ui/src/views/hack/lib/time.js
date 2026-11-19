/* 黑客松's view needs three of V0.2's time helpers (sibian-os src/lib/ev.js), copied as they were: an instant's wall
   time in a zone, and back. pol's events carry no zone yet: tz is undefined, and Intl then uses the person's own. */
const HOUR = 3600e3;

/* ---------- 时间：存的是时刻（毫秒）加一个时区名，显示时按那个时区的墙上时间 ---------- */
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
const offsetOf = (ts, tz) => { const w = wall(ts, tz); return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ts / 60000) * 60000; };
/* 反过来：某个时区里的墙上时间（datetime-local 的值）是哪个时刻。
   拿前后一天半的两个时差各试一次，墙上时间对得上的就是；夏令时往回拨、同一个钟点有两次的，取前一次；
   往前拨、这个钟点根本不存在的（纽约 3 月的 02:30），按拨钟之前的时差算，落在拨过之后（03:30），和日历软件一样 */
export function zoned(value, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || "");
  if (!m) return NaN;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const before = offsetOf(guess - 36 * HOUR, tz), after = offsetOf(guess + 36 * HOUR, tz);
  const fits = [...new Set([guess - before, guess - after])].filter((ts) => { const w = wall(ts, tz); return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) === guess; });
  return fits.length ? Math.min(...fits) : guess - before;
}
const two = (n) => String(n).padStart(2, "0");
export const inputValue = (ts, tz) => { const w = wall(ts, tz); return `${w.key}T${two(w.h)}:${two(w.mi)}`; };
