import type {
  CapabilityId,
  CardSectionOwner,
  CheckinMode,
  CityHold,
  CitySpace,
  EventCapabilityMap,
  EventPersonOwner,
  FoldedFormEntry,
  OsRecord,
  ResolvedFormDef,
  Source,
  SyncState,
  Tile,
} from "@pol/app-kit";
import type { DutyItem } from "@pol/contract/duty";
import type { ActionError, ActionErrorCode, ActionOutcome } from "@pol/contract/outcome";
import type { InternalRoute } from "@pol/contract/routes";

export type { ActionError, ActionErrorCode, ActionOutcome, CapabilityId, CheckinMode, DutyItem, InternalRoute, OsRecord, SyncState };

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
 * What every event slot hands its contributors. `event` names the event (a local draft id on the create page), under a
 * name React does not keep for itself; `sub` is `event.event`; `from` is the safe route to come back to.
 */
export interface EventSlotOwner {
  readonly event: EventKey;
  readonly sub: string;
  readonly phase: EventPhase;
  readonly surface: EventSurface;
  readonly role: EventRole;
  readonly from: InternalRoute;
}

/**
 * Where a guest line is drawn on the manage page: the open guest detail (which may hold actions), a roster row or a
 * row of the live check-in feed (one compact read-only mark each, or nothing).
 */
export type EventGuestAt = "detail" | "row" | "feed";

/**
 * What a guest line on the manage page hands its contributors: the event, the person shown, the route back, and where
 * it is drawn (`at`; absent from an owner made before rows took contributions, and then read as "detail").
 */
export interface EventGuestOwner {
  readonly event: EventKey;
  readonly sub: string;
  readonly who: string;
  readonly from: InternalRoute;
  readonly at?: EventGuestAt;
}

/** The places 活动 leaves for other apps, and what each hands them. */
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
  readonly "events.out": { readonly sub: string };
  readonly "events.new": { readonly sub: string; readonly scope: string; readonly review: boolean };
  /** One status line per app about a person on the guest list, in their detail, roster row or live feed row (a host's view only). */
  readonly "events.guest": EventGuestOwner;
  readonly "events.person": EventPersonOwner;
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
    "events.out": { kind: "list"; scope: "root"; owner: EventsPlaces["events.out"] };
    "events.new": { kind: "list"; scope: "root"; owner: EventsPlaces["events.new"] };
    "events.guest": { kind: "list"; scope: "root"; owner: EventsPlaces["events.guest"] };
    "events.person": { kind: "list"; scope: "root"; owner: EventsPlaces["events.person"] };
    "card.sections": { kind: "list"; scope: "root"; owner: CardSectionOwner };
  }
}

/** How far a write has got, and why it failed when it did. */
export type SyncView = Readonly<{ state: SyncState; reason?: string }>;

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

/** A space officer's word on a hold: approving takes no reason, declining may say why. */
export type ReviewHoldInput =
  | Readonly<{ city: string; holdId: string; decision: "approve"; reason?: never }>
  | Readonly<{ city: string; holdId: string; decision: "decline"; reason?: string }>;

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

/** What a create or copy wrote: the event's id, and the host list or capabilities that could not be written after it. */
export interface Created {
  readonly id: string;
  readonly unfinished: readonly ("hosts" | CapabilityId)[];
}

/** Hosts let these people in, or not: a decline may carry a reason the person sees, and with `uncheck` takes back a check-in first. */
export type DecideInput =
  | Readonly<{ key: EventKey; whos: readonly string[]; decision: "approve"; reason?: never; uncheck?: never }>
  | Readonly<{ key: EventKey; whos: readonly string[]; decision: "decline"; reason?: string; uncheck?: boolean }>;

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
  readonly who?: string;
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
  /** "season" for a Season: a stretch of the calendar that holds other events, with no place and no sign-up of its own. */
  readonly kind?: "season";
  /** The id of the Season this event is in. */
  readonly season?: string;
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

/** Structured details attached to space conflict errors when creating, editing, or restoring an event; never the other booking's title. */
export interface SpaceSlotConflict {
  readonly space: string;
  readonly spaceName?: string;
  readonly holdId: string;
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
  /** "season" makes the event a Season; "" makes it an event again. */
  readonly kind?: "season" | "";
  /** The Season a new event is in; "" for none. */
  readonly season?: string;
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

/** Reactive snapshot of folded `form/def`, `form/entry`, and `form/review` records for `events`. */
export interface EventsFormsSnap {
  readonly loaded: boolean;
  readonly defs: ReadonlyMap<string, ResolvedFormDef>;
  readonly entries: readonly FoldedFormEntry[];
  readonly verifiedHosts?: ReadonlySet<string>;
}

/** Submission payload accepted by `EventsModel.submitForm` (`#4`, `#5`, and reusable `#9` hooks). */
export interface SubmitEventFormOptions {
  readonly def: Pick<ResolvedFormDef, "id" | "scope" | "target" | "open" | "fields">;
  readonly answers: Readonly<Record<string, unknown>>;
  readonly key?: string;
  readonly ref?: string;
}

export interface EventsModel {
  readonly sources: { readonly events: Source<EventsSnap>; readonly forms?: Source<EventsFormsSnap> };
  /** The tile's count: the sign-ups waiting for the person to let them in, in the events they host that are not over; its dot: a review or a decision not seen. */
  readonly tile: Source<Tile>;

  /** Events whose `start` falls in `[from, until)` ordered ascending by `start`, backed by `EventsTable` range index on `ctx.pod`. */
  inRange(from: number, until: number, limit?: number): Promise<readonly Ev[]>;
  /** Keeps a choice for the page on this device. */
  setPref(key: string, value: string): Promise<void>;
  /** The event the person is looking at: its review, and the decision on their sign-up, count as seen. */
  look(id: string): Promise<void>;
  /**
   * Makes an event from the form with `capabilities` switched on in the same action. A capability that is not one
   * refuses the whole create before anything is written; once the event is written the create no longer throws, and
   * what could not be written is named in `unfinished`, to be done again on that id.
   */
  create(fields: EvFields, capabilities?: readonly CapabilityId[]): Promise<Created>;
  /**
   * A new event like `e`, at the form's time, with its run sheet moved along, its other hosts and `capabilities`
   * switched on; answers as create does.
   */
  copy(e: Ev, fields: EvFields, capabilities?: readonly CapabilityId[]): Promise<Created>;
  edit(e: Ev, patch: EvFields): Promise<void>;
  /** Starts, ends, cancels or takes away an event (to: live, ended, cancelled, upcoming, removed). */
  state(e: Ev, to: string): Promise<void>;
  setHosts(e: Ev, hosts: readonly string[]): Promise<void>;
  /**
   * Puts `e` into the Season `season`, or takes it out of the one it is in ("" for none). The city's curators and
   * coordinators may, and so may whoever runs the event or the Season.
   */
  pickSeason(e: Ev, season: string): Promise<void>;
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
  /** The draft kept under `key` on this device; "" for none. Rejects when this device cannot read it, so a draft is never taken for absent. */
  draft(key: string): Promise<string>;
  /** Validates and submits a `form/entry` (`#4` feedback, `#5` host application, or embedded screening). */
  submitForm?(options: SubmitEventFormOptions): Promise<{ readonly id: string; readonly key: string }>;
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
