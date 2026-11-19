// The `os` a V0.2 view is given: the part of V0.2's handle (sibian-os
// src/lib/os.d.ts, OsHandle) that draws, names, moves and asks about the
// city. Member names and answers are V0.2's, so a view carried over reads
// them as it did. What V0.2's handle did with records (query, get, append,
// on, record, take) is not here: in pol a view never reads or signs records
// itself, that is the app's side, the `api` it is given.

/** What a sheet's `onMount` is given: the sheet's own element and a way to close it. It may return a function to run when the sheet closes. */
export type SheetMount = (sheet: HTMLElement, close: () => void) => unknown;

/** A person's office in the city, in V0.2's words: coordinator, curator, resident, waiting to be let in; none is "". */
export type OsRole = "coord" | "curator" | "member" | "applied" | "";

/** The city from the person's side, in V0.2's shape (os.d.ts CityView). What pol does not know yet is empty. */
export interface OsCity {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  readonly founder: string;
  readonly at: number;
  /** The city's host. */
  readonly home: string;
  readonly logo: string;
  readonly members: ReadonlySet<string>;
  readonly count: number;
  readonly pending: number;
  readonly founded: boolean;
  /** The person is a coordinator. */
  readonly steward: boolean;
  readonly visa: boolean;
  readonly inviter: boolean;
  readonly applied: boolean;
  readonly declined: null;
  readonly member: boolean;
  readonly visiting: boolean;
  readonly role: OsRole;
  readonly manages: boolean;
  readonly delisted: ReadonlySet<string>;
  readonly featured: string;
  readonly defaults: readonly string[];
  readonly pins: ReadonlyMap<string, unknown>;
  readonly apps: ReadonlyMap<string, string>;
}

/** V0.2's window onto the city (os.d.ts CityWindow), answered from pol's ctx.city. */
export interface OsCityWindow {
  now(): OsCity | null;
  list(): OsCity[];
  /** pol's page is in one city: this does nothing yet. */
  go(id: string): void;
  ready(): boolean;
  watch(changed: (id: string) => void): () => void;
  on(changed: () => void): () => void;
  get(id?: string): OsCity | null;
  role(who: string, id?: string): OsRole;
  can(what: "manage" | "review" | "host", who: string, id?: string, at?: number): boolean;
  members(id?: string): string[];
  count(id?: string): number;
  seats(id?: string): { key: string; name: string; by: string; at: number }[];
  all(): Map<string, OsCity>;
  programs(id?: string): { id: string; title: string; about: string; from: number; to: number; until: number; seats: number }[];
  host(): OsCity | null;
  tag(id?: string): string;
  /** The state of one of the city's keys; pol has none to tell yet. */
  key(kind: string, id?: string): null;
  keyNow(kind: string, id?: string, maxAge?: number): Promise<null>;
  recheck(kind: string, id?: string): Promise<null>;
  differ(n: number, id?: string): void;
}

export interface ViewOs {
  /** The app's name among the installed apps (V0.2: the key grants go by). */
  readonly app: string;
  /** What V0.2's views read of their manifest. `reads` is empty: a view is told of every change. */
  readonly manifest: { readonly id: string; readonly name: string; readonly reads: readonly string[]; readonly frame: "own" };
  /** The person on this device; no identity unlocked: an empty id. */
  me(): { id: string; name: string };
  /** A person's name: the name of their space in the city, else `fallback`, else the end of their DID. */
  name(did: string, fallback?: string): string;
  /** Who is behind this id. pol has no unclaimed seats: the id itself. */
  who(did: string): string;
  seat(did: string): null;
  /** The app's name, as the city calls it. */
  title(): string;
  /** Says one line at the foot of the page. */
  toast(text: string, bad?: boolean): void;
  /**
   * Moves to a V0.2 address without its first slash: "events/abc" is the
   * installed app named events at abc. An app that is not installed leads to
   * the workshop.
   */
  go(path: string, opts?: { replace?: boolean }): void;
  /** Slides a sheet up from the foot of the page (V0.2's os.sheet); what it returns closes it. */
  sheet(html: string, onMount?: SheetMount, opts?: { keep?: boolean }): () => void;
  /**
   * An address an <img>, <audio> or <a> can show for a file, by the CID a
   * record gave: from this device when it holds the bytes, else fetched from
   * the city's host and kept. `release` it when it has left the page.
   * Undefined when neither has the file. Keeping a file is the app's side.
   */
  file(cid: string, type?: string): Promise<{ url: string; release(): void } | undefined>;
  /** Calls `changed` when records change, once for each batch; what it returns stops it. The patterns are V0.2's and are not looked at. */
  onBatch(patterns: string | readonly string[], changed: () => void): () => void;
  /** A number that grows whenever records change. */
  versionOf(patterns: string | readonly string[]): number;
  readonly city: OsCityWindow;
  /** V0.2's window onto who knows whom. Only `on` is here: it tells when a person's name became known. */
  readonly circle: { on(changed: () => void): () => void };
  /**
   * How many things wait for the person in this app, drawn as a red count on its desktop tile; 0 draws none.
   * `label` is the tile's small line instead (at most 20 characters, e.g. 「33 场待审核」).
   * The shell's os always has it; it is optional so that an os a view's test makes need not.
   */
  waiting?(n: number, label?: string): void;
  /** Whether there is something the person has not seen: a dot on the app's desktop tile. Optional as `waiting` is. */
  unread?(on: boolean): void;
}

/** What an app told the desktop about itself through `waiting` and `unread`. */
export interface AppSignal {
  readonly waiting: number;
  readonly label: string;
  readonly unread: boolean;
}

/** The longest line `waiting` puts on a tile (V0.2's). */
export const WAIT_LABEL_MAX = 20;

/** An app's signal after it said `waiting(n, label)` or `unread(on)`; numbers that are not counts are 0. */
export function signalled(
  was: AppSignal | undefined,
  said: { readonly waiting: number; readonly label?: string } | { readonly unread: boolean },
): AppSignal {
  const base: AppSignal = was ?? { waiting: 0, label: "", unread: false };
  if ("unread" in said) return { ...base, unread: said.unread === true };
  const n = Number.isFinite(said.waiting) && said.waiting > 0 ? Math.floor(said.waiting) : 0;
  return { ...base, waiting: n, label: n > 0 ? [...String(said.label ?? "")].slice(0, WAIT_LABEL_MAX).join("") : "" };
}

/** How a person is shown when no name is known: the last six characters of their DID. */
export const shortName = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);
