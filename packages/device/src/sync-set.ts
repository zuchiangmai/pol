// Sync set types, configuration shape, set coverage rules, and small pure helpers for SyncService.
import { Cid, type ValueMap } from "@pol/zu";
import type { LinkState } from "./link.ts";
import type { RecordQuery } from "./records.ts";

export interface SyncConfig {
  /** How long a query waits for a set that is read for the first time, in milliseconds; after that it answers from what is here. */
  readonly firstReadMs: number;
  /** How long a write waits for the host's word before it goes on with the record still pending. */
  readonly settleMs: number;
  /** How old a set may be before it is compared again, while no stream watches it. */
  readonly staleMs: number;
  /** How often the service looks at what is waiting. */
  readonly tickMs: number;
  /** How many records one query asks for while a set is read for the first time. */
  readonly page: number;
  /**
   * How many pages one reading of a set may take; one comparison fetches no
   * more records than these pages hold. A set that has more is held in part
   * and listed in `status().cut`.
   */
  readonly maxPages: number;
  /**
   * How many missing records are fetched by CID at a time after a comparison,
   * and kept together; a set this device holds nothing of is read with
   * queries instead when more are missing. The bodies that did not come with
   * their records are fetched as many at a time, at least one. When more
   * events than this come while earlier ones are still being followed, the
   * sets they name are compared instead of fetching each record.
   */
  readonly fetchLimit: number;
  /**
   * How many waiting records one request gives to the host at most. Their words are kept together and told of
   * once. After a request that failed as a whole, the next carries half as many; each one that is answered
   * doubles it again, up to this.
   */
  readonly deliverLimit: number;
  /**
   * How many bytes of headers and bodies one such request carries at most; a record that is larger alone goes
   * alone. The default, 512 KiB, is half of what a proxy in front of a host commonly lets through (nginx: 1 MiB)
   * and a sixteenth of what a pol host takes in one request (8 MiB).
   */
  readonly deliverBytes: number;
  /** Listen to the host's stream of new records. */
  readonly live: boolean;
  /**
   * The longest wait, chosen at random, before an event of the stream is
   * followed, so that the devices that hear the same event do not all ask the
   * host at the same moment.
   */
  readonly liveJitterMs: number;
  /**
   * How long a stream may be silent before it is taken for dead and opened
   * again. A host writes a line "every 15 seconds or so" while it has nothing
   * to say (specs/sync.md "New Records").
   */
  readonly liveQuietMs: number;
  /**
   * The city this service keeps in line, by DID: a page that keeps several cities (zumind 0157) runs one of these for
   * each, and each carries only its own city's records (`places` says which: PlacesService.carrier). Empty: the city
   * of `ctx.city`, as on a page of one city.
   */
  readonly city: string;
}

/** A set of records, named as a query names it (specs/sync.md "The Set"). */
export interface SyncSet {
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
}

export interface RefusedRecord {
  readonly cid: string;
  readonly type: string;
  readonly key: string;
  readonly at: number;
  /** The host's word for why. */
  readonly word: string;
}

/** What a person needs to know of the sync, in one object (the shell draws it). */
export interface SyncStatus {
  readonly link: LinkState;
  /** A stream from the host is open, so new records arrive by themselves. */
  readonly live: boolean;
  /** A set is being read or compared now. */
  readonly syncing: boolean;
  /** When this device and the host last agreed on every set; undefined before the first time. */
  readonly syncedAt: number | undefined;
  /**
   * While a set is being read for the first time (a new device, a page opened for the first time): how many of the
   * sets asked for are here, of how many. Undefined when nothing is being read for the first time.
   */
  readonly first: { readonly done: number; readonly of: number } | undefined;
  /** Records written here that the host has not kept yet. */
  readonly pending: number;
  /** Why the queue waits though the host can be reached, when a plugin says so (`sync/held`); undefined when it does not wait. */
  readonly held: string | undefined;
  readonly refused: readonly RefusedRecord[];
  /** Sets the host holds more of than one reading or comparison takes (`maxPages`): this device holds only part of them. */
  readonly cut: readonly SyncSet[];
}

export interface Run {
  readonly id: string;
  readonly set: SyncSet;
  syncedAt: number | undefined;
  running: Promise<void> | undefined;
  /** Something arrived while it ran: run once more. */
  again: boolean;
  /** The host declined this set ("answers with status 400"): it is not asked for again while the page lives. */
  declined: boolean;
  /** The last reading or comparison stopped at `maxPages` with more left on the host. */
  cut: boolean;
  /**
   * A first reading that has kept pages but not reached the set's end: the
   * cursor of its next page (`next` of zu-recs), kept with the set.
   */
  from: string | undefined;
  /** Queries waiting for the first page of a first reading. */
  paged: (() => void)[];
}

export interface Stream {
  readonly ctrl: AbortController;
  open: boolean;
  /** When the host last wrote anything to it, an event or its idle line. */
  heardAt: number;
  /** It went silent and was closed here, to be opened again. */
  quiet: boolean;
}

export const idOf = (set: SyncSet): string => `${set.by ?? ""}|${set.to ?? ""}|${set.type ?? ""}`;

function typeCovers(wide: string | undefined, narrow: string | undefined): boolean {
  if (wide === undefined) return true;
  if (narrow === undefined) return false;
  return wide === narrow || (wide.endsWith("/*") && narrow.startsWith(wide.slice(0, -1)));
}

/** Whether every record of `narrow` is a record of `wide`. */
export function covers(wide: SyncSet, narrow: SyncSet): boolean {
  if (wide.by !== undefined && wide.by !== narrow.by) return false;
  if (wide.to !== undefined && wide.to !== narrow.to) return false;
  return typeCovers(wide.type, narrow.type);
}

/** The set a query reads from. A query that gives neither `by` nor `type` is one a host may refuse; it is answered from here only. */
export function setOf(q: RecordQuery): SyncSet | undefined {
  if (q.by === undefined && q.type === undefined) return undefined;
  return {
    ...(q.by === undefined ? {} : { by: q.by }),
    ...(q.to === undefined ? {} : { to: q.to }),
    ...(q.type === undefined ? {} : { type: q.type }),
  };
}

export function paramsOf(set: SyncSet): URLSearchParams {
  const params = new URLSearchParams();
  for (const name of ["by", "to", "type"] as const) {
    const value = set[name];
    if (value !== undefined) params.set(name, value);
  }
  return params;
}

export function isMap(v: unknown): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Cid);
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
