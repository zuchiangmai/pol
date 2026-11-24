// Wall time in a zone, and the labels of days and months, as Social Layer's
// parts write them (V0.2's lib/ev.js, the part they used): a time is kept as
// an instant and a zone's name, and shown as the wall time in that zone. An
// event with no zone name is shown in the viewer's. Days, months and weekdays
// are in the person's language (Intl).

import { fmt } from "@pol/ui/helpers";
import { lang } from "@pol/locale/words";

const HOUR = 3_600_000;

/** The language dates are written in: the pseudo-language's are English (V0.2's i18n.js locale). */
const locale = (): string => (lang() === "en-XA" ? "en" : lang());

/** A wall time: its year, month (1–12), day, hour, minute, weekday (0 Sunday) and day's key (YYYY-MM-DD). */
export interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
  readonly wd: number;
  readonly key: string;
}

/** The zone this device is in. */
export const localTz = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

const parts = (tz: string): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

/** The wall time of `ts` in the zone `tz` (none: the viewer's). */
export function wall(ts: number, tz: string): Wall {
  const p = Object.fromEntries(
    parts(tz || localTz())
      .formatToParts(ts)
      .map((x) => [x.type, x.value]),
  ) as Record<string, string>;
  const y = Number(p.year);
  const mo = Number(p.month);
  const d = Number(p.day);
  return {
    y,
    mo,
    d,
    h: Number(p.hour) % 24,
    mi: Number(p.minute),
    wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(),
    key: `${p.year}-${p.month}-${p.day}`,
  };
}

/** A day's wall time from its key (YYYY-MM-DD; YYYY-MM is its month's first day). */
export const wallOf = (key: string): Wall => {
  const y = Number(key.slice(0, 4));
  const mo = Number(key.slice(5, 7));
  const d = Number(key.slice(8, 10)) || 1;
  return { y, mo, d, h: 0, mi: 0, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key };
};

const label = (opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  try {
    return new Intl.DateTimeFormat(locale(), { ...opts, timeZone: "UTC" });
  } catch {
    return new Intl.DateTimeFormat("en", { ...opts, timeZone: "UTC" });
  }
};

/** A wall time's day as Intl writes it with `opts`: the wall time is already in its zone, so the day is taken as UTC's. */
export const wallFmt = (w: Pick<Wall, "y" | "mo" | "d">, opts: Intl.DateTimeFormatOptions): string =>
  label(opts).format(Date.UTC(w.y, w.mo - 1, w.d ?? 1));

/** A weekday's name: 0 is Sunday (2023-01-01 was one). */
export const weekday = (wd: number, style: "narrow" | "short" | "long" = "short"): string =>
  label({ weekday: style }).format(Date.UTC(2023, 0, 1 + wd));

/** The day a week starts on in the person's language (0 Sunday, 1 Monday); Sunday where the browser cannot say. */
export function weekStart(): number {
  try {
    const l = new Intl.Locale(locale()) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const w = l.getWeekInfo ? l.getWeekInfo() : l.weekInfo;
    return w ? w.firstDay % 7 : 0;
  } catch {
    return 0;
  }
}

/** A time of day as everywhere on the page (fmt.clock): the wall time is already in its zone, so it is written as UTC's. */
export const clock = (w: Wall): string => fmt.clock(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi), "UTC");
/** 9月28日 / Sep 28 */
export const mdLabel = (w: Pick<Wall, "y" | "mo" | "d">): string => wallFmt(w, { month: "short", day: "numeric" });
/** 9月28日周一 / Mon, Sep 28 */
export const dayLabel = (w: Pick<Wall, "y" | "mo" | "d">): string => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });

/** Whether an event is over at `now`, by the clock alone: three hours after its start when it names no end. */
export const over = (e: { readonly start: number; readonly end: number | null }, now: number): boolean =>
  now > (e.end ?? e.start + 3 * HOUR);

/** How a place is matched to a venue: trimmed, spaces folded, lower case. */
export const placeKey = (place: string): string =>
  String(place || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
