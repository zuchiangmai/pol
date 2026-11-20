// Where the device keeps an app's own data between visits (data.ts):
// IndexedDB in a browser, plain memory elsewhere (a test, a page whose
// browser gives it no storage). One database per space. It holds the space's
// key, which cannot be taken out of the browser, and the items as they are
// sealed with it: only an item's type and key are in the clear.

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
    // Another page deleting or upgrading this database waits until every connection to it is closed. This one
    // closes when asked, so that a page left open cannot hold every later open of the database up for good.
    this.db = done(open).then((db) => {
      db.onversionchange = () => db.close();
      return db;
    });
  }

  async key(make: () => Promise<CryptoKey>): Promise<CryptoKey> {
    const db = await this.db;
    const kept = await done(db.transaction(META, "readonly").objectStore(META).get(KEY) as IDBRequest<CryptoKey | undefined>);
    if (kept) return kept;
    // Made outside the transaction (a transaction does not wait for it), then kept only if another page
    // has not kept one meanwhile: both pages end with the same key.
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

/** The database for a `keep` setting: "indexeddb", "memory", or "auto" for IndexedDB where the page has it. */
export function openDataDb(keep: string, name: string): DataDb {
  const has = typeof indexedDB !== "undefined";
  if (keep === "memory" || (keep === "auto" && !has)) return new MemoryDataDb();
  if (keep !== "indexeddb" && keep !== "auto") throw new RangeError(`keep is auto, indexeddb or memory, not ${keep}`);
  if (!has) throw new RangeError("this page has no IndexedDB to keep data in");
  return new IndexedDataDb(name);
}
