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

export const ATTENDANCE_PAGE = 50;
export const ATTENDANCE_PAGE_MAX = 200;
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
export type EvState = "" | "live" | "ended" | "cancelled";
export type EvReview = "" | "wait" | "ok" | "no";

export interface EvAgendaPart {
  readonly at: number;
  readonly title: string;
  readonly who: string;
  readonly by?: string;
  readonly use?: string;
}

export interface EvSrcHost {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly url: string;
  readonly own?: boolean;
  readonly who?: string;
}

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

export interface PersonLog {
  readonly k: string;
  readonly at: number;
  readonly by: string;
  readonly why?: string;
  readonly how?: string;
}

export interface Person {
  readonly who: string;
  readonly status: string;
  readonly signup: string;
  readonly joinAt: number | null;
  readonly okAt: number | null;
  readonly okBy: string;
  readonly noAt: number | null;
  readonly noBy: string;
  readonly why: string;
  readonly checkAt: number | null;
  readonly checkBy: string;
  readonly kind: string;
  readonly start: boolean;
  readonly recs: readonly string[];
  readonly log: readonly PersonLog[];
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

export interface Ev {
  readonly id: string;
  readonly host: string;
  readonly by: string;
  readonly at: number;
  readonly title: string;
  readonly about: string;
  readonly place: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly scope: Scope;
  readonly polis: string;
  readonly state: EvState;
  readonly stateAt: number;
  readonly stateFrom: string;
  readonly sequence: number;
  readonly updated: number;
  readonly agenda: readonly EvAgendaPart[];
  readonly steps: readonly { readonly i: number; readonly at: number; readonly by: string }[];
  readonly cover: string;
  readonly coverType: string;
  readonly image: string;
  readonly srcHosts: readonly EvSrcHost[];
  readonly tint: string;
  readonly motif: string;
  readonly crew: readonly string[];
  readonly mods: readonly string[];
  readonly guests: readonly string[];
  readonly medal: string;
  readonly frame: "stamp" | "badge";
  readonly going: ReadonlyMap<string, OsRecord>;
  readonly here: ReadonlyMap<string, OsRecord>;
  readonly seen: ReadonlyMap<string, OsRecord>;
  readonly badges: ReadonlyMap<string, OsRecord>;
  readonly review: EvReview;
  readonly why: string;
  readonly reviewRec: string;
  readonly reviewBy: string;
  readonly reviewAt: number;
  readonly leads: readonly never[];
  readonly lead: string;
  readonly src: EvSource | null;
  readonly hosts: readonly string[];
  readonly hostLog: readonly EvHostTurn[];
  readonly plan: number | null;
  readonly approve: boolean;
  readonly checkin: CheckinMode;
  readonly checkinCode: string;
  readonly tags: readonly string[];
  readonly people: ReadonlyMap<string, Person>;
  readonly checked: ReadonlyMap<string, EvCheck>;
  readonly atStart: ReadonlySet<string>;
  readonly removed: boolean;
  readonly removedBy: string;
  readonly removedRec: string;
  readonly everListed: boolean;
  readonly key: string;
  readonly cap: number | null;
  readonly pending: boolean;
  readonly archived?: boolean;
  readonly was?: string;
  readonly space?: string;
  readonly link?: string;
  readonly allDay?: boolean;
  readonly live?: boolean;
  readonly series?: string;
  readonly also?: readonly string[];
  readonly capabilities: EventCapabilityMap;
  readonly kind?: "season";
  readonly season?: string;
}

export interface Seen {
  readonly since: number;
  readonly ids: Readonly<Record<string, string>>;
}

export interface EvCity {
  readonly id: string;
  readonly name: string;
  readonly loaded: boolean;
  readonly members: ReadonlySet<string>;
  readonly member: boolean;
  readonly reviewer: boolean;
  readonly curators?: ReadonlySet<string>;
  readonly coordinators?: ReadonlySet<string>;
  readonly allowVisitors?: boolean;
  readonly spaces?: readonly CitySpace[];
  readonly spaceHolds?: readonly CityHold[];
}

export interface SpaceSlotConflict {
  readonly space: string;
  readonly spaceName?: string;
  readonly holdId: string;
  readonly start: number;
  readonly end: number;
  readonly tz: string;
  readonly ref?: string;
}

export interface EventsSnap {
  readonly loaded: boolean;
  readonly me: string;
  readonly world: ReadonlyMap<string, Ev>;
  readonly gone: ReadonlySet<string>;
  readonly city: EvCity | null;
  readonly pref: Readonly<Record<string, string>>;
  readonly reviewSeen: Seen;
  readonly joinSeen: Seen;
}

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
  readonly kind?: "season" | "";
  readonly season?: string;
}

export interface CheckHow {
  readonly ticket?: unknown;
  readonly ok?: boolean;
  readonly add?: boolean;
}

export type PictureRef = { readonly cid: string; readonly type: string } | { readonly url: string };

export interface Picture {
  readonly name: string;
  readonly type: string;
  readonly bytes: Uint8Array;
}

export interface CoverChoice {
  readonly id: string;
  readonly type: string;
  readonly title: string;
}

export interface EventsFormsSnap {
  readonly loaded: boolean;
  readonly defs: ReadonlyMap<string, ResolvedFormDef>;
  readonly entries: readonly FoldedFormEntry[];
  readonly verifiedHosts?: ReadonlySet<string>;
}

export interface SubmitEventFormOptions {
  readonly def: Pick<ResolvedFormDef, "id" | "scope" | "target" | "open" | "fields">;
  readonly answers: Readonly<Record<string, unknown>>;
  readonly key?: string;
  readonly ref?: string;
}

export interface EventsModel {
  readonly sources: { readonly events: Source<EventsSnap>; readonly forms?: Source<EventsFormsSnap> };
  readonly tile: Source<Tile>;

  inRange(from: number, until: number, limit?: number): Promise<readonly Ev[]>;
  setPref(key: string, value: string): Promise<void>;
  look(id: string): Promise<void>;
  create(fields: EvFields, capabilities?: readonly CapabilityId[]): Promise<Created>;
  copy(e: Ev, fields: EvFields, capabilities?: readonly CapabilityId[]): Promise<Created>;
  edit(e: Ev, patch: EvFields): Promise<void>;
  state(e: Ev, to: string): Promise<void>;
  setHosts(e: Ev, hosts: readonly string[]): Promise<void>;
  pickSeason(e: Ev, season: string): Promise<void>;
  hostNow(e: Ev): Promise<boolean>;
  join(e: Ev): Promise<void>;
  leave(e: Ev): Promise<void>;
  decide(input: DecideInput): Promise<BatchGuestsOutcome>;
  checkIn(e: Ev, who: string, how?: CheckHow): Promise<boolean>;
  selfCheckIn(e: Ev, code: string): Promise<boolean>;
  checkInMany(input: GuestsInput): Promise<BatchGuestsOutcome>;
  undoCheck(e: Ev, who: string): Promise<boolean>;
  uncheck(e: Ev, who: string): Promise<void>;
  uncheckMany(input: GuestsInput): Promise<BatchGuestsOutcome>;
  ticket(e: Ev): Promise<string>;
  readTicket(e: Ev, code: string): Promise<{ who: string; why: string; ticket: unknown }>;
  uploadCover(e: Ev | null, picture: Picture): Promise<string>;
  covers(e: Ev): Promise<readonly CoverChoice[]>;
  linkCard(url: string): Promise<{ readonly title: string; readonly image: string; readonly site: string }>;
  places(q: string, lang: string): Promise<readonly { readonly label: string; readonly place: string }[]>;
  importFrom(source: "sola" | "luma", url: string): Promise<readonly string[]>;
  pushTo(e: Ev, cities: readonly string[]): Promise<void>;
  setCapability(input: SetCapabilityInput): Promise<ActionOutcome>;
  saveRules(input: SaveRulesInput): Promise<ActionOutcome>;
  keepDraft(key: string, text: string): Promise<void>;
  draft(key: string): Promise<string>;
  submitForm?(options: SubmitEventFormOptions): Promise<{ readonly id: string; readonly key: string }>;
}

export const CREW_MAX = 8;
export const MODS_MAX = 8;
export const GUESTS_MAX = 200;
export const WHY_MAX = 200;
export const TITLE_MAX = 80;
export const PLAN_MAX = 999_999;
export const DRAFT_MAX = 64_000;
