import { type Placed, type SeatKey, type Thought, UNDECIDED, type View, type ViewDoc } from "./model.ts";

export const tailOf = (id: string): string => id.slice(-8);

/** Newest first. */
export const byNew = (a: Thought, b: Thought): number => b.at - a.at || (a.id < b.id ? 1 : -1);
/** Oldest first. */
export const byTime = (a: Thought, b: Thought): number => a.at - b.at || (a.id < b.id ? -1 : 1);

/** Resolves full ids and legacy aliases, using signing time and id to break collisions. */
export function resolveThoughts<T extends { readonly id: string; readonly at: number }>(
  says: Iterable<T>,
  alias: (x: T) => string = (x) => tailOf(x.id),
): (ref: string) => T | undefined {
  const full = new Map<string, T>();
  const tails = new Map<string, T>();
  for (const x of says) {
    full.set(x.id, x);
    const key = alias(x);
    if (key === "") continue;
    const prev = tails.get(key);
    if (!prev || x.at < prev.at || (x.at === prev.at && x.id < prev.id)) tails.set(key, x);
  }
  return (ref) => full.get(ref) ?? tails.get(ref);
}

export function thoughtIds(resolve: (ref: string) => { readonly id: string } | undefined, refs: readonly string[]): Set<string> {
  const ids = new Set<string>();
  for (const ref of refs) {
    const thought = resolve(ref);
    if (thought) ids.add(thought.id);
  }
  return ids;
}

const PRIMER = 3;

/** The room's primer for `me` (Room.primer): `thoughts` are all of the room's, hidden or not; `open` those not hidden. */
export function primerOf(thoughts: readonly Thought[], open: readonly Thought[], me: string, seat = ""): Thought[] {
  const mine = (who: string): boolean => who !== "" && (who === me || who === seat);
  if (me === "" || thoughts.some((x) => x.mine === true || mine(x.by) || [...x.likes].some(mine))) return [];
  return [...open].sort((a, b) => b.ups - a.ups || byNew(a, b)).slice(0, PRIMER);
}

/** The views from left to right on the seats: the first leftmost, the second rightmost, the rest between. */
export function seatOrder<T extends { readonly id: number }>(views: readonly T[]): T[] {
  const v = [...views].sort((a, b) => a.id - b.id);
  const [first, second, ...rest] = v;
  return first === undefined || second === undefined ? v : [first, ...rest, second];
}

/** The open thoughts a view rests on, none marked, most liked first, then the earlier. */
export function thoughtsOf(says: Iterable<Thought>, v: View): Thought[] {
  const resolve = resolveThoughts(says);
  return [...new Set(v.of.map(resolve))]
    .filter((x): x is Thought => x !== undefined && x.state !== "hide" && x.mark === undefined)
    .sort((a, b) => b.ups - a.ups || a.at - b.at || (a.id < b.id ? -1 : 1));
}

/**
 * The thought the room agrees on; null when hidden, marked, missing, there is no summary, or those who back it
 * (backers) sit in fewer than two views (`of`, by person; in one view when the summary has one): what one view alone
 * backs is not what all agree on.
 */
export function agreed(says: readonly Thought[], view: ViewDoc | null, of: ReadonlyMap<string, number>): Thought | null {
  if (!view?.agree) return null;
  const x = resolveThoughts(says)(view.agree);
  if (!x || x.state === "hide" || x.mark !== undefined) return null;
  const sides = new Set<number>();
  for (const who of backers(says).get(x.id) ?? []) {
    const side = of.get(who);
    if (side !== undefined) sides.add(side);
  }
  return sides.size >= Math.min(2, view.views.length) ? x : null;
}

const POKE_MIN = 3;
const POKE_GAP = 20_000;
const LOOK_GAP = 60_000;

/** What the city's AI last said: off, idle, busy ("" not asked); how many thoughts it counts; how many its summary rests on; how many of those it no longer counts. */
export interface Heard {
  readonly state: string;
  readonly seen: number | null;
  readonly n: number | null;
  readonly gone: number;
}

/** When the city was last poked and last asked; at the last poke, how many thoughts were out and which the summary named that this device lacks. */
export interface Asked {
  readonly post: number;
  readonly ask: number;
  readonly count: number | null;
  readonly miss: string;
}

/** How many new thoughts wait to be summarised; only while the city says idle. */
export function pendingOf(heard: Heard, n: number | null = heard.n): number {
  if (heard.state !== "idle" || heard.seen === null) return 0;
  if (n === null) return heard.seen >= POKE_MIN ? heard.seen : 0;
  return Math.max(0, heard.seen - n);
}

/** The thoughts a summary rests on that this device does not see, sorted. */
export function missingOf(view: ViewDoc | null, says: Iterable<Thought>): string[] {
  if (!view) return [];
  const resolve = resolveThoughts(says);
  const named = new Set(view.views.flatMap((v) => v.of));
  if (view.agree) named.add(view.agree);
  return [...named].filter((k) => resolve(k)?.state !== "open").sort();
}

/** Whether to poke the city's AI ("post"), only fetch ("get"), or neither (""), now. */
export function nextAsk(
  heard: Heard,
  mine: { readonly count: number; readonly miss: string },
  asked: Asked,
  now: number,
): "post" | "get" | "" {
  if (heard.state === "busy") return "";
  if (heard.state === "idle") {
    const work = heard.n === null ? mine.count >= POKE_MIN : mine.count !== heard.n;
    if (mine.count !== asked.count && work) return "post";
    if (mine.miss && mine.miss !== asked.miss) return "post";
    if (now - asked.post >= POKE_GAP && (pendingOf(heard) > 0 || (heard.gone > 0 && (heard.seen ?? 0) >= POKE_MIN))) return "post";
  }
  return now - asked.ask >= LOOK_GAP ? "get" : "";
}

/**
 * Who backs each thought, by its id: those who liked it or a repeat of it, and the writers of it and of its repeats
 * whose thoughts count as their own (`own`), each person once. Hidden thoughts back nothing; a repeat backs the
 * thought it repeats, not itself.
 */
export function backers(says: Iterable<Thought>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const x of says) {
    if (x.state === "hide") continue;
    const root = x.mark === "dup" && x.dupOf ? x.dupOf : x.id;
    let set = out.get(root);
    if (!set) {
      set = new Set();
      out.set(root, set);
    }
    if (x.own) set.add(x.by);
    for (const who of x.likes) set.add(who);
  }
  return out;
}

/**
 * Which view each person leans to, how many each has, and the blocks of seats
 * from left to right. A person leans by the thoughts they wrote that count as theirs (`own`): the view most of them
 * are in, likes breaking a tie; one who wrote none in a view leans by the thoughts they liked, most wins. A tie left,
 * or none, is undecided. One marked off the point leans nowhere; a repeat leans with the
 * thought it repeats, whatever the summary said of it, and one who backs a thought and its repeats counts once for
 * it (backers). The seats are as many as were there or as took part, whichever is more. `me`: the person's keys, their
 * DID and their blind seat in this room.
 */
export function place(
  says: Iterable<Thought>,
  view: ViewDoc | null,
  { here = 0, me = "" }: { readonly here?: number; readonly me?: string | readonly string[] } = {},
): Placed {
  const viewAt = new Map<string, number>();
  const resolve = resolveThoughts(says);
  for (const v of view?.views ?? []) {
    for (const key of v.of) {
      const thought = resolve(key);
      if (thought?.state === "open" && thought.mark === undefined) viewAt.set(thought.id, v.id);
    }
  }
  const aside = new Set<string>();
  for (const x of says) if (x.mark === "off") aside.add(x.id);
  const writers = new Map<string, Set<string>>();
  for (const x of says) {
    if (x.state === "hide" || !x.own) continue;
    const root = x.mark === "dup" && x.dupOf ? x.dupOf : x.id;
    const set = writers.get(root) ?? new Set<string>();
    set.add(x.by);
    writers.set(root, set);
  }
  const counts = new Map<string, Map<number, { wrote: number; liked: number }>>();
  const count = (who: string, vid: number | undefined, wrote: boolean): void => {
    let c = counts.get(who);
    if (!c) {
      c = new Map();
      counts.set(who, c);
    }
    if (vid === undefined) return;
    const k = c.get(vid) ?? { wrote: 0, liked: 0 };
    c.set(vid, wrote ? { ...k, wrote: k.wrote + 1 } : { ...k, liked: k.liked + 1 });
  };
  for (const [root, people] of backers(says)) {
    const vid = aside.has(root) ? undefined : viewAt.get(root);
    const wrote = writers.get(root);
    for (const who of people) count(who, vid, wrote?.has(who) ?? false);
  }
  const of = new Map<string, number>();
  const size = new Map<number, number>();
  for (const [who, c] of counts) {
    let best = -1;
    let top = { wrote: 0, liked: 0 };
    let tie = false;
    for (const [vid, k] of c) {
      const more = k.wrote - top.wrote || k.liked - top.liked;
      if (more > 0) {
        best = vid;
        top = k;
        tie = false;
      } else if (more === 0) tie = true;
    }
    if (top.wrote + top.liked > 0 && !tie) {
      of.set(who, best);
      size.set(best, (size.get(best) ?? 0) + 1);
    }
  }
  const people = counts.size;
  const total = Math.max(Number.isInteger(here) && here > 0 ? here : 0, people);
  const ordered = seatOrder(view ? view.views : []).map((v) => ({ id: v.id, slot: v.slot, n: size.get(v.id) ?? 0 }));
  const undecided = total - of.size;
  const blocks: { key: SeatKey; slot: number; n: number }[] = ordered.map((v) => ({ key: v.id, slot: v.slot, n: v.n }));
  blocks.splice(blocks.length < 2 ? blocks.length : blocks.length - 1, 0, { key: UNDECIDED, slot: -1, n: undecided });
  const ids = (Array.isArray(me) ? me : [me]).filter((id): id is string => id !== "");
  const matched = ids.find((id) => counts.has(id));
  const mine: SeatKey | null = matched === undefined ? null : (of.get(matched) ?? UNDECIDED);
  return { total, people, views: ordered, undecided, mine, seats: blocks, of };
}
