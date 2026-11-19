// What 黑客松 hands to its views (ctx.slots.show("hack", api), and the same
// api into the event page's places "events.hack" and "events.prep"). The
// views came with pol and are V0.2's (packages/ui/src/views/hack/); this is
// what they read and do, in the shape V0.2's app handed its view (sibian-os
// src/apps/hack/index.js): an event map, one hackathon folded from the
// records by V0.2's rules (src/lib/hack.js), and the actions. Every reader
// answers at once, from what the app has already read; `onChange` says when
// the answers changed. What only a page can do (sheets, picking a file,
// drawing a deck) is the view's side and is not here.

/** An event as the hackathon reads it: V0.2's event, as far as pol's calendar knows it. */
export interface HackEvent {
  /** The event's ref (`<host did>~<key>`). */
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly host: string;
  /** Who hosts it now, the first host first (the shared events kind's host list). */
  readonly hosts: readonly string[];
  /** The host list over time, oldest first: from `at` on, these host it (the events kind's hostsOf). */
  readonly hostLog: readonly { readonly at: number; readonly hosts: readonly string[] }[];
  /** Who created the event: in pol, its host. */
  readonly by: string;
  /** Who said they are coming. */
  readonly going: ReadonlySet<string>;
  /** Who the host saw there. */
  readonly here: ReadonlySet<string>;
  /** The IANA zone the event's times are written in; undefined when its host named none (the person's own zone is shown). */
  readonly tz: string | undefined;
  /** The city the event belongs to. */
  readonly polis: string;
}

export type HackMode = "score" | "rank";

export interface HackCriterion {
  /** Empty for the one unnamed criterion (the view says 总分). */
  readonly name: string;
  /** Weight, 1–5. */
  readonly w: number;
}

export interface HackLink {
  readonly url: string;
  readonly name: string;
  readonly title?: string;
  readonly desc?: string;
  readonly site?: string;
}

/** A file kept with the city's files: its CID (V0.2 wrote a SHA-256 here), its size and type, and the name it was given. */
export interface HackFile {
  readonly file: string;
  readonly size: number;
  readonly type: string;
  readonly name: string;
}

export interface HackProject {
  /** The project record's ref (`<creator did>~<key>`). */
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly gone: boolean;
  readonly title: string;
  readonly line: string;
  readonly about: string;
  /** Who the team invited, the creator left out. */
  readonly team: readonly string[];
  readonly links: readonly HackLink[];
  readonly files: readonly HackFile[];
  /** Who is in it now: the creator and the invited who joined. */
  readonly members: ReadonlySet<string>;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

export interface HackScore {
  readonly by: string;
  /** The project's id. */
  readonly p: string;
  /** One 1–5 mark per criterion. */
  readonly s: readonly number[];
  readonly at: number;
  /** The record's CID. */
  readonly id: string;
}

export interface HackRank {
  readonly by: string;
  /** Project ids, best first. */
  readonly order: readonly string[];
  readonly at: number;
  readonly id: string;
}

/** One judge's part in a project's result: marks and their weighted total, or a place and its Borda points. */
export type HackJudged =
  | { readonly judge: string; readonly avg: readonly number[]; readonly total: number }
  | { readonly judge: string; readonly rank: number; readonly points: number };

export interface HackResult {
  readonly id: string;
  readonly title: string;
  /** null while no judge has judged it. */
  readonly score: number | null;
  readonly judges: number;
  readonly by: readonly HackJudged[];
  /** 1 for the first; projects with the same score share a place. */
  readonly place: number;
}

/** The publication: the first counted one, and the score and ranking records it froze. */
export interface HackOpen {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly ids: ReadonlySet<string> | null;
}

/** One event's hackathon, folded from its records (V0.2's hackathon()). */
export interface Hackathon {
  readonly on: boolean;
  /** Who signed the setup that counts; "" when there is none. */
  readonly by: string;
  readonly at: number;
  /** The CID of the setup that counts; "" when there is none. */
  readonly id: string;
  readonly mode: HackMode;
  readonly criteria: readonly HackCriterion[];
  readonly judges: readonly string[];
  /** Submissions close at this moment. */
  readonly due: number;
  /** The most people in one team. */
  readonly team: number;
  readonly open: HackOpen | null;
  /** Who may publish: the host, and who first opened the hackathon. */
  readonly publishers: readonly string[];
  readonly projects: readonly HackProject[];
  readonly byId: ReadonlyMap<string, HackProject>;
  /** Who is in which project. */
  readonly memberOf: ReadonlyMap<string, string>;
  /** By `<judge> <project id>`. */
  readonly scores: ReadonlyMap<string, HackScore>;
  /** By judge. */
  readonly ranks: ReadonlyMap<string, HackRank>;
  results(): HackResult[];
  /** Whether `who` may open and set up this hackathon: the event's host or a coordinator of its city. */
  runs(who: string, at?: number): boolean;
  canPublish(who: string): boolean;
  /** Whether submissions have closed at `now` (the device's clock when left out). */
  closed(now?: number): boolean;
  isJudge(who: string): boolean;
}

export interface HackSetupInput {
  readonly on: boolean;
  readonly mode: HackMode;
  readonly criteria: readonly HackCriterion[];
  readonly judges: readonly string[];
  readonly due: number;
  readonly team: number;
}

export interface HackProjectInput {
  readonly title: string;
  readonly line: string;
  readonly about: string;
  readonly team: readonly string[];
  readonly links: readonly HackLink[];
  readonly files: readonly HackFile[];
}

/** What a link's page says of itself, fetched by the city for a resident. */
export interface HackCard {
  readonly title: string;
  readonly desc: string;
  readonly site: string;
}

export interface HackApi {
  /** The person on this device; "" when no identity is unlocked. */
  readonly me: string;
  /** The city's events, by id. */
  world(): ReadonlyMap<string, HackEvent>;
  state(e: HackEvent): Hackathon;
  /** The view looks at this event (or none): reads again. */
  look(id: string): void;
  /** Whether the person may set up this event's hackathon. */
  runs(e: HackEvent): boolean;
  /** Whether the person lives in the city. */
  resident(): boolean;
  /** Whether a project here may carry files. */
  canUpload(e: HackEvent): boolean;
  /** A file type's short name ("pdf", "pptx"), or "". */
  kind(type: string): string;
  /** Whether the city has been reached. */
  online(): boolean;
  onChange(listener: () => void): () => void;
  /** Whether the person may hand in a project now: open, not closed, coming or there, and in no project yet. */
  canSubmit(e: HackEvent, x?: Hackathon): boolean;
  setup(e: HackEvent, body: HackSetupInput): Promise<void>;
  /** Hands in a project; answers its id. */
  submit(e: HackEvent, body: HackProjectInput): Promise<string>;
  edit(e: HackEvent, pid: string, body: HackProjectInput): Promise<void>;
  withdraw(e: HackEvent, pid: string): Promise<void>;
  join(e: HackEvent, pid: string): Promise<void>;
  leave(e: HackEvent, pid: string): Promise<void>;
  score(e: HackEvent, pid: string, s: readonly number[]): Promise<void>;
  rank(e: HackEvent, order: readonly string[]): Promise<void>;
  publish(e: HackEvent): Promise<void>;
  /** Keeps a deck's bytes on this device at once (they go to the city's host with the project); answers what the record carries. */
  keepDeck(bytes: Uint8Array, type: string): Promise<Omit<HackFile, "name">>;
  /** A kept file's bytes: from this device, else from the city's host, checked against the CID. */
  deckBytes(file: HackFile): Promise<Uint8Array>;
  /** Whether the city's link service is here to fetch link cards. */
  linksOn(): boolean;
  /** What a link's page says of itself, asked of the city's link service; null when the city does not run it. */
  linkCard(url: string): Promise<HackCard | null>;
}

export const MODES: readonly HackMode[] = ["score", "rank"];
export const CRITERIA_MAX = 6;
export const JUDGES_MAX = 12;
export const TEAM_DEFAULT = 5;
export const TEAM_MAX = 10;
export const LINKS_MAX = 6;
export const FILES_MAX = 4;
export const TITLE_MAX = 80;
export const LINE_MAX = 140;
export const ABOUT_MAX = 4000;
export const NAME_MAX = 20;
/** The largest file, as V0.2's ATTACH_MAX. */
export const FILE_MAX = 50 * 1024 * 1024;
export const PDF = "application/pdf";
export const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
export const FILE_TYPES: Readonly<Record<string, string>> = { [PDF]: "pdf", [PPTX]: "pptx" };
