// When an event starts, as 活动 writes it (V0.2's events library, which
// 布告栏's view took it from): the wall time in the event's own zone, the time
// of day as the person's language writes it (19:30, 下午7:30, 7:30 PM), and
// the zone after it when the device's differs at that moment. An event with
// no zone, or one Intl does not know, is drawn in the device's.

import { fmt } from "@pol/ui/kit";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";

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

/** Whether a zone is named and Intl knows it: an event's zone is what its host wrote. */
export function zoneOk(tz: string | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function wall(ts: number, tz: string): Wall {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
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

/** A time of day, the same way everywhere (fmt.clock); the wall time is already in its zone. */
const clock = (w: Wall): string => fmt.clock(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi), "UTC");

/** When an event starts, in its own zone, followed by (GMT…) when the device's differs at that moment. */
export function startsAt(ts: number, tz: string | undefined): string {
  return zoneOk(tz) ? clock(wall(ts, tz)) + zoneSuffix(tz, ts) : clock(wall(ts, deviceZone()));
}
