// The time helpers 布告栏's view takes from V0.2's events library (sibian-os
// src/lib/ev.js), as 活动 writes a time: an instant's wall time in the
// event's zone, the time of day as the person's language writes it (19:30,
// 下午7:30, 7:30 PM), and the zone after it when the device's differs. An
// event with no zone, or one Intl does not know, is drawn in the device's.

import { locale } from "../../../v02/lib/i18n.js";
import { zoneSuffix } from "../../../v02/ui/zone-picker.tsx";

interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
}

const deviceZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

const known = new Map<string, boolean>();
/** Whether a zone is named and Intl knows it: an event's zone is what its host wrote. */
export function zoneOk(tz: string | undefined): tz is string {
  if (!tz) return false;
  let ok = known.get(tz);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      ok = true;
    } catch {
      ok = false;
    }
    if (known.size >= 512) known.clear();
    known.set(tz, ok);
  }
  return ok;
}

const walls = new Map<string, Intl.DateTimeFormat>();
function wall(ts: number, tz: string): Wall {
  let f = walls.get(tz);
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
    walls.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(ts).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute };
}

const two = (n: number): string => String(n).padStart(2, "0");

const cycles = new Map<string, boolean>();
const twelve = (loc: string): boolean => {
  let c = cycles.get(loc);
  if (c === undefined) {
    let cycle = "h23";
    try {
      cycle = new Intl.DateTimeFormat(loc, { hour: "numeric" }).resolvedOptions().hourCycle || "h23";
    } catch {
      // A language Intl does not know reads the 24-hour clock.
    }
    c = cycle === "h11" || cycle === "h12";
    cycles.set(loc, c);
  }
  return c;
};

const clocks = new Map<string, Intl.DateTimeFormat>();
/** A time of day as the language writes it (19:30, 下午7:30, 7:30 PM); the wall time is already in its zone. */
function clock(w: Wall): string {
  const loc = locale() as string;
  if (!twelve(loc)) return `${two(w.h)}:${two(w.mi)}`;
  let f = clocks.get(loc);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(loc, { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
    } catch {
      f = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
    }
    clocks.set(loc, f);
  }
  return f.format(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi));
}

/** When an event starts, in its own zone, followed by (GMT…) when the device's differs at that moment, as 活动 writes it. */
export function startsAt(ts: number, tz: string | undefined): string {
  return zoneOk(tz) ? clock(wall(ts, tz)) + zoneSuffix(tz, ts) : clock(wall(ts, deviceZone()));
}
