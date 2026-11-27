// The device's one DID resolver (zu did.ts), which the store (records.ts) makes
// and every plugin that checks keys shares. What it reads is kept in IndexedDB,
// in one database for the device whoever is signed in, since DID documents are
// public: a page opened again answers from it, and a page whose directory cannot
// be reached still checks records of people it read before (ResolverOptions.maxStaleMs).

import { ConfigIssue, type Field } from "@pol/boot/config";
import { DidResolver, type DidStore, type KeptDid, RESOLVER_DEFAULTS } from "@pol/zu";

/** The database that keeps this device's DID resolutions. */
export const DID_DB = "pol-did";
const STORE = "dids";
const BY_TIME = "fetchedAt";
/** Resolutions not read again for this long are dropped when the database opens. */
const DROP_AFTER_MS = 30 * 24 * 60 * 60_000;

/** The resolver's times, the store row's `did` field (ResolverOptions). */
export interface DidCacheConfig {
  /** How long a resolution is used without asking the directory again. Default 30 minutes; the hosts check at 5. */
  readonly ttlMs: number;
  /** How old a resolution may be and still check a record's key when the directory cannot be reached. */
  readonly maxStaleMs: number;
  /** The same, to check that a key is current (a login handed over from another device). */
  readonly maxStaleAuthMs: number;
  /** How long one request to the directory may take. */
  readonly timeoutMs: number;
}

const DEFAULTS: DidCacheConfig = {
  ttlMs: 30 * 60_000,
  maxStaleMs: RESOLVER_DEFAULTS.maxStaleMs,
  maxStaleAuthMs: RESOLVER_DEFAULTS.maxStaleAuthMs,
  timeoutMs: RESOLVER_DEFAULTS.timeoutMs,
};

const LIMITS: Record<keyof DidCacheConfig, readonly [min: number, max: number]> = {
  ttlMs: [0, 24 * 60 * 60_000],
  maxStaleMs: [0, 30 * 24 * 60 * 60_000],
  maxStaleAuthMs: [0, 30 * 24 * 60 * 60_000],
  timeoutMs: [100, 120_000],
};

/** Reads the `did` field: an object with any of the times, each an integer within its limits. */
export const didCacheField: Field<DidCacheConfig> = (value) => {
  const raw = value ?? {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ConfigIssue("must be an object");
  for (const key of Object.keys(raw)) if (!Object.hasOwn(LIMITS, key)) throw new ConfigIssue(`unknown field ${key}`);
  const read = (key: keyof DidCacheConfig): number => {
    const v = (raw as Record<string, unknown>)[key] ?? DEFAULTS[key];
    const [min, max] = LIMITS[key];
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
      throw new ConfigIssue(`${key} must be an integer from ${min} to ${max}`);
    }
    return v;
  };
  return {
    ttlMs: read("ttlMs"),
    maxStaleMs: read("maxStaleMs"),
    maxStaleAuthMs: read("maxStaleAuthMs"),
    timeoutMs: read("timeoutMs"),
  };
};

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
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
 * DID resolutions in IndexedDB, by DID. Opened when first used; what is put in one turn is written in one
 * transaction, so a page that reads a city's thousands of signers writes a few times, not thousands.
 */
export class IndexedDidStore implements DidStore {
  private readonly name: string;
  private db: Promise<IDBDatabase> | undefined;
  private readonly pending = new Map<string, KeptDid | null>();
  private flushing: Promise<void> | undefined;

  constructor(name: string = DID_DB) {
    this.name = name;
  }

  async get(did: string): Promise<unknown> {
    const waiting = this.pending.get(did);
    if (waiting !== undefined) return waiting ?? undefined;
    const db = await this.open();
    return done(db.transaction(STORE, "readonly").objectStore(STORE).get(did));
  }

  put(kept: KeptDid): Promise<void> {
    this.pending.set(kept.did, kept);
    return this.flush();
  }

  delete(did: string): Promise<void> {
    this.pending.set(did, null);
    return this.flush();
  }

  close(): void {
    void this.db?.then(
      (db) => db.close(),
      () => undefined,
    );
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= (async () => {
      const open = indexedDB.open(this.name, 1);
      open.onupgradeneeded = () => {
        if (open.result.objectStoreNames.contains(STORE)) return;
        open.result.createObjectStore(STORE, { keyPath: "did" });
        open.transaction?.objectStore(STORE).createIndex(BY_TIME, "fetchedAt");
      };
      const db = await done(open);
      // Another page upgrading or deleting this database waits until every connection is closed: this one closes.
      db.onversionchange = () => db.close();
      void this.drop(db).catch(() => undefined);
      return db;
    })();
    return this.db;
  }

  /** Drops what was not read again for DROP_AFTER_MS. */
  private async drop(db: IDBDatabase): Promise<void> {
    const range = IDBKeyRange.bound(0, Date.now() - DROP_AFTER_MS);
    const old = await done(db.transaction(STORE, "readonly").objectStore(STORE).index(BY_TIME).getAllKeys(range));
    if (old.length === 0) return;
    const tx = db.transaction(STORE, "readwrite");
    for (const did of old) tx.objectStore(STORE).delete(did);
    await finished(tx);
  }

  private flush(): Promise<void> {
    this.flushing ??= new Promise<void>((resolve) => setTimeout(resolve, 0)).then(async () => {
      // What is put from now on goes in the next transaction.
      this.flushing = undefined;
      const batch = [...this.pending];
      try {
        const tx = (await this.open()).transaction(STORE, "readwrite");
        const store = tx.objectStore(STORE);
        for (const [did, kept] of batch) {
          if (kept === null) store.delete(did);
          else store.put(kept);
        }
        await finished(tx);
      } finally {
        for (const [did, kept] of batch) if (this.pending.get(did) === kept) this.pending.delete(did);
      }
    });
    return this.flushing;
  }
}

/** Where a store's `keep` setting keeps DID resolutions: in IndexedDB unless it keeps everything in memory. */
export function didStoreFor(keep: string): IndexedDidStore | undefined {
  return keep !== "memory" && typeof indexedDB !== "undefined" ? new IndexedDidStore() : undefined;
}

/** The device's resolver, as the store row is configured. A key not found is looked for again at once. */
export function deviceResolver(config: {
  readonly directory: string;
  readonly dev: boolean;
  readonly keep: string;
  readonly did?: DidCacheConfig;
}): DidResolver {
  const store = didStoreFor(config.keep);
  return new DidResolver({
    directory: config.directory,
    dev: config.dev,
    refreshMs: 0,
    ...config.did,
    ...(store ? { store } : {}),
  });
}
