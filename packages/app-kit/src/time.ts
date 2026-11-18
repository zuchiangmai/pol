// Times as an app shows them. An app's compartment has no clock and no
// locale of its own: it is given `now` and the zone by ctx.clock, and these
// functions do the arithmetic.

const pad = (n: number): string => String(n).padStart(2, "0");
const DAYS = ["日", "一", "二", "三", "四", "五", "六"] as const;

interface Parts {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
  readonly day: number;
}

/** The calendar fields of `at` in a zone `zone` minutes ahead of UTC. */
function parts(at: number, zone: number): Parts {
  const t = new Date(at + zone * 60_000);
  return {
    y: t.getUTCFullYear(),
    mo: t.getUTCMonth() + 1,
    d: t.getUTCDate(),
    h: t.getUTCHours(),
    mi: t.getUTCMinutes(),
    day: t.getUTCDay(),
  };
}

/** The month and the day of the month, for a date block. */
export function monthDay(at: number, zone: number): { month: number; day: number } {
  const p = parts(at, zone);
  return { month: p.mo, day: p.d };
}

/** 11月18日 周三 */
export function day(at: number, zone: number): string {
  const p = parts(at, zone);
  return `${p.mo}月${p.d}日 周${DAYS[p.day]}`;
}

/** 19:30 */
export function clock(at: number, zone: number): string {
  const p = parts(at, zone);
  return `${pad(p.h)}:${pad(p.mi)}`;
}

/** 11月18日 周三 19:30 */
export function moment(at: number, zone: number): string {
  return `${day(at, zone)} ${clock(at, zone)}`;
}

/** 11月18日 周三 19:30–21:00; the day is said again only when the end falls on another. */
export function span(start: number, end: number, zone: number): string {
  return day(start, zone) === day(end, zone)
    ? `${moment(start, zone)}–${clock(end, zone)}`
    : `${moment(start, zone)} – ${moment(end, zone)}`;
}

/** 刚刚, 5 分钟前, 3 小时前, 2 天前, then the date. */
export function ago(at: number, now: number, zone: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))} 天前`;
  return day(at, zone);
}

/** What a datetime-local input holds for `at`: 2026-11-18T19:30. */
export function toInput(at: number, zone: number): string {
  const p = parts(at, zone);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/** The time a datetime-local or date input names in this zone; undefined when it names none. */
export function fromInput(value: string, zone: number): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(value);
  if (!m) return undefined;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)) - zone * 60_000;
  return Number.isFinite(at) ? at : undefined;
}
