import { ConfigIssue, type Field } from "@pol/boot/config";
import { DidResolver, type DidStore, type KeptDid, RESOLVER_DEFAULTS } from "@pol/zu";
import { OpfsAuxClient, type OpfsAuxEnv } from "./opfs-aux.ts";
import { mayKeepOpfs } from "./opfs-db.ts";

/** The database that keeps this device's DID resolutions. */
export const DID_DB = "pol-did";
const STORE = "dids";
const BY_TIME = "fetchedAt";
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
      db.onversionchange = () => db.close();
      void this.drop(db).catch(() => undefined);
      return db;
    })();
    return this.db;
  }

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

/** OPFS WASM SQLite Worker-backed `DidStore` coalescing mutations per turn into single SQLite transactions. */
export class OpfsDidStore implements DidStore {
  private readonly client: OpfsAuxClient;
  private readonly pending = new Map<string, KeptDid | null>();
  private flushing: Promise<void> | undefined;

  constructor(name: string = DID_DB, env: OpfsAuxEnv = {}) {
    this.client = new OpfsAuxClient({ kind: "did", dbName: name }, env);
  }

  ready(): Promise<void> {
    return this.client.ready();
  }

  leads(): boolean {
    return this.client.leads();
  }

  async get(did: string): Promise<unknown> {
    const waiting = this.pending.get(did);
    if (waiting !== undefined) return waiting ?? undefined;
    return this.client.call("did.get", did);
  }

  put(kept: KeptDid): Promise<void> {
    this.pending.set(kept.did, kept);
    return this.flush();
  }

  delete(did: string): Promise<void> {
    this.pending.set(did, null);
    return this.flush();
  }

  private flush(): Promise<void> {
    this.flushing ??= new Promise<void>((resolve) => setTimeout(resolve, 0)).then(async () => {
      this.flushing = undefined;
      const batch = [...this.pending];
      if (batch.length === 0) return;
      try {
        await this.client.call("did.flush", batch);
      } finally {
        for (const [did, kept] of batch) {
          if (this.pending.get(did) === kept) this.pending.delete(did);
        }
      }
    });
    return this.flushing;
  }

  closeAsync(): Promise<void> {
    return this.client.closeAsync();
  }

  close(): void {
    this.client.close();
  }
}

/** Options for `openDidStore`, allowing test injection of OPFS Worker and IndexedDB backends. */
export interface OpenDidStoreOptions {
  readonly opfs?: OpfsAuxEnv | undefined;
  readonly indexedDb?: ((name: string) => DidStore & { close(): void }) | undefined;
}

/** Opens the persistent `DidStore` for `keep` ("auto", "opfs", "indexeddb", or "memory"), or `undefined` when ephemeral. */
export function openDidStore(
  keep: string,
  name: string = DID_DB,
  options: OpenDidStoreOptions = {},
): (DidStore & { close(): void }) | undefined {
  if (keep === "memory") return undefined;
  const indexed = (): (DidStore & { close(): void }) | undefined =>
    options.indexedDb?.(name) ?? (typeof indexedDB === "undefined" ? undefined : new IndexedDidStore(name));
  if (keep === "indexeddb") return indexed();
  const canTryOpfs = options.opfs?.createWorker !== undefined || mayKeepOpfs();
  if (!canTryOpfs) {
    if (keep === "opfs") throw new RangeError("this page has no OPFS Worker storage to keep DID resolutions in");
    return indexed();
  }

  let closed = false;
  let activeOpfs: OpfsDidStore | undefined;
  let chosen: Promise<(DidStore & { close(): void }) | undefined> | undefined;

  const ensure = (): Promise<(DidStore & { close(): void }) | undefined> => {
    if (closed) return Promise.resolve(undefined);
    if (!chosen) {
      chosen = (async () => {
        const opfs = new OpfsDidStore(name, options.opfs);
        activeOpfs = opfs;
        try {
          await opfs.ready();
          if (closed) {
            await opfs.closeAsync();
            return undefined;
          }
          return opfs;
        } catch (err) {
          activeOpfs = undefined;
          await opfs.closeAsync();
          if (closed) return undefined;
          const why = err instanceof Error ? err.message : String(err);
          if (keep === "opfs") throw new RangeError(`this page cannot keep DID resolutions in OPFS: ${why}`);
          return indexed();
        }
      })();
      chosen.catch(() => undefined);
    }
    return chosen;
  };

  return {
    get: async (did) => {
      const store = await ensure();
      return store ? store.get(did) : undefined;
    },
    put: async (kept) => {
      const store = await ensure();
      if (store) await store.put(kept);
    },
    delete: async (did) => {
      const store = await ensure();
      if (store) await store.delete(did);
    },
    close: () => {
      closed = true;
      if (activeOpfs) {
        const target = activeOpfs;
        activeOpfs = undefined;
        target.close();
        return;
      }
      void chosen?.then(
        (store) => store?.close(),
        () => undefined,
      );
    },
  };
}

/** The device's resolver, as the store row is configured. A key not found is looked for again at once. */
export function deviceResolver(
  config: {
    readonly directory: string;
    readonly dev: boolean;
    readonly keep: string;
    readonly did?: DidCacheConfig;
    readonly opfs?: OpfsAuxEnv;
  },
  givenStore?: DidStore,
): DidResolver {
  const store = givenStore ?? openDidStore(config.keep, DID_DB, { opfs: config.opfs });
  return new DidResolver({
    directory: config.directory,
    dev: config.dev,
    refreshMs: 0,
    ...config.did,
    ...(store ? { store } : {}),
  });
}
