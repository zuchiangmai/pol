// What 回声's two sides share (packages/ui/README.md): the object layer
// (index.ts, echo.ts) reads the city's events, the archive and the app's own
// records and hands the page this model; the interface plugin (client/) draws
// it, on 回声's page and in the place an event's page leaves for it
// (events.echo). Types only, and the two limits both sides hold; neither side
// imports the other's code.
//
// What V0.2 heard outside the city (mentions on social platforms and the web,
// judged by a model) came from the city's echo service, and so did what it
// said of a listening and of the city's keys, prices and settings. pol has no
// such service yet: those parts of the model are empty, and the actions that
// need it fail saying so. The page draws them as V0.2 did, for when they come.

import type { Source } from "@pol/app-kit/source";

declare module "cordis" {
  interface Context {
    /** 回声's model, provided by the door for the app (packages/device views.ts show). */
    "model.echo": EchoModel;
  }
}

/** The longest category, in characters (V0.2's input maxLength). */
export const CAT_MAX = 20;
/** The longest note (V0.2's textarea maxLength). */
export const NOTE_MAX = 4000;

/** The city the person is in. */
export interface EchoCity {
  readonly id: string;
  readonly name: string;
}

/** An event, as 回声 reads it. */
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
  /** The words in the text the verdict rests on, what it rests on, and how sure the model was (0–1). */
  readonly span?: string;
  readonly on?: string;
  readonly sc?: number;
  /** Where it was found ("hand" for a link a coordinator pasted), and the query that found it. */
  readonly via?: string;
  readonly q?: string;
  /** Its numbers on the platform, by kind (repost, comment, like…), in the platform's order. */
  readonly n?: readonly (readonly [string, number])[];
  /** The same as one line, as V0.2's server first kept it (「转 3 · 评 5」). */
  readonly m?: string;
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
export interface EchoTheatre {
  readonly e: EchoEvent;
  readonly seats: EchoSeats;
  readonly pts: readonly EchoPoint[];
  readonly sum: EchoSummary;
  /** The numbers counting only what came by day 7. */
  readonly s7: EchoSummary;
  /** Whether it was ever heard outside the city. */
  readonly heard: boolean;
  /** Its category, as a coordinator set it; "" when none. */
  readonly cat: string;
}

/** The archive, as far as the page reads it: each event's channel and the items in it. */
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

/** How one place went in a listening: running, done (with how many found), skipped or failed (and why). */
export interface EchoSourceState {
  readonly st: string;
  readonly n?: number;
  readonly why?: string;
}

/** One listening that was done (V0.2 server/echo.py runs). */
export interface EchoRun {
  readonly at: number;
  /** "auto", or who started it. */
  readonly by: string;
  readonly calls?: number;
  readonly new?: number;
  readonly yes?: number;
  readonly unsure?: number;
  readonly src?: Readonly<Record<string, EchoSourceState>>;
  readonly queries?: readonly string[];
  readonly snow?: readonly string[];
}

/** A topic the model grouped what was heard into; `c` for one that complains. */
export interface EchoTheme {
  readonly name: string;
  readonly ids: readonly string[];
  readonly c?: number;
}

/** One call the echo service made to a platform. */
export interface EchoCall {
  readonly at: number;
  readonly src: string;
  readonly code?: number;
  readonly fee?: number;
}

/** One event as the echo service and the app's own records know it (V0.2 server/echo.py "event"). */
export interface EchoDetail {
  readonly plan?: EchoPlan | undefined;
  /** The coordinator's note, kept on this device. */
  readonly note: string;
  /** What was heard; empty until the city has an echo service. */
  readonly items: readonly EchoHeard[];
  readonly runs: readonly EchoRun[];
  readonly themes: readonly EchoTheme[];
  readonly calls: readonly EchoCall[];
  readonly err?: string;
}

/** A listening in progress on the echo service. None yet. */
export interface EchoJob {
  readonly state: string;
  readonly calls?: number;
  readonly found?: number;
  readonly judged?: number;
  readonly todo?: number;
  readonly stop?: boolean;
  readonly src?: Readonly<Record<string, EchoSourceState>>;
}

export interface EchoSettings {
  readonly auto: boolean;
  readonly perEvent: number;
  readonly perMonth: number;
}

/** What the city's echo service said of the city (V0.2 server/echo.py "city"). None yet. */
export interface EchoService {
  readonly usage?: { readonly calls: number; readonly fee?: number };
  readonly keys?: Readonly<Record<string, boolean>>;
  readonly prices?: Readonly<Record<string, number>>;
  readonly settings?: EchoSettings;
  readonly err?: string;
}

/** What the person chose for the page, kept on this device (V0.2's scratch "pref"). */
export interface EchoPref {
  readonly view: "wall" | "table";
  readonly intro: boolean;
}

/** An event's cover picture, to show by its CID. */
export interface EchoCover {
  readonly cid: string;
  readonly type: string;
}

/** 回声 as the app last read it from the records on this device. A part that did not change keeps its reference. */
export interface Echo {
  /** The city the person is in; null until it has been read. */
  readonly city: EchoCity | null;
  /** Whether the person holds the coordinator office there now. */
  readonly steward: boolean;
  /** The city's events that have started and stand on its calendar, newest first. */
  readonly events: readonly EchoEvent[];
  /** Each of those events' theatre, by the event's ref. */
  readonly theatres: ReadonlyMap<string, EchoTheatre>;
  /** Each of those events' plan, note and what was heard, by the event's ref. */
  readonly details: ReadonlyMap<string, EchoDetail>;
  readonly archive: EchoArchive;
  /** Each event's cover picture, by the event's ref. */
  readonly covers: ReadonlyMap<string, EchoCover>;
  /** What the echo service said of the city; null: no service yet. */
  readonly service: EchoService | null;
  /** The listenings in progress, by the event's ref; none yet. */
  readonly jobs: ReadonlyMap<string, EchoJob>;
}

export interface EchoModel {
  readonly sources: { readonly echo: Source<Echo>; readonly pref: Source<EchoPref> };
  /** Keeps one of the person's choices for the page on this device. */
  setPref<K extends keyof EchoPref>(key: K, value: EchoPref[K]): Promise<void>;
  /** Sets the event's category, a record to the city. */
  setCat(event: string, cat: string): Promise<void>;
  /** Keeps the coordinator's note on this device. */
  note(event: string, text: string): Promise<void>;
  /** Puts links heard outside into the event's channel in the archive; `hide` hides them there at once. */
  keep(event: string, items: readonly EchoHeard[], hide: boolean): Promise<void>;
  /** Waits for the city's echo service: keeps the plan as a record, then fails. */
  listen(event: string, plan: EchoPlan): Promise<void>;
  /** Waits for the city's echo service. */
  stop(event: string): Promise<void>;
  /** Waits for the city's echo service. */
  verdict(event: string, ids: readonly string[], v: "y" | "n" | ""): Promise<void>;
  /** Web queries the city's AI writes from the event and its terms (V0.2's prompt); rejects when the city runs no AI. */
  suggest(event: string, terms: readonly string[]): Promise<string[]>;
  /** Waits for the city's echo service (it fetches the link's title and summary). */
  addLink(event: string, url: string): Promise<void>;
  /** Waits for the city's echo service. */
  saveSettings(settings: EchoSettings): Promise<void>;
}
