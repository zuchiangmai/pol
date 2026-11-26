// pol: Health's own secret and scratch, kept by the page in its own IndexedDB, not in pol's ctx.data (owner,
// 2026-11-25: depend on pol's DID as little as possible). pol's data spaces follow the signed-in identity (a
// store per DID, and memory only while signed out), so the database key kept there changed with sign-in and the
// one database on this device stopped opening (SQLITE_NOTADB). Here nothing depends on who is signed in.
//
// It gives the page the same two things the model did (HealthModel's `secret` and `scratch`), so everything
// above it is unchanged: the health account, link codes, LAN sync, the inbox, exports and merges.
//
// - Every value is sealed with AES-GCM under one key the browser made and keeps (a non-extractable CryptoKey,
//   kept in IndexedDB as the browser's own object: it can be used here, never read out). The key name is bound to
//   each ciphertext, so a value can't be moved to another key.
// - The key and the secret are made once, under a cross-tab lock: two tabs opening for the first time at once get
//   the same ones.
// - `fresh()` says whether this browser's store was just made: the page then clears what the old storage left
//   (health databases whose keys it can no longer find), once.

import type { HealthModel } from "../model.ts";

/** The little of IndexedDB used here; tests give a map */
export interface Kv {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Removes every value */
  clear(): Promise<void>;
}

/** The part of the Web Locks API used here */
export interface Locks {
  request<T>(name: string, fn: () => Promise<T>): Promise<T>;
}

export interface PageStore extends Pick<HealthModel, "secret" | "scratch"> {
  /** True when the store's key was made by this page load: nothing was kept here before */
  fresh(): Promise<boolean>;
  /** Forgets everything kept here, the key too (「清空数据」): the next page load starts a new store */
  clear(): Promise<void>;
}

const K_KEY = "key";
const K_SECRET = "secret";
const SCRATCH = "scratch:";
const LOCK = "zu-health:store";

interface Sealed {
  iv: Uint8Array;
  ct: Uint8Array;
}
const isSealed = (x: unknown): x is Sealed =>
  !!x && typeof x === "object" && (x as Sealed).iv instanceof Uint8Array && (x as Sealed).ct instanceof Uint8Array;

const enc = new TextEncoder();
const dec = new TextDecoder();
const aad = (name: string): Uint8Array<ArrayBuffer> => enc.encode(`zu-health\u0000${name}`).slice();

export function createPageStore({ kv, locks, crypto: c = crypto }: { kv: Kv; locks?: Locks | undefined; crypto?: Crypto }): PageStore {
  const serially = <T>(fn: () => Promise<T>): Promise<T> => (locks ? locks.request(LOCK, fn) : fn());
  let made = false;
  let keyP: Promise<CryptoKey> | null = null;
  const key = (): Promise<CryptoKey> => {
    keyP ??= serially(async () => {
      const kept = await kv.get(K_KEY);
      if (kept instanceof CryptoKey) return kept;
      /* no key: whatever is still here was sealed under one that is gone (a tab writing while 「清空数据」 ran) */
      await kv.clear();
      const k = await c.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      await kv.put(K_KEY, k);
      made = true;
      return k;
    }).catch((e) => {
      keyP = null;
      throw e;
    });
    return keyP;
  };

  const seal = async (name: string, plain: Uint8Array): Promise<Sealed> => {
    const iv = c.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await c.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(name) }, await key(), plain.slice()));
    return { iv, ct };
  };
  const open = async (name: string, s: Sealed): Promise<Uint8Array> =>
    new Uint8Array(await c.subtle.decrypt({ name: "AES-GCM", iv: s.iv.slice(), additionalData: aad(name) }, await key(), s.ct.slice()));

  let secretP: Promise<Uint8Array> | null = null;
  const secret = (): Promise<Uint8Array> => {
    secretP ??= (async () => {
      await key();
      return serially(async () => {
        const kept = await kv.get(K_SECRET);
        if (isSealed(kept)) return open(K_SECRET, kept);
        const bytes = c.getRandomValues(new Uint8Array(32));
        await kv.put(K_SECRET, await seal(K_SECRET, bytes));
        return bytes;
      });
    })().catch((e) => {
      secretP = null;
      throw e;
    });
    return secretP.then((b) => b.slice());
  };

  return {
    secret,
    fresh: async () => {
      await key();
      return made;
    },
    clear: () =>
      serially(async () => {
        await kv.clear();
        keyP = null;
        secretP = null;
        made = false;
      }),
    scratch: {
      async get(name) {
        const kept = await kv.get(SCRATCH + name);
        if (!isSealed(kept)) return undefined;
        return dec.decode(await open(SCRATCH + name, kept));
      },
      async set(name, json) {
        if (json === undefined) return kv.delete(SCRATCH + name);
        await kv.put(SCRATCH + name, await seal(SCRATCH + name, enc.encode(json)));
      },
    },
  };
}

/** A Kv over a map: where the page has no IndexedDB (some private modes, tests). Nothing stays past this page load */
export function mapKv(m = new Map<string, unknown>()): Kv {
  return {
    get: async (key) => m.get(key),
    put: async (key, value) => void m.set(key, value),
    delete: async (key) => void m.delete(key),
    clear: async () => m.clear(),
  };
}

/** The page's IndexedDB as a Kv: one database `zu-health`, one object store `kv` */
export function idbKv(idb: IDBFactory = indexedDB, name = "zu-health"): Kv {
  let dbP: Promise<IDBDatabase> | null = null;
  const db = (): Promise<IDBDatabase> => {
    dbP ??= new Promise<IDBDatabase>((resolve, reject) => {
      const r = idb.open(name, 1);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains("kv")) r.result.createObjectStore("kv");
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }).catch((e) => {
      dbP = null;
      throw e;
    });
    return dbP;
  };
  const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const d = await db();
    return new Promise<T>((resolve, reject) => {
      const t = d.transaction("kv", mode);
      const r = fn(t.objectStore("kv"));
      t.oncomplete = () => resolve(r.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  return {
    get: (key) => run("readonly", (s) => s.get(key)),
    put: async (key, value) => void (await run("readwrite", (s) => s.put(value, key))),
    delete: async (key) => void (await run("readwrite", (s) => s.delete(key))),
    clear: async () => void (await run("readwrite", (s) => s.clear())),
  };
}

/** The browser's Web Locks, when it has them */
export const pageLocks = (): Locks | undefined => {
  const l = typeof navigator !== "undefined" ? navigator.locks : undefined;
  return l ? { request: (name, fn) => l.request(name, () => fn()) } : undefined;
};
