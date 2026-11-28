// What 活动's two sides share (packages/ui/README.md): the object layer
// (index.ts, api.ts, fold.ts) hands the page this model, and the interface
// plugin (client/) draws it. Types only, and the few limits both sides hold an
// event to; neither side imports the other's code.
//
// An event (`Ev`) is the shape V0.2's fold (sibian-os src/lib/ev.js, events())
// gave: one map from the event's id to what the city's records say about it.
// In pol the id is the event's ref, `<host DID>~<key>`.
//
// 活动 leaves six places on its pages for other apps (EventsPlaces): their
// names and what each is given are V0.2's, so an app written either way can
// fill them. An app that fills one imports these types only.

import type { CheckinMode, CityHold, CitySpace, OsRecord, Source, Tile } from "@pol/app-kit";

export type { CheckinMode, CityHold, CitySpace, OsRecord };

declare module "cordis" {
  interface Context {
    /** 活动's model, provided by the door for the app (packages/device views.ts show). */
    "model.events": EventsModel;
  }
}

/** What each place 活动 leaves is given by 活动 (the owner's share of its props, in dsh's words). */
export interface EventsPlaces {
  /** Under an event's page, once it is over: the live room's recap (现场). */
  readonly "events.live": { readonly sub: string };
  /** Under the run sheet on the edit page: the live room's questions (现场). */
  readonly "events.says": { readonly sub: string };
  /** What is left of an event: its materials (档案馆). */
  readonly "events.materials": { readonly sub: string; readonly variant?: "public" | "manage" };
  /** At an event's foot, for those who review the city's events (策展). */
  readonly "events.curate": { readonly sub: string };
  /** At an event's foot: where else it is published (Social Layer). */
  readonly "events.out": { readonly sub: string };
  /** On the new page: where else it will be published, for the city picked, who sees it and whether it is reviewed (Social Layer). */
  readonly "events.new": { readonly sub: string; readonly scope: string; readonly review: boolean };
}

/** The names of the places 活动 leaves. */
export type EventsPlace = keyof EventsPlaces;

// dsh's slot table, merged with 活动's places: each is a list on the root's scope, given what EventsPlaces says.
// The module is named by its path: dsh's packages are @pol/ui's dependency, and a plugin's own package does not
// resolve them (packages/ui/package.json).
declare module "../../../packages/ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "events.live": { kind: "list"; scope: "root"; owner: EventsPlaces["events.live"] };
    "events.says": { kind: "list"; scope: "root"; owner: EventsPlaces["events.says"] };
    "events.materials": { kind: "list"; scope: "root"; owner: EventsPlaces["events.materials"] };
    "events.curate": { kind: "list"; scope: "root"; owner: EventsPlaces["events.curate"] };
    "events.out": { kind: "list"; scope: "root"; owner: EventsPlaces["events.out"] };
    "events.new": { kind: "list"; scope: "root"; owner: EventsPlaces["events.new"] };
  }
}

export type Scope = "public" | "polis" | "link";
/** What a host set: "" (nothing, it goes by the clock), live, ended or cancelled. */
export type EvState = "" | "live" | "ended" | "cancelled";
/** Where its review stands: "" (no review needed), wait, ok, no. */
export type EvReview = "" | "wait" | "ok" | "no";

export interface EvAgendaPart {
  readonly at: number;
  readonly title: string;
  readonly who: string;
  readonly by?: string;
  readonly use?: string;
}

/** One host on the platform an event was taken in from (V0.2's srcHosts). */
export interface EvSrcHost {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly url: string;
  readonly own?: boolean;
}

/** Where an event taken in from another platform came from (V0.2's src); null for the city's own. */
export interface EvSource {
  readonly from: string;
  readonly id: string;
  readonly url: string;
  readonly group: string;
  readonly host: string;
  readonly seen: number;
  readonly gid: string;
  readonly series: string;
}

/** One thing that happened to a person on the list (V0.2's people[].log). */
export interface PersonLog {
  /** join, rejoin, leave, add, drop, ok, no, check, uncheck, badge. */
  readonly k: string;
  readonly at: number;
  readonly by: string;
  readonly why?: string;
  /** How they were checked in: scan, manual. */
  readonly how?: string;
}

/** A person on the list and how far they got (V0.2's people). */
export interface Person {
  readonly who: string;
  /** checked, going, pending, rejected. */
  readonly status: string;
  /** The sign-up alone: going, pending, rejected, or "" when they left. */
  readonly signup: string;
  readonly joinAt: number | null;
  readonly okAt: number | null;
  readonly okBy: string;
  readonly noAt: number | null;
  readonly noBy: string;
  /** Why they were last not let in. */
  readonly why: string;
  readonly checkAt: number | null;
  readonly checkBy: string;
  /** How they were checked in: scan, manual, or "". */
  readonly kind: string;
  /** Whether they were going when it began. */
  readonly start: boolean;
  readonly recs: readonly string[];
  readonly log: readonly PersonLog[];
}

export interface EvCheck {
  readonly at: number;
  readonly by: string;
  readonly kind: string;
  readonly rec: OsRecord;
  readonly here: OsRecord;
}

export interface EvHostTurn {
  readonly at: number;
  readonly id: string;
  readonly by: string;
  readonly hosts: readonly string[];
}

/** One event, as V0.2's fold gave it. */
export interface Ev {
  readonly id: string;
  /** The first host. */
  readonly host: string;
  /** Who signed the event. */
  readonly by: string;
  readonly at: number;
  readonly title: string;
  readonly about: string;
  readonly place: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly scope: Scope;
  /** The city it belongs to (its DID). */
  readonly polis: string;
  readonly state: EvState;
  readonly stateAt: number;
  readonly stateFrom: string;
  /** How many times its hosts changed it, and when last (.ics SEQUENCE and LAST-MODIFIED). */
  readonly sequence: number;
  readonly updated: number;
  readonly agenda: readonly EvAgendaPart[];
  /** Which part a host moved on to; V0.2's moderators' desk is gone, so none. */
  readonly steps: readonly { readonly i: number; readonly at: number; readonly by: string }[];
  /** The cover: its file's CID (see coverType), or V0.2's archive item id; "" for none. */
  readonly cover: string;
  /** The cover file's media type; "" when `cover` is not a file pol keeps. */
  readonly coverType: string;
  /** For an event taken in from another platform: its cover's address there. */
  readonly image: string;
  readonly srcHosts: readonly EvSrcHost[];
  readonly tint: string;
  readonly motif: string;
  readonly crew: readonly string[];
  readonly mods: readonly string[];
  readonly guests: readonly string[];
  readonly medal: string;
  readonly frame: "stamp" | "badge";
  /** Who is going now, with the record that put them there. */
  readonly going: ReadonlyMap<string, OsRecord>;
  /** Who was checked in (V0.2 kept two maps for the old two-signature check-in; both hold the check-in). */
  readonly here: ReadonlyMap<string, OsRecord>;
  readonly seen: ReadonlyMap<string, OsRecord>;
  /** Open Badges credentials, by person. None are signed yet. */
  readonly badges: ReadonlyMap<string, OsRecord>;
  readonly review: EvReview;
  readonly why: string;
  readonly reviewRec: string;
  readonly reviewBy: string;
  readonly reviewAt: number;
  readonly leads: readonly never[];
  readonly lead: string;
  readonly src: EvSource | null;
  /** Who hosts it now. */
  readonly hosts: readonly string[];
  readonly hostLog: readonly EvHostTurn[];
  readonly plan: number | null;
  readonly approve: boolean;
  /** Check-in mode: off (default), self (venue QR scan), or host (dynamic ticket scan). */
  readonly checkin: CheckinMode;
  /** Venue code embedded in the self check-in QR when `checkin` is `"self"`. */
  readonly checkinCode: string;
  readonly tags: readonly string[];
  readonly people: ReadonlyMap<string, Person>;
  readonly checked: ReadonlyMap<string, EvCheck>;
  /** Who was going when it began: the check-in rate's denominator. */
  readonly atStart: ReadonlySet<string>;
  readonly removed: boolean;
  readonly removedBy: string;
  readonly removedRec: string;
  /** Whether it was ever on the city's calendar (a host may then cancel, not delete). */
  readonly everListed: boolean;
  // pol's own.
  /** The event record's key at its host's path. */
  readonly key: string;
  /** How many may come; sign-ups past it are not taken. */
  readonly cap: number | null;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
  /**
   * Kept by the city from V0.2 for a host who has not upgraded yet: its host is their stand-in `did:v02:<id>`. It is
   * signed up for like any (zumind 0165); nobody manages, edits, reviews or deletes it until the host signs it again.
   */
  readonly archived?: boolean;
  /**
   * The id the event had in V0.2 (its record's fingerprint there), when it came from V0.2: kept by the city or
   * signed again by its host. An old link /events/<that id> leads to this event.
   */
  readonly was?: string;
  /** Optional city space key (`space/item`) when this event uses a managed space. */
  readonly space?: string;
  /** Optional online meeting link (https), independent from the physical place. */
  readonly link?: string;
  /** Whether this event runs all day. */
  readonly allDay?: boolean;
  /** Whether the Live room (现场) is enabled for this event; off by default. */
  readonly live?: boolean;
  /** Optional series id shared across recurring sessions created together. */
  readonly series?: string;
  /**
   * What else led to this event before its record took their place (kinds/v02.ts `was`): the ref of the event as
   * the city kept it from V0.2, its V0.2 id, the ref of a record that gave way to this one. A link to any of them
   * leads here: an event V0.2 took in from elsewhere and the city then took in itself, or one its host signed again.
   */
  readonly also?: readonly string[];
}

/** What this device remembers the person has seen (V0.2's reviewSeen and joinSeen): since when, and by event. */
export interface Seen {
  readonly since: number;
  readonly ids: Readonly<Record<string, string>>;
}

/** The city as 活动 reads it: who lives there, and whether the person may review its events. */
export interface EvCity {
  readonly id: string;
  readonly name: string;
  /** False until the city's governance chain has been read once. */
  readonly loaded: boolean;
  readonly members: ReadonlySet<string>;
  /** The person lives here. */
  readonly member: boolean;
  /** The person is one of its curators or coordinators. */
  readonly reviewer: boolean;
  /** Whether visitors may publish directly onto the city's calendar (default true). */
  readonly allowVisitors?: boolean;
  /** Managed spaces in the city (`space/item`), when any exist. */
  readonly spaces?: readonly CitySpace[];
  /** Folded space holds in the city, when spaces exist. */
  readonly spaceHolds?: readonly CityHold[];
}

/** 活动 as the app last read it from the records on this device. A part that did not change keeps its reference. */
export interface EventsSnap {
  /** False until the records on this device have been read once. */
  readonly loaded: boolean;
  /** The person on this device; "" with no identity. */
  readonly me: string;
  /** Every event this device knows of, by id; an event that did not change is the same object. */
  readonly world: ReadonlyMap<string, Ev>;
  /** The events that were there and their hosts or the city took away. */
  readonly gone: ReadonlySet<string>;
  /** The city the page is in; null in none. */
  readonly city: EvCity | null;
  /** This device's choices for the page (tab, list or compact, camera…), kept with ctx.data. */
  readonly pref: Readonly<Record<string, string>>;
  /** The reviews of the person's events they have seen on this device. */
  readonly reviewSeen: Seen;
  /** The decisions on the person's sign-ups they have seen on this device. */
  readonly joinSeen: Seen;
}

/** The fields of an event the form writes (V0.2's ev/event and ev/edit bodies). */
export interface EvFields {
  readonly title?: string;
  readonly about?: string;
  readonly place?: string;
  readonly link?: string;
  readonly allDay?: boolean;
  readonly live?: boolean;
  readonly series?: string;
  readonly space?: string;
  readonly hosts?: readonly string[];
  readonly start?: number;
  readonly end?: number | null;
  readonly tz?: string;
  readonly scope?: Scope;
  readonly agenda?: readonly EvAgendaPart[];
  readonly cover?: string;
  readonly tint?: string;
  readonly motif?: string;
  readonly crew?: readonly string[];
  readonly mods?: readonly string[];
  readonly guests?: readonly string[];
  readonly plan?: number | null;
  readonly approve?: boolean;
  readonly checkin?: CheckinMode;
  readonly checkinCode?: string;
  readonly tags?: readonly string[];
  readonly medal?: string;
  readonly frame?: string;
}

/**
 * How a host checks someone in: with their ticket (as readTicket gave it: checked again, and the check-in is a scan;
 * one older than a minute rejects with an error marked `stale`), letting them in first (ok), or putting them on the
 * list first (add).
 */
export interface CheckHow {
  readonly ticket?: unknown;
  readonly ok?: boolean;
  readonly add?: boolean;
}

/**
 * A picture to show: a file the city keeps, by its CID and media type, or an address on another platform (an event
 * taken in from Social Layer).
 */
export type PictureRef = { readonly cid: string; readonly type: string } | { readonly url: string };

/** A picture the person picked, as bytes (the page has made it small first): what an upload carries. */
export interface Picture {
  readonly name: string;
  readonly type: string;
  readonly bytes: Uint8Array;
}

/** A picture in the archive that belongs to an event, to choose a cover from: `id` is the file's CID. */
export interface CoverChoice {
  readonly id: string;
  readonly type: string;
  readonly title: string;
}

export interface EventsModel {
  readonly sources: { readonly events: Source<EventsSnap> };
  /** The tile's count: the sign-ups waiting for the person to let them in, in the events they host that are not over; its dot: a review or a decision not seen. */
  readonly tile: Source<Tile>;

  /** Events whose `start` falls in `[from, until)` ordered ascending by `start`, backed by `EventsTable` range index on `ctx.pod`. */
  inRange(from: number, until: number, limit?: number): Promise<readonly Ev[]>;
  /** Keeps a choice for the page on this device. */
  setPref(key: string, value: string): Promise<void>;
  /** The event the person is looking at: its review, and the decision on their sign-up, count as seen. */
  look(id: string): Promise<void>;
  /** Makes an event from the form; gives its id. */
  create(fields: EvFields): Promise<string>;
  /** A new event like `e`, at the form's time, with its run sheet moved along and its other hosts; gives its id. */
  copy(e: Ev, fields: EvFields): Promise<string>;
  edit(e: Ev, patch: EvFields): Promise<void>;
  /** Starts, ends, cancels or takes away an event (to: live, ended, cancelled, upcoming, removed). */
  state(e: Ev, to: string): Promise<void>;
  setHosts(e: Ev, hosts: readonly string[]): Promise<void>;
  /** Asks the city's host what it holds of who hosts what, reads again, then says whether the person hosts the event. */
  hostNow(e: Ev): Promise<boolean>;
  join(e: Ev): Promise<void>;
  leave(e: Ev): Promise<void>;
  /** Lets these people in, or not (with a reason they see). */
  decide(e: Ev, whos: readonly string[], ok: boolean, why?: string): Promise<void>;
  checkIn(e: Ev, who: string, how?: CheckHow): Promise<boolean>;
  /** Attendee self check-in by scanning the venue QR carrying `code`. */
  selfCheckIn(e: Ev, code: string): Promise<boolean>;
  checkInMany(e: Ev, whos: readonly string[]): Promise<boolean>;
  undoCheck(e: Ev, who: string): Promise<boolean>;
  uncheck(e: Ev, who: string): Promise<void>;
  uncheckMany(e: Ev, whos: readonly string[]): Promise<void>;
  /** A curator or coordinator lets the event onto the city's calendar, or not. */
  review(e: Ev, ok: boolean, why?: string): Promise<void>;
  /** A ticket for the door, signed now by the person's key and never written, as text for a QR code (`os:ticket:…`, good for 60 s). */
  ticket(e: Ev): Promise<string>;
  /**
   * Reads a scanned ticket for `e`: who it is for, why it does not count ("" when it does: bad, city, event, old,
   * early; app-kit/ticket.ts TicketWhy), and the ticket to hand to `checkIn`.
   */
  readTicket(e: Ev, code: string): Promise<{ who: string; why: string; ticket: unknown }>;
  /**
   * Keeps a picture on this device (ctx.files; it reaches the city with the record that points at it) and makes it
   * the event's cover; for a new event (null) it only keeps it. Gives the picture's id, its CID, to put in `cover`.
   */
  uploadCover(e: Ev | null, picture: Picture): Promise<string>;
  /** The pictures in the archive that belong to the event, to choose a cover from. */
  covers(e: Ev): Promise<readonly CoverChoice[]>;
  // Badges wait for the kernel; keepsakes and pushing to other cities have no service: each throws, saying so.
  /** Four keepsakes drawn from the host's wish. Waits for the city's AI. */
  medals(e: Ev, wish: string): Promise<readonly string[]>;
  /** The person's Open Badges credential for an event they were checked in at. Waits for the kernel to sign credentials. */
  badge(e: Ev): Promise<unknown>;
  /** A link's title, picture and site, for a card (the city's link service; rejects when the city does not run it). */
  linkCard(url: string): Promise<{ readonly title: string; readonly image: string; readonly site: string }>;
  /** Places whose names match `q`, for the form's place field (the city's geo service, which asks Photon as V0.2's /geo did). */
  places(q: string, lang: string): Promise<readonly { readonly label: string; readonly place: string }[]>;
  /**
   * Takes in the coming events of a group on another platform (Social Layer, through the city's sola service), signed
   * by the person; `url` is the group's page or id. Gives the ids of those taken in now. Luma has no service: rejects.
   */
  importFrom(source: "sola" | "luma", url: string): Promise<readonly string[]>;
  /** Puts the event on other cities' calendars too. Waits for cities to talk to one another. */
  pushTo(e: Ev, cities: readonly string[]): Promise<void>;
}

/** V0.2's limits. */
export const CREW_MAX = 8;
export const MODS_MAX = 8;
export const GUESTS_MAX = 200;
export const WHY_MAX = 200;
/** An event's name, in characters: what the name box takes is what is kept of it. */
export const TITLE_MAX = 80;
