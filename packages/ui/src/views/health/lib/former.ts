// A health database V0.2 made on this origin, and how to open it under V0.3.
//
// Where V0.2 kept what opens it (sibian-os, read from its code):
// - The database: OPFS, opfs-sahpool VFS named "health", directory
//   /health/<first 16 characters of V0.2's identity id> (apps/health/db/key.ts
//   dirOf), file /health.db, sqlite3mc with cipher chacha20 and a 32-byte key
//   (apps/health/db.worker.ts, src/lib/health/db/wasm.ts). Web Lock
//   "health:<identity id>".
// - The database key: V0.2's scratch, IndexedDB "sibian-os-<first 16 of the
//   identity id>", object store "scratch", key "health:dbkey" (kernel/
//   storage.js, kernel/caps-core.js: app key "health" + ":" + "dbkey"). Its
//   value is V0.2's box: "<iv>.<ciphertext>" in base64url, AES-GCM, holding
//   JSON {"k": "<64 hex>"} (apps/health/db/key.ts).
// - The box key: HKDF-SHA256 over the identity's device root D, salt
//   "sibian-box-1", info "app:health" (lib/box.js boxKey, kernel/keyring.js
//   box: "app:health" is not one of keyroot.js LEGACY_BOX, so it always comes
//   from D). D is kept in IndexedDB "sibian-os-keys", store "keys", under the
//   identity id: a version 2 entry holds it as `root`; a version 1 entry holds
//   the recovery key itself (`privateKey`: an extractable Ed25519 CryptoKey,
//   or {type: "seed", seed}) and D = HKDF-SHA256(seed, salt "sibian-did-1",
//   info "root") (lib/keyroot.js rootOf). Store "meta", key "current", names
//   the identity in use.
//
// Every one of these is on this origin, so V0.3 can open the database without
// asking anyone: `openExisting` reads them, derives V0.2's box key, and gives
// back a box and a scratch that answer as V0.2's did. Nothing is written to
// V0.2's stores and the database file is not touched; what V0.3 writes goes to
// the health space (the app's api).

import { boxKey, unseal } from "./box.ts";
import type { BoxApi } from "./os-types.ts";

/** One entry of V0.2's keyring, as kept (kernel/keyring.js). */
export interface FormerKey {
  readonly id: string;
  readonly v?: number;
  /** Version 2: the device root D. */
  readonly root?: Uint8Array;
  /** Version 1: the recovery key's private half. */
  readonly privateKey?: CryptoKey | { readonly type?: string; readonly seed?: Uint8Array };
}

/** Where V0.2 left its data: IndexedDB on this origin in a browser, objects in a test. */
export interface FormerSource {
  keys(): Promise<readonly FormerKey[]>;
  current(): Promise<string | null>;
  /** One of health's scratch values for an identity (V0.2's "health:<key>"). */
  scratch(id: string, key: string): Promise<unknown>;
}

/** What opens a V0.2 health database. */
export interface Former {
  /** V0.2's identity id: the database's directory and lock go by it. */
  readonly id: string;
  /** V0.2's box for health, which opens what V0.2 sealed. */
  readonly box: BoxApi;
  /** V0.2's scratch for health, read only. */
  scratch(key: string): Promise<unknown>;
}

export class FormerError extends Error {
  override name = "FormerError";
}

const enc = new TextEncoder();

async function hkdf(seed: Uint8Array<ArrayBuffer>, info: string, salt: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const base = await crypto.subtle.importKey("raw", seed, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) }, base, 256));
}

/** V0.2's device root D for a keyring entry. */
export async function rootOf(key: FormerKey): Promise<Uint8Array<ArrayBuffer>> {
  if (key.v === 2) {
    if (!(key.root instanceof Uint8Array) || key.root.length !== 32) throw new FormerError("V0.2's keyring entry has no device root");
    return new Uint8Array(key.root);
  }
  const p = key.privateKey;
  let seed: Uint8Array<ArrayBuffer>;
  if (p && typeof p === "object" && "seed" in p && p.seed instanceof Uint8Array) seed = new Uint8Array(p.seed);
  else if (typeof CryptoKey !== "undefined" && p instanceof CryptoKey) seed = new Uint8Array(await crypto.subtle.exportKey("pkcs8", p)).slice(-32);
  else throw new FormerError("V0.2's keyring entry has no private key");
  return hkdf(seed, "root", enc.encode("sibian-did-1"));
}

/** V0.2's box for health, from a keyring entry. Only opens: sealing is V0.3's (the health space's secret). */
export function formerBox(key: FormerKey): BoxApi {
  let made: Promise<CryptoKey> | null = null;
  const k = (): Promise<CryptoKey> => {
    made ??= rootOf(key).then((root) => boxKey(root, "app:health"));
    return made;
  };
  const no = (): Promise<never> => Promise.reject(new FormerError("V0.2's box only opens"));
  return {
    open: async (sealed) => unseal(await k(), sealed),
    seal: no,
    sealFile: no,
    openFile: no,
  };
}

/**
 * Finds the V0.2 health database on this origin and what opens it. `id` is
 * V0.2's identity id when the upgrade knows it. Without it: the one identity
 * whose scratch holds a database key, or, among several, the one V0.2 had in
 * use. None: undefined. Throws a FormerError when there is one but it cannot
 * be opened (no key to derive from, a key that does not open the box), or
 * when several could be meant and none is in use: guessing would show
 * someone else's data.
 */
export async function openExisting(source: FormerSource, id?: string): Promise<Former | undefined> {
  const keys = await source.keys();
  const held: FormerKey[] = [];
  for (const k of keys) if (typeof (await source.scratch(k.id, "dbkey")) === "string") held.push(k);
  let key: FormerKey | undefined;
  if (id !== undefined) key = held.find((k) => k.id === id);
  else if (held.length === 1) key = held[0];
  else if (held.length > 1) {
    const current = await source.current();
    key = held.find((k) => k.id === current);
    if (!key) throw new FormerError("several V0.2 identities on this device have a health database, and none is in use");
  }
  if (!key) return undefined;
  const box = formerBox(key);
  const sealed = (await source.scratch(key.id, "dbkey")) as string;
  let opened: unknown;
  try {
    opened = await box.open(sealed);
  } catch {
    throw new FormerError("V0.2's database key does not open with V0.2's identity on this device");
  }
  const k = (opened as { k?: unknown } | null)?.k;
  if (typeof k !== "string" || !/^[0-9a-f]{64}$/.test(k)) throw new FormerError("V0.2's database key is not one");
  const kept = key;
  return { id: kept.id, box, scratch: (name) => source.scratch(kept.id, name) };
}

const request = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });

/** Opens one of V0.2's IndexedDB databases only if it is there, so that looking creates nothing. */
async function openIfThere(name: string): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === "undefined") return undefined;
  if (typeof indexedDB.databases === "function" && !(await indexedDB.databases()).some((d) => d.name === name)) return undefined;
  const r = indexedDB.open(name);
  // A database that was not there would be made at version 1 with nothing in it: give it up.
  r.onupgradeneeded = () => r.transaction?.abort();
  try {
    return await request(r);
  } catch {
    return undefined;
  }
}

async function get(db: IDBDatabase, store: string, key: IDBValidKey): Promise<unknown> {
  if (!db.objectStoreNames.contains(store)) return undefined;
  return request(db.transaction(store, "readonly").objectStore(store).get(key));
}

/** V0.2's stores on this origin, read only. */
export function originSource(): FormerSource {
  const scratchDbs = new Map<string, Promise<IDBDatabase | undefined>>();
  return {
    async keys() {
      const db = await openIfThere("sibian-os-keys");
      if (!db?.objectStoreNames.contains("keys")) return [];
      try {
        return (await request(db.transaction("keys", "readonly").objectStore("keys").getAll())) as FormerKey[];
      } finally {
        db.close();
      }
    },
    async current() {
      const db = await openIfThere("sibian-os-keys");
      if (!db) return null;
      try {
        const v = await get(db, "meta", "current");
        return typeof v === "string" ? v : null;
      } finally {
        db.close();
      }
    },
    async scratch(id, key) {
      const name = `sibian-os-${id.slice(0, 16)}`;
      let db = scratchDbs.get(name);
      if (!db) {
        db = openIfThere(name);
        scratchDbs.set(name, db);
      }
      const opened = await db;
      return opened ? get(opened, "scratch", `health:${key}`) : undefined;
    },
  };
}
