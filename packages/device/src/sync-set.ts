import type { Volatile } from "@pol/boot/config";
import { Cid, prunesReplacedBodies, type ValueMap } from "@pol/zu";
import type { LinkState } from "./link.ts";
import type { RecordQuery } from "./records.ts";

export interface SyncConfig {
  readonly firstReadMs: Volatile<number>;
  readonly settleMs: Volatile<number>;
  readonly page: Volatile<number>;
  readonly maxPages: Volatile<number>;
  readonly fetchLimit: Volatile<number>;
  readonly deliverLimit: Volatile<number>;
  readonly deliverBytes: Volatile<number>;
  readonly live: Volatile<boolean>;
  readonly liveJitterMs: Volatile<number>;
  readonly liveQuietMs: Volatile<number>;
  readonly liveCarry: Volatile<boolean>;
  readonly liveRetryMs: Volatile<number>;
  readonly liveRetryMaxMs: Volatile<number>;
  readonly liveSpreadMs: Volatile<number>;
  readonly hiddenGraceMs: Volatile<number>;
  readonly keepSorted: Volatile<number>;
  readonly city: string;
  readonly bootKickMs?: number;
}

export interface SyncSet {
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
  readonly since?: number;
  readonly until?: number;
}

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
  again: boolean;
  begunSeq: number | undefined;
  agreedSeq: number | undefined;
  declined: boolean;
  cut: boolean;
  from: string | undefined;
  gapOffset: number;
  paged: (() => void)[];
}

export interface Stream {
  readonly ctrl: AbortController;
  readonly filter: SyncSet;
  open: boolean;
  timedOut: boolean;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}

export function isPrivateSet(set: SyncSet): boolean {
  return set.type === "me" || set.type?.startsWith("me/") === true;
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

export function covers(wide: SyncSet, narrow: SyncSet): boolean {
  if (isPrivateSet(narrow) && !isPrivateSet(wide) && (wide.by === undefined || wide.by !== narrow.by)) return false;
  if (wide.by !== undefined && wide.by !== narrow.by) return false;
  if (wide.to !== undefined && wide.to !== narrow.to) return false;
  if (!typeCovers(wide.type, narrow.type)) return false;
  if (wide.since !== undefined && (narrow.since === undefined || wide.since > narrow.since)) return false;
  if (wide.until !== undefined && (narrow.until === undefined || wide.until < narrow.until)) return false;
  return true;
}

export function setsOverlap(a: SyncSet, b: SyncSet): boolean {
  if (a.by !== undefined && b.by !== undefined && a.by !== b.by) return false;
  if (a.to !== undefined && b.to !== undefined && a.to !== b.to) return false;
  if (!typeCovers(a.type, b.type) && !typeCovers(b.type, a.type)) return false;
  if (a.until !== undefined && b.since !== undefined && a.until <= b.since) return false;
  if (b.until !== undefined && a.since !== undefined && b.until <= a.since) return false;
  return true;
}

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
