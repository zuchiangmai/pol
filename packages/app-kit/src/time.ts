/** Minimal clock surface providing current epoch milliseconds. */
export interface ClockLike {
  now(): number;
}

/** Default wall-clock provider used only when no injected `ctx.clock` is present. */
export const SYSTEM_CLOCK: ClockLike = {
  now: () => Date.now(),
};

/** Reads current epoch milliseconds from an injected clock, falling back to `SYSTEM_CLOCK` when absent. */
export function clockNow(clock?: ClockLike | null): number {
  return (clock ?? SYSTEM_CLOCK).now();
}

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

/** Milliseconds in a 24-hour day. */
export const DAY_MS = 86_400_000;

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

/** Formats epoch `ms` as `YYYY-MM-DD` in `zone` minutes ahead of UTC. */
export function ymdOf(ms: number, zone: number): string {
  const p = parts(ms, zone);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
}

/** Formats epoch `ms` as `HH:MM` (24-hour) in `zone` minutes ahead of UTC. */
export function hmOf(ms: number, zone: number): string {
  return clock(ms, zone);
}

/** Parses `YYYY-MM-DD` + `HH:MM` in `zone` minutes ahead of UTC back to epoch `ms`. */
export function epochOf(ymd: string, hm: string, zone: number): number {
  const [y = Number.NaN, m = Number.NaN, d = Number.NaN] = ymd.split("-").map(Number);
  const [hh = Number.NaN, mm = Number.NaN] = hm.split(":").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d) || !Number.isFinite(hh) || !Number.isFinite(mm)) {
    return Number.NaN;
  }
  return Date.UTC(y, m - 1, d, hh, mm) - zone * 60_000;
}

/** Start and exclusive end timestamps `[from, to)` for `ymd` in `zone` minutes ahead of UTC. */
export function boundsOfYmd(ymd: string, zone: number): readonly [from: number, to: number] {
  const from = epochOf(ymd, "00:00", zone);
  return [from, from + DAY_MS];
}

/** Half-hour time options between `fromHour` and `toHour` inclusive (`08:00`..`22:00`). */
export function halfHourOptions(fromHour = 8, toHour = 22): readonly string[] {
  const out: string[] = [];
  for (let h = fromHour; h <= toHour; h++) {
    out.push(`${pad(h)}:00`);
    if (h < toHour) out.push(`${pad(h)}:30`);
  }
  return out;
}
