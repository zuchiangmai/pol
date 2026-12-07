import { fmt } from "@pol/ui/helpers";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import type { PlazaEvent } from "../model.ts";
import { type Wall, wall, zoneOk } from "../when.ts";

const DAY = 24 * 3_600_000;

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
