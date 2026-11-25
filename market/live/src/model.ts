// What 现场's two sides share (packages/ui/README.md): the object layer
// (index.ts, live.ts, place.ts, summary.ts) hands the page this model, and the
// interface plugin (client/) draws it. Types only, and the two values both
// sides hold a thought and a seat to; neither side imports the other's code.
//
// The shapes are V0.2's live page's (sibian-os src/apps/live, src/lib/live.js,
// src/lib/live-views.ts), filled from pol's calendar and 现场's records. In
// pol an event's id is its ref, `<host DID>~<key>`, and a thought's is its
// live/say record's ref.

import type { Source } from "@pol/app-kit/source";

declare module "cordis" {
  interface Context {
    /** 现场's model, provided by the door for the app (packages/device views.ts show). */
    "model.live": LiveModel;
  }
}

/** The longest thought, in characters (V0.2's SAY_MAX). */
export const SAY_MAX = 280;

/** The block of seats for those who took part and lean to no view yet. */
export const UNDECIDED = "u";
export type SeatKey = number | typeof UNDECIDED;

/** An event as 现场 reads one: the fields of V0.2's event (src/lib/ev.js) it uses, filled from pol's calendar. */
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
  /** Who may see it: the city's calendar (public), residents only (polis), or those with the link. */
  readonly scope: "public" | "polis" | "link";
  /** V0.2's review: "" or "ok" when it is on the city's calendar. */
  readonly review: "" | "ok" | "pending" | "no";
  /** Started, ended or cancelled by a host; "" goes by the clock. */
  readonly state: "" | "live" | "ended" | "cancelled";
  /** Who hosts it. */
  readonly hosts: readonly string[];
  /** Who else may hide thoughts in it: the moderators its hosts named, and the curators and coordinators in office now. */
  readonly mods: readonly string[];
  /** Who said they are coming. */
  readonly going: ReadonlySet<string>;
  /** Who the host saw there. */
  readonly here: ReadonlySet<string>;
  /** Whether the Live room is enabled in this event's settings; off by default. */
  readonly live?: boolean;
}

/** One thought (V0.2's fold, one entry of `says`). */
export interface Thought {
  /** The live/say record's ref (`<writer>~<key>`). */
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly text: string;
  /** Who liked it. */
  readonly likes: ReadonlySet<string>;
  readonly ups: number;
  readonly state: "open" | "hide";
  /** Counts as its writer's own when placing people among the views (V0.2: written under the event's alias). */
  readonly anon: boolean;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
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

/** One view as the whole room draws it: how many lean to it, and the open thoughts it rests on, most liked first. */
export interface RoomView extends View {
  readonly n: number;
  readonly says: readonly Thought[];
}

/** One event's room: its thoughts, who sits where, and the city's summary of it. */
export interface Room {
  /** The thoughts not hidden, newest first. */
  readonly open: readonly Thought[];
  /** The hidden thoughts, newest first. */
  readonly hidden: readonly Thought[];
  /** Who sits where, from the likes. */
  readonly placed: Placed;
  /** The newest summary someone who moderates the room signed; null when there is none. */
  readonly view: ViewDoc | null;
  /** The summary's views in their order on the seats, left to right. */
  readonly views: readonly RoomView[];
  /** The thought the room agrees on; null when hidden, missing, or there is no summary. */
  readonly agree: Thought | null;
  /** What the city's AI is doing for this room: off (no AI here, or the room is closed), idle, or busy. */
  readonly heard: "off" | "idle" | "busy";
  /** How many new thoughts wait to be summarised. */
  readonly pending: number;
}

/** The city, as the room last read it. Its id is empty when there is no city. */
export interface LiveCity {
  readonly id: string;
  readonly name: string;
  /** The person lives here: they may write thoughts. */
  readonly resident: boolean;
  /** The person holds the coordinator's office here: they set the city's keys. */
  readonly manage: boolean;
}

/** What 现场 last read from the records on this device. A part that did not change keeps its reference. */
export interface Live {
  /** False until the city's events have been read once: an event not found may still arrive. */
  readonly read: boolean;
  /** True once read, or when there is no city to read: until then no event is known to be on. */
  readonly settled: boolean;
  /** The person on this device; "" while none. */
  readonly me: string;
  readonly city: LiveCity;
  /** The city's AI service is here to summarise rooms (someone who moderates a room asks; everyone reads). */
  readonly ai: boolean;
  /** The city's events, by id. */
  readonly events: ReadonlyMap<string, LiveEvent>;
  /** Each event's room, by the event's id. */
  readonly rooms: ReadonlyMap<string, Room>;
}

export interface LiveModel {
  readonly sources: { readonly live: Source<Live> };
  /** Writes a thought under the person's name; residents only. */
  say(event: string, text: string): Promise<void>;
  /** Likes a thought, or takes the like back. */
  like(event: string, thought: string, on: boolean): Promise<void>;
  /** Someone who moderates the event hides a thought from everyone. */
  hide(event: string, thought: string): Promise<void>;
  /** They take their hide back; another's stays, and it says so. */
  restore(event: string, thought: string): Promise<void>;
  /** A host writes a thought before the event (the event page's 想法). */
  seed(event: string, text: string): Promise<void>;
  /** A host puts thoughts into the archive under the event; `map`: the room's views too. How many items went in. */
  collect(event: string, picked: readonly string[], map: boolean): Promise<number>;
  /** The page looks at the room's summary (`poke`: and asks the city's AI to summarise again if it is stale). */
  ask(event: string, poke: boolean): Promise<void>;
  /** The page's poll while the room is shown: pokes, looks, or does nothing, as V0.2's rules say. */
  poll(event: string): Promise<void>;
}
