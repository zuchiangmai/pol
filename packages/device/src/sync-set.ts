import { Cid, prunesReplacedBodies, type ValueMap } from "@pol/zu";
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
   * and kept together. When more are missing, a set this device holds nothing
   * of is read with queries instead, and of one it holds part of, the records
   * of the latest stretch of time are read with queries from where that stretch
   * begins (bodies come along), as far as that takes fewer requests than one
   * for each header and each body. The bodies that did not come with their
   * records are fetched as many at a time, at least one. When more events than
   * this come while earlier ones are still being followed, the sets they name
   * are compared instead of fetching each record; an event that carries its
   * record does not count.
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
   * Ask the host to carry each record in the event that tells of it (`Accept: text/event-stream; carry=record`,
   * @pol/zu live.ts), so that a record heard of is kept without a request. A host that does not carry them sends
   * the events specs/sync.md describes, and each record is fetched by its CID.
   */
  readonly liveCarry: boolean;
  /**
   * A stream that ended is opened again after a wait chosen at random up to this, doubled for each time in a row it
   * ended soon or could not be opened, up to `liveRetryMaxMs` ("full jitter"), so that the devices of a host that
   * restarted do not all come back at the same moment.
   */
  readonly liveRetryMs: number;
  readonly liveRetryMaxMs: number;
  /**
   * When a stream opens, each set it watches is compared after a wait chosen at random up to this, so that the
   * devices that open their streams together (after the host restarted) do not compare all at once. A set brought
   * in line by a comparison that began after the stream opened is not compared again.
   */
  readonly liveSpreadMs: number;
  /**
   * When the page comes back to the front, a stream that looks silent for longer than `liveQuietMs` is given this
   * long to show it is alive (what it sent while the page was away, not read yet) before it is opened again; one
   * opened again has its sets compared.
   */
  readonly liveResumeMs: number;
  /**
   * How many items of the sets it compares this device keeps sorted between comparisons, across all sets; a set
   * that something changed in is read again. 0 keeps none.
   */
  readonly keepSorted: number;
  /**
   * The city this service keeps in line, by DID: a page that keeps several cities (zumind 0157) runs one of these for
   * each, and each carries only its own city's records (`places` says which: PlacesService.carrier). Empty: the city
   * of `ctx.city`, as on a page of one city.
   */
  readonly city: string;
  /** Delay before background startup reconciliation runs after the local store opens, in milliseconds. */
  readonly bootKickMs?: number;
}

/** A set of records, named as a query names it (specs/sync.md "The Set"), with optional Willow `[since, until)` time bounds. */
export interface SyncSet {
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
  readonly since?: number;
  readonly until?: number;
}

/** A concrete record header or `zu-live` hint (`at` omitted on live hints). */
export interface RecordHint {
  readonly by: string;
  readonly to?: string;
  readonly type: string;
  readonly at?: number | bigint;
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
  /** When the run going on now began. */
  begunAt: number | undefined;
  /** When the last run that brought the set in line began: what reached the host before then is here. */
  agreedFrom: number | undefined;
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

export const idOf = (set: SyncSet): string =>
  set.since === undefined && set.until === undefined
    ? `${set.by ?? ""}|${set.to ?? ""}|${set.type ?? ""}`
    : `${set.by ?? ""}|${set.to ?? ""}|${set.type ?? ""}|${set.since ?? ""}|${set.until ?? ""}`;

function typeCovers(wide: string | undefined, narrow: string | undefined): boolean {
  if (wide === undefined) return true;
  if (narrow === undefined) return false;
  return wide === narrow || (wide.endsWith("/*") && narrow.startsWith(wide.slice(0, -1)));
}

/** Whether every record of `narrow` is a record of `wide`. */
export function covers(wide: SyncSet, narrow: SyncSet): boolean {
  if (wide.by !== undefined && wide.by !== narrow.by) return false;
  if (wide.to !== undefined && wide.to !== narrow.to) return false;
  if (!typeCovers(wide.type, narrow.type)) return false;
  if (wide.since !== undefined && (narrow.since === undefined || wide.since > narrow.since)) return false;
  if (wide.until !== undefined && (narrow.until === undefined || wide.until < narrow.until)) return false;
  return true;
}

/** Whether two sync sets can share at least one record (used by `sync.now(q)`). */
export function setsOverlap(a: SyncSet, b: SyncSet): boolean {
  if (a.by !== undefined && b.by !== undefined && a.by !== b.by) return false;
  if (a.to !== undefined && b.to !== undefined && a.to !== b.to) return false;
  if (!typeCovers(a.type, b.type) && !typeCovers(b.type, a.type)) return false;
  if (a.until !== undefined && b.since !== undefined && a.until <= b.since) return false;
  if (b.until !== undefined && a.since !== undefined && b.until <= a.since) return false;
  return true;
}

/** Whether `set` can hold `record` (`at` is unknown for `zu-live` hints, known for delivered headers). */
export function mayHoldRecord(set: SyncSet, record: RecordHint): boolean {
  if (set.by !== undefined && set.by !== record.by) return false;
  if (set.to !== undefined && set.to !== record.to) return false;
  if (!typeCovers(set.type, record.type)) return false;
  if (record.at !== undefined) {
    const at = BigInt(record.at);
    if (set.since !== undefined && at < BigInt(set.since)) return false;
    if (set.until !== undefined && at >= BigInt(set.until)) return false;
  }
  return true;
}

/** The set a query reads from. A query that gives neither `by` nor `type` (or an empty `[since, until)` window) is answered locally only. */
export function setOf(q: RecordQuery): SyncSet | undefined {
  if (q.by === undefined && q.type === undefined) return undefined;
  const since = q.since === undefined ? undefined : Math.max(0, Number(q.since));
  const until = q.until === undefined ? undefined : Number(q.until);
  if (until !== undefined && until <= 0) return undefined;
  if (since !== undefined && until !== undefined && since >= until) return undefined;
  return {
    ...(q.by === undefined ? {} : { by: q.by }),
    ...(q.to === undefined ? {} : { to: q.to }),
    ...(q.type === undefined ? {} : { type: q.type }),
    ...(since === undefined ? {} : { since }),
    ...(until === undefined ? {} : { until }),
  };
}

/**
 * Whether a set holds only overwritten state (`prunesReplacedBodies`), so it is read with zu-recs `frontier` and
 * compared with zu-diff `mode=frontier`: replaced versions are neither fetched nor sent.
 */
export function comparesFrontier(set: SyncSet): boolean {
  return set.type !== undefined && prunesReplacedBodies(set.type);
}

export function paramsOf(set: SyncSet): URLSearchParams {
  const params = new URLSearchParams();
  for (const name of ["by", "to", "type"] as const) {
    const value = set[name];
    if (value !== undefined) params.set(name, value);
  }
  for (const name of ["since", "until"] as const) {
    const value = set[name];
    if (value !== undefined) params.set(name, String(value));
  }
  return params;
}

export function isMap(v: unknown): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Cid);
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
