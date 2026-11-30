import { asHeader, Cid, decode, encode, type Header, isValueMap, type Value, type ValueMap } from "@pol/zu";
import type { HeldRecord, RecordQuery } from "./records.ts";
import type { Source } from "./source.ts";

function tryParseCid(text: string): Cid | undefined {
  if (!text.startsWith("b")) return undefined;
  try {
    return Cid.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Compare two CIDs byte by byte in their binary form (specs/record.md "Which Record a Path Refers To").
 * Base32 string order diverges from binary order because digits 2-7 (values 26-31) sort before a-z (values 0-25).
 * Accepts `Cid` instances directly, or base32 CID strings (falling back to lexicographic only for synthetic non-CID test strings).
 */
export function compareCid(a: Cid | string, b: Cid | string): number {
  if (a === b) return 0;
  const ca = typeof a === "string" ? tryParseCid(a) : a;
  const cb = typeof b === "string" ? tryParseCid(b) : b;
  if (ca !== undefined && cb !== undefined) return ca.compare(cb);
  const sa = typeof a === "string" ? a : a.toString();
  const sb = typeof b === "string" ? b : b.toString();
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Canonical path identity `(by, type, key)` of a Zu record (specs/record.md). */
export interface RecordPath {
  readonly by: string;
  readonly type: string;
  readonly key: string;
}

/**
 * One batch's working copy of a fold. The registry hands a fresh draft to `apply` and `retract` for the records of
 * one batch (a first fold, or what one `store/batch` changed) and to nothing else: a table that `latest()`,
 * `retractPath()` or `allUnit` copied under the draft is the batch's own, so the batch's later records change it in
 * place instead of copying it again. A batch of n records then copies each table at most once, not n times.
 * Nothing made under an earlier draft, or without one, is ever changed: the state a view was given stays as it was.
 * Under a draft a helper may hand back the same reference it was given, changed; compare against the state before
 * the batch, not against the previous record's.
 */
export interface FoldDraft {
  /** Marks `value`, made during this batch, as the batch's own to change in place; returns it. */
  own<T extends object>(value: T): T;
  /** Whether `value` was made during this batch, so the batch may change it in place. */
  owns(value: object): boolean;
}

/** A fresh draft for one batch (FoldDraft). Drop it once the batch's view is taken. */
export function foldDraft(): FoldDraft {
  const mine = new WeakSet<object>();
  return Object.freeze({
    own<T extends object>(value: T): T {
      mine.add(value);
      return value;
    },
    owns: (value: object): boolean => mine.has(value),
  });
}

/** A copy of `map` that this batch owns, or `map` itself when the batch made it (FoldDraft). */
export function draftMap<K, V>(map: ReadonlyMap<K, V>, draft: FoldDraft | undefined): Map<K, V> {
  if (draft !== undefined && map instanceof Map && draft.owns(map)) return map;
  const next = new Map(map);
  return draft === undefined ? next : draft.own(next);
}

/** A pure fold unit registered with `ctx.projections.register`. */
export interface Unit<S, V = S> {
  readonly key: string;
  /** Which slices of the local record store drive this unit. */
  readonly reads: readonly RecordQuery[];
  /** Bump when the state shape or fold semantics change. */
  readonly version: number;
  /** Optional debounce window (ms) for coalescing burst store batches after the first fold. */
  readonly settleMs?: number;
  /** When true, fold reads local device records only without triggering host sync (`sync.want`). */
  readonly localOnly?: boolean;
  init(): S;
  /**
   * Pure and synchronous. Must return `state` unchanged for records this unit ignores. `draft`, when given, is the
   * batch's working copy (FoldDraft): pass it on to `latest()` and the other table helpers.
   */
  apply(state: S, record: HeldRecord, draft?: FoldDraft): S;
  /**
   * Optional incremental path retraction: removes every contribution of `(by, type, key)` from `state`
   * so edits, removals, and `pending -> settled` transitions update in `O(1)` without re-folding the slice.
   * Must return `state` unchanged (`Object.is`) when `state` holds nothing at `path`. `draft` as for `apply`.
   */
  retract?(state: S, path: RecordPath, draft?: FoldDraft): S;
  /** Maps state to the view handed to callers. Return the same reference when unchanged. */
  view(state: S): V;
}

/** Loading and error status of a registered projection unit. */
export interface ProjectionState {
  readonly ready: boolean;
  /** True while the initial host sync (`sync.want`) for this unit's slices is still in flight. */
  readonly syncing?: boolean;
  readonly error?: string;
}

/** The reactive source returned by `ctx.projections.register`. */
export interface ProjectionSource<V> extends Source<V> {
  readonly status: Source<ProjectionState>;
  /** Resolves with the latest folded view once any queued fold finishes; rejects if the fold threw. */
  settled(): Promise<V>;
  /** Stops this unit early (fiber unload also stops it automatically). */
  dispose(): void;
}

/** One path's latest winning record, kept by highest `(at, binary cid)` so folding is order-invariant and matches zu/specs/record.md. */
export interface PathEntry<T> {
  readonly cid: string;
  readonly rawCid: Cid;
  readonly by: string;
  readonly type: string;
  readonly key: string;
  readonly at: number;
  readonly pending: boolean;
  /** Undefined when the winning record is a tombstone (body removed) or fails decoding. */
  readonly value: T | undefined;
}

/** Order-invariant table of latest records keyed by `(by, type, key)`. */
export type Paths<T> = ReadonlyMap<string, PathEntry<T>>;

export const EMPTY_PATHS: Paths<never> = new Map();

/** Whether a record header matches a query filter. */
export function recordMatches(
  query: RecordQuery,
  header: Pick<Header, "by" | "to" | "type" | "key"> & { readonly at?: number | bigint },
): boolean {
  if (query.by !== undefined && header.by !== query.by) return false;
  if (query.to !== undefined && header.to !== query.to) return false;
  if (query.key !== undefined && header.key !== query.key) return false;
  if (query.type !== undefined) {
    const ok = query.type.endsWith("*") ? header.type.startsWith(query.type.slice(0, -1)) : header.type === query.type;
    if (!ok) return false;
  }
  if (header.at !== undefined) {
    if (query.since !== undefined && BigInt(header.at) < BigInt(query.since)) return false;
    if (query.until !== undefined && BigInt(header.at) >= BigInt(query.until)) return false;
  }
  return true;
}

/**
 * Fold one record into a `Paths<T>` table, keeping the highest `(at, binary cid)` per `(by, type, key)` path
 * (specs/record.md "Which Record a Path Refers To").
 * Tombstones (`body === undefined`) stay as empty winners so older records arriving later cannot resurrect them.
 * Returns `state` unchanged when the record loses or does not change the winning entry. Under a `draft` the table is
 * copied once per batch and changed in place after that (FoldDraft).
 */
export function latest<T>(state: Paths<T>, record: HeldRecord, decode: (record: HeldRecord) => T | undefined, draft?: FoldDraft): Paths<T> {
  const { by, type, key } = record.header;
  const path = `${by}\u0000${type}\u0000${key}`;
  const at = Number(record.header.at);
  const rawCid = record.cid;
  const cid = rawCid.toString();
  const pending = record.pending === true;
  const prev = state.get(path);
  if (prev !== undefined) {
    if (at < prev.at) return state;
    if (at === prev.at) {
      const cmp = rawCid.compare(prev.rawCid);
      if (cmp < 0) return state;
      if (cmp === 0 && prev.pending === pending) return state;
    }
  }
  const value = record.body === undefined ? undefined : decode(record);
  const next = draftMap(state, draft);
  next.set(path, { cid, rawCid, by, type, key, at, pending, value });
  return next;
}

/** Live decoded entries from a `Paths<T>` table (omits tombstones and undecodable records). */
export function entriesOf<T>(paths: Paths<T>): readonly (PathEntry<T> & { readonly value: T })[] {
  const out: (PathEntry<T> & { readonly value: T })[] = [];
  for (const entry of paths.values()) {
    if (entry.value !== undefined) out.push(entry as PathEntry<T> & { readonly value: T });
  }
  return out;
}

/**
 * Removes `path` from a `Paths<T>` table, returning `state` unchanged (`Object.is`) when absent.
 * Pair with `latest()` so single-record edits, removals, and `pending` settlements update in `O(1)`. `draft` as for
 * `latest()`.
 */
export function retractPath<T>(state: Paths<T>, path: RecordPath, draft?: FoldDraft): Paths<T> {
  const id = `${path.by}\u0000${path.type}\u0000${path.key}`;
  if (!state.has(id)) return state;
  const next = draftMap(state, draft);
  next.delete(id);
  return next;
}

/**
 * Removes every record at `path` from a CID-keyed `ReadonlyMap<string, R>`, returning `map` unchanged (`Object.is`)
 * when no entry matches `(path.by, path.type, path.key)`. `draft` as for `latest()`.
 */
export function retractRecordsAtPath<R extends { readonly header: Pick<Header, "by" | "type" | "key"> }>(
  map: ReadonlyMap<string, R>,
  path: RecordPath,
  draft?: FoldDraft,
): ReadonlyMap<string, R> {
  const gone: string[] = [];
  for (const [cid, rec] of map) {
    const h = rec.header;
    if (h.by === path.by && h.type === path.type && h.key === path.key) gone.push(cid);
  }
  if (gone.length === 0) return map;
  const next = draftMap(map, draft);
  for (const cid of gone) next.delete(cid);
  return next;
}

export interface KeyedUnitOptions<T, V> {
  readonly key: string;
  readonly reads: readonly RecordQuery[];
  readonly version?: number;
  readonly settleMs?: number;
  readonly localOnly?: boolean;
  /** Decodes a matching non-tombstone record into path value `T` (or `undefined` to treat as empty). */
  decode(record: HeldRecord): T | undefined;
  /** Maps the path table `Paths<T>` to the exposed view `V`. */
  view(state: Paths<T>): V;
}

const SNAPSHOT_VERSION = 1;
const SNAP_TAG_MAP = "$snap:map";
const SNAP_TAG_SET = "$snap:set";

function packSnapshotValue(value: unknown): Value | undefined {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array ||
    value instanceof Cid
  ) {
    return value;
  }
  if (typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    const out: Value[] = [];
    for (const item of value) {
      const packed = item === undefined ? null : packSnapshotValue(item);
      if (packed === undefined) return undefined;
      out.push(packed);
    }
    return out;
  }
  if (value instanceof Map) {
    const entries: Value[] = [];
    for (const [k, v] of value) {
      const pk = packSnapshotValue(k);
      const pv = v === undefined ? null : packSnapshotValue(v);
      if (pk === undefined || pv === undefined) return undefined;
      entries.push([pk, pv]);
    }
    return { [SNAP_TAG_MAP]: entries };
  }
  if (value instanceof Set) {
    const items: Value[] = [];
    for (const item of value) {
      const pi = item === undefined ? null : packSnapshotValue(item);
      if (pi === undefined) return undefined;
      items.push(pi);
    }
    return { [SNAP_TAG_SET]: items };
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    const packed = packSnapshotValue(v);
    if (packed === undefined) return undefined;
    out[k] = packed;
  }
  return out;
}

function unpackSnapshotValue(value: Value): unknown {
  if (value === null || typeof value !== "object" || value instanceof Uint8Array || value instanceof Cid) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(unpackSnapshotValue);
  }
  if (Object.hasOwn(value, SNAP_TAG_MAP) && Array.isArray(value[SNAP_TAG_MAP]) && Object.keys(value).length === 1) {
    const map = new Map<unknown, unknown>();
    for (const pair of value[SNAP_TAG_MAP]) {
      if (Array.isArray(pair) && pair.length === 2) {
        map.set(unpackSnapshotValue(pair[0] as Value), unpackSnapshotValue(pair[1] as Value));
      }
    }
    return map;
  }
  if (Object.hasOwn(value, SNAP_TAG_SET) && Array.isArray(value[SNAP_TAG_SET]) && Object.keys(value).length === 1) {
    const set = new Set<unknown>();
    for (const item of value[SNAP_TAG_SET]) set.add(unpackSnapshotValue(item));
    return set;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = unpackSnapshotValue(v);
  return out;
}

function isHeldRecordValue(value: unknown): value is HeldRecord {
  if (value === null || typeof value !== "object") return false;
  const rec = value as Partial<HeldRecord>;
  return rec.cid instanceof Cid && isValueMap(rec.header) && typeof rec.header.by === "string" && typeof rec.header.type === "string";
}

const MIN_ENCODED_PATH_ROW_BYTES = 128;

function estimateValueBytes(value: Value, budget: number): number {
  if (budget <= 0) return budget;
  if (value === null || typeof value === "boolean") return 1;
  if (typeof value === "number" || typeof value === "bigint") return 9;
  if (typeof value === "string") return value.length + 4;
  if (value instanceof Uint8Array) return value.byteLength + 4;
  if (value instanceof Cid) return value.bytes.byteLength + 4;
  if (Array.isArray(value)) {
    let sum = 4;
    for (const item of value) {
      sum += estimateValueBytes(item, budget - sum);
      if (sum > budget) return sum;
    }
    return sum;
  }
  let sum = 4;
  for (const [k, v] of Object.entries(value)) {
    sum += k.length + 4 + estimateValueBytes(v, budget - sum);
    if (sum > budget) return sum;
  }
  return sum;
}

/** Transparently encodes a `Paths<T>` projection state into a DRISL snapshot, returning `"oversize"` if it exceeds `maxBytes` or `undefined` if non-serializable. */
export function encodePathsSnapshot<T>(state: Paths<T>, maxBytes?: number): Uint8Array | "oversize" | undefined {
  if (maxBytes !== undefined && state.size * MIN_ENCODED_PATH_ROW_BYTES > maxBytes) {
    return "oversize";
  }
  const rows: Value[] = [];
  let estBytes = 16;
  for (const [pathKey, entry] of state) {
    let kind: number;
    let packed: Value | undefined;
    if (entry.value === undefined) {
      kind = 0;
      packed = null;
    } else if (isHeldRecordValue(entry.value)) {
      kind = 2;
      packed = [entry.value.cid, entry.value.header, entry.value.body ?? null, entry.value.pending === true];
    } else {
      kind = 1;
      packed = packSnapshotValue(entry.value);
      if (packed === undefined) return undefined;
    }
    if (maxBytes !== undefined) {
      estBytes += MIN_ENCODED_PATH_ROW_BYTES + pathKey.length + estimateValueBytes(packed, maxBytes - estBytes + 1);
      if (estBytes > maxBytes) return "oversize";
    }
    rows.push([pathKey, entry.cid, entry.rawCid, entry.by, entry.type, entry.key, entry.at, entry.pending, kind, packed]);
  }
  const encoded = encode([SNAPSHOT_VERSION, rows]);
  if (maxBytes !== undefined && encoded.byteLength > maxBytes) return "oversize";
  return encoded;
}

/** Decodes a DRISL snapshot produced by `encodePathsSnapshot`, returning `undefined` on version/format mismatch. */
export function decodePathsSnapshot<T>(bytes: Uint8Array): Paths<T> | undefined {
  let raw: Value;
  try {
    raw = decode(bytes);
  } catch {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length !== 2 || raw[0] !== SNAPSHOT_VERSION || !Array.isArray(raw[1])) {
    return undefined;
  }
  const map = new Map<string, PathEntry<T>>();
  for (const row of raw[1]) {
    if (!Array.isArray(row) || row.length !== 10) return undefined;
    const [pathKey, cid, rawCid, by, type, key, at, pending, kind, packed] = row;
    if (
      typeof pathKey !== "string" ||
      typeof cid !== "string" ||
      !(rawCid instanceof Cid) ||
      typeof by !== "string" ||
      typeof type !== "string" ||
      typeof key !== "string" ||
      typeof at !== "number" ||
      typeof pending !== "boolean" ||
      typeof kind !== "number"
    ) {
      return undefined;
    }
    let value: T | undefined;
    if (kind === 0) {
      value = undefined;
    } else if (kind === 1) {
      value = unpackSnapshotValue(packed as Value) as T;
    } else if (kind === 2) {
      if (!Array.isArray(packed) || packed.length !== 4 || !(packed[0] instanceof Cid)) return undefined;
      const header = asHeader(packed[1] as Value);
      if (typeof header === "string") return undefined;
      const body = packed[2] === null ? undefined : isValueMap(packed[2] as Value) ? (packed[2] as ValueMap) : undefined;
      if (packed[2] !== null && body === undefined) return undefined;
      const recPending = packed[3] === true;
      const held: HeldRecord = {
        cid: packed[0],
        header,
        body,
        ...(recPending ? { pending: true as const } : {}),
      };
      value = held as T;
    } else {
      return undefined;
    }
    map.set(pathKey, {
      cid,
      rawCid,
      by,
      type,
      key,
      at,
      pending,
      value,
    });
  }
  return map;
}

/**
 * Builds an order-invariant, `O(1)` path-retractable `Unit<Paths<T>, V>` keyed by `(by, type, key)`.
 */
export function keyedUnit<T, V = Paths<T>>(options: KeyedUnitOptions<T, V>): Unit<Paths<T>, V> {
  const { key, reads, version = 1, settleMs, localOnly, decode, view } = options;
  return {
    key,
    reads,
    version,
    ...(settleMs !== undefined ? { settleMs } : {}),
    ...(localOnly === true ? { localOnly: true } : {}),
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (!reads.some((q) => recordMatches(q, record.header))) return state;
      return latest(state, record, decode, draft);
    },
    retract: retractPath,
    view,
  };
}

export interface SliceUnitOptions {
  readonly settleMs?: number;
  readonly localOnly?: boolean;
}

/**
 * Pure, order-invariant fold unit for any record slice(s): keeps the latest `(at, cid)` record
 * per `(by, type, key)` path and exposes live records sorted deterministically by `(at, cid)`.
 */
export function sliceUnit(
  key: string,
  reads: readonly RecordQuery[],
  options?: number | SliceUnitOptions,
): Unit<Paths<HeldRecord>, readonly HeldRecord[]> {
  const opts: SliceUnitOptions = typeof options === "number" ? { settleMs: options } : (options ?? {});
  return keyedUnit({
    key,
    reads,
    ...(opts.settleMs !== undefined ? { settleMs: opts.settleMs } : {}),
    ...(opts.localOnly === true ? { localOnly: true } : {}),
    decode: (r) => r,
    view(state) {
      return entriesOf(state)
        .slice()
        .sort((a, b) => (a.at !== b.at ? a.at - b.at : a.rawCid.compare(b.rawCid)))
        .map((e) => e.value);
    },
  });
}

/**
 * Pure, order-invariant fold unit keeping every matching record (including replaced and removed
 * entries) keyed by CID and sorted deterministically by `(at, cid)`.
 */
export function allUnit(
  key: string,
  reads: readonly RecordQuery[],
  options?: number | SliceUnitOptions,
): Unit<ReadonlyMap<string, HeldRecord>, readonly HeldRecord[]> {
  const opts: SliceUnitOptions = typeof options === "number" ? { settleMs: options } : (options ?? {});
  return {
    key,
    reads,
    version: 1,
    ...(opts.settleMs !== undefined ? { settleMs: opts.settleMs } : {}),
    ...(opts.localOnly === true ? { localOnly: true } : {}),
    init: () => new Map(),
    apply(state, record, draft) {
      if (!reads.some((q) => recordMatches(q, record.header))) return state;
      const cid = record.cid.toString();
      const prev = state.get(cid);
      if (prev !== undefined && prev.pending === record.pending && prev.body === record.body) return state;
      const next = draftMap(state, draft);
      next.set(cid, record);
      return next;
    },
    retract: retractRecordsAtPath,
    view(state) {
      return [...state.values()].sort((a, b) => {
        const diff = Number(a.header.at) - Number(b.header.at);
        if (diff !== 0) return diff;
        return a.cid.compare(b.cid);
      });
    },
  };
}

function foldAll<S, V>(unit: Unit<S, V>, records: readonly HeldRecord[], draft?: FoldDraft, from?: S): { state: S; view: V } {
  let state = from ?? unit.init();
  for (const record of records) state = unit.apply(state, record, draft);
  return { state, view: unit.view(state) };
}

function stableJson(value: unknown): string {
  if (value instanceof Map) {
    const entries = [...value.entries()].sort(([a], [b]) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
    return `Map(${stableJson(entries)})`;
  }
  if (value instanceof Set) return `Set(${stableJson([...value].sort())})`;
  if (value instanceof Uint8Array) return `Bytes(${[...value].join(",")})`;
  if (typeof value === "bigint") return `${value}n`;
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function shuffle<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let x = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    const j = x % (i + 1);
    const tmp = out[i];
    out[i] = out[j] as T;
    out[j] = tmp as T;
  }
  return out;
}

/**
 * Test helper: asserts that `unit` yields the same view across multiple arrival orders,
 * is idempotent when records are re-applied, and returns the exact same state reference
 * for any record in `unrelated`. Each fold is also run under a batch's draft (FoldDraft), in one batch and in two,
 * and must give the same view without changing the state an earlier batch handed out.
 */
export function checkUnit<S, V>(unit: Unit<S, V>, records: readonly HeldRecord[], unrelated: readonly HeldRecord[] = []): V {
  const base = foldAll(unit, records);
  const expected = stableJson(base.view);

  const orders: readonly (readonly HeldRecord[])[] = [
    [...records].reverse(),
    records.filter((_, i) => i % 2 === 0).concat(records.filter((_, i) => i % 2 === 1)),
    shuffle(records, 1),
    shuffle(records, 2),
    shuffle(records, 3),
    [...records, ...records],
  ];

  for (let i = 0; i < orders.length; i++) {
    const order = orders[i] as readonly HeldRecord[];
    const got = stableJson(foldAll(unit, order).view);
    if (got !== expected) {
      throw new Error(`unit "${unit.key}" is order-dependent (permutation ${i}):\nexpected: ${expected}\ngot:      ${got}`);
    }
    const drafted = stableJson(foldAll(unit, order, foldDraft()).view);
    if (drafted !== expected) {
      throw new Error(
        `unit "${unit.key}" folds differently under a draft (permutation ${i}):\nexpected: ${expected}\ngot:      ${drafted}`,
      );
    }
  }

  const half = Math.floor(records.length / 2);
  const first = foldAll(unit, records.slice(0, half), foldDraft());
  const firstView = stableJson(first.view);
  const second = foldAll(unit, records.slice(half), foldDraft(), first.state);
  if (stableJson(second.view) !== expected) {
    throw new Error(
      `unit "${unit.key}" folded in two batches diverged from one fold:\nexpected: ${expected}\ngot:      ${stableJson(second.view)}`,
    );
  }
  if (stableJson(unit.view(first.state)) !== firstView) {
    throw new Error(`unit "${unit.key}" changed an earlier batch's state while folding the next batch`);
  }
  foldAll(unit, records, foldDraft(), base.state);

  for (const extra of unrelated) {
    const next = unit.apply(base.state, extra);
    if (!Object.is(next, base.state)) {
      throw new Error(`unit "${unit.key}" allocated new state for unrelated record ${extra.header.type}/${extra.header.key}`);
    }
    if (!Object.is(unit.apply(base.state, extra, foldDraft()), base.state)) {
      throw new Error(`unit "${unit.key}" allocated new state under a draft for unrelated record ${extra.header.type}/${extra.header.key}`);
    }
  }

  if (typeof unit.retract === "function") {
    const absent: RecordPath = { by: "did:zu:__absent__", type: "__absent__/none", key: "__absent__" };
    if (!Object.is(unit.retract(base.state, absent), base.state)) {
      throw new Error(`unit "${unit.key}" allocated new state when retracting an absent path`);
    }
    const paths = new Map<string, RecordPath>();
    for (const r of records) {
      const { by, type, key } = r.header;
      paths.set(`${by}\u0000${type}\u0000${key}`, { by, type, key });
    }
    for (const p of paths.values()) {
      const atPath = records.filter((r) => r.header.by === p.by && r.header.type === p.type && r.header.key === p.key);
      const withoutPath = records.filter((r) => !(r.header.by === p.by && r.header.type === p.type && r.header.key === p.key));
      const retracted = unit.retract(base.state, p);
      const gotWithout = stableJson(unit.view(retracted));
      const wantWithout = stableJson(foldAll(unit, withoutPath).view);
      if (gotWithout !== wantWithout) {
        throw new Error(
          `unit "${unit.key}" retract(${p.by}/${p.type}/${p.key}) diverged from fold without that path:\nexpected: ${wantWithout}\ngot:      ${gotWithout}`,
        );
      }
      let rebuilt = retracted;
      for (const r of atPath) rebuilt = unit.apply(rebuilt, r);
      const gotRebuilt = stableJson(unit.view(rebuilt));
      if (gotRebuilt !== expected) {
        throw new Error(
          `unit "${unit.key}" retract + re-apply(${p.by}/${p.type}/${p.key}) diverged from full fold:\nexpected: ${expected}\ngot:      ${gotRebuilt}`,
        );
      }
      const draft = foldDraft();
      let redrafted = unit.retract(base.state, p, draft);
      for (const r of atPath) redrafted = unit.apply(redrafted, r, draft);
      const gotRedrafted = stableJson(unit.view(redrafted));
      if (gotRedrafted !== expected) {
        throw new Error(
          `unit "${unit.key}" retract + re-apply(${p.by}/${p.type}/${p.key}) under a draft diverged from full fold:\nexpected: ${expected}\ngot:      ${gotRedrafted}`,
        );
      }
    }
  }

  if (stableJson(unit.view(base.state)) !== expected) throw new Error(`unit "${unit.key}" changed a state it had handed out`);
  return base.view;
}
