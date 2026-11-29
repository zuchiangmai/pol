import { OpfsAuxClient, type OpfsAuxEnv } from "./opfs-aux.ts";
import { mayKeepOpfs } from "./opfs-db.ts";

/** One item as it is kept: only the type and key are in the clear. */
export interface Sealed {
  readonly type: string;
  readonly key: string;
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
}

export interface DataDb {
  /** The space's key: the one kept, or `make`'s, which is then kept. */
  key(make: () => Promise<CryptoKey>): Promise<CryptoKey>;
  /** Every item of the space. */
  load(): Promise<Sealed[]>;
  put(item: Sealed): Promise<void>;
  remove(type: string, key: string): Promise<void>;
  close(): void;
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

/** IndexedDB, one database per space. A CryptoKey is kept there as the browser's own object: its bytes never reach the page. */
export class IndexedDataDb implements DataDb {
  private readonly db: Promise<IDBDatabase>;

  constructor(name: string) {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      if (!db.objectStoreNames.contains(ITEMS)) db.createObjectStore(ITEMS);
    };
    this.db = done(open).then((db) => {
      db.onversionchange = () => db.close();
      return db;
    });
  }

  async key(make: () => Promise<CryptoKey>): Promise<CryptoKey> {
    const db = await this.db;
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
    return done((await this.db).transaction(ITEMS, "readonly").objectStore(ITEMS).getAll() as IDBRequest<Sealed[]>);
  }
  async put(item: Sealed): Promise<void> {
    const tx = (await this.db).transaction(ITEMS, "readwrite");
    tx.objectStore(ITEMS).put(item, idOf(item));
    await finished(tx);
  }
  async remove(type: string, key: string): Promise<void> {
    const tx = (await this.db).transaction(ITEMS, "readwrite");
    tx.objectStore(ITEMS).delete(idOf({ type, key }));
    await finished(tx);
  }
  close(): void {
    void this.db.then(
      (db) => db.close(),
      () => undefined,
    );
  }
}

/** OPFS WASM SQLite Worker-backed `DataDb` importing its 256-bit AES-GCM key as non-extractable `CryptoKey`. */
export class OpfsDataDb implements DataDb {
  private readonly client: OpfsAuxClient;
  private keptKey: Promise<CryptoKey> | undefined;

  constructor(name: string, options: { readonly space?: string | undefined; readonly opfs?: OpfsAuxEnv | undefined } = {}) {
    this.client = new OpfsAuxClient(
      {
        kind: "data",
        dbName: name,
        ...(options.space !== undefined ? { space: options.space } : {}),
      },
      options.opfs,
    );
  }

  ready(): Promise<void> {
    return this.client.ready();
  }

  leads(): boolean {
    return this.client.leads();
  }

  key(_make: () => Promise<CryptoKey>): Promise<CryptoKey> {
    this.keptKey ??= this.client
      .call<Uint8Array>("data.key")
      .then((rawKey) => globalThis.crypto.subtle.importKey("raw", rawKey.slice(), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]))
      .catch((err) => {
        this.keptKey = undefined;
        throw err;
      });
    return this.keptKey;
  }

  load(): Promise<Sealed[]> {
    return this.client.call("data.load");
  }

  put(item: Sealed): Promise<void> {
    return this.client.call("data.put", {
      type: item.type,
      key: item.key,
      iv: item.iv.slice(),
      ciphertext: item.ciphertext.slice(),
    });
  }

  remove(type: string, key: string): Promise<void> {
    return this.client.call("data.remove", type, key);
  }

  closeAsync(): Promise<void> {
    return this.client.closeAsync();
  }

  close(): void {
    this.client.close();
  }
}

/** Options for `openDataDb`, carrying the `DataService` AAD `space` and optional test overrides. */
export interface OpenDataDbOptions {
  readonly space?: string | undefined;
  readonly opfs?: OpfsAuxEnv | undefined;
  readonly indexedDb?: ((name: string) => DataDb) | undefined;
}

/** Opens the `DataDb` for `keep` ("auto", "opfs", "indexeddb", or "memory"), preferring OPFS SQLite on "auto". */
export function openDataDb(keep: string, name: string, options: OpenDataDbOptions = {}): DataDb {
  const indexed = (): DataDb | undefined =>
    options.indexedDb?.(name) ?? (typeof indexedDB === "undefined" ? undefined : new IndexedDataDb(name));
  if (keep === "memory") return new MemoryDataDb();
  if (keep === "indexeddb") {
    const db = indexed();
    if (!db) throw new RangeError("this page has no IndexedDB to keep data in");
    return db;
  }
  if (keep !== "opfs" && keep !== "auto") throw new RangeError(`keep is auto, opfs, indexeddb or memory, not ${keep}`);
  const canTryOpfs = options.opfs?.createWorker !== undefined || mayKeepOpfs();
  if (!canTryOpfs) {
    if (keep === "opfs") throw new RangeError("this page has no OPFS Worker storage to keep data in");
    return indexed() ?? new MemoryDataDb();
  }

  let closed = false;
  let activeOpfs: OpfsDataDb | undefined;
  const chosen: Promise<DataDb> = (async () => {
    const opfs = new OpfsDataDb(name, { space: options.space, opfs: options.opfs });
    activeOpfs = opfs;
    try {
      await opfs.ready();
      if (closed) {
        await opfs.closeAsync();
        throw new Error("DataDb is closed");
      }
      return opfs;
    } catch (err) {
      activeOpfs = undefined;
      await opfs.closeAsync();
      if (closed) throw err;
      const why = err instanceof Error ? err.message : String(err);
      if (keep === "opfs") throw new RangeError(`this page cannot keep data in OPFS: ${why}`);
      return indexed() ?? new MemoryDataDb();
    }
  })();
  chosen.catch(() => undefined);

  return {
    key: async (make) => (await chosen).key(make),
    load: async () => (await chosen).load(),
    put: async (item) => (await chosen).put(item),
    remove: async (type, itemKey) => (await chosen).remove(type, itemKey),
    close: () => {
      closed = true;
      if (activeOpfs) {
        const target = activeOpfs;
        activeOpfs = undefined;
        target.close();
        return;
      }
      void chosen.then(
        (db) => db.close(),
        () => undefined,
      );
    },
  };
}
