import type { Room, RoomView, Thought } from "../../model.ts";

export const stance = (says: readonly Thought[]): Thought[] => says.filter((x) => x.own);

export function tops(says: readonly Thought[]): Thought[] {
  const ids = new Set(says.map((x) => x.id));
  return says.filter((x) => x.re === undefined || !ids.has(x.re));
}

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

export const ranked = <V extends { readonly id: number; readonly n: number }>(views: readonly V[]): V[] =>
  [...views].sort((a, b) => b.n - a.n || a.id - b.id);

export function leaners(room: Room, v: RoomView): string[] {
  const all = [...room.placed.of].filter(([, at]) => at === v.id).map(([who]) => who);
  const here = new Set(all);
  return [...new Set([...v.says.filter((x) => x.own && here.has(x.by)).map((x) => x.by), ...all])];
}

export const thinking = (room: Room): number => Math.max(0, room.placed.people - room.placed.of.size);

export function voiced(room: Room): string[] {
  const aside = new Set(room.off.map((x) => x.id));
  const who = new Set(room.flow.filter((x) => x.own && x.mark === undefined && !aside.has(x.id)).map((x) => x.by));
  return [...who].slice(0, room.voices);
}
