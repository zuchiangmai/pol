// Wall-clock date and minute math in the viewer's offset (`zone` minutes ahead
// of UTC), keeping components pure and deterministic without calling `Date.now()`.

export const DAY_MS = 86_400_000;
export const HOUR_START = 9;
export const HOUR_END = 22;

const two = (n: number): string => String(n).padStart(2, "0");

/** Formats epoch `ms` as `YYYY-MM-DD` in `zone` minutes ahead of UTC. */
export function ymdOf(ms: number, zone: number): string {
  const d = new Date(ms + zone * 60_000);
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
}

/** Formats epoch `ms` as `HH:MM` (24-hour) in `zone` minutes ahead of UTC. */
export function hmOf(ms: number, zone: number): string {
  const d = new Date(ms + zone * 60_000);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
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

/** Start of day `[from, to)` for `ymd` in `zone` minutes ahead of UTC. */
export function boundsOfYmd(ymd: string, zone: number): readonly [from: number, to: number] {
  const from = epochOf(ymd, "00:00", zone);
  return [from, from + DAY_MS];
}

/** Half-hour time options between `fromHour` and `toHour` inclusive (`09:00`..`22:00`). */
export function halfHourOptions(fromHour = 8, toHour = 22): readonly string[] {
  const out: string[] = [];
  for (let h = fromHour; h <= toHour; h++) {
    out.push(`${two(h)}:00`);
    if (h < toHour) out.push(`${two(h)}:30`);
  }
  return out;
}
