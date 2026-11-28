// Where the device's record store keeps what it holds between visits
// (records.ts). The store works on a copy in memory and writes each change
// through to one of these: IndexedDB in a browser, plain memory elsewhere (a
// test, a page whose browser gives it no storage).
//
// Three kinds of things are kept: record headers, as the bytes that were
// signed, each with how its delivery stands; bodies, by their CID; and the
// sets this device has read from its host in full, or begun to (sync.ts).
//
// A header is kept with what it says beside its bytes (its signer, type, key,
// city, time and body), and the records are indexed by them: the store reads
// the part of the records a question is about, not all of them, and matches a
// record without reading its header (records.ts "What is held in memory").

import { asHeader, Cid, DRISL, decode, type Header, type NegentropyItem } from "@pol/zu";
import { mayKeepOpfs, type OpfsEnv, OpfsRecordDb } from "./opfs-db.ts";

/** A record header as kept. `cid` is its key. */
export interface StoredRecord {
  readonly cid: string;
  /** The DRISL bytes that were signed. */
  readonly header: Uint8Array;
  /**
   * Only for a record written on this device: "pending" until the host has
   * kept it, then gone; "refused:<word>" when the host would not keep it.
   */
  readonly delivery?: string;
  /** When it was put in the queue for the host, for the order of delivery. */
  readonly queued?: number;
  /** What the header says, kept beside its bytes: who signed it, */
  readonly by: string;
  readonly type: string;
  readonly key: string;
  /** the city it is written to ("" for none), */
  readonly to: string;
  readonly at: number | bigint;
  /** and the CID of its body ("" for a removal). */
  readonly body: string;
}

/** What a header says, as it is kept beside the header's bytes. */
export type Columns = Pick<StoredRecord, "by" | "type" | "key" | "to" | "at" | "body">;

export function columnsOf(header: Header): Columns {
  return { by: header.by, type: header.type, key: header.key, to: header.to ?? "", at: header.at, body: header.body?.toString() ?? "" };
}

/**
 * A part of the records, named by what every record of one path shares (its signer, type and key), so that a part
 * holds each of its paths whole. A `type` that ends in "/*" names every type under that prefix. With nothing named
 * it is every record.
 */
export interface Slice {
  readonly by?: string;
  readonly type?: string;
  readonly key?: string;
}

const prefixOf = (type: string): string | undefined => (type.endsWith("/*") ? type.slice(0, -1) : undefined);

/** Whether a kept record is in a part. */
export function inSlice(part: Slice, row: Pick<StoredRecord, "by" | "type" | "key">): boolean {
  if (part.by !== undefined && row.by !== part.by) return false;
  if (part.key !== undefined && row.key !== part.key) return false;
  if (part.type === undefined) return true;
  const prefix = prefixOf(part.type);
  return prefix === undefined ? row.type === part.type : row.type.startsWith(prefix);
}

/** A set of records read from the host in full, or begun to, named as a query names it. */
export interface StoredSet {
  readonly id: string;
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
  readonly since?: number;
  readonly until?: number;
  /** When this device and the host last agreed on it, in milliseconds; with `from`, when its reading last kept a page. */
  readonly syncedAt: number;
  /**
   * A first reading that has not reached the set's end: the cursor of its
   * next page (`next` of zu-recs). The set is not read yet; its reading goes
   * on from here.
   */
  readonly from?: string;
  /** When a query on this device last read from the set, in milliseconds; absent for a set kept before it was told. */
  readonly usedAt?: number;
}

/** What keeping a batch of records changes: all of it is kept, or none of it. */
export interface StoredBatch {
  readonly records: readonly StoredRecord[];
  /** The bodies to keep, each under its CID. */
  readonly bodies: readonly (readonly [cid: string, bytes: Uint8Array])[];
  /** The CIDs of the bodies to discard. */
  readonly dropped: readonly string[];
}

export interface RecordDb {
  /**
   * What the store reads when it opens: the CID of every record kept, every set, and the records written here
   * whose delivery is not settled (waiting for the host, or refused by it). Not the records themselves.
   */
  open(): Promise<{ ids: string[]; sets: StoredSet[]; waiting: StoredRecord[] }>;
  /** The records of these parts, each read from the index that holds it together, in one reading. */
  slices(parts: readonly Slice[]): Promise<StoredRecord[]>;
  /** The records one signer signed with an `at` not before this one: the latest of theirs, and those dated ahead. */
  since(by: string, at: number): Promise<StoredRecord[]>;
  /** The records with these CIDs that are kept. */
  records(cids: readonly string[]): Promise<StoredRecord[]>;
  /** For each of these bodies, the CIDs of the kept records that name it. */
  naming(bodies: readonly string[]): Promise<Map<string, string[]>>;
  putRecord(record: StoredRecord, nowMs?: number): Promise<void>;
  /**
   * Keeps the headers and bodies of a batch and discards the bodies it drops, as one change: it resolves once all
   * of it is kept, and when it rejects none of it is.
   */
  putAll(batch: StoredBatch, nowMs?: number): Promise<void>;
  deleteRecord(cid: string, nowMs?: number): Promise<void>;
  /** One header, for a record another page of this device has just kept. */
  record(cid: string): Promise<StoredRecord | undefined>;
  putBody(cid: string, bytes: Uint8Array): Promise<void>;
  body(cid: string): Promise<Uint8Array | undefined>;
  /** Several bodies read together in a single transaction. */
  getBodies(cids: readonly string[]): Promise<Map<string, Uint8Array>>;
  /** Which of these bodies are kept, without reading their bytes. */
  bodiesHeld(cids: readonly string[]): Promise<Set<string>>;
  deleteBody(cid: string): Promise<void>;
  putSet(set: StoredSet): Promise<void>;
  deleteSet(id: string): Promise<void>;
  /**
   * Tells of records that another page on this device kept or dropped: those of one batch together, a single
   * record alone. Returns the way to stop.
   */
  watch(changed: (cids: readonly string[], removed?: ReadonlyMap<string, StoredRecord>) => void): () => void;
  close(): void;
}

export function parseWatchMessage(data: unknown): { cids: readonly string[]; removed?: ReadonlyMap<string, StoredRecord> } | undefined {
  if (typeof data === "string") return { cids: [data] };
  if (Array.isArray(data) && data.every((cid) => typeof cid === "string")) return { cids: data };
  if (data !== null && typeof data === "object") {
    const msg = data as { cids?: unknown; removed?: unknown };
    if (Array.isArray(msg.cids) && msg.cids.every((cid) => typeof cid === "string")) {
      const map = new Map<string, StoredRecord>();
      if (Array.isArray(msg.removed)) {
        for (const pair of msg.removed) {
          if (Array.isArray(pair) && typeof pair[0] === "string" && pair[1] !== null && typeof pair[1] === "object") {
            map.set(pair[0], pair[1] as StoredRecord);
          }
        }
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

/** Matured future-dated records released into `current`, plus the next remaining release timestamp if any. */
export interface HeldBackRelease {
  readonly released: readonly StoredRecord[];
  readonly nextReleaseAt: number | undefined;
}

/**
 * A `RecordDb` (SQLite in Node or OPFS WASM SQLite in the browser) that maintains
 * its own materialized `current` B-tree and answers paginated range queries,
 * Negentropy item scans, CID existence checks, and cache eviction directly on
 * disk so `RecordClient` opens with zero full-table scans and constant heap.
 */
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
  /**
   * Deletes the records that are in one of the `idle` sets and in none of the `kept` ones, signed by someone other
   * than `keepAuthorDid` and settled (no `delivery`), with the bodies no record names any more.
   */
  forgetSets(idle: readonly SetFilter[], kept: readonly SetFilter[], keepAuthorDid: string, nowMs?: number): Promise<PurgeForeignResult>;
}

/** What names a set's records (StoredSet without its bookkeeping). */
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

/**
 * The shape of the database. 1: headers by CID alone, read whole when the store opened. 2: each header kept with
 * what it says, and indexed by it.
 *
 * A later shape only adds to this one (a store, an index, a field of a row): it keeps every store, index and field
 * this code reads, so this code works on it as it is. A database is therefore opened at the version it is at, and
 * brought up only when that is below this one (`connect`). The step from 1 to 2 was not made this way: a page from
 * before it asks for version 1 by number, and the browser refuses to open a database that is at 2.
 */
const SCHEMA = 2;
const BY_TYPE = "type";
const BY_PATH = "path";
const BY_BODY = "body";
const BY_DELIVERY = "delivery";
const BY_TIME = "time";
/** The indexes of the records, each with the fields it orders them by. A record with no `delivery` is not in that one. */
const INDEXES: readonly (readonly [name: string, keyPath: string | string[]])[] = [
  [BY_TYPE, "type"],
  [BY_PATH, ["by", "type", "key"]],
  [BY_BODY, "body"],
  [BY_DELIVERY, "delivery"],
  // One signer's records in the order of their `at`. An `at` beyond 2^53 is not a key, and such a record is not here.
  [BY_TIME, ["by", "at"]],
];

/**
 * What a kept header says, read from its bytes: for a record kept before the database held it beside them. Nothing
 * for bytes that do not read as a header, or are not the bytes their CID names.
 */
export function readColumns(cid: string, header: Uint8Array): Columns | undefined {
  try {
    const read = asHeader(decode(header));
    if (typeof read === "string" || Cid.of(DRISL, header).toString() !== cid) return undefined;
    return columnsOf(read);
  } catch {
    return undefined;
  }
}

/** Brings a database to this shape, inside the transaction that opens it at a new version. */
function upgrade(db: IDBDatabase, tx: IDBTransaction | null, from: number): void {
  if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: "cid" });
  if (!db.objectStoreNames.contains(BODIES)) db.createObjectStore(BODIES);
  if (!db.objectStoreNames.contains(SETS)) db.createObjectStore(SETS, { keyPath: "id" });
  if (!tx) return;
  const records = tx.objectStore(RECORDS);
  for (const [name, keyPath] of INDEXES) if (!records.indexNames.contains(name)) records.createIndex(name, keyPath);
  if (from < 1 || from >= 2) return;
  // From shape 1: each record is given what its header says, once. One that does not read is left as it is, and
  // is in no index. The rows are read together and written a lot at a time; between two lots a request is waited
  // for, which keeps the upgrade's transaction open and lets the page draw.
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

/** How many records the upgrade from shape 1 fills in before it lets the page have a turn. */
const FILL_LOT = 200;

/**
 * Opens the database as it is kept, and brings it to this code's shape only when it is at an earlier one. A
 * database that a later page brought further is used as it is: it holds everything this code reads (`SCHEMA`).
 */
async function connect(name: string): Promise<IDBDatabase> {
  // With no version named the browser opens what is there at the version it is at, or makes it at version 1.
  const kept = await done(indexedDB.open(name));
  if (kept.version >= SCHEMA) return kept;
  kept.close();
  const open = indexedDB.open(name, SCHEMA);
  open.onupgradeneeded = (event) => upgrade(open.result, open.transaction, event.oldVersion);
  return done(open);
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * IndexedDB, one database per name. Pages of the same origin share it; each
 * tells the others which records it kept or dropped over a BroadcastChannel,
 * so that two open tabs show the same records. A single record is told as its
 * CID, the records of a batch as one list of theirs.
 */
/** The Web Lock a page of this release holds, shared, while it keeps records in IndexedDB under `name`. */
export const idbLockName = (name: string): string => `pol-idb:${name}`;

export class IndexedDb implements RecordDb {
  private readonly db: Promise<IDBDatabase>;
  private readonly channel: BroadcastChannel | undefined;
  private releaseLock: (() => void) | undefined;

  constructor(name: string) {
    if (typeof navigator !== "undefined" && navigator.locks) {
      void navigator.locks
        .request(idbLockName(name), { mode: "shared" }, () => new Promise<void>((release) => (this.releaseLock = release)))
        .catch(() => undefined);
    }
    // Another page deleting or upgrading this database waits until every connection to it is closed. This one
    // closes when asked, so that a page left open cannot hold every later open of the database up for good.
    this.db = connect(name).then((db) => {
      db.onversionchange = () => db.close();
      return db;
    });
    this.channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`pol-records:${name}`) : undefined;
  }

  private async store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.db).transaction(name, mode).objectStore(name);
  }

  async open(): Promise<{ ids: string[]; sets: StoredSet[]; waiting: StoredRecord[] }> {
    const tx = (await this.db).transaction([RECORDS, SETS], "readonly");
    const records = tx.objectStore(RECORDS);
    // The CIDs come from an index, which holds only the records kept with what their header says: bytes that did
    // not read as a header when this database was brought to this shape are in none, and are left alone.
    const [ids, sets, waiting] = await Promise.all([
      done(records.index(BY_TYPE).getAllKeys() as IDBRequest<string[]>),
      done(tx.objectStore(SETS).getAll() as IDBRequest<StoredSet[]>),
      done(records.index(BY_DELIVERY).getAll() as IDBRequest<StoredRecord[]>),
    ]);
    return { ids, sets, waiting };
  }
  async slices(parts: readonly Slice[]): Promise<StoredRecord[]> {
    if (parts.length === 0) return [];
    // One transaction for them all: a page of records that arrive names a path each.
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
      // One signer's records lie together in the path index: all of them, those of a type, those under a prefix
      // of types, or one path. An empty array sorts after every string, so it closes a range of longer keys.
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
    // The range is the index's best cut; what it leaves in beyond the part (a key with no signer named) goes here.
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
    // One transaction over both stores: IndexedDB commits all of its writes or none of them.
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
      // A write that could not be asked for: the ones asked for before it are not kept either.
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

/** Where a device's records are kept: what `chooseRecordDb` settled on. */
export type Backend = "opfs" | "indexeddb" | "memory" | "given";

export interface Chosen {
  readonly db: RecordDb;
  readonly backend: Backend;
  /** Why OPFS SQLite was not used, when it was tried and failed. */
  readonly fellBack?: string;
}

export interface ChooseOptions {
  /** How long OPFS SQLite may take to open, without a word of progress, before IndexedDB is used instead. */
  readonly startMs: number;
  /** Days IndexedDB is kept after its records were moved to OPFS SQLite. */
  readonly keepIndexedDbDays: number;
  /** The browser's parts for OPFS, for a test. */
  readonly opfs?: OpfsEnv;
  /** IndexedDB, for a test; `typeof indexedDB` decides when it is left out. */
  readonly indexedDb?: ((name: string) => RecordDb) | undefined;
}

/**
 * Opens the device's `RecordDb` for `keep`:
 * - `"memory"`: ephemeral in-memory store (visitor mode and unit tests).
 * - `"opfs"`: OPFS WASM SQLite in a worker; fails when the browser cannot keep it.
 * - `"indexeddb"`: IndexedDB.
 * - `"auto"`: OPFS SQLite where the browser's workers can keep it, else IndexedDB, else memory. Whether a worker can
 *   is known only by starting one (`createSyncAccessHandle` is not exposed to the page), so this starts it, and
 *   falls back to IndexedDB when it says it cannot, or cannot open or move the records (idb-migrate.ts), or does not
 *   answer within `startMs` of its last progress. IndexedDB still holds everything then: nothing is lost.
 */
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
