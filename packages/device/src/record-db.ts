// Where the device's record store keeps what it holds between visits
// (records.ts). The store works on a copy in memory and writes each change
// through to one of these: IndexedDB in a browser, plain memory elsewhere (a
// test, a page whose browser gives it no storage).
//
// Three kinds of things are kept: record headers, as the bytes that were
// signed, each with how its delivery stands; bodies, by their CID; and the
// sets this device has read from its host in full, or begun to (sync.ts).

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
}

/** A set of records read from the host in full, or begun to, named as a query names it. */
export interface StoredSet {
  readonly id: string;
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
  /** When this device and the host last agreed on it, in milliseconds; with `from`, when its reading last kept a page. */
  readonly syncedAt: number;
  /**
   * A first reading that has not reached the set's end: the cursor of its
   * next page (`next` of zu-recs). The set is not read yet; its reading goes
   * on from here.
   */
  readonly from?: string;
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
  /** Every header and every set. Bodies are read one by one, when a query gives them out. */
  load(): Promise<{ records: StoredRecord[]; sets: StoredSet[] }>;
  putRecord(record: StoredRecord): Promise<void>;
  /**
   * Keeps the headers and bodies of a batch and discards the bodies it drops, as one change: it resolves once all
   * of it is kept, and when it rejects none of it is.
   */
  putAll(batch: StoredBatch): Promise<void>;
  deleteRecord(cid: string): Promise<void>;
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
  watch(changed: (cids: readonly string[]) => void): () => void;
  close(): void;
}

export class MemoryDb implements RecordDb {
  private readonly records = new Map<string, StoredRecord>();
  private readonly bodies = new Map<string, Uint8Array>();
  private readonly sets = new Map<string, StoredSet>();

  async load(): Promise<{ records: StoredRecord[]; sets: StoredSet[] }> {
    return { records: [...this.records.values()], sets: [...this.sets.values()] };
  }
  async putRecord(record: StoredRecord): Promise<void> {
    this.records.set(record.cid, record);
  }
  async putAll(batch: StoredBatch): Promise<void> {
    for (const [cid, bytes] of batch.bodies) this.bodies.set(cid, bytes);
    for (const cid of batch.dropped) this.bodies.delete(cid);
    for (const record of batch.records) this.records.set(record.cid, record);
  }
  async deleteRecord(cid: string): Promise<void> {
    this.records.delete(cid);
  }
  async record(cid: string): Promise<StoredRecord | undefined> {
    return this.records.get(cid);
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
export class IndexedDb implements RecordDb {
  private readonly db: Promise<IDBDatabase>;
  private readonly channel: BroadcastChannel | undefined;

  constructor(name: string) {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: "cid" });
      if (!db.objectStoreNames.contains(BODIES)) db.createObjectStore(BODIES);
      if (!db.objectStoreNames.contains(SETS)) db.createObjectStore(SETS, { keyPath: "id" });
    };
    // Another page deleting or upgrading this database waits until every connection to it is closed. This one
    // closes when asked, so that a page left open cannot hold every later open of the database up for good.
    this.db = done(open).then((db) => {
      db.onversionchange = () => db.close();
      return db;
    });
    this.channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`pol-records:${name}`) : undefined;
  }

  private async store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.db).transaction(name, mode).objectStore(name);
  }

  async load(): Promise<{ records: StoredRecord[]; sets: StoredSet[] }> {
    const [records, sets] = await Promise.all([
      done((await this.store(RECORDS, "readonly")).getAll() as IDBRequest<StoredRecord[]>),
      done((await this.store(SETS, "readonly")).getAll() as IDBRequest<StoredSet[]>),
    ]);
    return { records, sets };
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
    if (batch.records.length > 0) this.channel?.postMessage(batch.records.map((record) => record.cid));
  }
  async deleteRecord(cid: string): Promise<void> {
    await done((await this.store(RECORDS, "readwrite")).delete(cid));
    this.channel?.postMessage(cid);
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
  watch(changed: (cids: readonly string[]) => void): () => void {
    const channel = this.channel;
    if (!channel) return () => {};
    const heard = (event: MessageEvent): void => {
      const data: unknown = event.data;
      if (typeof data === "string") changed([data]);
      else if (Array.isArray(data) && data.every((cid) => typeof cid === "string")) changed(data);
    };
    channel.addEventListener("message", heard);
    return () => channel.removeEventListener("message", heard);
  }
  close(): void {
    this.channel?.close();
    void this.db.then(
      (db) => db.close(),
      () => undefined,
    );
  }
}

/** The database for a `keep` setting: "indexeddb", "memory", or "auto" for IndexedDB where the page has it. */
export function openRecordDb(keep: string, name: string): RecordDb {
  const has = typeof indexedDB !== "undefined";
  if (keep === "memory" || (keep === "auto" && !has)) return new MemoryDb();
  if (keep !== "indexeddb" && keep !== "auto") throw new RangeError(`keep is auto, indexeddb or memory, not ${keep}`);
  if (!has) throw new RangeError("this page has no IndexedDB to keep records in");
  return new IndexedDb(name);
}
