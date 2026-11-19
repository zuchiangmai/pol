// What 回声 hands to its view (ctx.slots.show("echo", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/echo/); this is what it reads
// and does, in the shape V0.2's echo app handed its view (sibian-os
// src/apps/echo/index.js, `api`). Every reader answers at once, from what the
// app has already read: the view never waits. `onChange` says when the
// answers changed.
//
// What V0.2 heard outside the city (mentions on social platforms and the
// web, judged by a model) came from the city's echo service. pol has no such
// service yet: the readers for it answer empty or null, and the actions that
// need it fail with a clear error.

/** The city the person is in. */
export interface EchoCity {
  readonly id: string;
  readonly name: string;
}

/** An event, in the shape V0.2's echo view and its libraries read (lib/ev.js). */
export interface EchoEvent {
  /** The event's ref: `<host did>~<key>`. */
  readonly id: string;
  /** The city it belongs to. */
  readonly polis: string;
  readonly host: string;
  readonly title: string;
  readonly start: number;
  readonly end: number | null;
  /** The IANA zone the event's times are written in; undefined when its host named none (the viewer's zone). */
  readonly tz: string | undefined;
  readonly place: string;
  readonly about: string;
  /** "link" for an event only those with the link see (not listened for); "" otherwise. */
  readonly scope: "" | "link";
  /** The cover picture's CID; "" when it has none this device can name. */
  readonly cover: string;
  /** Started, ended or cancelled by a host; "" otherwise. */
  readonly state: "" | "live" | "ended" | "cancelled";
}

/** Who a dot on the theatre is (V0.2 lib/echo.js whoOf). */
export type EchoWho = "city" | "own" | "person" | "org" | "unsure";

/** One echo before it is placed: a mention outside the city, or something residents did with the event's material. */
export interface EchoHeard {
  readonly id: string;
  /** Platform; "city" for an echo in the city. */
  readonly pf: string;
  readonly at?: number;
  /** Engagement on the platform. */
  readonly eng?: number;
  readonly views?: number;
  readonly author?: string;
  readonly org?: boolean;
  readonly own?: boolean;
  readonly url?: string;
  readonly title?: string;
  readonly text?: string;
  readonly city?: boolean;
  /** For a city echo: connect, comment or set. */
  readonly kind?: string;
  readonly by?: string;
  readonly href?: string;
  /** The model's verdict and the coordinator's: "y", "n", "u"; the coordinator's wins. */
  readonly ai?: string;
  readonly human?: string;
  readonly [more: string]: unknown;
}

/** One dot on the theatre. */
export interface EchoPoint extends EchoHeard {
  /** The theatre's wedge (V0.2 WEDGES). */
  readonly w: string;
  /** Day since the event's start day; null when not known. */
  readonly day: number | null;
  readonly who: EchoWho;
  readonly size: "s" | "m" | "l";
}

/** The first row of the theatre: who signed up and who came (V0.2 lib/echo.js seatsOf). */
export interface EchoSeats {
  /** Seats drawn, and how many of them are taken. */
  readonly n: number;
  readonly fill: number;
  /** Everyone signed up or checked in, each once. */
  readonly all: number;
  /** Checked in, each once. */
  readonly came: number;
  /** Checked in without having signed up before the start. */
  readonly walk: number;
  readonly scan: number;
  readonly manual: number;
  /** Signed up before the start: the rate's denominator. */
  readonly registered: number;
  /** (came - walk) / registered; null when nobody had signed up. */
  readonly rate: number | null;
  readonly absent: number;
}

/** The numbers of V0.2 lib/echo.js summary. */
export interface EchoSummary {
  readonly authors: number;
  readonly items: number;
  readonly eng: number;
  readonly views: number;
  readonly viewsN: number;
  readonly orgs: readonly string[];
  readonly platforms: number;
  readonly week: number;
  readonly own: number;
  readonly city: number;
  readonly connects: number;
  readonly comments: number;
  readonly sets: number;
  readonly unsure: number;
  readonly share: number;
  readonly loudest: EchoPoint | null;
  readonly peakDay: number | null;
  readonly topWedge: string | null;
  readonly upTo: number;
}

/** One event's theatre: the first row, the dots, the numbers. */
export interface EchoModel {
  readonly e: EchoEvent;
  readonly seats: EchoSeats;
  readonly pts: readonly EchoPoint[];
  readonly sum: EchoSummary;
  /** Whether it was ever heard outside the city. */
  readonly heard: boolean;
  /** Its category, as a coordinator set it; "" when none. */
  readonly cat: string;
}

/** The archive, as far as the view reads it (V0.2 lib/arc.js): each event's channel and the items in it. */
export interface EchoArchive {
  readonly chans: ReadonlyMap<string, { readonly list: readonly { readonly block: string }[] }>;
  readonly blocks: ReadonlyMap<string, { readonly url?: string | undefined }>;
}

/** What to listen for, and where. */
export interface EchoPlan {
  readonly terms: readonly string[];
  readonly accounts: readonly string[];
  readonly links: readonly string[];
  readonly queries: readonly string[];
  readonly sources: readonly string[];
  readonly cat?: string | undefined;
  readonly from?: number | undefined;
  readonly to?: number | undefined;
}

/** What the city's echo service said of the city (V0.2 server/echo.py "city"). None yet. */
export interface EchoCityData {
  readonly view?: {
    readonly usage?: { readonly calls: number; readonly fee?: number };
    readonly keys?: Readonly<Record<string, boolean>>;
    readonly prices?: Readonly<Record<string, number>>;
    readonly settings?: EchoSettings;
    readonly events?: Readonly<Record<string, { readonly items?: readonly EchoPoint[]; readonly runs?: number; readonly cat?: string }>>;
  };
  readonly at: number;
  readonly err?: string;
}

/** One event as the echo service and the app's own records know it (V0.2 server/echo.py "event"). */
export interface EchoEventData {
  readonly view: {
    readonly plan?: EchoPlan | undefined;
    /** The coordinator's note, kept on this device. */
    readonly note: string;
    /** What was heard; empty until the city has an echo service. */
    readonly items: readonly EchoPoint[];
    readonly runs: readonly unknown[];
    readonly themes: readonly unknown[];
    readonly calls: readonly unknown[];
  };
  readonly at: number;
  readonly err?: string;
}

/** A listening in progress on the echo service. None yet. */
export interface EchoJob {
  readonly state: string;
  readonly [more: string]: unknown;
}

export interface EchoSettings {
  readonly auto: boolean;
  readonly perEvent: number;
  readonly perMonth: number;
}

/** What the person chose for the page, kept on this device (V0.2's scratch "pref"). */
export interface EchoPref {
  readonly view: "wall" | "table";
  readonly intro: boolean;
}

export interface EchoApi {
  readonly me: string;
  readonly pref: EchoPref;
  setPref<K extends keyof EchoPref>(key: K, value: EchoPref[K]): void;
  /** The city the person is in; null until it has been read. */
  here(): EchoCity | null;
  /** Whether the person holds the coordinator office in that city now. */
  steward(city: string): boolean;
  /** The city's events that have started and stand on its calendar, newest first. */
  eventsIn(city: string): readonly EchoEvent[];
  /** One event's theatre. `w` and `full` are V0.2's; pol reads everything at once. */
  model(e: EchoEvent, w?: EchoArchive, full?: boolean): EchoModel;
  /** The numbers counting only what came by day 7. */
  by7(m: EchoModel): EchoSummary;
  arch(): EchoArchive;
  /** Which day `at` is, counted from the event's start day (day 0). */
  dayOf(at: number, e: EchoEvent): number;
  /** What the echo service said of the city; null: no service yet. */
  city(city: string): EchoCityData | null;
  event(id: string): EchoEventData | null;
  job(id: string): EchoJob | null;
  find(id: string): EchoEvent | null;
  /** Reads again. */
  loadCity(city: string, force?: boolean): Promise<void>;
  loadEvent(e: EchoEvent, force?: boolean): Promise<void>;
  /** Waits for the city's echo service: keeps the plan as a record, then fails. */
  listen(e: EchoEvent, plan: EchoPlan): Promise<void>;
  /** Waits for the city's echo service. */
  stop(e: EchoEvent): Promise<void>;
  /** Waits for the city's echo service. */
  verdict(e: EchoEvent, id: string | readonly string[], v: "y" | "n" | ""): Promise<void>;
  /** Web queries the city's AI writes from the event and its terms (V0.2's prompt); rejects when the city runs no AI. */
  suggest(e: EchoEvent, plan: Partial<EchoPlan>): Promise<string[]>;
  /** Whether the city runs its AI, for `suggest`. */
  aiOn(): boolean;
  /** Waits for the city's echo service (it fetches the link's title and summary). */
  addLink(e: EchoEvent, url: string): Promise<void>;
  canHear(keys?: Readonly<Record<string, boolean>>): boolean;
  /** The cover picture, to show through os.file; null when the event has none. */
  coverOf(e: EchoEvent): { readonly cid: string; readonly type: string } | null;
  /** Keeps the coordinator's note on this device. */
  note(e: EchoEvent, text: string): Promise<void>;
  /** Sets the event's category, a record to the city. */
  setCat(e: EchoEvent, cat: string): Promise<void>;
  /** Waits for the city's echo service. */
  saveSettings(city: string, settings: EchoSettings): Promise<void>;
  /** Puts links heard outside into the event's channel in the archive; `hide` hides them there at once. */
  keep(e: EchoEvent, items: readonly EchoPoint[], hide: boolean): Promise<void>;
  onChange(listener: () => void): () => void;
}

/** The longest category, in characters (V0.2's input maxLength). */
export const CAT_MAX = 20;
/** The longest note (V0.2's textarea maxLength). */
export const NOTE_MAX = 4000;
