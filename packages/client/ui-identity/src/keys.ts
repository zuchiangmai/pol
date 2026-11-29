import { decodeHeld, encodeHeld, type Held, type KeyringKv, mergeHeld, normalizeHeld } from "@pol/contract/identity";
import { decode, encode } from "@pol/zu";

export type { Held } from "@pol/contract/identity";

const DB = "pol";
const STORE = "keys";
const LEGACY_ID = "me";
const CURRENT = "current";
const PREFIX = "account:";

const keyOf = (did: string): string => `${PREFIX}${did}`;

function ordered(items: readonly Held[], current: string | undefined): Held[] {
  return [...items].sort((a, b) => {
    if (a.did === current && b.did !== current) return -1;
    if (b.did === current && a.did !== current) return 1;
    const diff = (b.used ?? 0) - (a.used ?? 0);
    return diff !== 0 ? diff : a.did < b.did ? -1 : a.did > b.did ? 1 : 0;
  });
}

function applyNote(
  before: Held,
  info: {
    readonly city?: string;
    readonly name?: string | null;
    readonly handle?: string | null;
    readonly homeCity?: string;
    readonly vault?: Uint8Array;
    readonly recoveryAge?: string | null;
  },
): Held {
  const prevCity = info.city ? before.profiles?.[info.city] : undefined;
  const nextCity =
    info.city && ((info.name !== undefined && info.name !== null) || (info.handle !== undefined && info.handle !== null))
      ? {
          ...(prevCity ?? {}),
          ...(info.name !== undefined && info.name !== null ? { name: info.name } : {}),
          ...(info.handle !== undefined && info.handle !== null ? { handle: info.handle } : {}),
        }
      : undefined;
  const { recoveryAge: prevRecoveryAge, ...rest } = before;
  const nextRecoveryAge = info.recoveryAge === null ? undefined : (info.recoveryAge ?? prevRecoveryAge);
  return {
    ...rest,
    ...(info.name !== undefined && info.name !== null ? { name: info.name } : {}),
    ...(info.handle !== undefined && info.handle !== null ? { handle: info.handle } : {}),
    ...(info.homeCity !== undefined ? { homeCity: info.homeCity } : {}),
    ...(info.vault !== undefined ? { vault: info.vault } : {}),
    ...(nextRecoveryAge !== undefined ? { recoveryAge: nextRecoveryAge } : {}),
    ...(info.city && nextCity ? { profiles: { ...(before.profiles ?? {}), [info.city]: nextCity } } : {}),
  };
}

function decodeCurrentDid(bytes: Uint8Array | undefined): string | undefined {
  if (!bytes) return undefined;
  try {
    const val = decode(bytes);
    return typeof val === "string" && val !== "" ? val : undefined;
  } catch {
    return undefined;
  }
}

function keysFromKv(kv: KeyringKv, stamp: () => number): Keys {
  let chain: Promise<unknown> = Promise.resolve();
  const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const writeBatch = async (puts: readonly (readonly [string, Uint8Array])[], deletes: readonly string[]): Promise<void> => {
    if (kv.batch) {
      await kv.batch(puts, deletes);
      return;
    }
    for (const k of deletes) await kv.delete(k);
    for (const [k, v] of puts) await kv.put(k, v);
  };

  return {
    load: () =>
      serialize(async () => {
        const current = decodeCurrentDid(await kv.get(CURRENT));
        if (!current) return undefined;
        const raw = await kv.get(keyOf(current));
        return raw ? decodeHeld(raw) : undefined;
      }),
    get: (did) =>
      serialize(async () => {
        const raw = await kv.get(keyOf(did));
        return raw ? decodeHeld(raw) : undefined;
      }),
    list: () =>
      serialize(async () => {
        const all = await kv.entries();
        let current: string | undefined;
        const out: Held[] = [];
        for (const [k, v] of all) {
          if (k === CURRENT) {
            current = decodeCurrentDid(v);
          } else if (k.startsWith(PREFIX)) {
            const held = decodeHeld(v);
            if (held) out.push(held);
          }
        }
        return ordered(out, current);
      }),
    save: (held, activate = true) =>
      serialize(async () => {
        const now = stamp();
        const rawBefore = await kv.get(keyOf(held.did));
        const prev = rawBefore ? decodeHeld(rawBefore) : undefined;
        const next = mergeHeld(prev, held, activate ? now : (prev?.used ?? now));
        const puts: [string, Uint8Array][] = [[keyOf(held.did), encodeHeld(next)]];
        if (activate) puts.push([CURRENT, encode(held.did)]);
        await writeBatch(puts, []);
      }),
    note: (did, info) =>
      serialize(async () => {
        const rawBefore = await kv.get(keyOf(did));
        const before = rawBefore ? decodeHeld(rawBefore) : undefined;
        if (!before) return;
        await kv.put(keyOf(did), encodeHeld(applyNote(before, info)));
      }),
    activate: (did) =>
      serialize(async () => {
        const rawBefore = await kv.get(keyOf(did));
        const before = rawBefore ? decodeHeld(rawBefore) : undefined;
        if (!before) return false;
        await writeBatch(
          [
            [keyOf(did), encodeHeld({ ...before, used: stamp() })],
            [CURRENT, encode(did)],
          ],
          [],
        );
        return true;
      }),
    deactivate: () =>
      serialize(async () => {
        await kv.delete(CURRENT);
      }),
    forget: (did) =>
      serialize(async () => {
        const current = decodeCurrentDid(await kv.get(CURRENT));
        const target = did ?? current;
        if (!target) return;
        const deletes = current === target ? [keyOf(target), CURRENT] : [keyOf(target)];
        await writeBatch([], deletes);
      }),
  };
}

function isKeyringKv(v: IDBFactory | KeyringKv): v is KeyringKv {
  return "entries" in v && typeof v.entries === "function";
}

function open(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
}

function reqDone<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

async function migrateLegacyOnDb(db: IDBDatabase, stamp: () => number): Promise<void> {
  const readTx = db.transaction(STORE, "readonly");
  const readDone = txDone(readTx);
  const store = readTx.objectStore(STORE);
  const [legacyRaw, current] = await Promise.all([reqDone<unknown>(store.get(LEGACY_ID)), reqDone<unknown>(store.get(CURRENT))]);
  await readDone;
  const legacy = normalizeHeld(legacyRaw);
  if (!legacy) return;
  const writeTx = db.transaction(STORE, "readwrite");
  const writeDone = txDone(writeTx);
  const writeStore = writeTx.objectStore(STORE);
  const existing = normalizeHeld(await reqDone<unknown>(writeStore.get(keyOf(legacy.did))));
  writeStore.put(mergeHeld(existing, legacy, legacy.used ?? stamp()), keyOf(legacy.did));
  if (typeof current !== "string" || current === "") writeStore.put(legacy.did, CURRENT);
  writeStore.delete(LEGACY_ID);
  await writeDone;
}

/** Where the person's keys are kept on this device. */
export interface Keys {
  /** The active account's keys; undefined while signed out or with no identity here. */
  load(): Promise<Held | undefined>;
  /** A specific account's keys on this device, if held. */
  get(did: string): Promise<Held | undefined>;
  /** Every account held on this device, active and most recently used first. */
  list(): Promise<Held[]>;
  /** Saves an account's keys under its DID; makes it the active account unless `activate` is false. */
  save(held: Held, activate?: boolean): Promise<void>;
  /** Updates cached display metadata or `VaultKeyring` bytes for a held account without changing who is active. */
  note(
    did: string,
    info: {
      readonly city?: string;
      readonly name?: string | null;
      readonly handle?: string | null;
      readonly homeCity?: string;
      readonly vault?: Uint8Array;
      readonly recoveryAge?: string | null;
    },
  ): Promise<void>;
  /** Makes a held account the active one; false when `did` is not held on this device. */
  activate(did: string): Promise<boolean>;
  /** Signs out of the active account while keeping every held account on this device. */
  deactivate(): Promise<void>;
  /** Permanently removes an account's keys from this device (the active one when `did` is omitted). */
  forget(did?: string): Promise<void>;
}

/** The keys in an OPFS `KeyringKv`, in IndexedDB where the page has it, or in memory while the page is open. */
export function keysHere(backend: IDBFactory | KeyringKv | undefined = typeof indexedDB === "undefined" ? undefined : indexedDB): Keys {
  let lastUsed = 0;
  const stamp = (): number => {
    lastUsed = Math.max(Date.now(), lastUsed + 1);
    return lastUsed;
  };
  if (backend && isKeyringKv(backend)) {
    return keysFromKv(backend, stamp);
  }
  const idb = backend;
  if (idb) {
    let dbPromise: Promise<IDBDatabase> | undefined;
    let migrated = false;
    const getDb = (): Promise<IDBDatabase> => {
      dbPromise ??= open(idb)
        .then(async (db) => {
          db.onversionchange = () => {
            db.close();
            dbPromise = undefined;
          };
          db.onclose = () => {
            dbPromise = undefined;
          };
          if (!migrated) {
            migrated = true;
            await migrateLegacyOnDb(db, stamp).catch(() => {
              migrated = false;
            });
          }
          return db;
        })
        .catch((err) => {
          dbPromise = undefined;
          throw err;
        });
      return dbPromise;
    };
    const runTx = async <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => Promise<T> | T): Promise<T> => {
      const db = await getDb();
      const tx = db.transaction(STORE, mode);
      const done = txDone(tx);
      const out = await fn(tx.objectStore(STORE));
      await done;
      return out;
    };
    return {
      async load() {
        return runTx("readonly", async (s) => {
          const current = await reqDone<unknown>(s.get(CURRENT));
          if (typeof current !== "string" || current === "") return undefined;
          return normalizeHeld(await reqDone<unknown>(s.get(keyOf(current))));
        });
      },
      async get(did) {
        return runTx("readonly", async (s) => normalizeHeld(await reqDone<unknown>(s.get(keyOf(did)))));
      },
      async list() {
        return runTx("readonly", async (s) => {
          const [current, keys, values] = await Promise.all([
            reqDone<unknown>(s.get(CURRENT)),
            reqDone<IDBValidKey[]>(s.getAllKeys()),
            reqDone<unknown[]>(s.getAll()),
          ]);
          const out: Held[] = [];
          for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const held = normalizeHeld(values[i]);
            if (typeof k === "string" && k.startsWith(PREFIX) && held) out.push(held);
          }
          return ordered(out, typeof current === "string" ? current : undefined);
        });
      },
      async save(held, activate = true) {
        const now = stamp();
        await runTx("readwrite", async (s) => {
          const prev = normalizeHeld(await reqDone<unknown>(s.get(keyOf(held.did))));
          s.put(mergeHeld(prev, held, activate ? now : (prev?.used ?? now)), keyOf(held.did));
          if (activate) s.put(held.did, CURRENT);
        });
      },
      async note(did, info) {
        await runTx("readwrite", async (s) => {
          const before = normalizeHeld(await reqDone<unknown>(s.get(keyOf(did))));
          if (!before) return;
          s.put(applyNote(before, info), keyOf(did));
        });
      },
      async activate(did) {
        return runTx("readwrite", async (s) => {
          const before = normalizeHeld(await reqDone<unknown>(s.get(keyOf(did))));
          if (!before) return false;
          s.put({ ...before, used: stamp() }, keyOf(did));
          s.put(did, CURRENT);
          return true;
        });
      },
      async deactivate() {
        await runTx("readwrite", (s) => {
          s.delete(CURRENT);
        });
      },
      async forget(did) {
        await runTx("readwrite", async (s) => {
          const current = await reqDone<unknown>(s.get(CURRENT));
          const target = did ?? (typeof current === "string" ? current : undefined);
          if (!target) return;
          s.delete(keyOf(target));
          if (current === target) s.delete(CURRENT);
        });
      },
    };
  }

  const accounts = new Map<string, Held>();
  let current: string | undefined;
  return {
    load: async () => (current !== undefined ? accounts.get(current) : undefined),
    get: async (did) => accounts.get(did),
    list: async () => ordered([...accounts.values()], current),
    save: async (held, activate = true) => {
      const now = stamp();
      const prev = accounts.get(held.did);
      accounts.set(held.did, mergeHeld(prev, held, activate ? now : (prev?.used ?? now)));
      if (activate) current = held.did;
    },
    note: async (did, info) => {
      const prev = accounts.get(did);
      if (!prev) return;
      accounts.set(did, applyNote(prev, info));
    },
    activate: async (did) => {
      const prev = accounts.get(did);
      if (!prev) return false;
      accounts.set(did, { ...prev, used: stamp() });
      current = did;
      return true;
    },
    deactivate: async () => {
      current = undefined;
    },
    forget: async (did) => {
      const target = did ?? current;
      if (!target) return;
      accounts.delete(target);
      if (current === target) current = undefined;
    },
  };
}
