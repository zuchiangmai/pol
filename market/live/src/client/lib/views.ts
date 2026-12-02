import type { Room, RoomView, Thought } from "../../model.ts";

/** The thoughts among `says` that count as their writers' own stance: a host's are topics, shown once at the head of the room. */
export const stance = (says: readonly Thought[]): Thought[] => says.filter((x) => x.own);

/** The thoughts of `says` that stand on their own in that list: one that answers another of the same list is drawn under it. */
export function tops(says: readonly Thought[]): Thought[] {
  const ids = new Set(says.map((x) => x.id));
  return says.filter((x) => x.re === undefined || !ids.has(x.re));
}

/** The room's open thoughts that answer each thought, by its id, oldest first. */
export function answersOf(flow: readonly Thought[]): Map<string, Thought[]> {
  const out = new Map<string, Thought[]>();
  for (const x of flow) {
    if (x.re === undefined) continue;
    const list = out.get(x.re);
    if (list) list.push(x);
    else out.set(x.re, [x]);
  }
  return out;
}

/** The views with the most people first; among equals, in the summary's order. */
export const ranked = <V extends { readonly id: number; readonly n: number }>(views: readonly V[]): V[] =>
  [...views].sort((a, b) => b.n - a.n || a.id - b.id);

/** Who leans to view `v`: the writers of its thoughts first, the most liked thought's first, then the others in the room's order. */
export function leaners(room: Room, v: RoomView): string[] {
  const all = [...room.placed.of].filter(([, at]) => at === v.id).map(([who]) => who);
  const here = new Set(all);
  return [...new Set([...v.says.filter((x) => x.own && here.has(x.by)).map((x) => x.by), ...all])];
}

/** How many took part and lean to no view yet: those there who neither wrote nor liked are not counted. */
export const thinking = (room: Room): number => Math.max(0, room.placed.people - room.placed.of.size);

/**
 * Who has said something with a stance while the room is still too small to summarise, earliest first: the writers of
 * its own, unmarked thoughts the summary did not set aside, as many as the room counts (Room.voices).
 */
export function voiced(room: Room): string[] {
  const aside = new Set(room.off.map((x) => x.id));
  const who = new Set(room.flow.filter((x) => x.own && x.mark === undefined && !aside.has(x.id)).map((x) => x.by));
  return [...who].slice(0, room.voices);
}
