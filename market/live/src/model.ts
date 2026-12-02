import type { Source } from "@pol/app-kit/source";

declare module "cordis" {
  interface Context {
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
  /** Author DID for named/host thoughts, or per-event blind alias multikey (`z6Mk...`) when `anon` is true. */
  readonly by: string;
  readonly at: number;
  readonly text: string;
  /** Who liked it (blind alias multikeys and/or resident DIDs). */
  readonly likes: ReadonlySet<string>;
  readonly ups: number;
  readonly state: "open" | "hide";
  /** True when published anonymously via blind signature; author identity is hidden. */
  readonly anon: boolean;
  /** True when this thought counts its writer toward seat placement in `place()`. */
  readonly seat?: boolean;
  /** True when written as a host pre-event seed prompt. */
  readonly seed?: boolean;
  /** True when written by the person on this device (named or local blind alias). */
  readonly mine?: boolean;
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

/** Metadata of the latest sealed Archive report for this room, or null when unsealed. */
export interface RoomReport {
  readonly by: string;
  readonly key: string;
  readonly title: string;
  readonly about: string;
  readonly archivedAt: number;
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
  /** Latest sealed Archive report for this room; null when not yet sealed. */
  readonly report: RoomReport | null;
  /** This device's blind alias multikey for this room, or "" if no blind pass has been claimed yet. */
  readonly mySeat?: string;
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
  /** The city's blind-signature anonymous Live service (`svc.live`) is available here. */
  readonly anon?: boolean;
  /** The city's events, by id. */
  readonly events: ReadonlyMap<string, LiveEvent>;
  /** Each event's room, by the event's id. */
  readonly rooms: ReadonlyMap<string, Room>;
}

interface SayOptions {
  readonly named?: boolean;
}

export interface LiveModel {
  readonly sources: { readonly live: Source<Live> };
  /** Writes a thought; defaults to blind-signature anonymous unless `options.named` is true. Residents only. */
  say(event: string, text: string, options?: SayOptions): Promise<void>;
  /** Likes a thought, or takes the like back (anonymously via blind pass when `svc.live` is available). */
  like(event: string, thought: string, on: boolean): Promise<void>;
  /** Pre-fetches the resident's blind pass for this event so issuance is decorrelated from posting. */
  prepare?(event: string): Promise<void>;
  /** Someone who moderates the event hides a thought from everyone. */
  hide(event: string, thought: string): Promise<void>;
  /** They take their hide back; another's stays, and it says so. */
  restore(event: string, thought: string): Promise<void>;
  /** A host writes a thought before the event (the event page's 想法). */
  seed(event: string, text: string): Promise<void>;
  /** Seals or updates the room's discussion report and CID pack in the Archive. */
  seal(event: string, input?: { readonly title?: string; readonly about?: string }): Promise<void>;
  /** Drafts a concise one-line Archive description for the room via the city's AI service. */
  draftAbout(event: string): Promise<string>;
  /** The page looks at the room's summary (`poke`: and asks the city's AI to summarise again if it is stale). */
  ask(event: string, poke: boolean): Promise<void>;
  /** The page's poll while the room is shown: pokes, looks, or does nothing, as V0.2's rules say. */
  poll(event: string): Promise<void>;
}
