import {
  CAPABILITY_IDS,
  type CapabilityId,
  type CheckinMode,
  type CityHold,
  type CitySpace,
  type EventCapabilityMap,
  type EventSpaceStatus,
  eventSpaceStatus,
  type OsRecord,
  type Source,
  type SyncState,
  type Tile,
} from "@pol/app-kit";
import { type InternalRoute, isSafeInternalRoute } from "@pol/contract/routes";

export type { CapabilityId, CheckinMode, InternalRoute, OsRecord, SyncState };

declare module "cordis" {
  interface Context {
    "model.events": EventsModel;
  }
}

/** One event, by the city it belongs to and its ref there. */
export type EventKey = Readonly<{ city: string; event: string }>;

/** Where an event stands for its pages: before its day, on its day (or live), after it, or cancelled. */
export type EventPhase = "before" | "day" | "after" | "cancelled";

/** The page an event slot is drawn on. */
export type EventSurface = "home" | "create" | "public" | "prepare" | "live" | "recap" | "settings" | "drawer" | "ticket";

/** What the person is to one event: its creator, a co-host, crew, a curator, a space officer, an attendee or a visitor. */
export type EventRole = "host" | "steward" | "crew" | "attendee" | "curator" | "space-admin" | "visitor";

/**
 * What every new event slot hands its contributors. `key` names the event (a local draft id on the create page);
 * `sub` is `key.event`, for contributors of the old slots; `from` is the safe route to come back to.
 */
export interface EventSlotOwner {
  readonly key: EventKey;
  readonly sub: string;
  readonly phase: EventPhase;
  readonly surface: EventSurface;
  readonly role: EventRole;
  readonly from: InternalRoute;
}

/** What the guest detail on the manage page hands its contributors: the event, the person shown, and the route back. */
export interface EventGuestOwner {
  readonly key: EventKey;
  readonly sub: string;
  readonly who: string;
  readonly from: InternalRoute;
}

/** The places 活动 leaves for other apps, and what each hands them. The old places stay until every app has moved. */
export interface EventsPlaces {
  /** One compact capability chip per app. */
  readonly "events.strip": EventSlotOwner;
  /** The one next step for the phase (prepare or recap). */
  readonly "events.next": EventSlotOwner;
  /** A channel row in the promote and share sheet. */
  readonly "events.promote": EventSlotOwner;
  /** What the event left behind, after it and on its public page. */
  readonly "events.recap": EventSlotOwner;
  /** One switch or settings row per capability, on the create and settings pages. */
  readonly "events.toolbox": EventSlotOwner;
  /** The role bar at the top (review waiting, space approval, co-host notes). */
  readonly "events.banner": EventSlotOwner;
  /** The home page's count of what waits for the person in this role. */
  readonly "events.duties": Readonly<{ city: string; role: EventRole }>;
  readonly "events.live": { readonly sub: string };
  readonly "events.says": { readonly sub: string };
  readonly "events.materials": { readonly sub: string; readonly variant?: "public" | "manage" };
  readonly "events.poap": { readonly sub: string; readonly variant?: "public" | "manage" };
  readonly "events.record": { readonly sub: string };
  readonly "events.curate": { readonly sub: string };
  readonly "events.out": { readonly sub: string };
  readonly "events.new": { readonly sub: string; readonly scope: string; readonly review: boolean };
  /** One status line per app about the person in the guest detail (a host's view only). */
  readonly "events.guest": EventGuestOwner;
}

/** The names of the places 活动 leaves. */
export type EventsPlace = keyof EventsPlaces;

declare module "../../../packages/ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "events.strip": { kind: "list"; scope: "root"; owner: EventsPlaces["events.strip"] };
    "events.next": { kind: "list"; scope: "root"; owner: EventsPlaces["events.next"] };
    "events.promote": { kind: "list"; scope: "root"; owner: EventsPlaces["events.promote"] };
    "events.recap": { kind: "list"; scope: "root"; owner: EventsPlaces["events.recap"] };
    "events.toolbox": { kind: "list"; scope: "root"; owner: EventsPlaces["events.toolbox"] };
    "events.banner": { kind: "list"; scope: "root"; owner: EventsPlaces["events.banner"] };
    "events.duties": { kind: "list"; scope: "root"; owner: EventsPlaces["events.duties"] };
    "events.live": { kind: "list"; scope: "root"; owner: EventsPlaces["events.live"] };
    "events.says": { kind: "list"; scope: "root"; owner: EventsPlaces["events.says"] };
    "events.materials": { kind: "list"; scope: "root"; owner: EventsPlaces["events.materials"] };
    "events.poap": { kind: "list"; scope: "root"; owner: EventsPlaces["events.poap"] };
    "events.record": { kind: "list"; scope: "root"; owner: EventsPlaces["events.record"] };
    "events.curate": { kind: "list"; scope: "root"; owner: EventsPlaces["events.curate"] };
    "events.out": { kind: "list"; scope: "root"; owner: EventsPlaces["events.out"] };
    "events.new": { kind: "list"; scope: "root"; owner: EventsPlaces["events.new"] };
    "events.guest": { kind: "list"; scope: "root"; owner: EventsPlaces["events.guest"] };
  }
}

/** How far a write has got, and why it failed when it did. */
export type SyncView = Readonly<{ state: SyncState; reason?: string }>;

export type ActionErrorCode = "invalid" | "forbidden" | "not_found" | "conflict" | "offline" | "unavailable" | "external_failed";

/** Why an action did not happen: `field` names the input at fault, `messageKey` the text to show. */
export interface ActionError<C extends ActionErrorCode = ActionErrorCode> {
  readonly code: C;
  readonly field?: string;
  readonly retryable: boolean;
  readonly messageKey: string;
}

/** What an action gives back instead of throwing: its data, or the error. */
export type ActionOutcome<T = void, E extends ActionError = ActionError> =
  | Readonly<{ ok: true; data: T }>
  | Readonly<{ ok: false; error: E }>;

/** The home page's query for its calendar. */
export interface CalendarQuery {
  readonly city: string;
  readonly tab: "city" | "mine";
  readonly range: Readonly<{ from: number; until: number }>;
  readonly filters?: Readonly<{ query?: string; tags?: readonly string[]; when?: "upcoming" | "past" }>;
  readonly page?: Readonly<{ limit?: number; cursor?: string }>;
}

/** One page of results, and where the next starts. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
}

/** One kind of work waiting for the person on the home page. */
export interface DutyItem {
  readonly kind: "signup" | "event-review" | "space-review";
  readonly count: number;
  readonly target: InternalRoute;
}

/** The rules a host may change on their own: omitted keeps, `plan: null` clears the plan. */
export interface SaveRulesInput {
  readonly key: EventKey;
  readonly patch: Readonly<{
    approve?: boolean;
    plan?: number | null;
    checkin?: CheckinMode;
    live?: boolean;
  }>;
}

/** One capability of one event switched on or off by a host. */
export interface SetCapabilityInput {
  readonly key: EventKey;
  readonly capability: CapabilityId;
  readonly enabled: boolean;
}

/** A capability as the settings list it: whether its app is installed, switched on, and ready to use. */
export interface CapabilityStatus {
  readonly id: CapabilityId;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly setup: "ready" | "required" | "unavailable";
  readonly reason?: string;
}

/** A reviewer's word on an event: approving takes no reason, declining needs one. */
export type ReviewEventInput =
  | Readonly<{ key: EventKey; decision: "approve"; reason?: never }>
  | Readonly<{ key: EventKey; decision: "decline"; reason: string }>;

/** A space officer's word on a hold: approving takes no reason, declining needs one. */
export type ReviewHoldInput =
  | Readonly<{ city: string; holdId: string; decision: "approve"; reason?: never }>
  | Readonly<{ city: string; holdId: string; decision: "decline"; reason: string }>;

/** The attendance list's query. */
export interface AttendanceQuery {
  readonly key: EventKey;
  readonly filter?: "all" | "checked" | "going" | "pending" | "walkin";
  readonly query?: string;
  readonly page?: Readonly<{ limit?: number; cursor?: string }>;
}

/** One person on the attendance list. `badgeClaimed` comes from 纪念章 and is left out when it is not installed. */
export interface AttendanceRow {
  readonly who: string;
  readonly displayName: string;
  readonly status: "checked" | "going" | "pending" | "rejected";
  readonly method?: "scan" | "self" | "manual";
  readonly checkedAt?: number;
  readonly badgeClaimed?: boolean;
  readonly sync: SyncView;
}

/** What a batch action did to one person: done, or failed and why. */
export type BatchPersonResult = Readonly<{ who: string; status: "ok" }> | Readonly<{ who: string; status: "failed"; error: ActionError }>;

/** A batch action's result, person by person; a batch is never reported as one yes or no. */
export interface BatchGuestsOutcome {
  readonly items: readonly BatchPersonResult[];
}

/** Hosts let these people in, or not: a decline may carry a reason the person sees. */
export type DecideInput =
  | Readonly<{ key: EventKey; whos: readonly string[]; decision: "approve"; reason?: never }>
  | Readonly<{ key: EventKey; whos: readonly string[]; decision: "decline"; reason?: string }>;

/** Hosts check these people in, or undo it. */
export interface GuestsInput {
  readonly key: EventKey;
  readonly whos: readonly string[];
}

/** The attendance numbers: `approved` sign-ups are the base of `rate` (null with none); walk-ins are counted on their own. */
export interface AttendanceCounts {
  readonly approved: number;
  readonly checked: number;
  readonly walkIn: number;
  readonly pending: number;
  readonly rejected: number;
  readonly rate: number | null;
}

/** The attendance list for its hosts: the numbers and one page of people. */
export interface AttendanceView {
  readonly counts: AttendanceCounts;
  readonly recent: Page<AttendanceRow>;
}

/** How many rows a page of the attendance list holds when it does not say, and at most. */
export const ATTENDANCE_PAGE = 50;
export const ATTENDANCE_PAGE_MAX = 200;
/** The longest search of the attendance list, in characters. */
export const ATTENDANCE_QUERY_MAX = 200;

/** What the person may do on an event's page. */
export interface EventAccess {
  readonly canView: boolean;
  readonly canEdit: boolean;
  readonly canManageGuests: boolean;
  readonly canReview: boolean;
  readonly canCheckIn: boolean;
  readonly canUpload: boolean;
}

/** An event as anyone may see it: no list of people, no venue code, no reviewer and no one's reason. */
export interface PublicEventSummary {
  readonly key: EventKey;
  readonly title: string;
  readonly about: string;
  readonly place: string;
  readonly link?: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly allDay?: boolean;
  readonly scope: Scope;
  readonly state: EvState;
  readonly review: EvReview;
  readonly hosts: readonly string[];
  readonly agenda: readonly EvAgendaPart[];
  readonly cover: string;
  readonly coverType: string;
  readonly image: string;
  readonly tint: string;
  readonly motif: string;
  readonly tags: readonly string[];
  readonly plan: number | null;
  readonly cap: number | null;
  readonly approve: boolean;
  readonly checkin: CheckinMode;
  readonly space?: string;
  readonly series?: string;
  /** How many are going now. */
  readonly going: number;
}

/**
 * An event's public page for the person on this device: what they may do, their own sign-up and the reason they were
 * not let in (theirs only), and the capabilities switched on. It never carries the list or a secret.
 */
export interface PublicEventView {
  readonly role: EventRole;
  readonly phase: EventPhase;
  readonly access: EventAccess;
  readonly event: PublicEventSummary;
  readonly capabilities: readonly CapabilityId[];
  readonly mySignup?: "going" | "pending" | "rejected";
  readonly myDecline?: string;
  readonly myCheckedIn?: boolean;
  /** Whether the person's own sign-up or check-in has reached the city; absent when they have neither. */
  readonly mySync?: "pending" | "synced";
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
  /** A write about this person is still only on this device. */
  readonly pending?: boolean;
}

export interface EvCheck {
  readonly at: number;
  readonly by: string;
  readonly kind: string;
  readonly rec: OsRecord;
  readonly here: OsRecord;
}

interface EvHostTurn {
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
  /** Which capabilities are on for this event (ev/capability, else its history, else off). */
  readonly capabilities: EventCapabilityMap;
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
  /** Its curators now. */
  readonly curators?: ReadonlySet<string>;
  /** Its coordinators (the officers of its spaces) now. */
  readonly coordinators?: ReadonlySet<string>;
  /** Whether visitors may publish directly onto the city's calendar (default true). */
  readonly allowVisitors?: boolean;
  /** Managed spaces in the city (`space/item`), when any exist. */
  readonly spaces?: readonly CitySpace[];
  /** Folded space holds in the city, when spaces exist. */
  readonly spaceHolds?: readonly CityHold[];
}

/** Structured details attached to space conflict errors when creating, editing, or restoring an event. */
export interface SpaceSlotConflict {
  readonly space: string;
  readonly spaceName?: string;
  readonly holdId: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly tz: string;
  readonly ref?: string;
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
  /** Hosts let these people in, or not (with a reason they see); each person gets their own result. */
  decide(input: DecideInput): Promise<BatchGuestsOutcome>;
  checkIn(e: Ev, who: string, how?: CheckHow): Promise<boolean>;
  /** Attendee self check-in by scanning the venue QR carrying `code`. */
  selfCheckIn(e: Ev, code: string): Promise<boolean>;
  /** Hosts check in people who are going; each person gets their own result. */
  checkInMany(input: GuestsInput): Promise<BatchGuestsOutcome>;
  undoCheck(e: Ev, who: string): Promise<boolean>;
  uncheck(e: Ev, who: string): Promise<void>;
  /** Hosts undo the check-in of people checked in; each person gets their own result. */
  uncheckMany(input: GuestsInput): Promise<BatchGuestsOutcome>;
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
  /** A host or current co-host switches one capability of one event on or off; anyone else is refused. */
  setCapability(input: SetCapabilityInput): Promise<ActionOutcome>;
  /**
   * A host or current co-host changes the event's rules: what the patch leaves out stays, `plan: null` clears the plan.
   * Only the rule fields are taken; `live` switches the live capability too, so the two never disagree.
   */
  saveRules(input: SaveRulesInput): Promise<ActionOutcome>;
  /** Keeps a form's draft on this device only (the trip to the workshop and back); "" lets it go. */
  keepDraft(key: string, text: string): Promise<void>;
  /** The draft kept under `key` on this device; "" for none. */
  draft(key: string): Promise<string>;
}

/** V0.2's limits. */
export const CREW_MAX = 8;
export const MODS_MAX = 8;
export const GUESTS_MAX = 200;
export const WHY_MAX = 200;
/** An event's name, in characters: what the name box takes is what is kept of it. */
export const TITLE_MAX = 80;
/** The largest plan a host may set: what the plan box takes. */
export const PLAN_MAX = 999_999;
/** The longest draft this device keeps, in characters. */
export const DRAFT_MAX = 64_000;

const HOUR = 3_600_000;
const LIVE_GRACE = 12 * HOUR;

const dayIn = (at: number, zone: string): string => {
  const format = (timeZone: string): string =>
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  try {
    return format(zone);
  } catch {
    return format("UTC");
  }
};

/** The event's phase at `now`: the host's state first, then the clock, the start's calendar day counting as its day. */
export function eventPhase(e: Ev, now: number): EventPhase {
  if (e.state === "cancelled") return "cancelled";
  if (e.state === "ended") return "after";
  const end = e.end ?? e.start + 3 * HOUR;
  if (e.state === "live") return now > Math.max(end, e.stateAt) + LIVE_GRACE ? "after" : "day";
  if (now >= end) return "after";
  if (now >= e.start || dayIn(now, e.tz) === dayIn(e.start, e.tz)) return "day";
  return "before";
}

/** What `who` is to `e` in `city`, the strongest first; "" is a visitor. */
export function eventRole(e: Ev, who: string, city: EvCity | null): EventRole {
  if (who === "") return "visitor";
  if (who === e.host) return "host";
  if (e.hosts.includes(who)) return "steward";
  if (e.crew.includes(who)) return "crew";
  if (city?.curators?.has(who)) return "curator";
  if (city?.coordinators?.has(who)) return "space-admin";
  if (e.people.has(who) || city?.members.has(who)) return "attendee";
  return "visitor";
}

/** The owner a new event slot hands its contributors; an unsafe `from` falls back to the events page. */
export function slotOwnerOf(e: Ev, surface: EventSurface, role: EventRole, phase: EventPhase, from: InternalRoute): EventSlotOwner {
  return { key: { city: e.polis, event: e.id }, sub: e.id, phase, surface, role, from: isSafeInternalRoute(from) ? from : "/events" };
}

const enabledCapabilities = (e: Ev): readonly CapabilityId[] =>
  CAPABILITY_IDS.filter((id) => e.capabilities[id].enabled || (id === "live" && e.capabilities.live.source === "default" && !!e.live));

function accessOf(e: Ev, role: EventRole): EventAccess {
  const hosts = role === "host" || role === "steward";
  return {
    canView: e.scope !== "polis" || role !== "visitor",
    canEdit: hosts,
    canManageGuests: hosts,
    canReview: role === "curator" || role === "space-admin",
    canCheckIn: hosts || role === "crew",
    canUpload: hosts || role === "crew",
  };
}

const summaryOf = (e: Ev): PublicEventSummary => ({
  key: { city: e.polis, event: e.id },
  title: e.title,
  about: e.about,
  place: e.place,
  ...(e.link === undefined ? {} : { link: e.link }),
  start: e.start,
  end: e.end,
  tz: e.tz,
  ...(e.allDay ? { allDay: true } : {}),
  scope: e.scope,
  state: e.state,
  review: e.review,
  hosts: e.hosts,
  agenda: e.agenda,
  cover: e.cover,
  coverType: e.coverType,
  image: e.image,
  tint: e.tint,
  motif: e.motif,
  tags: e.tags,
  plan: e.plan,
  cap: e.cap,
  approve: e.approve,
  checkin: e.checkin,
  ...(e.space === undefined ? {} : { space: e.space }),
  ...(e.series === undefined ? {} : { series: e.series }),
  going: e.going.size,
});

/** The public page of the event at `key` for the person on this device; undefined when this device knows no such event. */
export function publicEventOf(snap: Pick<EventsSnap, "world" | "me" | "city">, key: EventKey, now: number): PublicEventView | undefined {
  const e = snap.world.get(key.event);
  if (!e || e.polis !== key.city) return undefined;
  const role = eventRole(e, snap.me, snap.city);
  const mine = snap.me === "" ? undefined : e.people.get(snap.me);
  const signup = mine?.signup;
  const checked = mine?.status === "checked";
  const own = snap.me === "" ? [] : [e.going.get(snap.me), e.checked.get(snap.me)?.rec];
  const unsent = own.some((x) => x?.pending === true);
  const kept = signup === "going" || signup === "pending" || signup === "rejected";
  return {
    role,
    phase: eventPhase(e, now),
    access: accessOf(e, role),
    event: summaryOf(e),
    capabilities: enabledCapabilities(e),
    ...(kept ? { mySignup: signup } : {}),
    ...(signup === "rejected" && mine?.why ? { myDecline: mine.why } : {}),
    ...(checked ? { myCheckedIn: true } : {}),
    ...(kept || checked ? { mySync: unsent ? "pending" : "synced" } : {}),
  };
}

/** Where the managed space of the event at `eventRef` stands; undefined when it holds none. */
export function spaceStatusOf(snap: EventsSnap, eventRef: string): EventSpaceStatus | undefined {
  const city = snap.city;
  if (!city?.spaces) return undefined;
  return eventSpaceStatus({ spaces: city.spaces, holds: city.spaceHolds ?? [] }, eventRef);
}

const HOSTS_ONLY: ActionOutcome<never> = {
  ok: false,
  error: { code: "forbidden", retryable: false, messageKey: "仅发起人可执行此操作" },
};
const NO_EVENT: ActionOutcome<never> = { ok: false, error: { code: "not_found", retryable: false, messageKey: "未找到活动" } };
const badQuery = (field: string): ActionOutcome<never> => ({
  ok: false,
  error: { code: "invalid", field, retryable: false, messageKey: "查询无效" },
});

/** The event at `key` when the person on this device hosts or co-hosts it: the list, the venue code and the export are theirs alone. */
export function manageOf(snap: EventsSnap, key: EventKey): ActionOutcome<Ev> {
  const e = snap.world.get(key.event);
  if (!e || e.polis !== key.city) return NO_EVENT;
  const role = eventRole(e, snap.me, snap.city);
  return role === "host" || role === "steward" ? { ok: true, data: e } : HOSTS_ONLY;
}

/** The address of the venue's self check-in code, for its hosts; unavailable while self check-in is off. */
export function venueQrOf(snap: EventsSnap, key: EventKey): ActionOutcome<Readonly<{ payload: InternalRoute }>> {
  const got = manageOf(snap, key);
  if (!got.ok) return got;
  const e = got.data;
  if (e.checkin !== "self" || e.checkinCode === "")
    return { ok: false, error: { code: "unavailable", retryable: false, messageKey: "本场未开启自助签到" } };
  return { ok: true, data: { payload: `/events/${e.id}/self-checkin?k=${encodeURIComponent(e.checkinCode)}` } };
}

const isWalkIn = (p: Person): boolean => p.status === "checked" && !p.start;

/** The attendance numbers of `e`: the rate is the approved who came over the approved, walk-ins apart. */
export function attendanceCounts(e: Ev): AttendanceCounts {
  let approved = 0;
  let checked = 0;
  let walkIn = 0;
  let pending = 0;
  let rejected = 0;
  for (const p of e.people.values()) {
    if (p.status === "pending") pending++;
    else if (p.status === "rejected") rejected++;
    else if (isWalkIn(p)) walkIn++;
    else if (p.status === "going" || p.status === "checked") {
      approved++;
      if (p.status === "checked") checked++;
    }
  }
  return { approved, checked, walkIn, pending, rejected, rate: approved ? checked / approved : null };
}

const FILTERS: Readonly<Record<NonNullable<AttendanceQuery["filter"]>, (p: Person) => boolean>> = {
  all: () => true,
  checked: (p) => p.status === "checked",
  going: (p) => p.status === "going",
  pending: (p) => p.status === "pending",
  walkin: isWalkIn,
};
const ROW_STATUS = new Set(["checked", "going", "pending", "rejected"]);
const METHOD: Readonly<Record<string, AttendanceRow["method"]>> = { scan: "scan", self: "self", manual: "manual", seen: "manual" };
const CURSOR = /^(-1|\d{1,16})\.(\S{1,512})$/;

const isControl = (c: string): boolean => {
  const n = c.codePointAt(0) ?? 0;
  return n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029;
};
/** `text` without control characters (C0, C1, line and paragraph separators). */
export const withoutControls = (text: string): string => [...text].filter((c) => !isControl(c)).join("");
/** Whether `text` holds a control character. */
export const hasControls = (text: string): boolean => [...text].some(isControl);

const timeOf = (p: Person): number => (p.status === "checked" && p.checkAt !== null ? p.checkAt : -1);
const before = (a: Person, b: Person): number => timeOf(b) - timeOf(a) || (a.who < b.who ? -1 : a.who > b.who ? 1 : 0);

function rowOf(p: Person, nameOf: (who: string) => string): AttendanceRow {
  const method = p.status === "checked" ? METHOD[p.kind] : undefined;
  return {
    who: p.who,
    displayName: nameOf(p.who),
    status: p.status === "checked" || p.status === "going" || p.status === "pending" ? p.status : "rejected",
    ...(method ? { method } : {}),
    ...(p.status === "checked" && p.checkAt !== null ? { checkedAt: p.checkAt } : {}),
    sync: { state: p.pending ? "pending" : "synced" },
  };
}

/**
 * The attendance list of the event at `q.key`, for its hosts: checked first by time, then by reference; filtered and
 * searched before it is paged. A bad filter, search, limit or cursor is refused by field.
 */
export function attendanceOf(snap: EventsSnap, q: AttendanceQuery, nameOf: (who: string) => string): ActionOutcome<AttendanceView> {
  const got = manageOf(snap, q.key);
  if (!got.ok) return got;
  const e = got.data;
  const filter = q.filter ?? "all";
  const keep = Object.hasOwn(FILTERS, filter) ? FILTERS[filter] : undefined;
  if (!keep) return badQuery("filter");
  if (q.query !== undefined && (typeof q.query !== "string" || q.query.length > ATTENDANCE_QUERY_MAX)) return badQuery("query");
  const limit = q.page?.limit ?? ATTENDANCE_PAGE;
  if (!Number.isInteger(limit) || limit < 1 || limit > ATTENDANCE_PAGE_MAX) return badQuery("page.limit");
  let after: { readonly at: number; readonly who: string } | undefined;
  if (q.page?.cursor !== undefined) {
    const m = CURSOR.exec(q.page.cursor);
    if (!m?.[1] || !m[2]) return badQuery("page.cursor");
    after = { at: Number(m[1]), who: m[2] };
  }
  const want = withoutControls(q.query ?? "")
    .trim()
    .toLowerCase();
  const found: Person[] = [];
  for (const p of e.people.values()) {
    if (!ROW_STATUS.has(p.status) || !keep(p)) continue;
    if (want && !p.who.toLowerCase().startsWith(want) && !nameOf(p.who).toLowerCase().includes(want)) continue;
    if (after && (timeOf(p) > after.at || (timeOf(p) === after.at && p.who <= after.who))) continue;
    found.push(p);
  }
  found.sort(before);
  const page = found.slice(0, limit);
  const last = page[page.length - 1];
  const more = found.length > limit && last !== undefined;
  return {
    ok: true,
    data: {
      counts: attendanceCounts(e),
      recent: { items: page.map((p) => rowOf(p, nameOf)), ...(more ? { nextCursor: `${timeOf(last)}.${last.who}` } : {}) },
    },
  };
}

/** The key that names `e` in requests. */
export const eventKeyOf = (e: Pick<Ev, "polis" | "id">): EventKey => ({ city: e.polis, event: e.id });
