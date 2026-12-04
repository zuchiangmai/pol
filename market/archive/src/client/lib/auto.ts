import type { ArcAuto, Archive, Chan } from "../../model.ts";
import { wall, zoneOk } from "./ev.ts";
import { onShelf } from "./shelf.ts";

type Seen = Pick<Archive, "chans" | "here">;
type T = (s: string, v?: Record<string, unknown>) => string;

/** The events the auto-collect sheet lists: the city's events and those already chosen, whose title holds what was typed, the latest first. */
export function autoEventsOf(w: Seen, chosen: ReadonlySet<string>, typed: string): Chan[] {
  const q = typed.trim().toLowerCase();
  const out: Chan[] = [];
  for (const c of w.chans.values()) {
    if (c.kind !== "event" || !c.ev || !(chosen.has(c.id) || onShelf(c, w.here))) continue;
    if (q === "" || c.title.toLowerCase().includes(q)) out.push(c);
  }
  return out.sort((a, b) => (b.ev?.start ?? 0) - (a.ev?.start ?? 0) || (a.id < b.id ? -1 : 1));
}

/** The listed events by the day they start on (`YYYY-MM-DD` in each event's own zone), each day's in the order they start. */
export function autoDaysOf(list: readonly Chan[]): Map<string, Chan[]> {
  const days = new Map<string, Chan[]>();
  for (const c of list) {
    if (!c.ev) continue;
    const key = wall(c.ev.start, c.ev.tz).key;
    const day = days.get(key);
    if (day) day.push(c);
    else days.set(key, [c]);
  }
  for (const day of days.values()) day.sort((a, b) => (a.ev?.start ?? 0) - (b.ev?.start ?? 0) || (a.id < b.id ? -1 : 1));
  return days;
}

/** The zone the sheet's calendar is drawn in: the first listed event's, when Intl knows it. */
export const autoZoneOf = (list: readonly Chan[]): string | undefined => list.map((c) => c.ev?.tz).find(zoneOk);

/** How many of a day's events are chosen: none, some or all, as its 「全选当天」 box shows. */
export function dayState(day: readonly Chan[], chosen: ReadonlySet<string>): "false" | "mixed" | "true" {
  const n = day.filter((c) => chosen.has(c.id)).length;
  return n === 0 ? "false" : n === day.length ? "true" : "mixed";
}

/** The tags the auto-collect sheet offers: those of the city's events that are not cancelled, the most used first, then any already chosen. */
export function autoTagsOf(w: Seen, chosen: readonly string[]): string[] {
  const n = new Map<string, { readonly label: string; count: number }>();
  for (const c of w.chans.values()) {
    if (c.kind !== "event" || !c.ev || c.ev.state === "cancelled" || !onShelf(c, w.here)) continue;
    for (const raw of c.ev.tags ?? []) {
      const tag = raw.trim();
      const had = n.get(tag.toLowerCase());
      if (tag === "") continue;
      if (had) had.count++;
      else n.set(tag.toLowerCase(), { label: tag, count: 1 });
    }
  }
  for (const tag of chosen) if (!n.has(tag.toLowerCase())) n.set(tag.toLowerCase(), { label: tag, count: 0 });
  return [...n.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).map((x) => x.label);
}

/** Whether `tags` holds `tag`, its case aside. */
export const hasTag = (tags: readonly string[], tag: string): boolean => tags.some((x) => x.toLowerCase() === tag.toLowerCase());

const tagsSaid = (a: ArcAuto): string | null => (a.tags.length ? a.tags.map((x) => `#${x}`).join(" ") : null);

/** What a topic collects by itself, as a line under its name and in its row: 「自动收录 3 场活动 · #longevity」. */
export const autoLine = (a: ArcAuto, t: T): readonly (string | null)[] => [
  a.events.length ? t("Auto-collects from {n, plural, one {# event} other {# events}}", { n: a.events.length }) : t("Auto-collects"),
  tagsSaid(a),
];

/** The same, as the value of its fact 「自动收录」 on a wide page: 「活动 3 场 · #longevity」. */
export const autoFact = (a: ArcAuto, t: T): readonly (string | null)[] => [
  a.events.length ? t("{n, plural, one {# event} other {# events}}", { n: a.events.length }) : null,
  tagsSaid(a),
];
