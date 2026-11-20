// Dates in an event's own zone (V0.2's lib/ev.js): the wall time of a moment
// in a zone, and its day, weekday, month and clock in the person's language.
// A zone Intl does not know is the device's.

import { fmt } from "@pol/ui/helpers";

/** A wall time: year, month (1–12), day, hour, minute, weekday (0 is Sunday), and the day as yyyy-mm-dd. */
export interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
  readonly wd: number;
  readonly key: string;
}

const known = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
/** Whether a zone is named and Intl knows it: an event's zone is what its host wrote. */
export const zoneOk = (tz: string | undefined): tz is string => !!tz && known(tz);

const parts = (ts: number, tz: string | undefined): Record<string, string> =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zoneOk(tz) ? tz : undefined,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(ts)
      .map((x) => [x.type, x.value]),
  );

/** A moment's wall time in a zone. */
export function wall(ts: number, tz: string | undefined): Wall {
  const p = parts(ts, tz);
  const y = Number(p.year);
  const mo = Number(p.month);
  const d = Number(p.day);
  const h = Number(p.hour) % 24;
  const mi = Number(p.minute);
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}

/** A wall time's day, laid out by Intl's options in the person's language (the zone is changed already: drawn as UTC). */
export const wallFmt = (w: { readonly y: number; readonly mo: number; readonly d?: number }, opts: Intl.DateTimeFormatOptions): string =>
  fmt.dateTime(Date.UTC(w.y, w.mo - 1, w.d ?? 1), { ...opts, timeZone: "UTC" });

/** A weekday by its number, 0 for Sunday (1 January 2023 was a Sunday). */
export const weekday = (wd: number, style: "short" | "long" | "narrow" = "short"): string =>
  fmt.dateTime(Date.UTC(2023, 0, 1 + wd), { weekday: style, timeZone: "UTC" });

/** The hour and minute of a wall time, written as everywhere in pol (fmt.clock). */
export const hourOf = (w: Wall): string => fmt.clock(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi), "UTC");

/** 9月28日 / Sep 28 */
export const mdLabel = (w: Wall): string => wallFmt(w, { month: "short", day: "numeric" });

/** 2026年10月 / October 2026 */
export const monthLabel = (w: { readonly y: number; readonly mo: number; readonly d?: number }): string =>
  wallFmt(w, { year: "numeric", month: "long" });

/** On the city's calendar: reviewed, or needing none. */
export const listed = (e: { readonly review?: string }): boolean => e.review === "" || e.review === "ok";
