import { ConfigIssue, type Field, isVolatile, type Live } from "@pol/boot/config";
import { DidResolver, type DidStore, type KeptDid, RESOLVER_DEFAULTS } from "@pol/zu";
import { OpfsAuxClient, type OpfsAuxEnv } from "./opfs-aux.ts";
import { mayKeepOpfs } from "./opfs-db.ts";

export const DID_DB = "pol-did";
const STORE = "dids";
const BY_TIME = "fetchedAt";
const DROP_AFTER_MS = 30 * 24 * 60 * 60_000;

export interface DidCacheConfig {
  readonly ttlMs: number;
  readonly maxStaleMs: number;
  readonly maxStaleAuthMs: number;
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

class MemoryDidStore implements DidStore {
  private readonly rows = new Map<string, KeptDid>();

  async get(did: string): Promise<unknown> {
    return this.rows.get(did);
  }

  async put(kept: KeptDid): Promise<void> {
    this.rows.set(kept.did, kept);
  }

  async delete(did: string): Promise<void> {
    this.rows.delete(did);
  }

  close(): void {
    this.rows.clear();
  }
}

export class IndexedDidStore implements DidStore {
  private readonly name: string;
  private readonly now: () => number;
  private db: Promise<IDBDatabase> | undefined;
  private readonly pending = new Map<string, KeptDid | null>();
  private flushing: Promise<void> | undefined;

  constructor(name: string = DID_DB, now: () => number = () => Date.now()) {
    this.name = name;
    this.now = now;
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
    const range = IDBKeyRange.bound(0, this.now() - DROP_AFTER_MS);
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

export class OpfsDidStore implements DidStore {
  private readonly client: OpfsAuxClient;
  private readonly pending = new Map<string, KeptDid | null>();
  private flushing: Promise<void> | undefined;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private triggerFlush: (() => void) | undefined;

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
    this.flushing ??= new Promise<void>((resolve) => {
      this.triggerFlush = () => {
        if (this.flushTimer !== undefined) {
          clearTimeout(this.flushTimer);
          this.flushTimer = undefined;
        }
        this.triggerFlush = undefined;
        resolve();
      };
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        this.triggerFlush = undefined;
        resolve();
      }, 0);
    }).then(() => this.drainPending());
    return this.flushing;
  }

  private async drainPending(): Promise<void> {
    this.flushing = undefined;
    while (this.pending.size > 0) {
      const batch = [...this.pending];
      try {
        await this.client.call("did.flush", batch);
      } finally {
        for (const [did, kept] of batch) {
          if (this.pending.get(did) === kept) this.pending.delete(did);
        }
      }
    }
  }

  async closeAsync(): Promise<void> {
    this.triggerFlush?.();
    if (this.flushing) {
      await this.flushing.catch(() => undefined);
    } else if (this.pending.size > 0) {
      await this.drainPending().catch(() => undefined);
    }
    await this.client.closeAsync();
  }

  close(): void {
    void this.closeAsync();
  }
}

export interface OpenDidStoreOptions {
  readonly opfs?: OpfsAuxEnv | undefined;
  readonly indexedDb?: ((name: string) => DidStore & { close(): void }) | undefined;
}

export function openDidStore(
  keep: string,
  name: string = DID_DB,
  options: OpenDidStoreOptions = {},
): (DidStore & { close(): void; closeAsync?(): Promise<void> }) | undefined {
  if (keep === "memory") return new MemoryDidStore();
  const indexed = (): (DidStore & { close(): void }) | undefined =>
    options.indexedDb?.(name) ?? (typeof indexedDB === "undefined" ? new MemoryDidStore() : new IndexedDidStore(name));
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

  const closeAsync = async (): Promise<void> => {
    closed = true;
    if (activeOpfs) {
      const target = activeOpfs;
      activeOpfs = undefined;
      await target.closeAsync();
      return;
    }
    if (!chosen) return;
    const store = await chosen.catch(() => undefined);
    if (store instanceof OpfsDidStore) await store.closeAsync();
    else store?.close();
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
      void closeAsync();
    },
    closeAsync,
  };
}

export function deviceResolver(
  config: {
    readonly directory: string;
    readonly dev: boolean;
    readonly keep: string;
    readonly did?: Live<DidCacheConfig>;
    readonly opfs?: OpfsAuxEnv;
  },
  givenStore?: DidStore,
): DidResolver {
  const store = givenStore ?? openDidStore(config.keep, DID_DB, { opfs: config.opfs });
  const did = config.did;
  return new DidResolver({
    directory: config.directory,
    dev: config.dev,
    refreshMs: 0,
    retryMs: config.dev ? 50 : 500,
    ...(did === undefined
      ? {}
      : isVolatile(did)
        ? {
            ttlMs: { get: () => did.get().ttlMs },
            maxStaleMs: { get: () => did.get().maxStaleMs },
            maxStaleAuthMs: { get: () => did.get().maxStaleAuthMs },
            timeoutMs: { get: () => did.get().timeoutMs },
          }
        : did),
    ...(store ? { store } : {}),
  });
}
