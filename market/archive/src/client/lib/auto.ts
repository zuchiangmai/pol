import type { ArcAuto, Archive, Chan } from "../../model.ts";
import { byDay, zoneOk } from "./ev.ts";
import { onShelf } from "./shelf.ts";

type Seen = Pick<Archive, "chans" | "here">;
type T = (s: string, v?: Record<string, unknown>) => string;

export function autoEventsOf(w: Seen, chosen: ReadonlySet<string>, typed: string): Chan[] {
  const q = typed.trim().toLowerCase();
  const out: Chan[] = [];
  for (const c of w.chans.values()) {
    if (c.kind !== "event" || !c.ev || !(chosen.has(c.id) || onShelf(c, w.here))) continue;
    if (q === "" || c.title.toLowerCase().includes(q)) out.push(c);
  }
  return out.sort((a, b) => (b.ev?.start ?? 0) - (a.ev?.start ?? 0) || (a.id < b.id ? -1 : 1));
}

export const autoDaysOf = (list: readonly Chan[]): Map<string, Chan[]> => byDay(list, (c) => c.ev);

export const autoZoneOf = (list: readonly Chan[]): string | undefined => list.map((c) => c.ev?.tz).find(zoneOk);

export function dayState(day: readonly Chan[], chosen: ReadonlySet<string>): "false" | "mixed" | "true" {
  const n = day.filter((c) => chosen.has(c.id)).length;
  return n === 0 ? "false" : n === day.length ? "true" : "mixed";
}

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

export const hasTag = (tags: readonly string[], tag: string): boolean => tags.some((x) => x.toLowerCase() === tag.toLowerCase());

const tagsSaid = (a: ArcAuto): string | null => (a.tags.length ? a.tags.map((x) => `#${x}`).join(" ") : null);

export const autoLine = (a: ArcAuto, t: T): readonly (string | null)[] => [
  a.events.length ? t("Auto-collects from {n, plural, one {# event} other {# events}}", { n: a.events.length }) : t("Auto-collects"),
  tagsSaid(a),
];

export const autoFact = (a: ArcAuto, t: T): readonly (string | null)[] => [
  a.events.length ? t("{n, plural, one {# event} other {# events}}", { n: a.events.length }) : null,
  tagsSaid(a),
];
