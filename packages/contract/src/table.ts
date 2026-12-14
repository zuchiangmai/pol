import { encode, type Value, type ValueMap } from "@pol/zu";
import type { ProjectionState } from "./projection.ts";
import { compareCid } from "./projection.ts";
import type { Source } from "./source.ts";

/** Storage and sync domain of a Pod-managed table. */
export type PodTableReach = "public" | "self" | "device";

/** Supported scalar key types for secondary range indexes on `PodRow.body`. */
export type PodIndexKind = "number" | "string";

/** Secondary range index definition on a top-level (or dot-separated) field of `body`. */
export interface PodIndexDef {
  readonly field: string;
  readonly kind: PodIndexKind;
}

/** Plain serializable table specification passed across the app facade. */
export interface PodTableSpec {
  readonly type: string;
  readonly reach: PodTableReach;
  readonly indexes?: Readonly<Record<string, PodIndexDef>>;
}

/** Contiguous range predicate over one declared secondary index. */
export interface PodIndexRange<K extends number | string = number | string> {
  readonly index: string;
  readonly eq?: K;
  readonly gt?: K;
  readonly gte?: K;
  readonly lt?: K;
  readonly lte?: K;
  /** Prefix range match (`value.startsWith(prefix)`) for `"string"` indexes. */
  readonly prefix?: string;
}

/** Range and cursor query against a materialized Pod table. */
export interface PodTableQuery {
  readonly by?: string;
  readonly to?: string;
  readonly key?: string;
  /** Inclusive lower bound on `at` (ms). */
  readonly since?: number;
  /** Exclusive upper bound on `at` (ms). */
  readonly until?: number;
  /** Secondary field index range scan; when omitted, scans the primary `(at, cid)` index. */
  readonly where?: PodIndexRange;
  /** Sort direction along the scanned index (`"desc"` default on primary `at`, `"asc"` default on `where`). */
  readonly order?: "asc" | "desc";
  /** Maximum rows returned from the contiguous range scan. */
  readonly limit?: number;
  /** Opaque cursor (`PodRowCursor`) returned by `podRowCursor` to continue pagination. */
  readonly after?: string;
}

/** One current winning live row in a Pod table (never a tombstone or superseded history version). */
export interface PodRow<T = ValueMap> {
  readonly key: string;
  readonly by: string;
  readonly to: string | undefined;
  readonly at: number;
  /** Signed record CID for `"public"` rows; undefined for `"self"` and `"device"` rows. */
  readonly cid: string | undefined;
  readonly pending: boolean;
  readonly body: T;
}

/** Input for writing a row through the unified Pod table driver. */
export interface PodPutInput<T = ValueMap> {
  readonly key: string;
  readonly body: T;
  readonly to?: string;
  readonly at?: number;
  readonly confirmed?: boolean;
}

/** Input for removing a row through the unified Pod table driver. */
export interface PodRemoveInput {
  readonly key: string;
  readonly to?: string;
  readonly at?: number;
  readonly confirmed?: boolean;
}

/** Reactive range query source backed by incremental single-path materialized updates. */
export interface PodLiveSource<T = ValueMap> extends Source<readonly PodRow<T>[]> {
  readonly status: Source<ProjectionState>;
  /** Resolves once local storage has materialized this table's initial state (never waits on host network). */
  ready(): Promise<void>;
  /** Unsubscribes early (also cleaned up automatically when the calling plugin fiber unloads). */
  dispose(): void;
}

/** Summary of a materialized table held in the Personal Pod, surfaced to Vault (`@pol/app-vault`). */
export interface PodTableInfo {
  readonly type: string;
  readonly reach: PodTableReach;
  readonly city: string;
  readonly rows: number;
  readonly indexes: readonly string[];
}

/** App-facing surface of `@pol/pod` exposed to workshop apps (`ctx.pod`). */
export interface AppPod {
  query(spec: PodTableSpec, query?: PodTableQuery): Promise<PodRow[]>;
  get(spec: PodTableSpec, key: string, options?: { readonly by?: string; readonly to?: string }): Promise<PodRow | undefined>;
  put(spec: PodTableSpec, input: PodPutInput): Promise<void>;
  remove(spec: PodTableSpec, input: PodRemoveInput): Promise<void>;
  live(spec: PodTableSpec, query?: PodTableQuery): PodLiveSource<ValueMap>;
}

/** Extracts a scalar index key from `body` matching `def`, or `undefined` when absent/mismatched. */
export function extractIndexKey(body: ValueMap, def: PodIndexDef): number | string | undefined {
  const parts = def.field.split(".");
  let cur: Value | undefined = body;
  for (const part of parts) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur) || cur instanceof Uint8Array || !Object.hasOwn(cur, part)) {
      return undefined;
    }
    cur = (cur as ValueMap)[part];
  }
  if (def.kind === "number") {
    if (typeof cur === "number" && Number.isFinite(cur)) return cur;
    if (typeof cur === "bigint") return Number(cur);
    return undefined;
  }
  return typeof cur === "string" ? cur : undefined;
}

interface ParsedCursor {
  readonly v?: number | string;
  readonly at: number;
  readonly cid: string;
  readonly id: string;
}

/** Builds an opaque pagination cursor for `row` under optional secondary index `def`. */
export function podRowCursor(row: PodRow, def?: PodIndexDef): string {
  const idxVal = def !== undefined ? extractIndexKey(row.body, def) : undefined;
  const payload: ParsedCursor = {
    ...(idxVal !== undefined ? { v: idxVal } : {}),
    at: row.at,
    cid: row.cid ?? "",
    id: `${row.by}\u0000${row.key}`,
  };
  return JSON.stringify(payload);
}

function parseCursor(raw: string | undefined): ParsedCursor | undefined {
  if (raw === undefined || raw === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.at !== "number" || !Number.isFinite(rec.at) || typeof rec.cid !== "string" || typeof rec.id !== "string") {
      return undefined;
    }
    const v = rec.v;
    if (v !== undefined && typeof v !== "number" && typeof v !== "string") return undefined;
    return { ...(v !== undefined ? { v } : {}), at: rec.at, cid: rec.cid, id: rec.id };
  } catch {
    return undefined;
  }
}

interface PrimaryEntry {
  readonly at: number;
  readonly cid: string;
  readonly id: string;
}

interface SecondaryEntry {
  readonly val: number | string;
  readonly at: number;
  readonly cid: string;
  readonly id: string;
}

function comparePrimaryAsc(a: PrimaryEntry, b: PrimaryEntry): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  const byCid = compareCid(a.cid, b.cid);
  if (byCid !== 0) return byCid;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareScalar(a: number | string, b: number | string): number {
  if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function compareSecondaryAsc(a: SecondaryEntry, b: SecondaryEntry): number {
  const byVal = compareScalar(a.val, b.val);
  if (byVal !== 0) return byVal;
  return comparePrimaryAsc(a, b);
}

function lowerBound<E>(arr: readonly E[], cmp: (item: E) => number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cmp(arr[mid] as E) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBound<E>(arr: readonly E[], cmp: (item: E) => number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cmp(arr[mid] as E) <= 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const BTREE_LEAF_MAX = 256;
const BTREE_LEAF_SPLIT = 128;
const BTREE_LEAF_MIN = 64;

interface BTreePos {
  readonly leaf: number;
  readonly slot: number;
}

function comparePos(a: BTreePos, b: BTreePos): number {
  return a.leaf !== b.leaf ? a.leaf - b.leaf : a.slot - b.slot;
}

class SortedBTree<E> {
  private readonly compare: (a: E, b: E) => number;
  private leaves: E[][] = [];
  private count = 0;

  constructor(compare: (a: E, b: E) => number) {
    this.compare = compare;
  }

  get length(): number {
    return this.count;
  }

  clear(): void {
    this.leaves = [];
    this.count = 0;
  }

  loadSorted(sorted: readonly E[]): void {
    this.leaves = [];
    this.count = sorted.length;
    for (let i = 0; i < sorted.length; i += BTREE_LEAF_MAX) {
      this.leaves.push(sorted.slice(i, i + BTREE_LEAF_MAX));
    }
  }

  startPos(): BTreePos {
    return { leaf: 0, slot: 0 };
  }

  endPos(): BTreePos {
    return { leaf: this.leaves.length, slot: 0 };
  }

  lowerBoundPos(cmp: (item: E) => number): BTreePos {
    const leaves = this.leaves;
    if (leaves.length === 0) return { leaf: 0, slot: 0 };
    let lo = 0;
    let hi = leaves.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const leaf = leaves[mid] as E[];
      if (cmp(leaf[leaf.length - 1] as E) < 0) lo = mid + 1;
      else hi = mid;
    }
    if (lo === leaves.length) return { leaf: leaves.length, slot: 0 };
    return { leaf: lo, slot: lowerBound(leaves[lo] as E[], cmp) };
  }

  upperBoundPos(cmp: (item: E) => number): BTreePos {
    const leaves = this.leaves;
    if (leaves.length === 0) return { leaf: 0, slot: 0 };
    let lo = 0;
    let hi = leaves.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const leaf = leaves[mid] as E[];
      if (cmp(leaf[leaf.length - 1] as E) <= 0) lo = mid + 1;
      else hi = mid;
    }
    if (lo === leaves.length) return { leaf: leaves.length, slot: 0 };
    return { leaf: lo, slot: upperBound(leaves[lo] as E[], cmp) };
  }

  insert(item: E): void {
    if (this.leaves.length === 0) {
      this.leaves.push([item]);
      this.count = 1;
      return;
    }
    let lo = 0;
    let hi = this.leaves.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const leaf = this.leaves[mid] as E[];
      if (this.compare(leaf[leaf.length - 1] as E, item) < 0) lo = mid + 1;
      else hi = mid;
    }
    const leaf = this.leaves[lo] as E[];
    const slot = lowerBound(leaf, (x) => this.compare(x, item));
    leaf.splice(slot, 0, item);
    this.count += 1;
    if (leaf.length > BTREE_LEAF_MAX) {
      const right = leaf.splice(BTREE_LEAF_SPLIT);
      this.leaves.splice(lo + 1, 0, right);
    }
  }

  remove(item: E): void {
    const pos = this.lowerBoundPos((x) => this.compare(x, item));
    if (pos.leaf >= this.leaves.length) return;
    const leaf = this.leaves[pos.leaf] as E[];
    if (pos.slot >= leaf.length || this.compare(leaf[pos.slot] as E, item) !== 0) return;
    leaf.splice(pos.slot, 1);
    this.count -= 1;
    if (leaf.length === 0) {
      this.leaves.splice(pos.leaf, 1);
      return;
    }
    if (leaf.length < BTREE_LEAF_MIN) {
      if (pos.leaf + 1 < this.leaves.length) {
        const next = this.leaves[pos.leaf + 1] as E[];
        if (leaf.length + next.length <= BTREE_LEAF_MAX) {
          leaf.push(...next);
          this.leaves.splice(pos.leaf + 1, 1);
        }
      } else if (pos.leaf > 0) {
        const prev = this.leaves[pos.leaf - 1] as E[];
        if (prev.length + leaf.length <= BTREE_LEAF_MAX) {
          prev.push(...leaf);
          this.leaves.splice(pos.leaf, 1);
        }
      }
    }
  }

  forEachAsc(from: BTreePos, to: BTreePos, visit: (item: E) => boolean): void {
    if (comparePos(from, to) >= 0) return;
    let leafIdx = from.leaf;
    let slot = from.slot;
    while (leafIdx < this.leaves.length && leafIdx <= to.leaf) {
      const leaf = this.leaves[leafIdx] as E[];
      const end = leafIdx === to.leaf ? to.slot : leaf.length;
      for (let j = slot; j < end; j++) {
        if (!visit(leaf[j] as E)) return;
      }
      leafIdx += 1;
      slot = 0;
    }
  }

  forEachDesc(from: BTreePos, to: BTreePos, visit: (item: E) => boolean): void {
    if (comparePos(from, to) >= 0) return;
    let leafIdx = to.slot > 0 ? to.leaf : to.leaf - 1;
    let slot = to.slot > 0 ? to.slot - 1 : (this.leaves[leafIdx] as E[]).length - 1;
    while (leafIdx >= from.leaf) {
      const leaf = this.leaves[leafIdx] as E[];
      const minSlot = leafIdx === from.leaf ? from.slot : 0;
      for (let j = slot; j >= minSlot; j--) {
        if (!visit(leaf[j] as E)) return;
      }
      leafIdx -= 1;
      if (leafIdx >= from.leaf) slot = (this.leaves[leafIdx] as E[]).length - 1;
    }
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameRow(a: PodRow, b: PodRow): boolean {
  if (a.key !== b.key || a.by !== b.by || a.to !== b.to || a.at !== b.at || a.cid !== b.cid || a.pending !== b.pending) {
    return false;
  }
  return sameBytes(encode(a.body), encode(b.body));
}

/**
 * Materialized current-winner table with `O(log N)` incremental single-path updates
 * and `O(log N + K)` contiguous binary-search range scans over primary `(at, cid)`
 * and declared secondary field indexes. Holds zero tombstones or historical versions.
 */
export class PodRangeTable {
  private readonly rows = new Map<string, PodRow>();
  private readonly primary = new SortedBTree<PrimaryEntry>(comparePrimaryAsc);
  private readonly defs = new Map<string, PodIndexDef>();
  private readonly secondary = new Map<string, SortedBTree<SecondaryEntry>>();

  constructor(indexes: Readonly<Record<string, PodIndexDef>> = {}) {
    this.ensureIndexes(indexes);
  }

  get size(): number {
    return this.rows.size;
  }

  indexNames(): readonly string[] {
    return [...this.defs.keys()].sort();
  }

  /** Registers any newly declared secondary indexes and populates them from current live rows once. */
  ensureIndexes(indexes: Readonly<Record<string, PodIndexDef>>): void {
    for (const [name, def] of Object.entries(indexes)) {
      const existing = this.defs.get(name);
      if (existing && existing.field === def.field && existing.kind === def.kind) continue;
      this.defs.set(name, def);
      const list: SecondaryEntry[] = [];
      for (const [id, row] of this.rows) {
        const val = extractIndexKey(row.body, def);
        if (val !== undefined) list.push({ val, at: row.at, cid: row.cid ?? "", id });
      }
      list.sort(compareSecondaryAsc);
      const tree = new SortedBTree<SecondaryEntry>(compareSecondaryAsc);
      tree.loadSorted(list);
      this.secondary.set(name, tree);
    }
  }

  private rowId(by: string, key: string): string {
    return `${by}\u0000${key}`;
  }

  get(by: string, key: string): PodRow | undefined {
    return this.rows.get(this.rowId(by, key));
  }

  getByKey(key: string, filter?: { readonly by?: string; readonly to?: string }): PodRow | undefined {
    if (filter?.by !== undefined) {
      const exact = this.get(filter.by, key);
      return exact && (filter.to === undefined || exact.to === filter.to) ? exact : undefined;
    }
    let best: PodRow | undefined;
    for (const row of this.rows.values()) {
      if (row.key !== key) continue;
      if (filter?.to !== undefined && row.to !== filter.to) continue;
      if (!best || row.at > best.at || (row.at === best.at && compareCid(row.cid ?? "", best.cid ?? "") > 0)) {
        best = row;
      }
    }
    return best;
  }

  /** Inserts or replaces a live winning row in `O(log N)`. Returns `true` if table state changed. */
  upsert(row: PodRow): boolean {
    const id = this.rowId(row.by, row.key);
    const prev = this.rows.get(id);
    if (prev && sameRow(prev, row)) return false;
    if (prev) this.unindex(id, prev);
    this.rows.set(id, row);
    this.primary.insert({ at: row.at, cid: row.cid ?? "", id });
    for (const [name, def] of this.defs) {
      const val = extractIndexKey(row.body, def);
      if (val !== undefined) {
        this.secondary.get(name)?.insert({ val, at: row.at, cid: row.cid ?? "", id });
      }
    }
    return true;
  }

  /** Deletes a row by `(by, key)` in `O(log N)` when its path becomes a tombstone. Returns `true` if removed. */
  delete(by: string, key: string): boolean {
    const id = this.rowId(by, key);
    const prev = this.rows.get(id);
    if (!prev) return false;
    this.unindex(id, prev);
    this.rows.delete(id);
    return true;
  }

  clear(): boolean {
    if (this.rows.size === 0) return false;
    this.rows.clear();
    this.primary.clear();
    for (const tree of this.secondary.values()) tree.clear();
    return true;
  }

  private unindex(id: string, row: PodRow): void {
    this.primary.remove({ at: row.at, cid: row.cid ?? "", id });
    for (const [name, def] of this.defs) {
      const val = extractIndexKey(row.body, def);
      if (val !== undefined) {
        this.secondary.get(name)?.remove({ val, at: row.at, cid: row.cid ?? "", id });
      }
    }
  }

  /** Executes a contiguous range scan over either a secondary index (`q.where`) or primary `(at, cid)`. */
  query(q: PodTableQuery = {}): PodRow[] {
    if (q.key !== undefined && q.by !== undefined && q.where === undefined) {
      const one = this.get(q.by, q.key);
      if (!one || !this.matchesRowFilter(one, q)) return [];
      return q.limit !== undefined && q.limit <= 0 ? [] : [one];
    }
    if (q.where !== undefined) {
      return this.scanSecondary(q.where, q);
    }
    return this.scanPrimary(q);
  }

  private matchesRowFilter(row: PodRow, q: PodTableQuery): boolean {
    if (q.by !== undefined && row.by !== q.by) return false;
    if (q.to !== undefined && row.to !== q.to) return false;
    if (q.key !== undefined && row.key !== q.key) return false;
    if (q.since !== undefined && row.at < q.since) return false;
    if (q.until !== undefined && row.at >= q.until) return false;
    return true;
  }

  private scanPrimary(q: PodTableQuery): PodRow[] {
    const limit = q.limit !== undefined ? Math.max(0, q.limit) : Number.POSITIVE_INFINITY;
    if (limit === 0 || this.primary.length === 0) return [];
    const order = q.order ?? "desc";
    const since = q.since;
    const until = q.until;
    const startPos = since !== undefined ? this.primary.lowerBoundPos((e) => (e.at < since ? -1 : 0)) : this.primary.startPos();
    const endPos = until !== undefined ? this.primary.lowerBoundPos((e) => (e.at < until ? -1 : 1)) : this.primary.endPos();
    if (comparePos(startPos, endPos) >= 0) return [];

    const cursor = parseCursor(q.after);
    const out: PodRow[] = [];
    const visit = (entry: PrimaryEntry): boolean => {
      const row = this.rows.get(entry.id);
      if (row && this.matchesRowFilter(row, q)) {
        out.push(row);
        return out.length < limit;
      }
      return true;
    };
    if (order === "asc") {
      let from = startPos;
      if (cursor) {
        const afterPos = this.primary.upperBoundPos((e) => comparePrimaryAsc(e, cursor));
        if (comparePos(afterPos, from) > 0) from = afterPos;
      }
      this.primary.forEachAsc(from, endPos, visit);
    } else {
      let to = endPos;
      if (cursor) {
        const beforePos = this.primary.lowerBoundPos((e) => comparePrimaryAsc(e, cursor));
        if (comparePos(beforePos, to) < 0) to = beforePos;
      }
      this.primary.forEachDesc(startPos, to, visit);
    }
    return out;
  }

  private scanSecondary(range: PodIndexRange, q: PodTableQuery): PodRow[] {
    const def = this.defs.get(range.index);
    const tree = this.secondary.get(range.index);
    const limit = q.limit !== undefined ? Math.max(0, q.limit) : Number.POSITIVE_INFINITY;
    if (!def || !tree || tree.length === 0 || limit === 0) return [];

    let loVal: number | string | undefined = range.eq !== undefined ? range.eq : (range.gte ?? range.gt);
    let loInclusive = range.eq !== undefined || range.gte !== undefined || range.gt === undefined;
    let hiVal: number | string | undefined = range.eq !== undefined ? range.eq : (range.lte ?? range.lt);
    let hiInclusive = range.eq !== undefined || range.lte !== undefined;

    if (def.kind === "string" && range.prefix !== undefined) {
      const pLo = range.prefix;
      const pHi = `${range.prefix}\uffff`;
      if (loVal === undefined || compareScalar(pLo, loVal) > 0) {
        loVal = pLo;
        loInclusive = true;
      }
      if (hiVal === undefined || compareScalar(pHi, hiVal) < 0) {
        hiVal = pHi;
        hiInclusive = true;
      }
    }

    const startPos =
      loVal === undefined
        ? tree.startPos()
        : loInclusive
          ? tree.lowerBoundPos((e) => compareScalar(e.val, loVal))
          : tree.upperBoundPos((e) => compareScalar(e.val, loVal));
    const endPos =
      hiVal === undefined
        ? tree.endPos()
        : hiInclusive
          ? tree.upperBoundPos((e) => compareScalar(e.val, hiVal))
          : tree.lowerBoundPos((e) => compareScalar(e.val, hiVal));
    if (comparePos(startPos, endPos) >= 0) return [];

    const order = q.order ?? "asc";
    const cursor = parseCursor(q.after);
    const cursorEntry: SecondaryEntry | undefined =
      cursor && cursor.v !== undefined ? { val: cursor.v, at: cursor.at, cid: cursor.cid, id: cursor.id } : undefined;

    const out: PodRow[] = [];
    const visit = (entry: SecondaryEntry): boolean => {
      if (range.prefix !== undefined && typeof entry.val === "string" && !entry.val.startsWith(range.prefix)) return true;
      const row = this.rows.get(entry.id);
      if (row && this.matchesRowFilter(row, q)) {
        out.push(row);
        return out.length < limit;
      }
      return true;
    };
    if (order === "asc") {
      let from = startPos;
      if (cursorEntry) {
        const afterPos = tree.upperBoundPos((e) => compareSecondaryAsc(e, cursorEntry));
        if (comparePos(afterPos, from) > 0) from = afterPos;
      }
      tree.forEachAsc(from, endPos, visit);
    } else {
      let to = endPos;
      if (cursorEntry) {
        const beforePos = tree.lowerBoundPos((e) => compareSecondaryAsc(e, cursorEntry));
        if (comparePos(beforePos, to) < 0) to = beforePos;
      }
      tree.forEachDesc(startPos, to, visit);
    }
    return out;
  }
}

/**
 * State-based CRDT row metadata modeled after `cr-sqlite` CLSet:
 * - Odd `cl` (`1, 3, 5...`): row is alive (`body` holds active columns).
 * - Even `cl` (`2, 4, 6...`): row is deleted (tombstone; `body` is empty).
 * - Within the same odd `cl`, each column merges independently by `cols[col]` version,
 *   breaking ties deterministically by encoded DRISL bytes so concurrent offline column edits
 *   across a person's devices never overwrite unrelated columns.
 */
export interface CausalRow {
  readonly key: string;
  readonly cl: number;
  readonly at: number;
  readonly cols: Readonly<Record<string, number>>;
  readonly body: ValueMap;
}

export function isCausalRowAlive(row: CausalRow): boolean {
  return row.cl > 0 && row.cl % 2 === 1;
}

function compareValueTieBreak(a: Value | undefined, b: Value | undefined): number {
  if (a === undefined && b === undefined) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  const ba = encode(a);
  const bb = encode(b);
  const len = Math.min(ba.byteLength, bb.byteLength);
  for (let i = 0; i < len; i++) {
    const diff = (ba[i] as number) - (bb[i] as number);
    if (diff !== 0) return diff;
  }
  return ba.byteLength - bb.byteLength;
}

/** Applies a local upsert to `prev` (creating at `cl = 1`, resurrecting even `cl` to `cl + 1`, or bumping changed columns). */
export function writeCausalRow(prev: CausalRow | undefined, key: string, body: ValueMap, at: number): CausalRow {
  if (!prev) {
    const cols: Record<string, number> = {};
    for (const k of Object.keys(body)) cols[k] = 1;
    return { key, cl: 1, at, cols, body: { ...body } };
  }
  if (!isCausalRowAlive(prev)) {
    const cols: Record<string, number> = {};
    for (const k of Object.keys(body)) cols[k] = 1;
    return { key, cl: prev.cl + 1, at: Math.max(at, prev.at + 1), cols, body: { ...body } };
  }
  const allCols = new Set<string>([...Object.keys(prev.cols), ...Object.keys(prev.body), ...Object.keys(body)]);
  const nextCols: Record<string, number> = {};
  const nextBody: ValueMap = {};
  for (const col of allCols) {
    const had = Object.hasOwn(prev.body, col);
    const has = Object.hasOwn(body, col);
    const oldVer = prev.cols[col] ?? (had ? 1 : 0);
    if (has) {
      const nextVal = body[col] as Value;
      nextBody[col] = nextVal;
      nextCols[col] = !had || compareValueTieBreak(prev.body[col], nextVal) !== 0 ? oldVer + 1 : oldVer;
    } else if (had) {
      nextCols[col] = oldVer + 1;
    } else {
      nextCols[col] = oldVer;
    }
  }
  return { key, cl: prev.cl, at: Math.max(at, prev.at + 1), cols: nextCols, body: nextBody };
}

/** Marks `prev` deleted with an even `cl` tombstone. */
export function deleteCausalRow(prev: CausalRow | undefined, key: string, at: number): CausalRow {
  if (!prev) return { key, cl: 2, at, cols: {}, body: {} };
  if (!isCausalRowAlive(prev)) return prev;
  return { key, cl: prev.cl + 1, at: Math.max(at, prev.at + 1), cols: {}, body: {} };
}

function normalizeCausalRow(row: CausalRow): CausalRow {
  if (!isCausalRowAlive(row)) {
    return { key: row.key, cl: row.cl, at: row.at, cols: {}, body: {} };
  }
  let needsCols = false;
  for (const col of Object.keys(row.body)) {
    if (!Object.hasOwn(row.cols, col)) {
      needsCols = true;
      break;
    }
  }
  if (!needsCols) return row;
  const cols: Record<string, number> = { ...row.cols };
  for (const col of Object.keys(row.body)) {
    if (!Object.hasOwn(cols, col)) cols[col] = 1;
  }
  return { key: row.key, cl: row.cl, at: row.at, cols, body: row.body };
}

/** Deterministic associative, commutative, idempotent merge of two `CausalRow` states for the same `key`. */
export function mergeCausalRow(a: CausalRow, b: CausalRow): CausalRow {
  if (a.cl !== b.cl) return normalizeCausalRow(a.cl > b.cl ? a : b);
  if (!isCausalRowAlive(a)) {
    return { key: a.key, cl: a.cl, at: Math.max(a.at, b.at), cols: {}, body: {} };
  }
  const cols = new Set<string>([...Object.keys(a.cols), ...Object.keys(b.cols), ...Object.keys(a.body), ...Object.keys(b.body)]);
  const mergedCols: Record<string, number> = {};
  const mergedBody: ValueMap = {};
  for (const col of [...cols].sort()) {
    const va = a.cols[col] ?? (Object.hasOwn(a.body, col) ? 1 : 0);
    const vb = b.cols[col] ?? (Object.hasOwn(b.body, col) ? 1 : 0);
    const pickA = va !== vb ? va > vb : compareValueTieBreak(a.body[col], b.body[col]) >= 0;
    mergedCols[col] = Math.max(va, vb);
    const chosen = pickA ? a.body : b.body;
    if (Object.hasOwn(chosen, col)) {
      mergedBody[col] = chosen[col] as Value;
    }
  }
  return { key: a.key, cl: a.cl, at: Math.max(a.at, b.at), cols: mergedCols, body: mergedBody };
}

/** Merges two `CausalRow` maps across replicas. */
export function mergeCausalTables(
  a: Readonly<Record<string, CausalRow>>,
  b: Readonly<Record<string, CausalRow>>,
): Record<string, CausalRow> {
  const out: Record<string, CausalRow> = {};
  for (const [key, row] of Object.entries(a)) {
    out[key] = normalizeCausalRow(row);
  }
  for (const [key, row] of Object.entries(b)) {
    const held = out[key];
    out[key] = held ? mergeCausalRow(held, row) : normalizeCausalRow(row);
  }
  return out;
}
