import { OpfsAuxClient, type OpfsAuxEnv } from "./opfs-aux.ts";
import { mayKeepOpfs, type OpfsChannelLike } from "./opfs-db.ts";
import {
  aesKeyFingerprint,
  dirtyFlagsEqual,
  extractDirtyDataDelta,
  IDB_DATA_KEY_FP,
  IDB_DIRTY_KEY,
  importDataCryptoKey,
  isDataDirtyFlag,
  isDirtyKeyLog,
  normalizeSealed,
  openExistingIdb,
  recordDirtyKeyOps,
  reencryptDataItems,
  resolveDataSpace,
  sealedListsEqual,
} from "./sqlite-aux.ts";
import { isPermanentOpfsError } from "./wasm-sqlite.ts";

export interface Sealed {
  readonly type: string;
  readonly key: string;
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
}

export interface DataDb {
  key(make: () => Promise<CryptoKey>): Promise<CryptoKey>;
  load(): Promise<Sealed[]>;
  put(item: Sealed): Promise<void>;
  remove(type: string, key: string): Promise<void>;
  watch?(changed: () => void): () => void;
  close(): void;
  closeAsync?(): Promise<void>;
}

const idOf = (item: { readonly type: string; readonly key: string }): string => `${item.type}\u0000${item.key}`;

export class MemoryDataDb implements DataDb {
  private kept: CryptoKey | undefined;
  private readonly items = new Map<string, Sealed>();

  async key(make: () => Promise<CryptoKey>): Promise<CryptoKey> {
    this.kept ??= await make();
    return this.kept;
  }
  async load(): Promise<Sealed[]> {
    return [...this.items.values()];
  }
  async put(item: Sealed): Promise<void> {
    this.items.set(idOf(item), item);
  }
  async remove(type: string, key: string): Promise<void> {
    this.items.delete(idOf({ type, key }));
  }
  close(): void {}
}

const META = "meta";
const ITEMS = "items";
const KEY = "key";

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

interface IndexedDataDbOptions {
  readonly idb?: IDBFactory | undefined;
  readonly dirtyOnWrite?: boolean | undefined;
  readonly lazy?: boolean | undefined;
  readonly createChannel?: ((name: string) => OpfsChannelLike | undefined) | undefined;
}

interface DataKeyInfo {
  readonly cryptoKey: CryptoKey;
  readonly keyFp: string;
}

let nextIdbDataSerial = 1;

export class IndexedDataDb implements DataDb {
  private readonly idb: IDBFactory;
  private readonly dbName: string;
  private readonly dirtyOnWrite: boolean;
  private readonly clientId: string;
  private readonly channel: OpfsChannelLike | undefined;
  private db: Promise<IDBDatabase> | undefined;
  private existingPromise: Promise<IDBDatabase | undefined> | undefined;
  private epoch = 0;

  constructor(name: string, options: IndexedDataDbOptions = {}) {
    this.idb = options.idb ?? indexedDB;
    this.dbName = name;
    this.dirtyOnWrite = options.dirtyOnWrite === true;
    this.clientId = `idb-data-${nextIdbDataSerial++}-${Math.random().toString(36).slice(2, 10)}`;
    if (options.lazy !== true) {
      const makeChannel =
        options.createChannel ?? ((chName: string) => (typeof BroadcastChannel === "function" ? new BroadcastChannel(chName) : undefined));
      this.channel = makeChannel(`pol-data-watch:${name}`);
      this.db = this.openDb();
    }
  }

  private attachDbHandlers(db: IDBDatabase): void {
    db.onversionchange = () => {
      db.close();
      this.db = undefined;
    };
    db.onclose = () => {
      this.db = undefined;
    };
  }

  private openDb(): Promise<IDBDatabase> {
    const open = this.idb.open(this.dbName, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      if (!db.objectStoreNames.contains(ITEMS)) db.createObjectStore(ITEMS);
    };
    const p = done(open)
      .then((db) => {
        this.attachDbHandlers(db);
        return db;
      })
      .catch((err) => {
        if (this.db === p) this.db = undefined;
        throw err;
      });
    return p;
  }

  private getDb(): Promise<IDBDatabase> {
    this.db ??= this.openDb();
    return this.db;
  }

  private getExistingDb(): Promise<IDBDatabase | undefined> {
    if (this.db) return this.db;
    if (this.existingPromise) return this.existingPromise;
    const opEpoch = this.epoch;
    const p = (async () => {
      const db = await openExistingIdb(this.idb, this.dbName, ITEMS);
      if (!db) {
        if (opEpoch === this.epoch && this.db) return this.db;
        return undefined;
      }
      if (opEpoch !== this.epoch || !db.objectStoreNames.contains(META)) {
        db.close();
        return undefined;
      }
      if (this.db) {
        db.close();
        return this.db;
      }
      this.attachDbHandlers(db);
      this.db = Promise.resolve(db);
      return db;
    })().finally(() => {
      if (this.existingPromise === p) this.existingPromise = undefined;
    });
    this.existingPromise = p;
    return p;
  }

  async key(make: () => Promise<CryptoKey>): Promise<CryptoKey> {
    const db = await this.getDb();
    const kept = await done(db.transaction(META, "readonly").objectStore(META).get(KEY) as IDBRequest<CryptoKey | undefined>);
    if (kept) return kept;
    const fresh = await make();
    const tx = db.transaction(META, "readwrite");
    const store = tx.objectStore(META);
    const now = done(store.get(KEY) as IDBRequest<CryptoKey | undefined>).then((other) => {
      if (other) return other;
      store.put(fresh, KEY);
      return fresh;
    });
    const [key] = await Promise.all([now, finished(tx)]);
    return key;
  }

  async load(): Promise<Sealed[]> {
    const db = await this.getDb();
    return done(db.transaction(ITEMS, "readonly").objectStore(ITEMS).getAll() as IDBRequest<Sealed[]>);
  }

  async put(item: Sealed): Promise<void> {
    const tx = (await this.getDb()).transaction(this.dirtyOnWrite ? [META, ITEMS] : ITEMS, "readwrite");
    const txDone = finished(tx);
    const id = idOf(item);
    const prev = this.dirtyOnWrite ? await done<unknown>(tx.objectStore(META).get(IDB_DIRTY_KEY)) : undefined;
    tx.objectStore(ITEMS).put(item, id);
    if (this.dirtyOnWrite) tx.objectStore(META).put(recordDirtyKeyOps(prev, [id], []), IDB_DIRTY_KEY);
    await txDone;
    this.channel?.postMessage({ kind: "changed", origin: this.clientId });
  }

  async remove(type: string, key: string): Promise<void> {
    const tx = (await this.getDb()).transaction(this.dirtyOnWrite ? [META, ITEMS] : ITEMS, "readwrite");
    const txDone = finished(tx);
    const id = idOf({ type, key });
    const prev = this.dirtyOnWrite ? await done<unknown>(tx.objectStore(META).get(IDB_DIRTY_KEY)) : undefined;
    tx.objectStore(ITEMS).delete(id);
    if (this.dirtyOnWrite) tx.objectStore(META).put(recordDirtyKeyOps(prev, [], [id]), IDB_DIRTY_KEY);
    await txDone;
    this.channel?.postMessage({ kind: "changed", origin: this.clientId });
  }

  watch(changed: () => void): () => void {
    const channel = this.channel;
    if (!channel) return () => {};
    const heard = (event: MessageEvent): void => {
      const raw: unknown = event.data;
      if (raw !== null && typeof raw === "object") {
        const msg = raw as { kind?: unknown; origin?: unknown };
        if (msg.kind === "changed" && msg.origin !== this.clientId) changed();
      }
    };
    channel.addEventListener("message", heard);
    return () => channel.removeEventListener("message", heard);
  }

  async mirrorPut(item: Sealed, keyInfo: DataKeyInfo): Promise<{ readonly dirty: boolean }> {
    const db = await this.getDb();
    const tx = db.transaction([META, ITEMS], "readwrite");
    const txDone = finished(tx);
    const meta = tx.objectStore(META);
    const [flag, fp] = await Promise.all([done<unknown>(meta.get(IDB_DIRTY_KEY)), done<unknown>(meta.get(IDB_DATA_KEY_FP))]);
    if (isDataDirtyFlag(flag)) {
      await txDone;
      return { dirty: true };
    }
    if (fp !== keyInfo.keyFp) {
      meta.put(keyInfo.cryptoKey, KEY);
      meta.put(keyInfo.keyFp, IDB_DATA_KEY_FP);
    }
    tx.objectStore(ITEMS).put(item, idOf(item));
    await txDone;
    return { dirty: false };
  }

  async mirrorRemove(type: string, key: string): Promise<{ readonly dirty: boolean }> {
    const db = await this.getExistingDb();
    if (!db) return { dirty: false };
    const tx = db.transaction([META, ITEMS], "readwrite");
    const txDone = finished(tx);
    const flag = await done<unknown>(tx.objectStore(META).get(IDB_DIRTY_KEY));
    if (isDataDirtyFlag(flag)) {
      await txDone;
      return { dirty: true };
    }
    tx.objectStore(ITEMS).delete(idOf({ type, key }));
    await txDone;
    return { dirty: false };
  }

  async takeDirtyIfPresent(
    space: string,
    getKeyInfo: () => Promise<DataKeyInfo>,
    applyReplace: (items: readonly Sealed[]) => Promise<void>,
    applyBatch: (puts: readonly Sealed[], deletes: readonly (readonly [string, string])[]) => Promise<readonly Sealed[]>,
  ): Promise<void> {
    const db = await this.getExistingDb();
    if (!db) return;
    const probeTx = db.transaction(META, "readonly");
    const probeDone = finished(probeTx);
    const probeFlag = await done<unknown>(probeTx.objectStore(META).get(IDB_DIRTY_KEY));
    await probeDone;
    if (!isDataDirtyFlag(probeFlag)) return;

    const keyInfo = await getKeyInfo();
    for (;;) {
      const readTx = db.transaction([META, ITEMS], "readonly");
      const readDone = finished(readTx);
      const readMeta = readTx.objectStore(META);
      const [flag, idbKey, idbKeyFp, rawItems] = await Promise.all([
        done<unknown>(readMeta.get(IDB_DIRTY_KEY)),
        done<unknown>(readMeta.get(KEY)),
        done<unknown>(readMeta.get(IDB_DATA_KEY_FP)),
        done<unknown[]>(readTx.objectStore(ITEMS).getAll()),
      ]);
      await readDone;
      if (!isDataDirtyFlag(flag)) return;
      const items = rawItems.map(normalizeSealed).filter((x): x is Sealed => x !== undefined);

      let nextMirrorItems: readonly Sealed[] | undefined;
      if (isDirtyKeyLog(flag)) {
        const delta = extractDirtyDataDelta(flag, items);
        const preparedPuts =
          idbKeyFp === keyInfo.keyFp || delta.puts.length === 0
            ? delta.puts
            : idbKey
              ? await reencryptDataItems(delta.puts, space, idbKey as CryptoKey, keyInfo.cryptoKey)
              : undefined;
        if (!preparedPuts) return;
        nextMirrorItems = await applyBatch(preparedPuts, delta.deletes);
      } else {
        const nextItems =
          idbKeyFp === keyInfo.keyFp || items.length === 0
            ? items
            : idbKey
              ? await reencryptDataItems(items, space, idbKey as CryptoKey, keyInfo.cryptoKey)
              : undefined;
        if (!nextItems) return;
        await applyReplace(nextItems);
        nextMirrorItems = idbKeyFp !== keyInfo.keyFp ? nextItems : undefined;
      }

      const writeTx = db.transaction([META, ITEMS], "readwrite");
      const writeDone = finished(writeTx);
      const writeMeta = writeTx.objectStore(META);
      const writeItems = writeTx.objectStore(ITEMS);
      const [checkFlag, checkFp, checkKeys, checkRaw] = await Promise.all([
        done<unknown>(writeMeta.get(IDB_DIRTY_KEY)),
        done<unknown>(writeMeta.get(IDB_DATA_KEY_FP)),
        done<IDBValidKey[]>(writeItems.getAllKeys()),
        done<unknown[]>(writeItems.getAll()),
      ]);
      if (!isDataDirtyFlag(checkFlag)) {
        await writeDone;
        return;
      }
      const checkItems = checkRaw.map(normalizeSealed).filter((x): x is Sealed => x !== undefined);
      if (!dirtyFlagsEqual(checkFlag, flag) || checkFp !== idbKeyFp || !sealedListsEqual(checkItems, items)) {
        await writeDone;
        continue;
      }
      if (nextMirrorItems !== undefined) {
        for (const k of checkKeys) writeItems.delete(k);
        for (const item of nextMirrorItems) writeItems.put(item, idOf(item));
        writeMeta.put(keyInfo.cryptoKey, KEY);
        writeMeta.put(keyInfo.keyFp, IDB_DATA_KEY_FP);
      }
      writeMeta.delete(IDB_DIRTY_KEY);
      await writeDone;
      return;
    }
  }

  close(): void {
    this.epoch += 1;
    this.channel?.close();
    const p = this.db;
    this.db = undefined;
    void p?.then(
      (db) => db.close(),
      () => undefined,
    );
  }
}

export class OpfsDataDb implements DataDb {
  private readonly client: OpfsAuxClient;
  private readonly channel: OpfsChannelLike | undefined;
  private keptKeyInfo: Promise<DataKeyInfo> | undefined;

  constructor(name: string, options: { readonly space?: string | undefined; readonly opfs?: OpfsAuxEnv | undefined } = {}) {
    this.client = new OpfsAuxClient(
      {
        kind: "data",
        dbName: name,
        ...(options.space !== undefined ? { space: options.space } : {}),
      },
      options.opfs,
    );
    this.channel = this.client.openChannel(`pol-data-watch:${name}`);
  }

  ready(): Promise<void> {
    return this.client.ready();
  }

  leads(): boolean {
    return this.client.leads();
  }

  keyInfo(): Promise<DataKeyInfo> {
    this.keptKeyInfo ??= this.client
      .call<Uint8Array>("data.key")
      .then(async (rawKey) => ({
        cryptoKey: await importDataCryptoKey(rawKey),
        keyFp: await aesKeyFingerprint(rawKey),
      }))
      .catch((err) => {
        this.keptKeyInfo = undefined;
        throw err;
      });
    return this.keptKeyInfo;
  }

  async key(_make: () => Promise<CryptoKey>): Promise<CryptoKey> {
    return (await this.keyInfo()).cryptoKey;
  }

  load(): Promise<Sealed[]> {
    return this.client.call("data.load");
  }

  async put(item: Sealed): Promise<void> {
    const { watched } = await this.client.callWithMeta<void>("data.put", {
      type: item.type,
      key: item.key,
      iv: item.iv.slice(),
      ciphertext: item.ciphertext.slice(),
    });
    if (watched !== true) this.channel?.postMessage({ kind: "changed", origin: this.client.id() });
  }

  async remove(type: string, key: string): Promise<void> {
    const { watched } = await this.client.callWithMeta<void>("data.remove", type, key);
    if (watched !== true) this.channel?.postMessage({ kind: "changed", origin: this.client.id() });
  }

  async replace(items: readonly Sealed[]): Promise<void> {
    const { watched } = await this.client.callWithMeta<void>(
      "data.replace",
      items.map((item) => ({
        type: item.type,
        key: item.key,
        iv: item.iv.slice(),
        ciphertext: item.ciphertext.slice(),
      })),
    );
    if (watched !== true) this.channel?.postMessage({ kind: "changed", origin: this.client.id() });
  }

  async batch(puts: readonly Sealed[], deletes: readonly (readonly [string, string])[]): Promise<void> {
    const { watched } = await this.client.callWithMeta<void>(
      "data.batch",
      puts.map((item) => ({
        type: item.type,
        key: item.key,
        iv: item.iv.slice(),
        ciphertext: item.ciphertext.slice(),
      })),
      deletes.map(([t, k]) => [t, k] as const),
    );
    if (watched !== true) this.channel?.postMessage({ kind: "changed", origin: this.client.id() });
  }

  watch(changed: () => void): () => void {
    const channel = this.channel;
    if (!channel) return () => {};
    const myId = this.client.id();
    const heard = (event: MessageEvent): void => {
      const raw: unknown = event.data;
      if (raw !== null && typeof raw === "object") {
        const msg = raw as { kind?: unknown; origin?: unknown };
        if (msg.kind === "changed" && msg.origin !== myId) changed();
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

export interface OpenDataDbOptions {
  readonly space?: string | undefined;
  readonly opfs?: OpfsAuxEnv | undefined;
  readonly idb?: IDBFactory | undefined;
  readonly indexedDb?: ((name: string) => DataDb) | undefined;
}

export function openDataDb(
  keep: string,
  name: string,
  options: OpenDataDbOptions = {},
): DataDb & { closeAsync(): Promise<void>; degraded(): boolean } {
  const idb = options.idb ?? (typeof indexedDB === "undefined" ? undefined : indexedDB);
  const indexed = (dirtyOnWrite = false): DataDb | undefined =>
    options.indexedDb?.(name) ??
    (idb ? new IndexedDataDb(name, { idb, dirtyOnWrite, createChannel: options.opfs?.createChannel }) : undefined);
  if (keep === "memory") {
    const mem = new MemoryDataDb();
    return {
      key: (make) => mem.key(make),
      load: () => mem.load(),
      put: (item) => mem.put(item),
      remove: (type, itemKey) => mem.remove(type, itemKey),
      close: () => mem.close(),
      closeAsync: async () => mem.close(),
      degraded: () => false,
    };
  }
  if (keep === "indexeddb") {
    const db = indexed(false);
    if (!db) throw new RangeError("this page has no IndexedDB to keep data in");
    return {
      key: (make) => db.key(make),
      load: () => db.load(),
      put: (item) => db.put(item),
      remove: (type, itemKey) => db.remove(type, itemKey),
      ...(db.watch ? { watch: (cb: () => void) => (db.watch as NonNullable<DataDb["watch"]>)(cb) } : {}),
      close: () => db.close(),
      closeAsync: async () => db.close(),
      degraded: () => false,
    };
  }
  if (keep !== "opfs" && keep !== "auto") throw new RangeError(`keep is auto, opfs, indexeddb or memory, not ${keep}`);
  const canTryOpfs = options.opfs?.createWorker !== undefined || mayKeepOpfs();
  if (!canTryOpfs) {
    if (keep === "opfs") throw new RangeError("this page has no OPFS Worker storage to keep data in");
    const db: DataDb = indexed(false) ?? new MemoryDataDb();
    return {
      key: (make) => db.key(make),
      load: () => db.load(),
      put: (item) => db.put(item),
      remove: (type, itemKey) => db.remove(type, itemKey),
      ...(db.watch ? { watch: (cb: () => void) => (db.watch as NonNullable<DataDb["watch"]>)(cb) } : {}),
      close: () => db.close(),
      closeAsync: async () => db.close(),
      degraded: () => false,
    };
  }

  const space = resolveDataSpace(name, options.space);
  let closed = false;
  let isDegraded = false;
  let activeOpfs: OpfsDataDb | undefined;
  let mirror: IndexedDataDb | undefined;
  let chosen: Promise<DataDb> | undefined;
  let chosenSettled = false;
  let closing: Promise<void> | undefined;
  const pendingOps = new Set<Promise<unknown>>();
  let opChain: Promise<unknown> = Promise.resolve();

  const ensure = (): Promise<DataDb> => {
    if (closed) return Promise.reject(new Error("DataDb is closed"));
    if (!chosen) {
      chosen = (async () => {
        const opfs = new OpfsDataDb(name, { space, opfs: options.opfs });
        activeOpfs = opfs;
        try {
          await opfs.ready();
          if (closed) throw new Error("DataDb is closed");
          if (idb) mirror = new IndexedDataDb(name, { idb, lazy: true });
          return opfs;
        } catch (err) {
          activeOpfs = undefined;
          await opfs.closeAsync();
          if (closed) throw err;
          const why = err instanceof Error ? err.message : String(err);
          if (keep === "opfs") throw new RangeError(`this page cannot keep data in OPFS: ${why}`);
          const transient = !isPermanentOpfsError(err);
          const fallback = indexed(transient);
          if (fallback) {
            isDegraded = transient;
            return fallback;
          }
          return new MemoryDataDb();
        }
      })().finally(() => {
        chosenSettled = true;
      });
      chosen.catch(() => undefined);
    }
    return chosen;
  };

  const runOp = <T>(fn: (store: DataDb) => Promise<T>): Promise<T> => {
    const task = opChain.then(async () => {
      if (closed) throw new Error("DataDb is closed");
      const store = await ensure();
      if (closed) throw new Error("DataDb is closed");
      if (store === activeOpfs && mirror) {
        const target = activeOpfs;
        await mirror.takeDirtyIfPresent(
          space,
          () => target.keyInfo(),
          (items) => target.replace(items),
          async (puts, deletes) => {
            await target.batch(puts, deletes);
            return target.load();
          },
        );
      }
      if (closed) throw new Error("DataDb is closed");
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
      if (chosen && !chosenSettled && activeOpfs) {
        const earlyTarget = activeOpfs;
        activeOpfs = undefined;
        await earlyTarget.closeAsync();
      }
      if (chosen) await chosen.catch(() => undefined);
      while (pendingOps.size > 0) {
        await Promise.allSettled([...pendingOps]);
      }
      const m = mirror;
      mirror = undefined;
      m?.close();
      if (activeOpfs) {
        const target = activeOpfs;
        activeOpfs = undefined;
        await target.closeAsync();
        return;
      }
      if (!chosen) return;
      const resolved = await chosen.catch(() => undefined);
      if (resolved instanceof OpfsDataDb) await resolved.closeAsync();
      else resolved?.close();
    })();
    return closing;
  };

  return {
    key: (make) => runOp((store) => store.key(make)),
    load: () => runOp((store) => store.load()),
    put: (item) =>
      runOp(async (store) => {
        await store.put(item);
        if (store === activeOpfs && mirror) {
          const info = await activeOpfs.keyInfo();
          await mirror.mirrorPut(item, info).catch(() => undefined);
        }
      }),
    remove: (type, itemKey) =>
      runOp(async (store) => {
        await store.remove(type, itemKey);
        if (store === activeOpfs && mirror) {
          await mirror.mirrorRemove(type, itemKey).catch(() => undefined);
        }
      }),
    watch: (changed) => {
      if (closed) return () => {};
      let active = true;
      let unsub: (() => void) | undefined;
      void ensure().then(
        (store) => {
          if (!active || closed) return;
          unsub = store.watch?.(changed);
        },
        () => undefined,
      );
      return () => {
        active = false;
        unsub?.();
        unsub = undefined;
      };
    },
    close: () => void closeAsync(),
    closeAsync,
    degraded: () => isDegraded,
  };
}
