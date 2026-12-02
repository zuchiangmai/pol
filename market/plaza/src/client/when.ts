import { LIVE_GRACE_MS } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import type { PlazaEvent } from "../model.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SOON_AHEAD = 21 * DAY;
const SOON_MAX = 12;

interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
}

function zoneOk(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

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

export const wallFmt = (w: Wall, opts: Intl.DateTimeFormatOptions): string =>
  fmt.dateTime(Date.UTC(w.y, w.mo - 1, w.d), { ...opts, timeZone: "UTC" });

const timeOf = (w: Wall): string => fmt.clock(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi), "UTC");

const dayLabel = (w: Wall): string => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });

export function whenOf(e: PlazaEvent, now: number, today: string, tomorrow: string): string {
  const w = wall(e.start, e.tz);
  const here = wall(now, e.tz);
  const gap = Date.UTC(w.y, w.mo - 1, w.d) - Date.UTC(here.y, here.mo - 1, here.d);
  const day = gap === 0 ? today : gap === DAY ? tomorrow : dayLabel(w);
  return `${day} ${timeOf(w)}${zoneOk(e.tz) ? zoneSuffix(e.tz, e.start) : ""}`;
}

function phaseOf(e: PlazaEvent, now: number): "cancelled" | "ended" | "live" | "past" | "due" | "upcoming" {
  if (e.state === "cancelled") return "cancelled";
  if (e.state === "ended") return "ended";
  if (e.state === "live") return now > e.end + LIVE_GRACE_MS ? "past" : "live";
  if (now > e.end) return "past";
  if (e.end - e.start > 36 * HOUR) return now >= e.start + 12 * HOUR ? "past" : now >= e.start ? "due" : "upcoming";
  if (now >= e.start) return "due";
  return "upcoming";
}

export const under = (e: PlazaEvent, now: number): boolean => {
  const phase = phaseOf(e, now);
  return phase === "live" || phase === "due";
};

/** Upcoming/live events within `SOON_AHEAD`; when `dedup` is true, recurring series show only their soonest session. */
export function soonOf(coming: readonly PlazaEvent[], now: number, dedup = true): PlazaEvent[] {
  const seenSeries = new Set<string>();
  const out: PlazaEvent[] = [];
  for (const e of coming) {
    if (e.end < now || e.start > now + SOON_AHEAD) continue;
    if (dedup && e.seriesKey) {
      if (seenSeries.has(e.seriesKey)) continue;
      seenSeries.add(e.seriesKey);
    }
    out.push(e);
    if (out.length >= SOON_MAX) break;
  }
  return out;
}
