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
  readonly going: number;
  readonly approved: number;
  readonly here: number;
  readonly amGoing: boolean;
  readonly amApproved: boolean;
  readonly amHere: boolean;
  readonly canWrite: boolean;
  /** Whether the event checks people in (by the host or at the door); where it does not, an approved sign-up is enough to write. */
  readonly checkin: boolean;
  /** Whether the event's live capability is on (capabilitiesFromHeld): its switch, or a room it already had; off by default. */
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
  /** Counts as its writer's own stance when placing people among the views: written anonymously, or by someone other than a host without a name or a seed mark. */
  readonly own: boolean;
  /** True when published anonymously via blind signature; author identity is hidden. */
  readonly anon?: boolean;
  /** True when written as a host pre-event seed prompt. */
  readonly seed?: boolean;
  /** True when written by the person on this device (named or local blind alias). */
  readonly mine?: boolean;
  /** True when the person on this device liked it (by name or local blind alias). */
  readonly liked?: boolean;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
  /** The thought this one answers (its id): a thought of the same room; undefined when it answers none. */
  readonly re?: string;
  /** Someone who moderates the room marked it: off the point (with the chat), or a repeat (not summarised on its own). */
  readonly mark?: "off" | "dup";
  /** For a repeat: the thought it repeats, followed back to the first, in the same room. */
  readonly dupOf?: string;
}

/** One view the city's AI summarised (V0.2's live-views View). */
export interface View {
  readonly id: number;
  readonly name: string;
  readonly say: string;
  readonly slot: number;
  /** The thoughts it rests on: thought ids or legacy suffixes. */
  readonly of: readonly string[];
}

/** A summary of the room, checked (V0.2's ViewDoc). */
export interface ViewDoc {
  readonly t: number;
  readonly n: number;
  readonly views: readonly View[];
  readonly agree: string;
  /** The thoughts the AI set aside as saying no stance (questions, chat, the off topic): thought ids or legacy suffixes. */
  readonly off?: readonly string[];
  /** The thoughts the AI read that say something but fit no view: thought ids or legacy suffixes. */
  readonly loose?: readonly string[];
  /** When the views were last regrouped from the whole room (a `t`); later summaries only sorted new thoughts in or added views. */
  readonly full?: number;
  /** How many views the room allowed at that regrouping. */
  readonly most?: number;
  /** Made once the event was over: the room's last summary while it stays over. */
  readonly last?: boolean;
  /** Last thought in a chronologically processed batch. */
  readonly readThrough?: { readonly at: number; readonly id: string };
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
  /** Sealed on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

/** One event's room: its thoughts, who sits where, and the city's summary of it. */
export interface Room {
  /** The thoughts not hidden, newest first. */
  readonly open: readonly Thought[];
  /** The thoughts not hidden, oldest first: the room's flow, as 全场 draws it. */
  readonly flow: readonly Thought[];
  /** The hidden thoughts, newest first. */
  readonly hidden: readonly Thought[];
  /** Who sits where, from the likes. */
  readonly placed: Placed;
  /** The newest summary someone who moderates the room signed; null when there is none. */
  readonly view: ViewDoc | null;
  /** The summary's views in their order on the seats, left to right. */
  readonly views: readonly RoomView[];
  /** The thought the room agrees on; null when hidden, marked, missing, or there is no summary. */
  readonly agree: Thought | null;
  /** The open thoughts marked off the point, and those the summary set aside as saying no stance and no one marked, newest first. */
  readonly off: readonly Thought[];
  /** The open thoughts, unmarked, the summary read that say something but fit no view, newest first. */
  readonly loose: readonly Thought[];
  /**
   * What the person reads before they first write here: the PRIMER most liked open thoughts, the newer first among
   * equals. Empty once they have written or liked any thought in the room (its records say so on every device), when
   * there is no one on this device, or when no thought is open.
   */
  readonly primer: readonly Thought[];
  /** How many people, hosts aside, said something with a stance; the room is summarised from MIN_VOICES on. */
  readonly voices: number;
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
  /** The person lives here. */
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
  /** True while the first reading from the city's host is under way: a room with no thoughts yet may still fill. */
  readonly syncing: boolean;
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
  readonly re?: string;
}

export interface LiveModel {
  readonly sources: { readonly live: Source<Live> };
  /**
   * Writes a thought, once the event has started and until it is over; its hosts and those checked in with an
   * approved sign-up only. Anonymous through a blind pass when the city offers it, unless `options.named`. With
   * `options.re` it answers that thought, which must be open in the same room.
   */
  say(event: string, text: string, options?: SayOptions): Promise<void>;
  /** Likes a thought, or takes the like back (anonymously via blind pass when `svc.live` is available); who may write, while they may. */
  like(event: string, thought: string, on: boolean): Promise<void>;
  /** Pre-fetches the resident's blind pass for this event so issuance is decorrelated from posting. */
  prepare?(event: string): Promise<void>;
  /** Someone who moderates the event hides a thought from everyone. */
  hide(event: string, thought: string): Promise<void>;
  /** They take their hide back; another's stays, and it says so. */
  restore(event: string, thought: string): Promise<void>;
  /** Someone who moderates the event marks a thought off the point, or a repeat of another thought (`of`) in the same room; it stays on the timeline. */
  mark(event: string, thought: string, as: "off" | "dup", of?: string): Promise<void>;
  /** They take their mark back; another's stays, and it says so. */
  unmark(event: string, thought: string): Promise<void>;
  /** A host writes a topic, before the event too (the event page's 预置话题). */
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
