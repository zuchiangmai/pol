// What Social Layer hands to its views (ctx.slots.show, one api for all of
// them). The views came with pol and are V0.2's (packages/ui/src/views/sola):
// small parts it put into other apps' pages, and the Social Layer section of
// 策展. This is what they read and do, in the shape V0.2's index.js handed
// them. Every reader answers at once, from what the app has already read;
// `onChange` says when the answers changed.
//
// Two kinds of doing are here: writing the app's own records, and talking to
// Social Layer with the city's login through the city's sola service
// (packages/host/SERVICES.md). The service is optional: where the city does
// not run it, `served()` is false and those methods reject with
// SERVICE_MISSING. The host signs nothing for it: what was sent, and where it
// stands, is a sola/sent signed by the curator or coordinator whose device
// sent it (market/sola).

/** What Social Layer's own page rejects a change with for someone out of office. */
export const NOT_IN_OFFICE = "仅协调者和策展人可设置发送";

/** The source name events taken in from Social Layer carry (V0.2's FROM). */
export const FROM = "Social Layer";

/** What a method that needs the city's Social Layer service rejects with where the city does not run it (V0.2's words). */
export const SERVICE_MISSING = "此服务器未启用 Social Layer 发件箱";

/** Social Layer's event kinds (sola-sdk types.ts). */
export const KINDS = [
  "talk",
  "panel",
  "workshop",
  "activity",
  "seminar",
  "conference",
  "meetup",
  "networking",
  "training",
  "exhibition",
  "other",
  "hackathon",
  "demoday",
  "social",
  "openmic",
  "wellness",
] as const;

/** Which of the city's approved events go out: all, those picked one by one, none. */
export type SolaPolicy = "auto" | "pick" | "off";

/** The city as the views pass it back: its DID, and its name where they have it. */
export interface SolaCity {
  readonly id: string;
  readonly name?: string;
}

/** A group on Social Layer, as a record names it. */
export interface SolaGroupRef {
  readonly id: string;
  readonly name: string;
  readonly nickname: string;
}

/** The account the city logged in to Social Layer with. */
export interface SolaAccount {
  readonly id: string;
  readonly name: string;
}

/** The group the city sends to, as the newest sola/bind by a coordinator says. */
export interface SolaBind {
  readonly rec: string;
  readonly by: string;
  readonly at: number;
  readonly group: SolaGroupRef;
  readonly account: SolaAccount | null;
  /** The address of the host the city logged in through. */
  readonly via: string;
}

/** What goes out, and how places and kinds match Social Layer's, as the newest sola/rule by a reviewer says. */
export interface SolaRule {
  readonly rec: string;
  readonly policy: SolaPolicy;
  readonly kind: string;
  /** A place's key (placeKey) → the Social Layer venue it is. */
  readonly venues: Readonly<Record<string, string>>;
  /** A venue's id → its name, as it was when matched. */
  readonly names: Readonly<Record<string, string>>;
}

/** What the event's host and the city each said of sending one event; null where nobody said. */
export interface SolaPicks {
  readonly host: boolean | null;
  readonly city: boolean | null;
  readonly venue: string | null;
  readonly kind: string | null;
}

/** Where an event taken in from Social Layer came from. */
export interface SolaSource {
  readonly from: string;
  /** Its id on Social Layer. */
  readonly id: string;
  readonly url: string;
  readonly group: string;
  readonly host: string;
  readonly seen: number;
  /** The group's id on Social Layer. */
  readonly gid: string;
  readonly series: string;
}

/** One host of an event on Social Layer; `own` marks the account that made it there. */
export interface SolaHost {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly url: string;
  readonly own?: boolean;
}

/** Who sees an event (V0.2's scope): only `public` ones go to Social Layer. */
export type SolaScope = "public" | "polis" | "link";

/** An event on the city's calendar, in the shape V0.2's views read (lib/ev.js). */
export interface SolaEvent {
  /** The event's ref (`<host>~<key>`). */
  readonly id: string;
  /** The city it is in. */
  readonly polis: string;
  readonly host: string;
  readonly title: string;
  readonly about: string;
  readonly start: number;
  readonly end: number | null;
  /** Its time zone's name; empty: the viewer's. */
  readonly tz: string;
  readonly place: string;
  readonly scope: SolaScope;
  /** "ok" approved, "" waiting, "no" declined. */
  readonly review: "ok" | "" | "no";
  readonly state: "upcoming" | "cancelled";
  /** Who it was cancelled after, when it followed Social Layer (FROM). */
  readonly stateFrom: string;
  readonly src: SolaSource | null;
  readonly srcHosts: readonly SolaHost[];
  /** pol's calendar has no bin: always false. */
  readonly trash: boolean;
  readonly plan: number | null;
  readonly image: string;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

export type SolaSendState = "sent" | "queued" | "pending" | "unlisted" | "cancelled" | "failed";

/** Where one event stands on Social Layer, as the last send said (sola/sent). */
export interface SolaSent {
  readonly state: SolaSendState;
  readonly url?: string;
  readonly at?: number;
  /** "auth": the login broke; "later": it will be tried again; else Social Layer's reason. */
  readonly why?: string;
  /** What Social Layer said, in its words. */
  readonly said?: string;
  readonly due?: number;
  /** Its id on Social Layer. */
  readonly id?: string;
}

/** How the city's automatic intake last ran. */
export interface SolaAutoStatus {
  /** Who takes the events in: the city's DID, as the grant's `key` names it. */
  readonly key: string;
  readonly at?: number;
  readonly ok?: boolean;
  readonly said?: string;
  readonly next?: number;
}

/**
 * What the city's Social Layer service says (V0.2's GET /sola/status): its login, as sola/state answers, and where
 * each event stands, as the sola/sent records say. A city signed out of Social Layer is `broken`.
 */
export interface SolaStatus {
  readonly on: boolean;
  /** The login is held by the city's own host (pol's city has one host: always). */
  readonly here: boolean;
  readonly broken: boolean;
  readonly account: SolaAccount | null;
  readonly host: string;
  /** By event ref. */
  readonly events: Readonly<Record<string, SolaSent>>;
  readonly auto: SolaAutoStatus | null;
}

/** A group the city follows, to take events in from. */
export interface SolaFollow {
  readonly group: SolaGroupRef;
  readonly on: boolean;
  readonly tags: readonly string[];
  readonly rec: string;
  readonly at: number;
}

/** The automatic intake of one group, as the newest sola/auto by a reviewer says. */
export interface SolaGrant {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly on: boolean;
  /** Null when off. `since` is a day, YYYY-MM-DD. */
  readonly auto: { readonly key: string; readonly since: string; readonly weekly: boolean } | null;
  readonly tags: readonly string[];
  readonly host: string;
  readonly group: SolaGroupRef;
}

/** A Social Layer account that made events taken in here, and the resident it is matched to ("" for none). */
export interface SolaAccountRow {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly url: string;
  /** How many of the city's events it made. */
  readonly n: number;
  readonly who: string;
}

/** An event as read from Social Layer's public interface (V0.2's lib/sola.js eventOf). */
export interface SolaRemote {
  readonly id: string;
  readonly title: string;
  readonly about: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly place: string;
  readonly url: string;
  readonly external: string;
  readonly host: string;
  readonly group: SolaGroupRef;
  readonly series: string;
  readonly cancelled: boolean;
  readonly image: string;
  readonly plan: number | null;
  readonly hosts: readonly SolaHost[];
  /** Whether it was read whole (with its co-hosts). */
  readonly full: boolean;
}

/** What changed on Social Layer for an event taken in (V0.2's drift). */
export interface SolaDrift {
  readonly title?: string;
  readonly start?: number;
  readonly end?: number | null;
  readonly place?: string;
  readonly tz?: string;
  readonly plan?: number | null;
  readonly image?: string;
  readonly srcHosts?: readonly SolaHost[];
  readonly cancelled?: boolean;
  readonly restore?: boolean;
}

export interface SolaAutoSettings {
  /** YYYY-MM-DD. */
  readonly since: string;
  readonly tags: readonly string[];
  readonly weekly: boolean;
}

export interface SolaApi {
  /** The person on this device. */
  readonly me: string;

  // Readers: at once, from memory.
  /** The city's events, by ref. */
  world(): ReadonlyMap<string, SolaEvent>;
  bind(cid: string): SolaBind | null;
  rule(cid: string): SolaRule;
  picks(e: SolaEvent): SolaPicks;
  /** Whether `who` (else the person) may review in the city: a coordinator or a curator. */
  reviews(cid: string, who?: string): boolean;
  /** Whether `who` (else the person) is a coordinator of the city. */
  manages(cid: string, who?: string): boolean;
  follows(cid: string): readonly SolaFollow[];
  /** The Social Layer ids the city chose not to take in. */
  skips(cid: string): ReadonlySet<string>;
  /** Each followed group's automatic intake, by group id. */
  autos(cid: string): ReadonlyMap<string, SolaGrant>;
  /** Events taken in and then deleted, by Social Layer id. pol's calendar has no bin: always empty. */
  binned(cid: string): ReadonlyMap<string, SolaEvent>;
  accounts(cid: string): readonly SolaAccountRow[];
  /** What the city's service last said; null when it has said nothing. */
  status(cid: string): SolaStatus | null;
  /** Whether the event follows Social Layer through the automatic intake. */
  autoCovers(cid: string, e: SolaEvent): boolean;
  isHost(e: SolaEvent, who: string): boolean;
  /** How a place is matched to a venue: trimmed, spaces folded, lower case. */
  placeKey(place: string): string;
  /** The records reach the city: always, in pol (what waits is sent later). */
  online(): boolean;
  /** Whether the city runs its Social Layer service. */
  served(): boolean;
  onChange(listener: () => void): () => void;
  /** Reads again. */
  refresh(cid?: string): void;

  // The app's records: work now.
  setRule(c: SolaCity, patch: Partial<Pick<SolaRule, "policy" | "kind" | "venues" | "names">>): Promise<void>;
  /** Says whether this event is sent: as its host, or for the city as a reviewer; `extra` sets the venue and kind. */
  pick(e: SolaEvent, on: boolean, extra?: { readonly venue?: string; readonly kind?: string }): Promise<boolean>;
  /** A coordinator sets the group the city sends to. */
  bindGroup(c: SolaCity, group: SolaGroupRef, account: SolaAccount | null, via: string): Promise<void>;
  /** A coordinator disconnects the city: nothing more is sent. */
  unbindGroup(c: SolaCity): Promise<void>;
  follow(c: SolaCity, group: SolaGroupRef, on: boolean): Promise<void>;
  /** Stops following; turns the group's automatic intake off first. */
  unfollow(c: SolaCity, f: SolaFollow): Promise<void>;
  skip(c: SolaCity, ids: readonly string[]): Promise<void>;
  /** Takes these Social Layer events into the city's calendar, signed by the person. */
  take(c: SolaCity, list: readonly SolaRemote[]): Promise<boolean>;
  /** Follows what changed on Social Layer for events taken in. */
  follow2(c: SolaCity, fixes: readonly (readonly [SolaEvent, SolaDrift])[]): Promise<void>;
  autoOff(c: SolaCity, f: SolaFollow): Promise<void>;
  linkAccount(c: SolaCity, a: SolaAccountRow, who: string): Promise<void>;
  unlinkAccount(c: SolaCity, a: SolaAccountRow): Promise<void>;
  /** Puts a deleted event back. pol's calendar has no bin: rejects. */
  restore(c: SolaCity, e: SolaEvent): Promise<void>;

  // The city's Social Layer service (svc.sola): reject with SERVICE_MISSING where the city does not run it.
  /** sola/code (a coordinator): Social Layer mails a code to `email`. */
  requestCode(c: SolaCity, email: string): Promise<void>;
  /** sola/login (a coordinator): the host trades the code for a login it keeps; answers the account. */
  login(c: SolaCity, email: string, code: string): Promise<{ readonly account: SolaAccount | null }>;
  /** sola/logout (a coordinator): the host forgets the city's login. */
  logout(c: SolaCity): Promise<void>;
  /**
   * A curator or coordinator does now what the event wants on Social Layer (sola/push, or sola/cancel when it is
   * cancelled or no longer to go), without its venue when `novenue`, and signs where it stands (sola/sent). Rejects
   * with Social Layer's or the host's words when it fails; the failure is signed too.
   */
  retry(e: SolaEvent, novenue?: boolean): Promise<void>;
  /** sola/pull: a group's coming events (or those between two times), as Social Layer has them. */
  pull(c: SolaCity, group: string, between?: { readonly from: number; readonly to: number }): Promise<readonly SolaRemote[]>;
  /**
   * Hands a group's intake to the city's host (V0.2 handed it to its server's key): signs sola/auto with the city's DID
   * as `key`; the host then takes the group's events in, signed by the city (packages/host sola-intake.ts).
   */
  autoOn(c: SolaCity, f: SolaFollow, settings: SolaAutoSettings): Promise<void>;
}

/** One of the city's coming events on Social Layer's own page, and whether the city sends it. */
export interface SolaBoardEvent {
  /** The event's ref (`<host>~<key>`). */
  readonly id: string;
  readonly title: string;
  readonly start: number;
  /** Its time zone's name; empty: the viewer's. */
  readonly tz: string;
  /** Whether someone in office picked it to be sent. */
  readonly send: boolean;
}

/** What Social Layer's own page shows: the group the city sends to, whether sending is on, the coming events. */
export interface SolaBoardRead {
  readonly group: string;
  readonly on: boolean;
  readonly events: readonly SolaBoardEvent[];
}

/**
 * What Social Layer hands to its own page (ctx.slots.show("sola", board)): the group the city sends to and which
 * of its coming events go, set by a coordinator or a curator. V0.2 gave the app no page; this is pol's. Readers
 * answer at once from what the app has read; `watch` says when they changed.
 */
export interface SolaBoard {
  /** Whether the person may set what is sent: a coordinator or a curator. */
  may(): boolean;
  /** Whether the city runs its Social Layer service. */
  served(): boolean;
  /** What was read; null until the first reading is done, and for someone out of office. */
  read(): SolaBoardRead | null;
  /** Reads again. */
  load(): void;
  watch(listener: () => void): () => void;
  /** Sets the group and whether sending is on; rejects with NOT_IN_OFFICE for someone out of office. */
  save(group: string, on: boolean): Promise<void>;
  /** Says whether the event is sent; rejects with NOT_IN_OFFICE for someone out of office. */
  pick(id: string, send: boolean): Promise<void>;
}
