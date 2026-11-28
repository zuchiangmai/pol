// The keys this origin holds, in IndexedDB ("pol", store "keys"). Multiple
// accounts live side by side, each under `account:<did>`, with the active
// account's DID kept under "current" (absent while signed out, when the page
// runs as a brand-new visitor). Legacy single-slot entries under "me" are
// migrated in place on first read. The rotation key stays with the account on
// the device that made the identity (owner 2026-11-21), and is never handed to
// another origin. Where the page has no IndexedDB, accounts stay in memory for
// the page's life.

export interface Held {
  did: string;
  /** The 32 bytes of the Ed25519 private key. */
  secret: Uint8Array;
  /** The rotation key's 32 secret bytes, on the device that made the identity. */
  rotation?: { curve: "p256" | "k256"; secret: Uint8Array };
  /**
   * When the person first filled the recovery key back on this device. With `rotation` the device keeps its copy
   * (owner 2026-11-21); without it, a device from before that dropped its copy then. Absent with neither: this
   * device never held the key (it was logged in from another one).
   */
  saved?: number;
  /** When the person last filled the key back here (recovery.ts nextCheck: when they are asked again). */
  checked?: number;
  /** When they pressed 稍后 on being asked to fill it back: not asked again before a week has passed. */
  later?: number;
  /** Cached name in the city, so the account switcher can show it offline and while signed out. */
  name?: string;
  /** Cached handle (<name>.<domain>), when known. */
  handle?: string;
  /** First-city sync anchor DID (`homeCity`) carrying unaddressed personal records (`me/box`). */
  homeCity?: string;
  /** Per-city cached display names and handles (`cityDid -> { name?, handle? }`), preventing cross-city overwrites. */
  profiles?: Readonly<Record<string, { readonly name?: string; readonly handle?: string }>>;
  /** When this account was last active on this device, for ordering the switcher. */
  used?: number;
}

const DB = "pol";
const STORE = "keys";
const LEGACY_ID = "me";
const CURRENT = "current";
const PREFIX = "account:";

const keyOf = (did: string): string => `${PREFIX}${did}`;

const isHeld = (v: unknown): v is Held =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as Held).did === "string" &&
  (v as Held).did !== "" &&
  (v as Held).secret instanceof Uint8Array;

function merged(before: Held | undefined, incoming: Held, used: number): Held {
  if (!before) return { ...incoming, used };
  const keepRotation = incoming.rotation === undefined && before.rotation !== undefined;
  const profiles = before.profiles || incoming.profiles ? { ...(before.profiles ?? {}), ...(incoming.profiles ?? {}) } : undefined;
  const homeCity = incoming.homeCity ?? before.homeCity;
  return {
    ...incoming,
    ...(keepRotation
      ? {
          rotation: before.rotation,
          ...(before.saved === undefined ? {} : { saved: before.saved }),
          ...(before.checked === undefined ? {} : { checked: before.checked }),
          ...(before.later === undefined ? {} : { later: before.later }),
        }
      : {}),
    ...(incoming.name !== undefined ? { name: incoming.name } : before.name !== undefined ? { name: before.name } : {}),
    ...(incoming.handle !== undefined ? { handle: incoming.handle } : before.handle !== undefined ? { handle: before.handle } : {}),
    ...(homeCity === undefined ? {} : { homeCity }),
    ...(profiles === undefined ? {} : { profiles }),
    used,
  };
}

function ordered(items: readonly Held[], current: string | undefined): Held[] {
  return [...items].sort((a, b) => {
    if (a.did === current && b.did !== current) return -1;
    if (b.did === current && a.did !== current) return 1;
    const diff = (b.used ?? 0) - (a.used ?? 0);
    return diff !== 0 ? diff : a.did < b.did ? -1 : a.did > b.did ? 1 : 0;
  });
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
  const [legacy, current] = await Promise.all([reqDone<unknown>(store.get(LEGACY_ID)), reqDone<unknown>(store.get(CURRENT))]);
  await readDone;
  if (!isHeld(legacy)) return;
  const writeTx = db.transaction(STORE, "readwrite");
  const writeDone = txDone(writeTx);
  const writeStore = writeTx.objectStore(STORE);
  const existing = await reqDone<unknown>(writeStore.get(keyOf(legacy.did)));
  writeStore.put(merged(isHeld(existing) ? existing : undefined, legacy, legacy.used ?? stamp()), keyOf(legacy.did));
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
  /** Updates cached display metadata (name, handle, per-city profile, or homeCity) for a held account without changing who is active. */
  note(
    did: string,
    info: {
      readonly city?: string;
      readonly name?: string | null;
      readonly handle?: string | null;
      readonly homeCity?: string;
    },
  ): Promise<void>;
  /** Makes a held account the active one; false when `did` is not held on this device. */
  activate(did: string): Promise<boolean>;
  /** Signs out of the active account while keeping every held account on this device. */
  deactivate(): Promise<void>;
  /** Permanently removes an account's keys from this device (the active one when `did` is omitted). */
  forget(did?: string): Promise<void>;
}

/** The keys in IndexedDB where the page has it, else in memory for as long as the page is open. */
export function keysHere(idb: IDBFactory | undefined = typeof indexedDB === "undefined" ? undefined : indexedDB): Keys {
  let lastUsed = 0;
  const stamp = (): number => {
    lastUsed = Math.max(Date.now(), lastUsed + 1);
    return lastUsed;
  };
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
          const held = await reqDone<unknown>(s.get(keyOf(current)));
          return isHeld(held) ? held : undefined;
        });
      },
      async get(did) {
        return runTx("readonly", async (s) => {
          const held = await reqDone<unknown>(s.get(keyOf(did)));
          return isHeld(held) ? held : undefined;
        });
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
            const v = values[i];
            if (typeof k === "string" && k.startsWith(PREFIX) && isHeld(v)) out.push(v);
          }
          return ordered(out, typeof current === "string" ? current : undefined);
        });
      },
      async save(held, activate = true) {
        const now = stamp();
        await runTx("readwrite", async (s) => {
          const before = await reqDone<unknown>(s.get(keyOf(held.did)));
          const prev = isHeld(before) ? before : undefined;
          s.put(merged(prev, held, activate ? now : (prev?.used ?? now)), keyOf(held.did));
          if (activate) s.put(held.did, CURRENT);
        });
      },
      async note(did, info) {
        await runTx("readwrite", async (s) => {
          const before = await reqDone<unknown>(s.get(keyOf(did)));
          if (!isHeld(before)) return;
          const prevCity = info.city ? before.profiles?.[info.city] : undefined;
          const nextCity =
            info.city && ((info.name !== undefined && info.name !== null) || (info.handle !== undefined && info.handle !== null))
              ? {
                  ...(prevCity ?? {}),
                  ...(info.name !== undefined && info.name !== null ? { name: info.name } : {}),
                  ...(info.handle !== undefined && info.handle !== null ? { handle: info.handle } : {}),
                }
              : undefined;
          const next: Held = {
            ...before,
            ...(info.name !== undefined && info.name !== null ? { name: info.name } : {}),
            ...(info.handle !== undefined && info.handle !== null ? { handle: info.handle } : {}),
            ...(info.homeCity !== undefined ? { homeCity: info.homeCity } : {}),
            ...(info.city && nextCity ? { profiles: { ...(before.profiles ?? {}), [info.city]: nextCity } } : {}),
          };
          s.put(next, keyOf(did));
        });
      },
      async activate(did) {
        return runTx("readwrite", async (s) => {
          const before = await reqDone<unknown>(s.get(keyOf(did)));
          if (!isHeld(before)) return false;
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
      accounts.set(held.did, merged(prev, held, activate ? now : (prev?.used ?? now)));
      if (activate) current = held.did;
    },
    note: async (did, info) => {
      const prev = accounts.get(did);
      if (!prev) return;
      const prevCity = info.city ? prev.profiles?.[info.city] : undefined;
      const nextCity =
        info.city && ((info.name !== undefined && info.name !== null) || (info.handle !== undefined && info.handle !== null))
          ? {
              ...(prevCity ?? {}),
              ...(info.name !== undefined && info.name !== null ? { name: info.name } : {}),
              ...(info.handle !== undefined && info.handle !== null ? { handle: info.handle } : {}),
            }
          : undefined;
      accounts.set(did, {
        ...prev,
        ...(info.name !== undefined && info.name !== null ? { name: info.name } : {}),
        ...(info.handle !== undefined && info.handle !== null ? { handle: info.handle } : {}),
        ...(info.homeCity !== undefined ? { homeCity: info.homeCity } : {}),
        ...(info.city && nextCity ? { profiles: { ...(prev.profiles ?? {}), [info.city]: nextCity } } : {}),
      });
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
