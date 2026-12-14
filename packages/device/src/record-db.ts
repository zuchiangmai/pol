import type { Source } from "@pol/contract/source";
import { asHeader, Cid, DRISL, decode, type Header, type NegentropyItem } from "@pol/zu";
import { type MultiTabCoordEnv, mayKeepOpfs, type OpfsEnv, OpfsRecordDb } from "./opfs-db.ts";

export const DELTA_INLINE_BODY_CAP_BYTES = 256 * 1024;

export const DELTA_INLINE_RECORD_CAP = 128;

export interface DeltaEnvelope {
  readonly kind: "delta";
  readonly dbEpoch: string;
  readonly seqFrom: number;
  readonly seqTo: number;
  readonly cids: readonly string[];
  readonly records?: readonly StoredRecord[];
  readonly bodies?: readonly (readonly [cid: string, bytes: Uint8Array])[];
  readonly removed?: readonly (readonly [cid: string, record: StoredRecord])[];
  readonly pathWinners?: readonly (readonly [path: string, winnerCid: string | null])[];
  readonly nextHeldBackAt: number | undefined;
  readonly truncated?: true;
  readonly origin?: string;
}

export interface DeltaSinceResult {
  readonly dbEpoch: string;
  readonly currentSeq: number;
  readonly gap: boolean;
  readonly cids: readonly string[];
  readonly records: readonly StoredRecord[];
  readonly bodies: readonly (readonly [cid: string, bytes: Uint8Array])[];
  readonly removed: readonly (readonly [cid: string, record: StoredRecord])[];
  readonly nextHeldBackAt: number | undefined;
  readonly truncated?: true;
}

export interface UnitSnapshotRow {
  readonly unitId: string;
  readonly fingerprint: string;
  readonly version: number;
  readonly readsHash: string;
  readonly dbEpoch: string;
  readonly watermarkSeq: number;
  readonly updatedAt: number;
  readonly payload: Uint8Array;
}

export interface MutationReceipt {
  readonly dbEpoch: string;
  readonly seqFrom: number;
  readonly seqTo: number;
  readonly nextHeldBackAt: number | undefined;
  readonly pathWinners?: readonly (readonly [path: string, winnerCid: string | null])[];
  readonly extraRecords?: readonly StoredRecord[];
  readonly removed?: readonly (readonly [cid: string, record: StoredRecord])[];
  readonly truncated?: true;
}

export interface StoredRecord {
  readonly cid: string;
  readonly header: Uint8Array;
  readonly delivery?: string;
  readonly queued?: number;
  readonly by: string;
  readonly type: string;
  readonly key: string;
  readonly to: string;
  readonly at: number | bigint;
  readonly body: string;
}

export type Columns = Pick<StoredRecord, "by" | "type" | "key" | "to" | "at" | "body">;

export function columnsOf(header: Header): Columns {
  return { by: header.by, type: header.type, key: header.key, to: header.to ?? "", at: header.at, body: header.body?.toString() ?? "" };
}

export interface Slice {
  readonly by?: string;
  readonly type?: string;
  readonly key?: string;
}

const prefixOf = (type: string): string | undefined => (type.endsWith("/*") ? type.slice(0, -1) : undefined);

export function inSlice(part: Slice, row: Pick<StoredRecord, "by" | "type" | "key">): boolean {
  if (part.by !== undefined && row.by !== part.by) return false;
  if (part.key !== undefined && row.key !== part.key) return false;
  if (part.type === undefined) return true;
  const prefix = prefixOf(part.type);
  return prefix === undefined ? row.type === part.type : row.type.startsWith(prefix);
}

export interface StoredSet {
  readonly id: string;
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
  readonly since?: number;
  readonly until?: number;
  readonly syncedAt: number;
  readonly from?: string;
  readonly usedAt?: number;
}

export interface StoredBatch {
  readonly records: readonly StoredRecord[];
  readonly bodies: readonly (readonly [cid: string, bytes: Uint8Array])[];
  readonly dropped: readonly string[];
}

export interface RecordDb {
  open(): Promise<{
    ids: string[];
    sets: StoredSet[];
    waiting: StoredRecord[];
    dbEpoch?: string;
    seq?: number;
    nextHeldBackAt?: number | undefined;
  }>;
  slices(parts: readonly Slice[]): Promise<StoredRecord[]>;
  since(by: string, at: number): Promise<StoredRecord[]>;
  records(cids: readonly string[]): Promise<StoredRecord[]>;
  naming(bodies: readonly string[]): Promise<Map<string, string[]>>;
  putRecord(record: StoredRecord, nowMs?: number): Promise<void>;
  putAll(batch: StoredBatch, nowMs?: number): Promise<void>;
  deleteRecord(cid: string, nowMs?: number): Promise<void>;
  record(cid: string): Promise<StoredRecord | undefined>;
  putBody(cid: string, bytes: Uint8Array): Promise<void>;
  body(cid: string): Promise<Uint8Array | undefined>;
  getBodies(cids: readonly string[]): Promise<Map<string, Uint8Array>>;
  bodiesHeld(cids: readonly string[]): Promise<Set<string>>;
  deleteBody(cid: string): Promise<void>;
  putSet(set: StoredSet): Promise<void>;
  deleteSet(id: string): Promise<void>;
  watch(changed: (cids: readonly string[], removed?: ReadonlyMap<string, StoredRecord>, delta?: DeltaEnvelope) => void): () => void;
  close(): void;
  closeAsync?(): Promise<void>;
}

export function parseWatchMessage(data: unknown):
  | {
      cids: readonly string[];
      removed?: ReadonlyMap<string, StoredRecord>;
      delta?: DeltaEnvelope;
    }
  | undefined {
  if (typeof data === "string") return { cids: [data] };
  if (Array.isArray(data) && data.every((cid) => typeof cid === "string")) return { cids: data };
  if (data !== null && typeof data === "object") {
    const msg = data as {
      kind?: unknown;
      dbEpoch?: unknown;
      seqFrom?: unknown;
      seqTo?: unknown;
      cids?: unknown;
      removed?: unknown;
    };
    if (Array.isArray(msg.cids) && msg.cids.every((cid) => typeof cid === "string")) {
      const map = new Map<string, StoredRecord>();
      if (Array.isArray(msg.removed)) {
        for (const pair of msg.removed) {
          if (Array.isArray(pair) && typeof pair[0] === "string" && pair[1] !== null && typeof pair[1] === "object") {
            map.set(pair[0], pair[1] as StoredRecord);
          }
        }
      }
      if (msg.kind === "delta" && typeof msg.dbEpoch === "string" && typeof msg.seqFrom === "number" && typeof msg.seqTo === "number") {
        const delta = data as DeltaEnvelope;
        return { cids: delta.cids, ...(map.size > 0 ? { removed: map } : {}), delta };
      }
      return map.size > 0 ? { cids: msg.cids, removed: map } : { cids: msg.cids };
    }
  }
  return undefined;
}

export interface PagedCursor {
  readonly at: bigint;
  readonly cidBytes: Uint8Array;
}

export interface PagedQuery {
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
  readonly key?: string;
  readonly since?: number | bigint;
  readonly until?: number | bigint;
  readonly cursor?: PagedCursor;
  readonly limit?: number;
  readonly nowMs: number;
}

export interface PurgeForeignResult {
  readonly removed: readonly StoredRecord[];
  readonly droppedBodies: readonly string[];
  readonly deletedSetIds: readonly string[];
}

export interface HeldBackRelease {
  readonly released: readonly StoredRecord[];
  readonly nextReleaseAt: number | undefined;
}

export interface PagedRecordDb extends RecordDb {
  readonly paged: true;
  hasSync?(cid: string): boolean;
  hasCids(cids: readonly string[]): Promise<Set<string>>;
  queryCurrentPage(q: PagedQuery): Promise<StoredRecord[]>;
  queryAllPage(q: PagedQuery): Promise<StoredRecord[]>;
  negentropyItems(filter: {
    readonly by?: string;
    readonly to?: string;
    readonly type?: string;
    readonly since?: number | bigint;
    readonly until?: number | bigint;
  }): Promise<NegentropyItem[]>;
  nextHeldBackReleaseAt(): Promise<number | undefined>;
  releaseHeldBack(nowMs: number): Promise<HeldBackRelease>;
  purgeForeign(cityDid: string, keepAuthorDid: string, nowMs?: number): Promise<PurgeForeignResult>;
  forgetSets(idle: readonly SetFilter[], kept: readonly SetFilter[], keepAuthorDid: string, nowMs?: number): Promise<PurgeForeignResult>;
  deltaSince?(fromSeq: number): Promise<DeltaSinceResult>;
  lastReceipt?(): MutationReceipt | undefined;
  getUnitSnapshot?(unitId: string): Promise<UnitSnapshotRow | undefined>;
  putUnitSnapshot?(row: UnitSnapshotRow): Promise<boolean>;
  deleteUnitSnapshot?(unitId: string): Promise<void>;
  recoverViews?(): Promise<void>;
  listSets?(): Promise<StoredSet[]>;
  readonly leadsSource?: Source<boolean>;
  readonly coordEnv?: MultiTabCoordEnv;
}

export type SetFilter = Pick<StoredSet, "by" | "to" | "type" | "since" | "until">;

export function isPagedRecordDb(db: RecordDb): db is PagedRecordDb {
  return "paged" in db && db.paged === true;
}

export class MemoryDb implements RecordDb {
  private readonly rows = new Map<string, StoredRecord>();
  private readonly bodies = new Map<string, Uint8Array>();
  private readonly sets = new Map<string, StoredSet>();

  /** How many records were read out of this database, for a test to say how much a piece of work read. */
  read = 0;

  private give(rows: StoredRecord[]): StoredRecord[] {
    this.read += rows.length;
    return rows;
  }
  async open(): Promise<{ ids: string[]; sets: StoredSet[]; waiting: StoredRecord[] }> {
    const waiting = [...this.rows.values()].filter((r) => r.delivery !== undefined);
    return { ids: [...this.rows.keys()], sets: [...this.sets.values()], waiting: this.give(waiting) };
  }
  async slices(parts: readonly Slice[]): Promise<StoredRecord[]> {
    return this.give([...this.rows.values()].filter((r) => parts.some((part) => inSlice(part, r))));
  }
  async since(by: string, at: number): Promise<StoredRecord[]> {
    return this.give([...this.rows.values()].filter((r) => r.by === by && BigInt(r.at) >= BigInt(at)));
  }
  async records(cids: readonly string[]): Promise<StoredRecord[]> {
    return this.give(cids.flatMap((cid) => this.rows.get(cid) ?? []));
  }
  async naming(bodies: readonly string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>(bodies.map((body) => [body, []]));
    for (const r of this.rows.values()) out.get(r.body)?.push(r.cid);
    return out;
  }
  async putRecord(record: StoredRecord): Promise<void> {
    this.rows.set(record.cid, record);
  }
  async putAll(batch: StoredBatch): Promise<void> {
    for (const [cid, bytes] of batch.bodies) this.bodies.set(cid, bytes);
    for (const cid of batch.dropped) this.bodies.delete(cid);
    for (const record of batch.records) this.rows.set(record.cid, record);
  }
  async deleteRecord(cid: string): Promise<void> {
    this.rows.delete(cid);
  }
  async record(cid: string): Promise<StoredRecord | undefined> {
    return this.rows.get(cid);
  }
  async putBody(cid: string, bytes: Uint8Array): Promise<void> {
    this.bodies.set(cid, bytes);
  }
  async body(cid: string): Promise<Uint8Array | undefined> {
    return this.bodies.get(cid);
  }
  async getBodies(cids: readonly string[]): Promise<Map<string, Uint8Array>> {
    const out = new Map<string, Uint8Array>();
    for (const cid of cids) {
      const bytes = this.bodies.get(cid);
      if (bytes !== undefined) out.set(cid, bytes);
    }
    return out;
  }
  async bodiesHeld(cids: readonly string[]): Promise<Set<string>> {
    return new Set(cids.filter((cid) => this.bodies.has(cid)));
  }
  async deleteBody(cid: string): Promise<void> {
    this.bodies.delete(cid);
  }
  async putSet(set: StoredSet): Promise<void> {
    this.sets.set(set.id, set);
  }
  async deleteSet(id: string): Promise<void> {
    this.sets.delete(id);
  }
  watch(): () => void {
    return () => {};
  }
  close(): void {}
}

const RECORDS = "records";
const BODIES = "bodies";
const SETS = "sets";

const SCHEMA = 2;
const BY_TYPE = "type";
const BY_PATH = "path";
const BY_BODY = "body";
const BY_DELIVERY = "delivery";
const BY_TIME = "time";
const INDEXES: readonly (readonly [name: string, keyPath: string | string[]])[] = [
  [BY_TYPE, "type"],
  [BY_PATH, ["by", "type", "key"]],
  [BY_BODY, "body"],
  [BY_DELIVERY, "delivery"],
  [BY_TIME, ["by", "at"]],
];

export function readColumns(cid: string, header: Uint8Array): Columns | undefined {
  try {
    const read = asHeader(decode(header));
    if (typeof read === "string" || Cid.of(DRISL, header).toString() !== cid) return undefined;
    return columnsOf(read);
  } catch {
    return undefined;
  }
}

function upgrade(db: IDBDatabase, tx: IDBTransaction | null, from: number): void {
  if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: "cid" });
  if (!db.objectStoreNames.contains(BODIES)) db.createObjectStore(BODIES);
  if (!db.objectStoreNames.contains(SETS)) db.createObjectStore(SETS, { keyPath: "id" });
  if (!tx) return;
  const records = tx.objectStore(RECORDS);
  for (const [name, keyPath] of INDEXES) if (!records.indexNames.contains(name)) records.createIndex(name, keyPath);
  if (from < 1 || from >= 2) return;
  const all = records.getAll() as IDBRequest<Pick<StoredRecord, "cid" | "header">[]>;
  all.onsuccess = () => {
    const rows = all.result;
    let at = 0;
    const lot = (): void => {
      for (const row of rows.slice(at, at + FILL_LOT)) {
        const columns = readColumns(row.cid, row.header);
        if (columns) records.put({ ...row, ...columns });
      }
      at += FILL_LOT;
      if (at < rows.length) records.count().onsuccess = lot;
    };
    lot();
  };
}

const FILL_LOT = 200;

async function connect(idb: IDBFactory, name: string): Promise<IDBDatabase> {
  const kept = await done(idb.open(name));
  if (kept.version >= SCHEMA) return kept;
  kept.close();
  const open = idb.open(name, SCHEMA);
  open.onupgradeneeded = (event) => upgrade(open.result, open.transaction, event.oldVersion);
  return done(open);
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

export const idbLockName = (name: string): string => `pol-idb:${name}`;

export class IndexedDb implements RecordDb {
  private readonly db: Promise<IDBDatabase>;
  private readonly channel: BroadcastChannel | undefined;
  private releaseLock: (() => void) | undefined;

  constructor(name: string) {
    const idb = indexedDB;
    if (typeof navigator !== "undefined" && navigator.locks) {
      void navigator.locks
        .request(idbLockName(name), { mode: "shared" }, () => new Promise<void>((release) => (this.releaseLock = release)))
        .catch(() => undefined);
    }
    this.db = connect(idb, name).then((db) => {
      db.onversionchange = () => db.close();
      return db;
    });
    this.db.catch(() => undefined);
    this.channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`pol-records:${name}`) : undefined;
  }

  private async store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.db).transaction(name, mode).objectStore(name);
  }

  async open(): Promise<{ ids: string[]; sets: StoredSet[]; waiting: StoredRecord[] }> {
    const tx = (await this.db).transaction([RECORDS, SETS], "readonly");
    const records = tx.objectStore(RECORDS);
    const [ids, sets, waiting] = await Promise.all([
      done(records.index(BY_TYPE).getAllKeys() as IDBRequest<string[]>),
      done(tx.objectStore(SETS).getAll() as IDBRequest<StoredSet[]>),
      done(records.index(BY_DELIVERY).getAll() as IDBRequest<StoredRecord[]>),
    ]);
    return { ids, sets, waiting };
  }
  async slices(parts: readonly Slice[]): Promise<StoredRecord[]> {
    if (parts.length === 0) return [];
    const records = await this.store(RECORDS, "readonly");
    return (await Promise.all(parts.map((part) => this.slice(records, part)))).flat();
  }
  async since(by: string, at: number): Promise<StoredRecord[]> {
    const index = (await this.store(RECORDS, "readonly")).index(BY_TIME);
    return done(index.getAll(IDBKeyRange.bound([by, at], [by, Number.POSITIVE_INFINITY])) as IDBRequest<StoredRecord[]>);
  }
  private async slice(records: IDBObjectStore, part: Slice): Promise<StoredRecord[]> {
    const { by, type, key } = part;
    const prefix = type === undefined ? undefined : prefixOf(type);
    let rows: StoredRecord[];
    if (by !== undefined) {
      const range =
        type === undefined
          ? IDBKeyRange.bound([by], [by, []])
          : prefix !== undefined
            ? IDBKeyRange.bound([by, prefix], [by, `${prefix}\uffff`, []])
            : key !== undefined
              ? IDBKeyRange.only([by, type, key])
              : IDBKeyRange.bound([by, type], [by, type, []]);
      rows = await done(records.index(BY_PATH).getAll(range) as IDBRequest<StoredRecord[]>);
    } else if (type !== undefined) {
      const range = prefix !== undefined ? IDBKeyRange.bound(prefix, `${prefix}\uffff`) : IDBKeyRange.only(type);
      rows = await done(records.index(BY_TYPE).getAll(range) as IDBRequest<StoredRecord[]>);
    } else {
      rows = await done(records.index(BY_TYPE).getAll() as IDBRequest<StoredRecord[]>);
    }
    return key === undefined || (by !== undefined && type !== undefined && prefix === undefined)
      ? rows
      : rows.filter((r) => inSlice(part, r));
  }
  async records(cids: readonly string[]): Promise<StoredRecord[]> {
    const unique = [...new Set(cids)];
    if (unique.length === 0) return [];
    const records = await this.store(RECORDS, "readonly");
    const rows = await Promise.all(unique.map((cid) => done(records.get(cid) as IDBRequest<StoredRecord | undefined>)));
    return rows.filter((row): row is StoredRecord => row !== undefined && typeof row.type === "string");
  }
  async naming(bodies: readonly string[]): Promise<Map<string, string[]>> {
    const unique = [...new Set(bodies)];
    const out = new Map<string, string[]>();
    if (unique.length === 0) return out;
    const index = (await this.store(RECORDS, "readonly")).index(BY_BODY);
    const found = await Promise.all(unique.map((body) => done(index.getAllKeys(IDBKeyRange.only(body)) as IDBRequest<string[]>)));
    for (const [i, body] of unique.entries()) out.set(body, found[i] ?? []);
    return out;
  }
  async putRecord(record: StoredRecord): Promise<void> {
    await done((await this.store(RECORDS, "readwrite")).put(record));
    this.channel?.postMessage(record.cid);
  }
  async putAll(batch: StoredBatch): Promise<void> {
    const tx = (await this.db).transaction([RECORDS, BODIES], "readwrite");
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
    try {
      const bodies = tx.objectStore(BODIES);
      for (const [cid, bytes] of batch.bodies) bodies.put(bytes, cid);
      for (const cid of batch.dropped) bodies.delete(cid);
      const records = tx.objectStore(RECORDS);
      for (const record of batch.records) records.put(record);
    } catch (err) {
      committed.catch(() => undefined);
      tx.abort();
      throw err;
    }
    await committed;
    const cids = new Set(batch.records.map((record) => record.cid));
    if (batch.bodies.length > 0 && this.channel) {
      const coveredBodies = new Set(batch.records.map((record) => record.body).filter((b) => b !== ""));
      const extraBodies = batch.bodies.map(([cid]) => cid).filter((cid) => !coveredBodies.has(cid));
      if (extraBodies.length > 0) {
        const named = await this.naming(extraBodies);
        for (const list of named.values()) {
          for (const cid of list) cids.add(cid);
        }
      }
    }
    if (cids.size > 0) this.channel?.postMessage([...cids]);
  }
  async deleteRecord(cid: string): Promise<void> {
    const prev = this.channel ? await this.record(cid) : undefined;
    await done((await this.store(RECORDS, "readwrite")).delete(cid));
    if (prev) this.channel?.postMessage({ cids: [cid], removed: [[cid, prev]] });
    else this.channel?.postMessage(cid);
  }
  async record(cid: string): Promise<StoredRecord | undefined> {
    return done((await this.store(RECORDS, "readonly")).get(cid) as IDBRequest<StoredRecord | undefined>);
  }
  async putBody(cid: string, bytes: Uint8Array): Promise<void> {
    await done((await this.store(BODIES, "readwrite")).put(bytes, cid));
  }
  async body(cid: string): Promise<Uint8Array | undefined> {
    return done((await this.store(BODIES, "readonly")).get(cid) as IDBRequest<Uint8Array | undefined>);
  }
  async getBodies(cids: readonly string[]): Promise<Map<string, Uint8Array>> {
    const unique = [...new Set(cids)];
    if (unique.length === 0) return new Map();
    const store = await this.store(BODIES, "readonly");
    const values = await Promise.all(unique.map((cid) => done(store.get(cid) as IDBRequest<Uint8Array | undefined>)));
    const out = new Map<string, Uint8Array>();
    unique.forEach((cid, i) => {
      const bytes = values[i];
      if (bytes !== undefined) out.set(cid, bytes);
    });
    return out;
  }
  async bodiesHeld(cids: readonly string[]): Promise<Set<string>> {
    const bodies = await this.store(BODIES, "readonly");
    const keys = await Promise.all(cids.map((cid) => done(bodies.getKey(cid))));
    return new Set(cids.filter((_, i) => keys[i] !== undefined));
  }
  async deleteBody(cid: string): Promise<void> {
    await done((await this.store(BODIES, "readwrite")).delete(cid));
  }
  async putSet(set: StoredSet): Promise<void> {
    await done((await this.store(SETS, "readwrite")).put(set));
  }
  async deleteSet(id: string): Promise<void> {
    await done((await this.store(SETS, "readwrite")).delete(id));
  }
  watch(changed: (cids: readonly string[], removed?: ReadonlyMap<string, StoredRecord>) => void): () => void {
    const channel = this.channel;
    if (!channel) return () => {};
    const heard = (event: MessageEvent): void => {
      const parsed = parseWatchMessage(event.data);
      if (parsed) changed(parsed.cids, parsed.removed);
    };
    channel.addEventListener("message", heard);
    return () => channel.removeEventListener("message", heard);
  }
  close(): void {
    this.channel?.close();
    this.releaseLock?.();
    void this.db.then(
      (db) => db.close(),
      () => undefined,
    );
  }
}

export type Backend = "opfs" | "indexeddb" | "memory" | "given";

export interface Chosen {
  readonly db: RecordDb;
  readonly backend: Backend;
  readonly fellBack?: string;
}

export interface ChooseOptions {
  readonly startMs: number;
  readonly keepIndexedDbDays: number;
  readonly opfs?: OpfsEnv;
  readonly indexedDb?: ((name: string) => RecordDb) | undefined;
}

export async function chooseRecordDb(keep: string, name: string, options: ChooseOptions): Promise<Chosen> {
  const indexed = (): RecordDb | undefined =>
    options.indexedDb?.(name) ?? (typeof indexedDB === "undefined" ? undefined : new IndexedDb(name));
  if (keep === "memory") return { db: new MemoryDb(), backend: "memory" };
  if (keep === "indexeddb") {
    const db = indexed();
    if (!db) throw new RangeError("this page has no IndexedDB to keep records in");
    return { db, backend: "indexeddb" };
  }
  if (keep !== "opfs" && keep !== "auto") throw new RangeError(`keep is auto, opfs, indexeddb or memory, not ${keep}`);
  let fellBack: string | undefined;
  if (options.opfs?.createWorker !== undefined || mayKeepOpfs()) {
    const opfs = new OpfsRecordDb(name, { startMs: options.startMs, keepIndexedDbDays: options.keepIndexedDbDays, ...options.opfs });
    try {
      await opfs.ready();
      return { db: opfs, backend: "opfs" };
    } catch (err) {
      await opfs.closeAsync();
      fellBack = err instanceof Error ? err.message : String(err);
      if (keep === "opfs") throw new RangeError(`this page cannot keep records in OPFS: ${fellBack}`);
    }
  } else if (keep === "opfs") {
    throw new RangeError("this page has no OPFS Worker storage to keep records in");
  }
  const db = indexed();
  if (db) return { db, backend: "indexeddb", ...(fellBack === undefined ? {} : { fellBack }) };
  return { db: new MemoryDb(), backend: "memory", ...(fellBack === undefined ? {} : { fellBack }) };
}
