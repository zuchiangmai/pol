// The part of V0.2's lib/ev.js 回声's page uses: an event's wall time in its
// own zone, the short date label, when an event is over, and its colour. The
// page counts days in the event's zone (the app's compartment has no zone
// database). Pure, given the person's language through fmt.

import { fmt } from "@pol/ui/helpers";
import type { EchoEvent } from "../../model.ts";

const HOUR = 3_600_000;

/** A wall time: year, month (1–12), day, hour, minute. */
export interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
}

const zones = new Map<string, Intl.DateTimeFormat>();
const zoned = (tz: string | undefined): Intl.DateTimeFormat => {
  const key = tz ?? "";
  let f = zones.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    zones.set(key, f);
  }
  return f;
};

/** The wall time of `ts` in the zone `tz`; an event that names no zone is in the viewer's own. */
export function wall(ts: number, tz: string | undefined): Wall {
  const p = Object.fromEntries(
    zoned(tz)
      .formatToParts(ts)
      .map((x) => [x.type, x.value]),
  );
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute) };
}

/** 9月28日 / Sep 28, in the person's language: the wall day itself, not moved again to another zone. */
export const mdLabel = (w: Wall): string => fmt.dateTime(Date.UTC(w.y, w.mo - 1, w.d), { month: "short", day: "numeric", timeZone: "UTC" });

export const endOf = (e: EchoEvent): number => e.end ?? e.start + 3 * HOUR;

/** Whether the event's time is past (pol has no host-pressed end: it goes by the clock alone). */
export const over = (e: EchoEvent, now = Date.now()): boolean => now > endOf(e);

/** The event's colour: a hue made of its ref. */
export const hueOf = (e: EchoEvent): number => {
  let h = 2166136261;
  for (let i = 0; i < e.id.length; i++) {
    h ^= e.id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % 360;
};

/** Which day `at` is, counted in the event's zone from its start day (day 0). */
export function dayOf(at: number, e: EchoEvent): number {
  const a = wall(at, e.tz);
  const b = wall(e.start, e.tz);
  return Math.round((Date.UTC(a.y, a.mo - 1, a.d) - Date.UTC(b.y, b.mo - 1, b.d)) / 86_400_000);
}

/** 大使馆's place for the city's keys. */
export const keysHref = (city: string): string => `/embassy/${city}/foundations/keys`;
