// Where the device's record store keeps what it holds between visits
// (records.ts). The store works on a copy in memory and writes each change
// through to one of these: IndexedDB in a browser, plain memory elsewhere (a
// test, a page whose browser gives it no storage).
//
// Three kinds of things are kept: record headers, as the bytes that were
// signed, each with how its delivery stands; bodies, by their CID; and the
// sets this device has read from its host in full (sync.ts); beside them,
// one row for each city's log this device follows: how far it has read it.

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

/** A set of records read from the host in full, named as a query names it. */
export interface StoredSet {
  readonly id: string;
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
  /** When this device and the host last agreed on it, in milliseconds. */
  readonly syncedAt: number;
  /** The city's log keeps this set in line (sync.ts): it is in line as far as that log's row says. */
  readonly logged?: boolean;
  /** With `logged`: when the set was last read in full or compared with the host's. */
  readonly comparedAt?: number;
  /**
   * Only in the row of a city's log (`logRowId`, `to` the city; sync.ts): the
   * highest number of the log this device has taken, written as pol-log
   * writes it. `syncedAt` is when a reading last reached the log's end.
   */
  readonly seq?: string;
  /**
   * Only in that row: "growing", every record of the log from its start up
   * to `seq` is here; "whole", that, and a reading has reached the log's end.
   */
  readonly copy?: "growing" | "whole";
  /** Only in that row: the city's public classes the copy was made for. */
  readonly classes?: readonly string[];
}

const LOG_ROW = "log|";

/** The id of the row that says how far this device has read a city's log. A set's id never starts so. */
export const logRowId = (city: string): string => `${LOG_ROW}${city}`;

export const isLogRow = (id: string): boolean => id.startsWith(LOG_ROW);

export interface RecordDb {
  /** Every header and every set. Bodies are read one by one, when a query gives them out. */
  load(): Promise<{ records: StoredRecord[]; sets: StoredSet[] }>;
  putRecord(record: StoredRecord): Promise<void>;
  deleteRecord(cid: string): Promise<void>;
  /** One header, for a record another page of this device has just kept. */
  record(cid: string): Promise<StoredRecord | undefined>;
  putBody(cid: string, bytes: Uint8Array): Promise<void>;
  body(cid: string): Promise<Uint8Array | undefined>;
  deleteBody(cid: string): Promise<void>;
  putSet(set: StoredSet): Promise<void>;
  /** Tells of records that another page on this device kept or dropped. Returns the way to stop. */
  watch(changed: (cid: string) => void): () => void;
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
  async deleteBody(cid: string): Promise<void> {
    this.bodies.delete(cid);
  }
  async putSet(set: StoredSet): Promise<void> {
    this.sets.set(set.id, set);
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
 * tells the others which record it kept or dropped over a BroadcastChannel,
 * so that two open tabs show the same records.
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
    this.db = done(open);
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
  async deleteBody(cid: string): Promise<void> {
    await done((await this.store(BODIES, "readwrite")).delete(cid));
  }
  async putSet(set: StoredSet): Promise<void> {
    await done((await this.store(SETS, "readwrite")).put(set));
  }
  watch(changed: (cid: string) => void): () => void {
    const channel = this.channel;
    if (!channel) return () => {};
    const heard = (event: MessageEvent): void => {
      if (typeof event.data === "string") changed(event.data);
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
