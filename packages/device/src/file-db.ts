// Where the device keeps files between visits (files.ts): IndexedDB in a
// browser, plain memory elsewhere (a test, a page whose browser gives it no
// storage). The bytes and what is known of them are kept apart, so that the
// list can be read at start without reading every file. A file that came from
// the host only to be shown is a copy, and goes again when the copies take
// more room than the device gives them (files.ts `cacheBytes`).

import { idbLockName } from "./record-db.ts";

/** What is known of one kept file. `cid` is its key. */
export interface StoredFile {
  /** The CID of the bytes, with the raw codec, as a string. */
  readonly cid: string;
  readonly size: number;
  /** The media type the app gave when it kept the file. */
  readonly type: string;
  /**
   * Only for a file kept on this device that the host does not have yet:
   * "pending" until the host has it, then gone; "refused:<word>" when the host
   * would not take it.
   */
  readonly delivery?: string;
  /** When it was put in the queue for the host, for the order of uploading. */
  readonly queued?: number;
  /** Host origins that have already accepted this blob, so cross-city reuse queues upload for new cities. */
  readonly sentOrigins?: readonly string[];
  /** Host origins that still need to receive this blob. */
  readonly targetOrigins?: readonly string[];
  /** "copy": fetched from the host to be shown, and fetched again when it is let go. Absent: the person's own, kept. */
  readonly kept?: "copy";
  /** When it was last kept or read on this device, in milliseconds. */
  readonly usedAt?: number;
}

/**
 * Whether a kept file is only a copy of one the host has (`kept: "copy"`). A row from before the field was kept is
 * one when it is as `fetch` wrote them: no delivery, never queued or sent, of no media type.
 */
export function isCopy(file: StoredFile): boolean {
  if (file.delivery !== undefined) return false;
  if (file.kept === "copy") return true;
  return file.sentOrigins === undefined && file.queued === undefined && file.type === "application/octet-stream";
}

export interface FileDb {
  /** What is known of every kept file. The bytes are read one by one. */
  load(): Promise<StoredFile[]>;
  /** Keeps a file: what is known of it and its bytes, together. */
  put(file: StoredFile, bytes: Uint8Array): Promise<void>;
  /** Changes what is known of a kept file (how its upload stands). */
  update(file: StoredFile): Promise<void>;
  file(cid: string): Promise<StoredFile | undefined>;
  bytes(cid: string): Promise<Uint8Array | undefined>;
  /** Lets a kept file go: what is known of it and its bytes, together. */
  remove(cid: string): Promise<void>;
  /** Tells of files that another page on this device kept or changed. Returns the way to stop. */
  watch(changed: (cid: string) => void): () => void;
  close(): void;
}

export class MemoryFileDb implements FileDb {
  private readonly files = new Map<string, StoredFile>();
  private readonly blobs = new Map<string, Uint8Array>();

  async load(): Promise<StoredFile[]> {
    return [...this.files.values()];
  }
  async put(file: StoredFile, bytes: Uint8Array): Promise<void> {
    this.files.set(file.cid, file);
    this.blobs.set(file.cid, bytes);
  }
  async update(file: StoredFile): Promise<void> {
    if (this.files.has(file.cid)) this.files.set(file.cid, file);
  }
  async file(cid: string): Promise<StoredFile | undefined> {
    return this.files.get(cid);
  }
  async bytes(cid: string): Promise<Uint8Array | undefined> {
    return this.blobs.get(cid);
  }
  async remove(cid: string): Promise<void> {
    this.files.delete(cid);
    this.blobs.delete(cid);
  }
  watch(): () => void {
    return () => {};
  }
  close(): void {}
}

const FILES = "files";
const BYTES = "bytes";

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/**
 * IndexedDB, one database per name. Pages of the same origin share it; each
 * tells the others which file it kept or changed over a BroadcastChannel.
 */
export class IndexedFileDb implements FileDb {
  private readonly db: Promise<IDBDatabase>;
  private readonly channel: BroadcastChannel | undefined;
  private releaseLock: (() => void) | undefined;

  constructor(name: string) {
    // While this page keeps files here, another page does not let the database go (kept-names.ts).
    if (typeof navigator !== "undefined" && navigator.locks) {
      void navigator.locks
        .request(idbLockName(name), { mode: "shared" }, () => new Promise<void>((release) => (this.releaseLock = release)))
        .catch(() => undefined);
    }
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES, { keyPath: "cid" });
      if (!db.objectStoreNames.contains(BYTES)) db.createObjectStore(BYTES);
    };
    // Another page deleting or upgrading this database waits until every connection to it is closed. This one
    // closes when asked, so that a page left open cannot hold every later open of the database up for good.
    this.db = done(open).then((db) => {
      db.onversionchange = () => db.close();
      return db;
    });
    this.channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(`pol-files:${name}`) : undefined;
  }

  private async store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.db).transaction(name, mode).objectStore(name);
  }

  async load(): Promise<StoredFile[]> {
    return done((await this.store(FILES, "readonly")).getAll() as IDBRequest<StoredFile[]>);
  }
  async put(file: StoredFile, bytes: Uint8Array): Promise<void> {
    // One transaction: a page that closes halfway keeps both or neither.
    const tx = (await this.db).transaction([FILES, BYTES], "readwrite");
    tx.objectStore(BYTES).put(bytes, file.cid);
    tx.objectStore(FILES).put(file);
    await finished(tx);
    this.channel?.postMessage(file.cid);
  }
  async update(file: StoredFile): Promise<void> {
    await done((await this.store(FILES, "readwrite")).put(file));
    this.channel?.postMessage(file.cid);
  }
  async file(cid: string): Promise<StoredFile | undefined> {
    return done((await this.store(FILES, "readonly")).get(cid) as IDBRequest<StoredFile | undefined>);
  }
  async bytes(cid: string): Promise<Uint8Array | undefined> {
    return done((await this.store(BYTES, "readonly")).get(cid) as IDBRequest<Uint8Array | undefined>);
  }
  async remove(cid: string): Promise<void> {
    const tx = (await this.db).transaction([FILES, BYTES], "readwrite");
    tx.objectStore(BYTES).delete(cid);
    tx.objectStore(FILES).delete(cid);
    await finished(tx);
    this.channel?.postMessage(cid);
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
    this.releaseLock?.();
    void this.db.then(
      (db) => db.close(),
      () => undefined,
    );
  }
}

/** The database for a `keep` setting: "indexeddb", "memory", or "auto" for IndexedDB where the page has it. */
export function openFileDb(keep: string, name: string): FileDb {
  const has = typeof indexedDB !== "undefined";
  if (keep === "memory" || (keep === "auto" && !has)) return new MemoryFileDb();
  if (keep !== "indexeddb" && keep !== "auto") throw new RangeError(`keep is auto, indexeddb or memory, not ${keep}`);
  if (!has) throw new RangeError("this page has no IndexedDB to keep files in");
  return new IndexedFileDb(name);
}
