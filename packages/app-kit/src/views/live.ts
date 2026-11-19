// What 现场 hands to its view (ctx.slots.show("live", room)). The view came
// with pol and is V0.2's (packages/ui/src/views/live/); this is what it reads
// and does, in the shape V0.2's live app handed its view (sibian-os
// src/apps/live/index.js, `api`). Every reader answers at once, from what the
// app has already read: the view never waits. `onChange` says when the
// answers changed. The few pure helpers below are V0.2's (src/lib/live.js,
// src/lib/live-views.ts): both the app and its view use them.

/** The longest thought, in characters (V0.2's SAY_MAX). */
export const SAY_MAX = 280;

/** What the room rejects with: its source words, which the view says in the person's language. */
export const REFUSED = {
  /** Thoughts are residents': someone else writes nothing here. */
  resident: "仅本城居民可发表想法",
  /** Hiding, restoring and collecting are for those who moderate the event. */
  host: "仅主办可执行此操作",
  /** A hide is its signer's own record: another host's stays until they take it back. */
  mine: "此条由另一位主办隐藏，仅隐藏者可恢复",
  /** An unnamed thought is signed under the event's alias, which pol does not have yet. */
  alias: "暂不支持匿名发表",
} as const;

/** The block of seats for those who took part and lean to no view yet. */
export const UNDECIDED = "u";
export type SeatKey = number | typeof UNDECIDED;

/** An event as the view reads it: the fields of V0.2's event (src/lib/ev.js) that 现场 uses, filled from pol's calendar. */
export interface LiveEvent {
  /** The event's ref (`<host>~<key>`). */
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  /** The IANA zone the event's times are written in; undefined when its host named none (the viewer's own). */
  readonly tz: string | undefined;
  readonly place: string;
  /** The city the event belongs to. */
  readonly polis: string;
  /** Who may see it: the city's calendar (public), residents only (polis), or those with the link; "public" when the host said nothing. */
  readonly scope: "public" | "polis" | "link";
  /** V0.2's review: "" or "ok" when it is on the city's calendar. */
  readonly review: "" | "ok" | "pending" | "no";
  /** Started, ended or cancelled by a host; "" goes by the clock. */
  readonly state: "" | "live" | "ended" | "cancelled";
  readonly stateAt: number;
  /** Who hosts it. */
  readonly hosts: readonly string[];
  /** Who else may hide thoughts in it: the moderators its hosts named, and the curators and coordinators in office now. */
  readonly mods: readonly string[];
  /** V0.2's agenda (its parts' times) and the host's "next part" presses, which pol's events do not record. */
  readonly agenda: readonly { readonly at: number }[];
  readonly steps: readonly { readonly at: number; readonly i: number }[];
  /** Who said they are coming. */
  readonly going: ReadonlySet<string>;
  /** Who the host saw there. */
  readonly here: ReadonlySet<string>;
}

/** One thought (V0.2's fold, one entry of `says`). */
export interface Thought {
  /** The live/say record's ref (`<writer>~<key>`). */
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly text: string;
  /** Written under the person's own name. */
  readonly named: boolean;
  /** Who liked it. */
  readonly likes: ReadonlySet<string>;
  readonly ups: number;
  readonly state: "open" | "hide";
  /** Counts as its writer's own when placing people among the views (V0.2: written under the event's alias). */
  readonly anon: boolean;
  /** Hidden on its own (V0.2: a live/mark). */
  readonly marked: boolean;
  /** Hidden because its writer was (V0.2: a live/mute); pol has no such record. */
  readonly muted: boolean;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

/** One event's thoughts at this moment (V0.2's fold state). */
export interface LiveState {
  readonly says: ReadonlyMap<string, Thought>;
}

/** One view the city's AI summarised (V0.2's live-views View). */
export interface View {
  readonly id: number;
  readonly name: string;
  readonly say: string;
  readonly slot: number;
  /** The thoughts it rests on: the last 8 characters of each id. */
  readonly of: readonly string[];
}

/** A summary of the room, checked (V0.2's ViewDoc). */
export interface ViewDoc {
  readonly t: number;
  readonly n: number;
  readonly views: readonly View[];
  readonly agree: string;
}

/** Who sits where (V0.2's Placed). */
export interface Placed {
  readonly total: number;
  readonly people: number;
  readonly views: readonly { readonly id: number; readonly slot: number; readonly n: number }[];
  readonly undecided: number;
  readonly mine: SeatKey | null;
  readonly seats: readonly { readonly key: SeatKey; readonly slot: number; readonly n: number }[];
  readonly of: ReadonlyMap<string, number>;
}

/** A caption line from a recording (V0.2's captions). */
export interface Caption {
  readonly lines: readonly string[];
  readonly tr: readonly string[];
  readonly lang: string;
  readonly off: boolean;
  readonly at: number;
}

export interface LiveRoom {
  /** The person on this device. */
  readonly me: string;
  /** The events, by id. The same map until something is read again. */
  world(): ReadonlyMap<string, LiveEvent>;
  stateOf(event: LiveEvent): LiveState;
  /** The view shows this event now ("" none): the app reads, if it has not yet. */
  look(id: string): void;
  onChange(listener: () => void): () => void;
  /** Whether `id` is the person, writing in this event. */
  mine(event: LiveEvent, id: string): boolean;
  /** Whom the person's likes in this event are by (V0.2: the event's alias; pol: the person). */
  myAlias(event: LiveEvent): string;
  /** True while an event not found may still arrive: until the first reading ends. */
  online(): boolean;
  /** True once the city's events have been read, or there is no city to read: until then no event is known to be on. */
  settled(): boolean;
  /** Who sits where, from the likes, at once. */
  placed(event: LiveEvent, state: LiveState): Placed;

  /** Whether the person may write thoughts here: residents of the city may. */
  canSay(): boolean;
  /** Writes a thought; `named`: under the person's name, else under the event's alias (none yet: rejects). */
  say(event: LiveEvent, text: string, named: boolean): Promise<void>;
  /** Likes a thought, or takes the like back. */
  like(event: LiveEvent, thought: Thought, on: boolean): Promise<void>;
  /** A host hides a thought from everyone. */
  hide(event: LiveEvent, id: string): Promise<void>;
  /** A host shows a hidden thought again. */
  restore(event: LiveEvent, thought: Thought): Promise<void>;
  /** A host writes a thought before the event (the event page's 想法). */
  seed(event: LiveEvent, text: string): Promise<void>;
  /** A host puts thoughts into the archive under the event; `map`: the room's views too. How many items went in. */
  collect(event: LiveEvent, picked: readonly Thought[], map: boolean): Promise<number>;

  /** Whether the city's AI service is here to summarise the room (someone who moderates it asks; everyone reads). */
  aiOn(): boolean;
  /** The checked summary of the room; null when there is none. */
  view(event: LiveEvent): ViewDoc | null;
  /** What the city's AI last said: off, idle, busy; "" not asked. */
  viewState(event: LiveEvent): string;
  /** How many new thoughts wait to be summarised. */
  pending(event: LiveEvent): number;
  /** Asks the city once, for a page that only glances at the summary. */
  viewOnce(event: LiveEvent): { readonly view: ViewDoc | null };
  /** While the room is open: whether to poke the city's AI ("post"), only fetch ("get"), or neither (""), now. */
  tick(id: string): "post" | "get" | "";
  /** Fetches the summary (`poke`: and asks the city to summarise again if it is stale). */
  ask(id: string, poke: boolean): Promise<void>;

  /** Whether live captions can be followed: they need a stream the city does not give, so false. */
  sttOn(): boolean;
  /** Whether a host or recorder of this event records it now (录制's records). */
  onAir(event: LiveEvent): boolean;
  /** Follows the captions of the recording; what it returns stops. */
  captions(event: LiveEvent, shown: (caption: Caption) => void): () => void;
}

/** Thoughts not hidden. */
export const openSays = (s: LiveState): Thought[] => [...s.says.values()].filter((x) => x.state === "open");
/** Hidden thoughts (a host's 已隐藏). */
export const hiddenSays = (s: LiveState): Thought[] => [...s.says.values()].filter((x) => x.state === "hide");
/** Newest first. */
export const byNew = (a: Thought, b: Thought): number => b.at - a.at || (a.id < b.id ? 1 : -1);
/** Most liked first; equal ones, the earlier first. */
export const byUps = (a: Thought, b: Thought): number => b.ups - a.ups || a.at - b.at;

/** How a view names a thought: the last 8 characters of its id. */
export const tailOf = (id: string): string => id.slice(-8);

/** The views from left to right on the seats: the first leftmost, the second rightmost, the rest between. */
export function seatOrder<T extends { readonly id: number }>(views: readonly T[]): T[] {
  const v = [...views].sort((a, b) => a.id - b.id);
  const [first, second, ...rest] = v;
  return first === undefined || second === undefined ? v : [first, ...rest, second];
}

/** The open thoughts a view rests on, most liked first, then the earlier. */
export function thoughtsOf<T extends Thought>(says: Iterable<T>, v: View): T[] {
  const mine = new Set(v.of);
  return [...says]
    .filter((x) => x.state !== "hide" && mine.has(tailOf(x.id)))
    .sort((a, b) => b.ups - a.ups || a.at - b.at || (a.id < b.id ? -1 : 1));
}

/** The thought the room agrees on; null when hidden, missing, or there is no summary. */
export function agreed<T extends Thought>(says: Iterable<T>, view: ViewDoc | null): T | null {
  if (!view?.agree) return null;
  for (const x of says) if (x.state !== "hide" && tailOf(x.id) === view.agree) return x;
  return null;
}
