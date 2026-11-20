// What the time decides on 广场's wall, worked out by the page from the
// minute the plugin gives it: where an event stands now, what comes next, and
// how a day, a time of day and a recording's length are written. Times are in
// the event's own zone, as 活动 writes them; an event with no zone, or one
// Intl does not know, is drawn in the device's.

import { fmt } from "@pol/ui/helpers";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import type { PlazaEvent } from "../model.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How far ahead the row at the top looks, and how many events it holds (V0.2's SOON_AHEAD, SOON_MAX). */
export const SOON_AHEAD = 21 * DAY;
export const SOON_MAX = 12;

/** A wall time: year, month (1–12), day, hour, minute. */
export interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
}

/** Whether a zone is named and Intl knows it: an event's zone is what its host wrote. */
export function zoneOk(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** A moment's wall time in a zone; no zone, or one Intl does not know, is the device's. */
export function wall(ts: number, tz: string): Wall {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zoneOk(tz) ? tz : undefined,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(ts);
  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: part("year"), mo: part("month"), d: part("day"), h: part("hour") % 24, mi: part("minute") };
}

/** A wall time's day, laid out by Intl's options in the person's language (the zone is changed already: drawn as UTC). */
export const wallFmt = (w: Wall, opts: Intl.DateTimeFormatOptions): string =>
  fmt.dateTime(Date.UTC(w.y, w.mo - 1, w.d), { ...opts, timeZone: "UTC" });

/** A time of day, the same way everywhere (fmt.clock: 下午7:30, 7:30 PM, 9:30, 08:00); the wall time is already in its zone. */
const timeOf = (w: Wall): string => fmt.clock(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi), "UTC");

/** A day with its weekday: 9月28日周一, Mon, Sep 28. */
const dayLabel = (w: Wall): string => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });

/** When an event starts, for the row at the top: today, tomorrow, or the day, then the time, then (GMT…) when the device's zone differs. */
export function whenOf(e: PlazaEvent, now: number, today: string, tomorrow: string): string {
  const w = wall(e.start, e.tz);
  const here = wall(now, e.tz);
  const gap = Date.UTC(w.y, w.mo - 1, w.d) - Date.UTC(here.y, here.mo - 1, here.d);
  const day = gap === 0 ? today : gap === DAY ? tomorrow : dayLabel(w);
  return `${day} ${timeOf(w)}${zoneOk(e.tz) ? zoneSuffix(e.tz, e.start) : ""}`;
}

/** Where an event stands at `now`: what a host pressed (started, ended, cancelled), else the time. */
export function phaseOf(e: PlazaEvent, now: number): "cancelled" | "ended" | "live" | "past" | "due" | "upcoming" {
  if (e.state === "cancelled") return "cancelled";
  if (e.state === "ended") return "ended";
  if (e.state === "live") return now > e.end + 12 * HOUR ? "past" : "live";
  if (now > e.end) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}

/** Whether an event is under way at `now`: started by its host, or begun and not over. */
export const under = (e: PlazaEvent, now: number): boolean => {
  const phase = phaseOf(e, now);
  return phase === "live" || phase === "due";
};

/** What comes next at `now`: the events not ended that start within SOON_AHEAD, nearest first, at most SOON_MAX. */
export const soonOf = (coming: readonly PlazaEvent[], now: number): PlazaEvent[] =>
  coming.filter((e) => e.end >= now && e.start <= now + SOON_AHEAD).slice(0, SOON_MAX);

/** A recording's length written as 12:31 or 1:12:08. */
export function lengthOf(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = s % 60;
  const two = (n: number): string => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(x)}` : `${m}:${two(x)}`;
}
