import type { Ev } from "../../model.ts";
import { type Kit, ofCity } from "../kit.ts";
import { inCity, mdLabel, wall } from "./ev.ts";

const byStart = (a: Ev, b: Ev): number => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function seasonsOf(k: Pick<Kit, "world" | "city">): Ev[] {
  const c = k.city;
  return [...k.world.values()]
    .filter((e) => e.kind === "season" && e.state !== "cancelled" && (c ? inCity(e, c) : e.review !== "wait" && e.review !== "no"))
    .sort(byStart);
}

export function eventsIn(k: Pick<Kit, "world" | "city">, id: string): Ev[] {
  const c = k.city;
  return [...k.world.values()].filter((e) => e.season === id && e.state !== "cancelled" && (!c || ofCity(e, c))).sort(byStart);
}

export function seasonSpan(e: Pick<Ev, "start" | "end" | "tz">): string {
  const a = wall(e.start, e.tz);
  const b = wall(Math.max(e.start, (e.end ?? e.start) - 1), e.tz);
  return a.key === b.key ? mdLabel(a) : `${mdLabel(a)} – ${mdLabel(b)}`;
}
