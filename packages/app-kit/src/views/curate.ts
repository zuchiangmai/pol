// What 策展 hands to its view (ctx.slots.show("curate", desk)). The view came
// with pol and is V0.2's (packages/ui/src/views/curate/); this is what it
// reads and does, in the shape V0.2's curate app handed its view. Every reader
// answers at once, from what the app has already read: the view never waits.
// `onChange` says when the answers changed. What only a page can do (sheets,
// the clipboard, choosing a city, showing a file) is the view's side and is
// not here.

import type { PictureRef } from "./events.ts";

export type { PictureRef };

/** Where an event stands with the city's reviewers, in V0.2's words: waiting, let in, sent back; "" needs no review. */
export type CurateReview = "wait" | "ok" | "no" | "";

/** Who sees an event on the city's calendar (V0.2's scope); an event that says none is "public". */
export type CurateScope = "public" | "polis" | "link";

/** One event, as V0.2's curate view reads it (lib/ev.js's fold). */
export interface CurateEvent {
  /** The event's ref: `<host did>~<key>`. */
  readonly id: string;
  /** The first host: who signed the event. */
  readonly host: string;
  readonly by: string;
  /** When the event record was signed. */
  readonly at: number;
  readonly title: string;
  readonly about: string;
  readonly place: string;
  readonly start: number;
  readonly end: number | null;
  /** The event's IANA zone; "" (an event that says none) means the viewer's own. */
  readonly tz: string;
  readonly scope: CurateScope;
  /** The city it belongs to. */
  readonly polis: string;
  /** "cancelled" when the host called it off; otherwise "". */
  readonly state: "" | "cancelled";
  readonly stateAt: number;
  /** The run sheet; pol keeps no steps (V0.2's moderators' desk): none. */
  readonly agenda: readonly unknown[];
  readonly steps: readonly unknown[];
  /** The cover: its file's CID (see coverType), or V0.2's archive item id; "" for none. */
  readonly cover: string;
  /** The cover file's media type; "" when `cover` is not a file pol keeps. */
  readonly coverType: string;
  /** For an event taken in from another platform: its cover's address there. */
  readonly image: string;
  readonly tint: string;
  readonly review: CurateReview;
  /** Why it was sent back, when the reviewer said. */
  readonly why: string;
  /** Who decided last, and when; "" and 0 when no one has. */
  readonly reviewBy: string;
  readonly reviewAt: number;
  /** It has been on the calendar at some time: sending it back now takes it off (撤回), not 驳回. */
  readonly everListed: boolean;
  /** Who took it off every app (删除), and when; null when it is not. */
  readonly trash: { readonly by: string; readonly at: number } | null;
  /** Brought in from another platform (V0.2's src, Social Layer's); null for the city's own. */
  readonly src: CurateSource | null;
  readonly autoBy: string;
  /** The hosts now: the first host, then whoever the host or a reviewer named. */
  readonly hosts: readonly string[];
  /** Who said they are coming, each to the moment they said so. */
  readonly going: ReadonlyMap<string, number>;
  /** True for an event written on this device that the city's host has not kept yet. */
  readonly pending: boolean;
  /** Kept by the city from V0.2 for a host who has not upgraded yet: it stays as V0.2 left it, with no review actions. */
  readonly archived?: boolean;
}

/** Where an event brought in came from. */
export interface CurateSource {
  readonly from: string;
  readonly id: string;
  readonly url: string;
  readonly group: string;
  readonly host: string;
  readonly series: string;
}

/** The city as 策展 sees it. */
export interface CurateCity {
  readonly id: string;
  readonly name: string;
  /** pol's cities have no logo yet: "". */
  readonly logo: string;
  /** The city's usual places, as the reviewers keep them. */
  readonly places: readonly string[];
  readonly members: ReadonlySet<string>;
}

/** One line of 记录: something signed with the reviewers' office. */
export type CurateLog =
  | {
      readonly kind: "review";
      readonly id: string;
      readonly at: number;
      readonly by: string;
      readonly ok: boolean;
      /** Sent back after it had been on the calendar: 撤回. */
      readonly off: boolean;
      readonly ev: string;
      readonly title: string;
      readonly why: string;
    }
  | {
      readonly kind: "trash";
      readonly id: string;
      readonly at: number;
      readonly by: string;
      readonly on: boolean;
      readonly ev: string;
      readonly title: string;
    }
  | { readonly kind: "place"; readonly id: string; readonly at: number; readonly by: string; readonly n: number };

/** The app's side of V0.2's curate api: what the view reads and what it signs. */
export interface CurateDesk {
  /** The person on this device; "" while no identity is unlocked. */
  readonly me: string;
  /** Reads again. */
  load(): void;
  /** True once the city has been read: until then mine() is empty because nothing is known, not because the person holds no office. */
  settled(): boolean;
  /** The cities the person reviews: the city they are in, when they hold the office. */
  mine(): readonly CurateCity[];
  /** Whether `who` (the person, when left out) may review in `c`. pol judges the office as it is now; `at` is not looked at. */
  reviews(c: CurateCity | null, who?: string, at?: number): boolean;
  /** Every event of the city, taken off ones too, by id. The same map until something changes. */
  world(): ReadonlyMap<string, CurateEvent>;
  /** The city's events, not those taken off. */
  cityEvents(c: CurateCity, w?: ReadonlyMap<string, CurateEvent>): CurateEvent[];
  /** The events taken off, latest first. */
  binned(c: CurateCity, w?: ReadonlyMap<string, CurateEvent>): CurateEvent[];
  /** Lets these events onto the calendar, one review each. True once kept on this device. */
  pass(c: CurateCity, list: readonly CurateEvent[]): Promise<boolean>;
  /** Sends these back (or off the calendar), with one reason for all; "" for none. */
  decline(c: CurateCity, list: readonly CurateEvent[], why: string): Promise<boolean>;
  /** Takes an event off every app (on) or puts it back (off). `series` is V0.2's and stays false: pol brings nothing in. */
  bin(c: CurateCity, e: CurateEvent, on: boolean, series?: boolean): Promise<boolean>;
  /** The later events of the same series brought in from elsewhere; pol brings nothing in, so none. */
  laterInSeries(c: CurateCity, e: CurateEvent): CurateEvent[];
  /** Writes the whole host list of one event. */
  setHosts(c: CurateCity, e: CurateEvent, hosts: readonly string[]): Promise<boolean>;
  /** Adds a usual place; false when it is empty or there already. Fails past PLACES_MAX. */
  addPlace(c: CurateCity, name: string): Promise<boolean>;
  removePlace(c: CurateCity, name: string): Promise<boolean>;
  /** What was signed with the office, newest first. */
  logOf(c: CurateCity, w?: ReadonlyMap<string, CurateEvent>): CurateLog[];
  /** False while something written here has not reached the city's host. */
  online(): boolean;
  onChange(listener: () => void): () => void;
  /** The city to show: the one named, else the one the person is in, else the first they review. */
  pick(id?: string): CurateCity | null;
  /** Moves the desktop to `c`; pol's page is in one city, so this does nothing. */
  follow(c: CurateCity | null): void;
  /** The picture of an event's cover: the file the city keeps (the view shows it through os.file), or the picture of an event brought in; null for none. */
  coverOf(e: CurateEvent): PictureRef | null;
}

/** The longest place name, and how many places a city keeps (V0.2's PLACE_MAX, PLACES_MAX). */
export const PLACE_MAX = 80;
export const PLACES_MAX = 30;
/** The longest reason for sending back (V0.2's WHY_MAX). */
export const WHY_MAX = 200;
