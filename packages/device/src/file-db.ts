import { type FreeLocks, pageLocks } from "./kept-names.ts";
import { wallClockNow } from "./now.ts";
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

export interface BlobRetry {
  readonly origin: string;
  readonly tries: number;
  readonly retryAtMs: number;
}

export interface StoredFile {
  readonly cid: string;
  readonly size: number;
  readonly type: string;
  readonly delivery?: string;
  readonly queued?: number;
  readonly sentOrigins?: readonly string[];
  readonly targetOrigins?: readonly string[];
  readonly unreferenced?: readonly BlobRetry[];
  readonly kept?: "copy";
  readonly usedAt?: number;
}

export function isCopy(file: StoredFile): boolean {
  if (file.delivery !== undefined) return false;
  if (file.kept === "copy") return true;
  return file.sentOrigins === undefined && file.queued === undefined && file.type === "application/octet-stream";
}

export interface FileDb {
  tryUpload?(cid: string, holdMs: number, send: () => Promise<void>): Promise<boolean>;
  load(): Promise<StoredFile[]>;
  put(file: StoredFile, bytes: Uint8Array): Promise<void>;
  update(file: StoredFile): Promise<void>;
  file(cid: string): Promise<StoredFile | undefined>;
  bytes(cid: string): Promise<Uint8Array | undefined>;
  remove(cid: string): Promise<void>;
  clear?(): Promise<void>;
  watch(changed: (cid: string) => void): () => void;
  close(): void;
  closeAsync?(): Promise<void>;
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
  async clear(): Promise<void> {
    this.files.clear();
    this.blobs.clear();
  }
  watch(): () => void {
    return () => {};
  }
  close(): void {}
}

const FILES = "files";
const BYTES = "bytes";
const MAX_UPLOAD_LEASE_MS = 2 * 3_600_000;

async function lockUpload(locks: FreeLocks, name: string, cid: string, send: () => Promise<void>): Promise<boolean> {
  const sent = await locks.request(`pol-file-upload:${name}:${cid}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await send();
    return true;
  });
  return sent === true;
}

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

export interface IndexedFileDbOptions {
  readonly idb?: IDBFactory | undefined;
  readonly dirtyOnWrite?: boolean | undefined;
}

export class IndexedFileDb implements FileDb {
  private readonly name: string;
  private readonly db: Promise<IDBDatabase>;
  private readonly channel: BroadcastChannel | undefined;
  private readonly dirtyOnWrite: boolean;
  private releaseLock: (() => void) | undefined;

  constructor(name: string, options: IndexedFileDbOptions = {}) {
    this.name = name;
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

  async tryUpload(cid: string, holdMs: number, send: () => Promise<void>): Promise<boolean> {
    const locks = pageLocks();
    if (locks) return lockUpload(locks, this.name, cid, send);
    const db = await this.db;
    const key = `__upload__:${cid}`;
    const claim = async (release?: number): Promise<number | undefined> => {
      const tx = db.transaction(FILES, "readwrite");
      const files = tx.objectStore(FILES);
      const row: unknown = await done(files.get(key));
      const until = row && typeof row === "object" && "until" in row && typeof row.until === "number" ? row.until : 0;
      const now = wallClockNow();
      let acquired: number | undefined;
      if (release !== undefined) {
        if (until === release) files.delete(key);
      } else if (until <= now || until - now > MAX_UPLOAD_LEASE_MS) {
        acquired = now + holdMs;
        files.put({ cid: key, until: acquired });
      }
      await finished(tx);
      return acquired;
    };
    const lease = await claim();
    if (lease === undefined) return false;
    try {
      await send();
      return true;
    } finally {
      await claim(lease);
    }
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
  async clear(): Promise<void> {
    const existing = await this.load();
    const tx = (await this.db).transaction([FILES, BYTES], "readwrite");
    tx.objectStore(BYTES).clear();
    const files = tx.objectStore(FILES);
    files.clear();
    if (this.dirtyOnWrite) files.put({ cid: IDB_FILE_DIRTY_CID, v: "1" });
    await finished(tx);
    for (const f of existing) this.channel?.postMessage(f.cid);
  }
  watch(changed: (cid: string) => void): () => void {
    const channel = this.channel;
    if (!channel) return () => {};
    const heard = (event: MessageEvent): void => {
      const raw: unknown = event.data;
      if (typeof raw === "string") {
        changed(raw);
      } else if (raw !== null && typeof raw === "object" && typeof (raw as { cid?: unknown }).cid === "string") {
        changed((raw as { cid: string }).cid);
      }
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

export class OpfsFileDb implements FileDb {
  private readonly name: string;
  private readonly locks: FreeLocks | undefined;
  private readonly client: OpfsAuxClient;
  private readonly channel: OpfsChannelLike | undefined;

  constructor(name: string, env: OpfsAuxEnv = {}) {
    this.name = name;
    this.locks = env.locks ?? pageLocks();
    this.client = new OpfsAuxClient({ kind: "files", dbName: name }, env);
    this.channel = this.client.openChannel(`pol-files:${name}`);
  }

  ready(): Promise<void> {
    return this.client.ready();
  }

  leads(): boolean {
    return this.client.leads();
  }

  async tryUpload(cid: string, _holdMs: number, send: () => Promise<void>): Promise<boolean> {
    if (this.locks) return lockUpload(this.locks, this.name, cid, send);
    await send();
    return true;
  }

  load(): Promise<StoredFile[]> {
    return this.client.call("files.load");
  }

  async put(file: StoredFile, bytes: Uint8Array): Promise<void> {
    const { watched } = await this.client.callWithMeta<void>("files.put", file, bytes.slice());
    if (watched !== true) this.channel?.postMessage(file.cid);
  }

  async update(file: StoredFile): Promise<void> {
    const { watched } = await this.client.callWithMeta<void>("files.update", file);
    if (watched !== true) this.channel?.postMessage(file.cid);
  }

  file(cid: string): Promise<StoredFile | undefined> {
    return this.client.call("files.file", cid);
  }

  bytes(cid: string): Promise<Uint8Array | undefined> {
    return this.client.call("files.bytes", cid);
  }

  async remove(cid: string): Promise<void> {
    const { watched } = await this.client.callWithMeta<void>("files.remove", cid);
    if (watched !== true) this.channel?.postMessage(cid);
  }

  async clear(): Promise<void> {
    const { value: removed, watched } = await this.client.callWithMeta<string[]>("files.clear");
    if (watched !== true) {
      for (const cid of removed) this.channel?.postMessage(cid);
    }
  }

  async reconcile(entries: readonly ReconcileFileInput[]): Promise<string[]> {
    const { value: changed, watched } = await this.client.callWithMeta<string[]>(
      "files.reconcile",
      entries.map((entry) => ({
        file: entry.file,
        ...(entry.bytes ? { bytes: entry.bytes.slice() } : {}),
      })),
    );
    if (watched !== true) {
      for (const cid of changed) this.channel?.postMessage(cid);
    }
    return changed;
  }

  watch(changed: (cid: string) => void): () => void {
    const channel = this.channel;
    if (!channel) return () => {};
    const myId = this.client.id();
    const heard = (event: MessageEvent): void => {
      const raw: unknown = event.data;
      if (typeof raw === "string") {
        changed(raw);
        return;
      }
      if (raw !== null && typeof raw === "object") {
        const msg = raw as { cid?: unknown; origin?: unknown };
        if (msg.origin === myId) return;
        if (typeof msg.cid === "string") changed(msg.cid);
      }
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
      clear: () => mem.clear(),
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
      ...(db.tryUpload ? { tryUpload: db.tryUpload.bind(db) } : {}),
      load: () => db.load(),
      put: (file, bytes) => db.put(file, bytes),
      update: (file) => db.update(file),
      file: (cid) => db.file(cid),
      bytes: (cid) => db.bytes(cid),
      remove: (cid) => db.remove(cid),
      clear: async () => {
        if (db.clear) await db.clear();
        else for (const f of await db.load()) await db.remove(f.cid);
      },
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
    const db: FileDb = indexed(false) ?? new MemoryFileDb();
    return {
      ...(db.tryUpload ? { tryUpload: db.tryUpload.bind(db) } : {}),
      load: () => db.load(),
      put: (file, bytes) => db.put(file, bytes),
      update: (file) => db.update(file),
      file: (cid) => db.file(cid),
      bytes: (cid) => db.bytes(cid),
      remove: (cid) => db.remove(cid),
      clear: async () => {
        if (db.clear) await db.clear();
        else for (const f of await db.load()) await db.remove(f.cid);
      },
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
    tryUpload: async (cid, holdMs, send) => {
      const store = await ensure();
      if (store.tryUpload) return store.tryUpload(cid, holdMs, send);
      await send();
      return true;
    },
    load: () => runOp((store) => store.load()),
    put: (file, bytes) => runOp((store) => store.put(file, bytes)),
    update: (file) => runOp((store) => store.update(file)),
    file: (cid) => runOp((store) => store.file(cid)),
    bytes: (cid) => runOp((store) => store.bytes(cid)),
    remove: (cid) => runOp((store) => store.remove(cid)),
    clear: () =>
      runOp(async (store) => {
        if (store.clear) await store.clear();
        else for (const f of await store.load()) await store.remove(f.cid);
      }),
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
