import { OpfsAuxClient, type OpfsAuxEnv } from "./opfs-aux.ts";
import { mayKeepOpfs, type OpfsChannelLike } from "./opfs-db.ts";
import { idbLockName } from "./record-db.ts";
import {
  IDB_FILE_DIRTY_CID,
  isFileDirtyEntry,
  normalizeStoredFile,
  openExistingIdb,
  type ReconcileFileInput,
  reconcileFilesFromIdbDb,
} from "./sqlite-aux.ts";
import { isPermanentOpfsError } from "./wasm-sqlite.ts";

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

/** Options configuring `IndexedFileDb` fallback behavior. */
export interface IndexedFileDbOptions {
  readonly idb?: IDBFactory | undefined;
  readonly dirtyOnWrite?: boolean | undefined;
}

/**
 * IndexedDB, one database per name. Pages of the same origin share it; each
 * tells the others which file it kept or changed over a BroadcastChannel.
 */
export class IndexedFileDb implements FileDb {
  private readonly db: Promise<IDBDatabase>;
  private readonly channel: BroadcastChannel | undefined;
  private readonly dirtyOnWrite: boolean;
  private releaseLock: (() => void) | undefined;

  constructor(name: string, options: IndexedFileDbOptions = {}) {
    const idb = options.idb ?? indexedDB;
    this.dirtyOnWrite = options.dirtyOnWrite === true;
    if (typeof navigator !== "undefined" && navigator.locks) {
      void navigator.locks
        .request(idbLockName(name), { mode: "shared" }, () => new Promise<void>((release) => (this.releaseLock = release)))
        .catch(() => undefined);
    }
    const open = idb.open(name, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES, { keyPath: "cid" });
      if (!db.objectStoreNames.contains(BYTES)) db.createObjectStore(BYTES);
    };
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
    const raw = await done((await this.store(FILES, "readonly")).getAll() as IDBRequest<unknown[]>);
    return raw.map(normalizeStoredFile).filter((f): f is StoredFile => f !== undefined && f.cid !== IDB_FILE_DIRTY_CID);
  }
  async put(file: StoredFile, bytes: Uint8Array): Promise<void> {
    const tx = (await this.db).transaction([FILES, BYTES], "readwrite");
    tx.objectStore(BYTES).put(bytes, file.cid);
    const files = tx.objectStore(FILES);
    files.put(file);
    if (this.dirtyOnWrite) files.put({ cid: IDB_FILE_DIRTY_CID, v: "1" });
    await finished(tx);
    this.channel?.postMessage(file.cid);
  }
  async update(file: StoredFile): Promise<void> {
    const tx = (await this.db).transaction(FILES, "readwrite");
    const files = tx.objectStore(FILES);
    files.put(file);
    if (this.dirtyOnWrite) files.put({ cid: IDB_FILE_DIRTY_CID, v: "1" });
    await finished(tx);
    this.channel?.postMessage(file.cid);
  }
  async file(cid: string): Promise<StoredFile | undefined> {
    if (cid === IDB_FILE_DIRTY_CID) return undefined;
    const raw = await done((await this.store(FILES, "readonly")).get(cid) as IDBRequest<unknown>);
    const normalized = normalizeStoredFile(raw);
    return normalized && normalized.cid !== IDB_FILE_DIRTY_CID ? normalized : undefined;
  }
  async bytes(cid: string): Promise<Uint8Array | undefined> {
    if (cid === IDB_FILE_DIRTY_CID) return undefined;
    return done((await this.store(BYTES, "readonly")).get(cid) as IDBRequest<Uint8Array | undefined>);
  }
  async remove(cid: string): Promise<void> {
    if (cid === IDB_FILE_DIRTY_CID) return;
    const tx = (await this.db).transaction([FILES, BYTES], "readwrite");
    tx.objectStore(BYTES).delete(cid);
    const files = tx.objectStore(FILES);
    files.delete(cid);
    if (this.dirtyOnWrite) files.put({ cid: IDB_FILE_DIRTY_CID, v: "1" });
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

/** OPFS WASM SQLite Worker-backed `FileDb` sharing changes across tabs over `BroadcastChannel("pol-files:" + name)`. */
export class OpfsFileDb implements FileDb {
  private readonly client: OpfsAuxClient;
  private readonly channel: OpfsChannelLike | undefined;

  constructor(name: string, env: OpfsAuxEnv = {}) {
    this.client = new OpfsAuxClient({ kind: "files", dbName: name }, env);
    this.channel = this.client.openChannel(`pol-files:${name}`);
  }

  ready(): Promise<void> {
    return this.client.ready();
  }

  leads(): boolean {
    return this.client.leads();
  }

  load(): Promise<StoredFile[]> {
    return this.client.call("files.load");
  }

  async put(file: StoredFile, bytes: Uint8Array): Promise<void> {
    await this.client.call("files.put", file, bytes.slice());
    this.channel?.postMessage(file.cid);
  }

  async update(file: StoredFile): Promise<void> {
    await this.client.call("files.update", file);
    this.channel?.postMessage(file.cid);
  }

  file(cid: string): Promise<StoredFile | undefined> {
    return this.client.call("files.file", cid);
  }

  bytes(cid: string): Promise<Uint8Array | undefined> {
    return this.client.call("files.bytes", cid);
  }

  async remove(cid: string): Promise<void> {
    await this.client.call("files.remove", cid);
    this.channel?.postMessage(cid);
  }

  /** Reconciles dirty degraded IndexedDB file entries and blobs into SQLite, returning changed CIDs. */
  async reconcile(entries: readonly ReconcileFileInput[]): Promise<string[]> {
    const changed = await this.client.call<string[]>(
      "files.reconcile",
      entries.map((entry) => ({
        file: entry.file,
        ...(entry.bytes ? { bytes: entry.bytes.slice() } : {}),
      })),
    );
    for (const cid of changed) this.channel?.postMessage(cid);
    return changed;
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

  closeAsync(): Promise<void> {
    this.channel?.close();
    return this.client.closeAsync();
  }

  close(): void {
    this.channel?.close();
    this.client.close();
  }
}

/** Options for `openFileDb`, allowing test injection of OPFS Worker and IndexedDB backends. */
export interface OpenFileDbOptions {
  readonly opfs?: OpfsAuxEnv | undefined;
  readonly idb?: IDBFactory | undefined;
  readonly indexedDb?: ((name: string) => FileDb) | undefined;
}

async function drainDirtyFilesFromIdb(idb: IDBFactory, name: string, opfs: OpfsFileDb): Promise<string[]> {
  const db = await openExistingIdb(idb, name, FILES);
  if (!db) return [];
  try {
    const flag = await done<unknown>(db.transaction(FILES, "readonly").objectStore(FILES).get(IDB_FILE_DIRTY_CID));
    if (!isFileDirtyEntry(flag)) return [];
    return await reconcileFilesFromIdbDb(
      db,
      (batch) => opfs.reconcile(batch),
      async (cid) => (await opfs.file(cid)) !== undefined,
    );
  } finally {
    db.close();
  }
}

/** Opens the `FileDb` for `keep` ("auto", "opfs", "indexeddb", or "memory"), preferring OPFS SQLite on "auto". */
export function openFileDb(
  keep: string,
  name: string,
  options: OpenFileDbOptions = {},
): FileDb & { closeAsync(): Promise<void>; degraded(): boolean } {
  const idb = options.idb ?? (typeof indexedDB === "undefined" ? undefined : indexedDB);
  const indexed = (dirtyOnWrite = false): FileDb | undefined =>
    options.indexedDb?.(name) ?? (idb ? new IndexedFileDb(name, { idb, dirtyOnWrite }) : undefined);
  if (keep === "memory") {
    const mem = new MemoryFileDb();
    return {
      load: () => mem.load(),
      put: (file, bytes) => mem.put(file, bytes),
      update: (file) => mem.update(file),
      file: (cid) => mem.file(cid),
      bytes: (cid) => mem.bytes(cid),
      remove: (cid) => mem.remove(cid),
      watch: () => mem.watch(),
      close: () => mem.close(),
      closeAsync: async () => mem.close(),
      degraded: () => false,
    };
  }
  if (keep === "indexeddb") {
    const db = indexed(false);
    if (!db) throw new RangeError("this page has no IndexedDB to keep files in");
    return {
      load: () => db.load(),
      put: (file, bytes) => db.put(file, bytes),
      update: (file) => db.update(file),
      file: (cid) => db.file(cid),
      bytes: (cid) => db.bytes(cid),
      remove: (cid) => db.remove(cid),
      watch: (changed) => db.watch(changed),
      close: () => db.close(),
      closeAsync: async () => db.close(),
      degraded: () => false,
    };
  }
  if (keep !== "opfs" && keep !== "auto") throw new RangeError(`keep is auto, opfs, indexeddb or memory, not ${keep}`);
  const canTryOpfs = options.opfs?.createWorker !== undefined || mayKeepOpfs();
  if (!canTryOpfs) {
    if (keep === "opfs") throw new RangeError("this page has no OPFS Worker storage to keep files in");
    const db = indexed(false) ?? new MemoryFileDb();
    return {
      load: () => db.load(),
      put: (file, bytes) => db.put(file, bytes),
      update: (file) => db.update(file),
      file: (cid) => db.file(cid),
      bytes: (cid) => db.bytes(cid),
      remove: (cid) => db.remove(cid),
      watch: (changed) => db.watch(changed),
      close: () => db.close(),
      closeAsync: async () => db.close(),
      degraded: () => false,
    };
  }

  let closed = false;
  let isDegraded = false;
  let activeOpfs: OpfsFileDb | undefined;
  const watchers = new Set<(cid: string) => void>();
  let innerUnwatch: (() => void) | undefined;
  let chosen: Promise<FileDb> | undefined;
  let chosenSettled = false;
  let closing: Promise<void> | undefined;
  const pendingOps = new Set<Promise<unknown>>();
  let opChain: Promise<unknown> = Promise.resolve();

  const notifyWatchers = (cid: string): void => {
    for (const fn of [...watchers]) fn(cid);
  };

  const ensure = (): Promise<FileDb> => {
    if (closed) return Promise.reject(new Error("FileDb is closed"));
    if (!chosen) {
      chosen = (async () => {
        const opfs = new OpfsFileDb(name, options.opfs);
        activeOpfs = opfs;
        let db: FileDb;
        try {
          await opfs.ready();
          if (closed) throw new Error("FileDb is closed");
          db = opfs;
        } catch (err) {
          activeOpfs = undefined;
          await opfs.closeAsync();
          if (closed) throw err;
          const why = err instanceof Error ? err.message : String(err);
          if (keep === "opfs") throw new RangeError(`this page cannot keep files in OPFS: ${why}`);
          const transient = !isPermanentOpfsError(err);
          const fallback = indexed(transient);
          if (fallback) {
            isDegraded = transient;
            db = fallback;
          } else {
            db = new MemoryFileDb();
          }
        }
        if (!closed) {
          innerUnwatch = db.watch(notifyWatchers);
        }
        return db;
      })().finally(() => {
        chosenSettled = true;
      });
      chosen.catch(() => undefined);
    }
    return chosen;
  };

  const runOp = <T>(fn: (store: FileDb) => Promise<T>): Promise<T> => {
    const task = opChain.then(async () => {
      if (closed) throw new Error("FileDb is closed");
      const store = await ensure();
      if (closed) throw new Error("FileDb is closed");
      if (store === activeOpfs && idb) {
        const changed = await drainDirtyFilesFromIdb(idb, name, activeOpfs).catch(() => []);
        for (const cid of changed) notifyWatchers(cid);
      }
      if (closed) throw new Error("FileDb is closed");
      return await fn(store);
    });
    opChain = task.then(
      () => undefined,
      () => undefined,
    );
    pendingOps.add(task);
    void task.then(
      () => pendingOps.delete(task),
      () => pendingOps.delete(task),
    );
    return task;
  };

  const closeAsync = (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      closed = true;
      watchers.clear();
      innerUnwatch?.();
      innerUnwatch = undefined;
      if (chosen && !chosenSettled && activeOpfs) {
        const earlyTarget = activeOpfs;
        activeOpfs = undefined;
        await earlyTarget.closeAsync();
      }
      if (chosen) await chosen.catch(() => undefined);
      while (pendingOps.size > 0) {
        await Promise.allSettled([...pendingOps]);
      }
      if (activeOpfs) {
        const target = activeOpfs;
        activeOpfs = undefined;
        await target.closeAsync();
        return;
      }
      if (!chosen) return;
      const resolved = await chosen.catch(() => undefined);
      if (resolved instanceof OpfsFileDb) await resolved.closeAsync();
      else resolved?.close();
    })();
    return closing;
  };

  return {
    load: () => runOp((store) => store.load()),
    put: (file, bytes) => runOp((store) => store.put(file, bytes)),
    update: (file) => runOp((store) => store.update(file)),
    file: (cid) => runOp((store) => store.file(cid)),
    bytes: (cid) => runOp((store) => store.bytes(cid)),
    remove: (cid) => runOp((store) => store.remove(cid)),
    watch: (changed) => {
      watchers.add(changed);
      return () => {
        watchers.delete(changed);
      };
    },
    close: () => void closeAsync(),
    closeAsync,
    degraded: () => isDegraded,
  };
}
