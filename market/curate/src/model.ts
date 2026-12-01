import type { EventFeedbackSummary, FoldedFormEntry, FormReviewStatus, ResolvedFormDef, Source, Tile } from "@pol/app-kit";
import type { ActionOutcome } from "@pol/contract/outcome";
import type { ReviewEventInput } from "@pol-market/events";

declare module "cordis" {
  interface Context {
    "model.curate": CurateModel;
  }
}

interface CuratePlaces {
  readonly "curate.review": { readonly sub: string; readonly city: string };
  readonly "curate.row": { readonly sub: string };
  readonly "curate.place": { readonly sub: string; readonly city: string };
  readonly "curate.section": {
    readonly sub: string;
    readonly place: "nav" | "tab" | "pane";
    readonly city: string;
    readonly base: string;
    readonly item?: string;
  };
}

/** The names of the places 策展 leaves. */
export type CuratePlace = keyof CuratePlaces;

declare module "../../../packages/ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "curate.review": { kind: "list"; scope: "root"; owner: CuratePlaces["curate.review"] };
    "curate.row": { kind: "list"; scope: "root"; owner: CuratePlaces["curate.row"] };
    "curate.place": { kind: "list"; scope: "root"; owner: CuratePlaces["curate.place"] };
    "curate.section": { kind: "list"; scope: "root"; owner: CuratePlaces["curate.section"] };
  }
}

type CurateReview = "wait" | "ok" | "no" | "";

type CurateScope = "public" | "polis" | "link";

/**
 * A picture to show: a file the city keeps, by its CID and media type, or an address on another platform (an event
 * taken in from Social Layer).
 */
export type PictureRef = { readonly cid: string; readonly type: string } | { readonly url: string };

/** One event, as 策展 reads it. */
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
  /** Who turned on the taking in that brought it; "" (pol takes nothing in by itself). */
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
  /** Whether visitors may publish directly onto the city's calendar (default true). */
  readonly allowVisitors: boolean;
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

/** The office through which someone reviews a city's events; "" for someone who holds neither. */
export type CurateOffice = "coordinator" | "curator" | "";

/** What 策展 last read from the records on this device. A part that did not change keeps its reference. */
export interface CurateSnap {
  /** False until the city has been read once: until then nothing is known, which is not that the person holds no office. */
  readonly loaded: boolean;
  /** The person on this device; "" while no identity is unlocked. */
  readonly me: string;
  /** The city this device is in, as 策展 sees it; null while it is in none. */
  readonly city: CurateCity | null;
  /** The office the person holds in it now: only a coordinator or a curator reviews. */
  readonly office: CurateOffice;
  /** Every event of the city, taken off ones too, by id. */
  readonly world: ReadonlyMap<string, CurateEvent>;
  /** What was signed with the office, newest first. */
  readonly log: readonly CurateLog[];
  /** False while something written here has not reached the city's host. */
  readonly online: boolean;
}

/** Reactive snapshot of post-event feedback summaries and host applications for `curate`. */
export interface CurateFormsSnap {
  readonly loaded: boolean;
  readonly online: boolean;
  readonly defs: ReadonlyMap<string, ResolvedFormDef>;
  readonly feedback: readonly EventFeedbackSummary[];
  readonly applications: readonly FoldedFormEntry[];
  readonly vetting?: readonly FoldedFormEntry[];
}

export interface CurateModel {
  readonly sources: { readonly curate: Source<CurateSnap>; readonly forms?: Source<CurateFormsSnap> };
  /** The tile's count: the city's events waiting for review, for those who review them. */
  readonly tile: Source<Tile>;
  /** Lets these events onto the calendar, one review each. True once kept on this device; false for none. */
  pass(list: readonly CurateEvent[], note?: string): Promise<boolean>;
  /** Sends these back (or off the calendar), with one reason for all; "" for none. False for none. */
  decline(list: readonly CurateEvent[], why: string, note?: string): Promise<boolean>;
  /** Takes an event off every app (on) or puts it back (off). */
  bin(e: CurateEvent, on: boolean): Promise<boolean>;
  /** Writes the whole host list of one event; false for a list with nobody on it. */
  setHosts(e: CurateEvent, hosts: readonly string[]): Promise<boolean>;
  /** Adds a usual place; false when it is empty or there already. Fails past PLACES_MAX. */
  addPlace(name: string): Promise<boolean>;
  removePlace(name: string): Promise<boolean>;
  /** Sets whether visitors' events go straight onto the city's calendar without waiting for review. */
  setAllowVisitors(on: boolean): Promise<boolean>;
  /**
   * A reviewer approves one event, or declines it with a reason, from wherever it is shown (the event's role bar).
   * Refused as invalid, not_found (another city, no such event, one taken off) or forbidden (no office, a closed
   * city, an event kept from V0.2).
   */
  reviewEvent(input: ReviewEventInput): Promise<ActionOutcome>;
  /** Records an office review status (`wait` | `ok` | `no`) and outreach note for a host application. */
  reviewApplication?(entryId: string, status: FormReviewStatus, note?: string): Promise<boolean>;
  /** Opens or closes a form definition (`form/def`) under city coordinator or curator authority. */
  setFormOpen?(def: Pick<ResolvedFormDef, "scope" | "target" | "title" | "fields">, open: boolean): Promise<boolean>;
}

/** The longest place name, and how many places a city keeps (V0.2's PLACE_MAX, PLACES_MAX). */
export const PLACE_MAX = 80;
export const PLACES_MAX = 30;
/** The longest reason for sending back (V0.2's WHY_MAX). */
export const WHY_MAX = 200;
