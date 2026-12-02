import { decodeHeld, encodeHeld, type Held, mergeHeld, normalizeHeld } from "@pol/contract/identity";
import { decode, encode, equalBytes, type KeptDid, utf8 } from "@pol/zu";
import type { Sealed } from "./data-db.ts";
import type { StoredFile } from "./file-db.ts";
import { opfsRecordSubdir, purgeOpfsRecordDb } from "./idb-migrate.ts";
import type { SqlDriver, SqlStatement } from "./sqlite-core.ts";

/** Root OPFS directory holding auxiliary WASM SQLite databases (`files`, `data`, `did`, `keys`). */
export const OPFS_AUX_ROOT = "pol-sqlite";

/** Default database name for the device's OPFS SQLite multi-account keyring. */
export const KEYRING_DB = "pol-keys";

/** Legacy IndexedDB database name holding the `"keys"` object store. */
export const LEGACY_KEYRING_IDB = "pol";

/** Key in the IndexedDB `"keys"` fallback store marking un-reconciled degraded writes (`"1"`). */
export const IDB_DIRTY_KEY = "idb_dirty";

/** Maps an OPFS keyring `dbName` to its sibling IndexedDB fallback/mirror database name. */
export function idbKeyringName(dbName: string): string {
  return dbName === KEYRING_DB ? LEGACY_KEYRING_IDB : `${LEGACY_KEYRING_IDB}:${dbName}`;
}

/** Retention window in milliseconds before stale cached DID resolutions are pruned on open. */
export const DID_DROP_AFTER_MS = 30 * 24 * 60 * 60_000;

const MOVED_KEY = "idb_moved";
const MOVED_TEXT = "1";
const MOVED_BLOB = Uint8Array.of(49);
const FILE_LOT = 250;

/** Auxiliary database store kind managed by the shared OPFS SQLite Worker engine. */
export type AuxKind = "files" | "data" | "did" | "keys";

/** Initialization parameters sent to the auxiliary OPFS SQLite Worker. */
export interface AuxInit {
  readonly kind: AuxKind;
  readonly dbName: string;
  readonly space?: string | undefined;
}

/** RPC operation names supported by the auxiliary OPFS SQLite Worker. */
export type AuxOp =
  | "files.load"
  | "files.put"
  | "files.update"
  | "files.file"
  | "files.bytes"
  | "files.remove"
  | "data.key"
  | "data.load"
  | "data.put"
  | "data.remove"
  | "did.get"
  | "did.flush"
  | "keys.get"
  | "keys.entries"
  | "keys.put"
  | "keys.delete"
  | "keys.batch"
  | "keys.replace";

function asBytes(val: unknown): Uint8Array {
  if (val instanceof Uint8Array) return new Uint8Array(val);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength).slice();
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0));
  return new Uint8Array(0);
}

function asOptionalBytes(val: unknown): Uint8Array | undefined {
  if (val instanceof Uint8Array) return new Uint8Array(val);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength).slice();
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0));
  return undefined;
}

/** Decodes a collision-free OPFS subdirectory name produced by `opfsRecordSubdir` back into its `dbName`. */
export function decodeOpfsSubdir(subdir: string): string {
  if (subdir === "default") return "";
  return subdir.replace(/_([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

/** True when `dbName` is an account-scoped Pod store owned by `did` (excluding standalone `health` spaces). */
export function belongsToAccount(dbName: string, did: string): boolean {
  if (did === "" || dbName === `pol-data:${did}:health` || dbName.startsWith("pol-data:device:")) return false;
  return (
    dbName === `pol-records:${did}` ||
    dbName === `pol-files:${did}` ||
    dbName === `pol-data:${did}` ||
    dbName.startsWith(`pol-data:${did}:`)
  );
}

/** Extracts the owning account DID from an account-scoped `dbName`, or `undefined` for device/public stores. */
export function accountOwnerOfDb(dbName: string): string | undefined {
  if (dbName.startsWith("pol-files:did:")) return dbName.slice("pol-files:".length);
  if (dbName.startsWith("pol-records:did:")) return dbName.slice("pol-records:".length);
  if (dbName.startsWith("pol-data:did:") && !dbName.endsWith(":health")) {
    const match = /^pol-data:(did:[^:]+:[^:]+)(?::|$)/.exec(dbName);
    return match?.[1];
  }
  return undefined;
}

/** Deletes `/pol-sqlite/<subdir>` for `dbName` when the caller already holds `pol-opfs-lock:<dbName>`. */
export async function removeOpfsAuxDir(dbName: string): Promise<void> {
  const getDir = globalThis.navigator?.storage?.getDirectory;
  if (typeof getDir !== "function") return;
  try {
    const root = await getDir.call(globalThis.navigator.storage);
    const auxRoot = await root.getDirectoryHandle(OPFS_AUX_ROOT);
    await auxRoot.removeEntry(opfsRecordSubdir(dbName), { recursive: true });
  } catch {}
}

/** Acquires `pol-opfs-lock:<dbName>` (up to `waitMs`) and deletes `/pol-sqlite/<subdir>` for `dbName`. */
export async function purgeOpfsAuxDb(dbName: string, waitMs = 5_000): Promise<void> {
  if (typeof globalThis.navigator?.storage?.getDirectory !== "function") return;
  const remove = (): Promise<void> => removeOpfsAuxDir(dbName);
  const locks = globalThis.navigator?.locks;
  if (!locks) return remove();
  const gaveUp = new AbortController();
  const timer = setTimeout(() => gaveUp.abort(), waitMs);
  try {
    await locks.request(`pol-opfs-lock:${dbName}`, { signal: gaveUp.signal }, remove);
  } catch {
    await remove();
  } finally {
    clearTimeout(timer);
  }
}

/** Deletes all OPFS directories (`/pol-records` and `/pol-sqlite`) belonging to `did`, leaving `health` untouched. */
export async function purgeOpfsAccountStores(did: string, waitMs = 5_000): Promise<void> {
  if (did === "") return;
  await purgeOpfsRecordDb(`pol-records:${did}`, waitMs);
  const getDir = globalThis.navigator?.storage?.getDirectory;
  if (typeof getDir !== "function") return;
  let auxNames: string[] = [];
  try {
    const root = await getDir.call(globalThis.navigator.storage);
    const auxRoot = await root.getDirectoryHandle(OPFS_AUX_ROOT);
    const iter = (auxRoot as { entries?: () => AsyncIterable<[string, unknown]> }).entries;
    if (typeof iter === "function") {
      for await (const [subdir] of iter.call(auxRoot)) {
        const dbName = decodeOpfsSubdir(subdir);
        if (belongsToAccount(dbName, did)) auxNames.push(dbName);
      }
    } else {
      auxNames = [`pol-files:${did}`, `pol-data:${did}`, `pol-data:${did}:personal`];
    }
  } catch {
    return;
  }
  await Promise.all(auxNames.map((name) => purgeOpfsAuxDb(name, waitMs)));
}

class StmtCache {
  private readonly driver: SqlDriver;
  private readonly map = new Map<string, SqlStatement>();
  constructor(driver: SqlDriver) {
    this.driver = driver;
  }
  stmt(sql: string): SqlStatement {
    let st = this.map.get(sql);
    if (!st) {
      st = this.driver.prepare(sql);
      this.map.set(sql, st);
    }
    return st;
  }
  tx<T>(work: () => T): T {
    this.driver.exec("begin immediate");
    try {
      const out = work();
      this.driver.exec("commit");
      return out;
    } catch (err) {
      try {
        this.driver.exec("rollback");
      } catch {}
      throw err;
    }
  }
  close(): void {
    this.map.clear();
    this.driver.close();
  }
}

/** SQLite storage core backing `OpfsFileDb` (`meta` + `files` tables). */
export class SqliteFilesCore {
  private readonly sql: StmtCache;

  constructor(driver: SqlDriver) {
    driver.exec(`
      create table if not exists meta (k text primary key, v text not null);
      create table if not exists files (
        cid text primary key,
        json text not null,
        bytes blob not null
      );
    `);
    this.sql = new StmtCache(driver);
  }

  getMeta(k: string): string | undefined {
    const row = this.sql.stmt("select v from meta where k = ?").get(k);
    return typeof row?.v === "string" ? row.v : undefined;
  }

  setMeta(k: string, v: string): void {
    this.sql.stmt("insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v").run(k, v);
  }

  load(): StoredFile[] {
    const rows = this.sql.stmt("select json from files").all();
    const out: StoredFile[] = [];
    for (const row of rows) {
      if (typeof row.json === "string") out.push(JSON.parse(row.json) as StoredFile);
    }
    return out;
  }

  put(file: StoredFile, bytes: Uint8Array): void {
    this.sql
      .stmt(
        "insert into files (cid, json, bytes) values (?, ?, ?) on conflict (cid) do update set json = excluded.json, bytes = excluded.bytes",
      )
      .run(file.cid, JSON.stringify(file), bytes);
  }

  putMissingBatch(entries: readonly { readonly file: StoredFile; readonly bytes: Uint8Array }[]): number {
    if (entries.length === 0) return 0;
    return this.sql.tx(() => {
      const check = this.sql.stmt("select 1 as ok from files where cid = ?");
      const ins = this.sql.stmt("insert or ignore into files (cid, json, bytes) values (?, ?, ?)");
      let copied = 0;
      for (const { file, bytes } of entries) {
        if (check.get(file.cid)) continue;
        ins.run(file.cid, JSON.stringify(file), bytes);
        copied += 1;
      }
      return copied;
    });
  }

  update(file: StoredFile): void {
    this.sql.stmt("update files set json = ? where cid = ?").run(JSON.stringify(file), file.cid);
  }

  file(cid: string): StoredFile | undefined {
    const row = this.sql.stmt("select json from files where cid = ?").get(cid);
    return typeof row?.json === "string" ? (JSON.parse(row.json) as StoredFile) : undefined;
  }

  bytes(cid: string): Uint8Array | undefined {
    const row = this.sql.stmt("select bytes from files where cid = ?").get(cid);
    return row ? asBytes(row.bytes) : undefined;
  }

  remove(cid: string): void {
    this.sql.stmt("delete from files where cid = ?").run(cid);
  }

  close(): void {
    this.sql.close();
  }
}

const dataItemId = (type: string, key: string): string => `${type}\u0000${key}`;

/** SQLite storage core backing `OpfsDataDb` (`meta` + `items` tables). */
export class SqliteDataCore {
  private readonly sql: StmtCache;

  constructor(driver: SqlDriver) {
    driver.exec(`
      create table if not exists meta (k text primary key, v blob not null);
      create table if not exists items (
        id text primary key,
        type text not null,
        item_key text not null,
        iv blob not null,
        ciphertext blob not null
      );
    `);
    this.sql = new StmtCache(driver);
  }

  getMeta(k: string): Uint8Array | undefined {
    const row = this.sql.stmt("select v from meta where k = ?").get(k);
    return row ? asBytes(row.v) : undefined;
  }

  setMeta(k: string, v: Uint8Array): void {
    this.sql.stmt("insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v").run(k, v);
  }

  ensureRawKey(makeRandom32?: () => Uint8Array): Uint8Array {
    const existing = this.getMeta("aes_key");
    if (existing && existing.byteLength === 32) return existing;
    const fresh = (makeRandom32 ?? (() => globalThis.crypto.getRandomValues(new Uint8Array(32))))();
    this.sql.stmt("insert or ignore into meta (k, v) values ('aes_key', ?)").run(fresh);
    const kept = this.getMeta("aes_key");
    if (kept?.byteLength !== 32) throw new Error("failed to persist 256-bit AES key in SQLite");
    return kept;
  }

  hasItem(type: string, key: string): boolean {
    return this.sql.stmt("select 1 as ok from items where id = ?").get(dataItemId(type, key)) !== undefined;
  }

  load(): Sealed[] {
    const rows = this.sql.stmt("select type, item_key, iv, ciphertext from items").all();
    return rows.map((row) => ({
      type: String(row.type),
      key: String(row.item_key),
      iv: asBytes(row.iv),
      ciphertext: asBytes(row.ciphertext),
    }));
  }

  put(item: Sealed): void {
    this.sql
      .stmt(
        "insert into items (id, type, item_key, iv, ciphertext) values (?, ?, ?, ?, ?) on conflict (id) do update set type = excluded.type, item_key = excluded.item_key, iv = excluded.iv, ciphertext = excluded.ciphertext",
      )
      .run(dataItemId(item.type, item.key), item.type, item.key, item.iv, item.ciphertext);
  }

  putMigratedBatch(entries: readonly Sealed[]): number {
    return this.sql.tx(() => {
      const ins = this.sql.stmt("insert or ignore into items (id, type, item_key, iv, ciphertext) values (?, ?, ?, ?, ?)");
      let count = 0;
      for (const item of entries) {
        const id = dataItemId(item.type, item.key);
        if (!this.hasItem(item.type, item.key)) {
          ins.run(id, item.type, item.key, item.iv, item.ciphertext);
          count += 1;
        }
      }
      this.setMeta(MOVED_KEY, MOVED_BLOB);
      return count;
    });
  }

  remove(type: string, key: string): void {
    this.sql.stmt("delete from items where id = ?").run(dataItemId(type, key));
  }

  close(): void {
    this.sql.close();
  }
}

/** SQLite storage core backing `OpfsDidStore` (`meta` + `dids` tables + `dids_fetched_at` index). */
export class SqliteDidCore {
  private readonly sql: StmtCache;

  constructor(driver: SqlDriver) {
    driver.exec(`
      create table if not exists meta (k text primary key, v text not null);
      create table if not exists dids (
        did text primary key,
        fetched_at integer not null,
        json text not null
      );
      create index if not exists dids_fetched_at on dids(fetched_at);
    `);
    this.sql = new StmtCache(driver);
  }

  getMeta(k: string): string | undefined {
    const row = this.sql.stmt("select v from meta where k = ?").get(k);
    return typeof row?.v === "string" ? row.v : undefined;
  }

  setMeta(k: string, v: string): void {
    this.sql.stmt("insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v").run(k, v);
  }

  pruneBefore(cutoffMs: number): void {
    this.sql.stmt("delete from dids where fetched_at <= ?").run(Math.trunc(cutoffMs));
  }

  get(did: string): KeptDid | undefined {
    const row = this.sql.stmt("select json from dids where did = ?").get(did);
    return typeof row?.json === "string" ? (JSON.parse(row.json) as KeptDid) : undefined;
  }

  flush(batch: readonly (readonly [string, KeptDid | null])[]): void {
    if (batch.length === 0) return;
    this.sql.tx(() => {
      const del = this.sql.stmt("delete from dids where did = ?");
      const put = this.sql.stmt(
        "insert into dids (did, fetched_at, json) values (?, ?, ?) on conflict (did) do update set fetched_at = excluded.fetched_at, json = excluded.json",
      );
      for (const [did, kept] of batch) {
        if (kept === null) del.run(did);
        else put.run(did, Math.trunc(kept.fetchedAt), JSON.stringify(kept));
      }
    });
  }

  putMissingBatch(rows: readonly KeptDid[]): number {
    if (rows.length === 0) return 0;
    return this.sql.tx(() => {
      const check = this.sql.stmt("select 1 as ok from dids where did = ?");
      const ins = this.sql.stmt("insert or ignore into dids (did, fetched_at, json) values (?, ?, ?)");
      let copied = 0;
      for (const row of rows) {
        if (check.get(row.did)) continue;
        ins.run(row.did, Math.trunc(row.fetchedAt), JSON.stringify(row));
        copied += 1;
      }
      return copied;
    });
  }

  close(): void {
    this.sql.close();
  }
}

/** SQLite storage core backing `OpfsKeyringKv` (`meta` + `kv` tables). */
export class SqliteKeysCore {
  private readonly sql: StmtCache;

  constructor(driver: SqlDriver) {
    driver.exec(`
      create table if not exists meta (k text primary key, v text not null);
      create table if not exists kv (
        k text primary key,
        v blob not null
      );
    `);
    this.sql = new StmtCache(driver);
  }

  getMeta(k: string): string | undefined {
    const row = this.sql.stmt("select v from meta where k = ?").get(k);
    return typeof row?.v === "string" ? row.v : undefined;
  }

  setMeta(k: string, v: string): void {
    this.sql.stmt("insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v").run(k, v);
  }

  get(key: string): Uint8Array | undefined {
    const row = this.sql.stmt("select v from kv where k = ?").get(key);
    return row ? asBytes(row.v) : undefined;
  }

  entries(): (readonly [string, Uint8Array])[] {
    const rows = this.sql.stmt("select k, v from kv order by k asc").all();
    return rows.map((row) => [String(row.k), asBytes(row.v)] as const);
  }

  put(key: string, value: Uint8Array): void {
    this.sql.stmt("insert into kv (k, v) values (?, ?) on conflict (k) do update set v = excluded.v").run(key, value);
  }

  delete(key: string): void {
    this.sql.stmt("delete from kv where k = ?").run(key);
  }

  batch(puts: readonly (readonly [string, Uint8Array])[], deletes: readonly string[]): void {
    this.sql.tx(() => {
      const del = this.sql.stmt("delete from kv where k = ?");
      const put = this.sql.stmt("insert into kv (k, v) values (?, ?) on conflict (k) do update set v = excluded.v");
      for (const k of deletes) del.run(k);
      for (const [k, v] of puts) put.run(k, v);
    });
  }

  putMigratedBatch(entries: readonly (readonly [string, Uint8Array])[]): number {
    return this.sql.tx(() => {
      const check = this.sql.stmt("select 1 as ok from kv where k = ?");
      const ins = this.sql.stmt("insert or ignore into kv (k, v) values (?, ?)");
      let copied = 0;
      for (const [k, v] of entries) {
        if (check.get(k)) continue;
        ins.run(k, v);
        copied += 1;
      }
      this.setMeta(MOVED_KEY, MOVED_TEXT);
      return copied;
    });
  }

  replaceAllBatch(entries: readonly (readonly [string, Uint8Array])[]): number {
    return this.sql.tx(() => {
      this.sql.stmt("delete from kv").run();
      const ins = this.sql.stmt("insert into kv (k, v) values (?, ?) on conflict (k) do update set v = excluded.v");
      let copied = 0;
      for (const [k, v] of entries) {
        ins.run(k, v);
        copied += 1;
      }
      this.setMeta(MOVED_KEY, MOVED_TEXT);
      return copied;
    });
  }

  close(): void {
    this.sql.close();
  }
}

/** Discriminated union of opened auxiliary SQLite cores. */
export type SqliteAuxStore =
  | { readonly kind: "files"; readonly core: SqliteFilesCore }
  | { readonly kind: "data"; readonly core: SqliteDataCore }
  | { readonly kind: "did"; readonly core: SqliteDidCore }
  | { readonly kind: "keys"; readonly core: SqliteKeysCore };

/** Instantiates the matching `SqliteAuxStore` over `driver` for `kind`. */
export function openSqliteAuxStore(driver: SqlDriver, kind: AuxKind): SqliteAuxStore {
  switch (kind) {
    case "files":
      return { kind: "files", core: new SqliteFilesCore(driver) };
    case "data":
      return { kind: "data", core: new SqliteDataCore(driver) };
    case "did":
      return { kind: "did", core: new SqliteDidCore(driver) };
    case "keys":
      return { kind: "keys", core: new SqliteKeysCore(driver) };
  }
}

/** Dispatches a typed Worker RPC against an open `SqliteAuxStore`. */
export function executeAuxRpc(store: SqliteAuxStore, op: AuxOp, args: readonly unknown[]): unknown {
  switch (op) {
    case "files.load":
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      return store.core.load();
    case "files.put":
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.put(args[0] as StoredFile, args[1] as Uint8Array);
      return undefined;
    case "files.update":
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.update(args[0] as StoredFile);
      return undefined;
    case "files.file":
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      return store.core.file(args[0] as string);
    case "files.bytes":
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      return store.core.bytes(args[0] as string);
    case "files.remove":
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.remove(args[0] as string);
      return undefined;
    case "data.key":
      if (store.kind !== "data") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      return store.core.ensureRawKey();
    case "data.load":
      if (store.kind !== "data") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      return store.core.load();
    case "data.put":
      if (store.kind !== "data") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.put(args[0] as Sealed);
      return undefined;
    case "data.remove":
      if (store.kind !== "data") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.remove(args[0] as string, args[1] as string);
      return undefined;
    case "did.get":
      if (store.kind !== "did") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      return store.core.get(args[0] as string);
    case "did.flush":
      if (store.kind !== "did") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.flush(args[0] as readonly (readonly [string, KeptDid | null])[]);
      return undefined;
    case "keys.get":
      if (store.kind !== "keys") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      return store.core.get(args[0] as string);
    case "keys.entries":
      if (store.kind !== "keys") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      return store.core.entries();
    case "keys.put":
      if (store.kind !== "keys") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.put(args[0] as string, args[1] as Uint8Array);
      return undefined;
    case "keys.delete":
      if (store.kind !== "keys") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.delete(args[0] as string);
      return undefined;
    case "keys.batch":
      if (store.kind !== "keys") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.batch(args[0] as readonly (readonly [string, Uint8Array])[], args[1] as readonly string[]);
      return undefined;
    case "keys.replace":
      if (store.kind !== "keys") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.replaceAllBatch(args[0] as readonly (readonly [string, Uint8Array])[]);
      return undefined;
  }
}

/** Collects standalone `ArrayBuffer`s on Worker replies for zero-copy `postMessage` transfer. */
export function collectAuxTransfers(value: unknown): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const addBytes = (candidate: unknown): void => {
    if (
      candidate instanceof Uint8Array &&
      candidate.buffer instanceof ArrayBuffer &&
      candidate.byteOffset === 0 &&
      candidate.byteLength === candidate.buffer.byteLength
    ) {
      seen.add(candidate.buffer);
    }
  };
  addBytes(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      addBytes(item);
      if (Array.isArray(item)) {
        addBytes(item[1]);
      } else if (item !== null && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        addBytes(rec.iv);
        addBytes(rec.ciphertext);
        addBytes(rec.bytes);
      }
    }
  }
  return [...seen];
}

function idbDone<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function idbTxComplete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function idbDelete(factory: IDBFactory, name: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const req = factory.deleteDatabase(name);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      req.onblocked = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/** Opens an existing IndexedDB database containing `requiredStore`, or returns `undefined` without leaving an empty database. */
export async function openExistingIdb(idb: IDBFactory, name: string, requiredStore: string): Promise<IDBDatabase | undefined> {
  if (typeof idb.databases === "function") {
    try {
      const listed = await idb.databases();
      if (!listed.some((entry) => entry.name === name)) return undefined;
    } catch {}
  }
  let made = false;
  const open = idb.open(name);
  open.onupgradeneeded = (event) => {
    if (event.oldVersion === 0) {
      made = true;
      try {
        open.transaction?.abort();
      } catch {}
    }
  };
  let db: IDBDatabase;
  try {
    db = await idbDone(open);
  } catch (err) {
    if (made) {
      await idbDelete(idb, name);
      return undefined;
    }
    throw err;
  }
  if (made || !db.objectStoreNames.contains(requiredStore)) {
    db.close();
    if (made) await idbDelete(idb, name);
    return undefined;
  }
  return db;
}

/** Encodes a legacy IndexedDB keyring value (`string`, `Held`, or bytes) into canonical OPFS bytes. */
export function encodeLegacyKeyringValue(key: string, val: unknown): Uint8Array | undefined {
  if (key === IDB_DIRTY_KEY) return undefined;
  const bytes = asOptionalBytes(val);
  if (bytes) return bytes;
  if (key === "current") {
    return typeof val === "string" && val !== "" ? encode(val) : undefined;
  }
  if (key.startsWith("account:")) {
    const held = normalizeHeld(val);
    return held ? encodeHeld(held) : undefined;
  }
  return undefined;
}

/** Decodes canonical OPFS keyring bytes into legacy IndexedDB representation when lossless, otherwise keeps raw bytes. */
export function decodeForLegacyIdb(key: string, value: Uint8Array): unknown {
  if (key === "current") {
    try {
      const d = decode(value);
      if (typeof d === "string" && d !== "" && equalBytes(encode(d), value)) return d;
    } catch {}
    return new Uint8Array(value);
  }
  if (key.startsWith("account:")) {
    const held = decodeHeld(value);
    if (held && key === `account:${held.did}` && equalBytes(encodeHeld(held), value)) return held;
    return new Uint8Array(value);
  }
  return new Uint8Array(value);
}

/** Normalizes raw IndexedDB `"keys"` entries (including legacy `"me"` and passthrough bytes) into sorted OPFS entries. */
export function normalizeIdbKeyringEntries(
  rawKeys: readonly IDBValidKey[],
  rawValues: readonly unknown[],
  now: number,
): [string, Uint8Array][] {
  const accounts = new Map<string, Held>();
  let currentBytes: Uint8Array | undefined;
  let legacyMe: Held | undefined;
  const passthrough: [string, Uint8Array][] = [];
  for (let i = 0; i < rawKeys.length; i++) {
    const k = rawKeys[i];
    const v = rawValues[i];
    if (typeof k !== "string" || k === IDB_DIRTY_KEY) continue;
    if (k === "current") {
      if (typeof v === "string" && v !== "") {
        currentBytes = encode(v);
      } else {
        const bytes = asOptionalBytes(v);
        if (bytes) currentBytes = bytes;
      }
    } else if (k === "me") {
      const bytes = asOptionalBytes(v);
      legacyMe = bytes ? decodeHeld(bytes) : normalizeHeld(v);
    } else if (k.startsWith("account:")) {
      const bytes = asOptionalBytes(v);
      const held = bytes ? decodeHeld(bytes) : normalizeHeld(v);
      if (held && k === `account:${held.did}` && (!bytes || equalBytes(encodeHeld(held), bytes))) {
        accounts.set(held.did, held);
      } else if (bytes) {
        passthrough.push([k, bytes]);
      }
    } else {
      const bytes = asOptionalBytes(v);
      if (bytes) passthrough.push([k, bytes]);
    }
  }
  if (legacyMe) {
    const prev = accounts.get(legacyMe.did);
    accounts.set(legacyMe.did, mergeHeld(prev, legacyMe, legacyMe.used ?? now));
    if (!currentBytes) currentBytes = encode(legacyMe.did);
  }
  const out: [string, Uint8Array][] = [...passthrough];
  for (const [did, held] of accounts) {
    out.push([`account:${did}`, encodeHeld(held)]);
  }
  if (currentBytes) {
    out.push(["current", currentBytes]);
  }
  return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function openOrCreateKeyringIdb(idb: IDBFactory, name: string): Promise<IDBDatabase> {
  const open = idb.open(name, 1);
  open.onupgradeneeded = () => {
    if (!open.result.objectStoreNames.contains("keys")) open.result.createObjectStore("keys");
  };
  return idbDone(open);
}

function rewriteIdbKeysStore(
  store: IDBObjectStore,
  existingKeys: readonly IDBValidKey[],
  entries: readonly (readonly [string, Uint8Array])[],
): void {
  for (const k of existingKeys) {
    store.delete(k);
  }
  for (const [k, v] of entries) {
    if (k !== IDB_DIRTY_KEY) store.put(decodeForLegacyIdb(k, v), k);
  }
}

async function reconcileKeyringIdb(
  db: IDBDatabase,
  core: SqliteKeysCore,
  alreadyMoved: boolean,
  opfsEntries: readonly (readonly [string, Uint8Array])[],
  options: AuxMoveOptions,
): Promise<number> {
  const tx = db.transaction("keys", "readwrite");
  const done = idbTxComplete(tx);
  const s = tx.objectStore("keys");
  if (alreadyMoved) {
    const [flag, rawKeys, rawValues] = await Promise.all([
      idbDone<unknown>(s.get(IDB_DIRTY_KEY)),
      idbDone<IDBValidKey[]>(s.getAllKeys()),
      idbDone<unknown[]>(s.getAll()),
    ]);
    if (flag === "1") {
      const toInsert = normalizeIdbKeyringEntries(rawKeys, rawValues, options.now);
      s.delete(IDB_DIRTY_KEY);
      await done;
      const copied = core.replaceAllBatch(toInsert);
      if (copied > 0) options.progress?.(copied);
      return copied;
    }
    rewriteIdbKeysStore(s, rawKeys, opfsEntries);
    await done;
    return 0;
  }
  const [rawKeys, rawValues] = await Promise.all([idbDone<IDBValidKey[]>(s.getAllKeys()), idbDone<unknown[]>(s.getAll())]);
  const toInsert = normalizeIdbKeyringEntries(rawKeys, rawValues, options.now);
  let copied: number;
  try {
    copied = core.putMigratedBatch(toInsert);
    rewriteIdbKeysStore(s, rawKeys, core.entries());
  } catch (err) {
    try {
      tx.abort();
    } catch {}
    await done.catch(() => undefined);
    throw err;
  }
  await done;
  if (copied > 0) options.progress?.(copied);
  return copied;
}

function normalizeStoredFile(raw: unknown): StoredFile | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.cid !== "string" || typeof obj.size !== "number" || typeof obj.type !== "string") return undefined;
  return {
    cid: obj.cid,
    size: obj.size,
    type: obj.type,
    ...(typeof obj.delivery === "string" ? { delivery: obj.delivery } : {}),
    ...(typeof obj.queued === "number" ? { queued: obj.queued } : {}),
    ...(Array.isArray(obj.sentOrigins) ? { sentOrigins: obj.sentOrigins.filter((x): x is string => typeof x === "string") } : {}),
    ...(Array.isArray(obj.targetOrigins) ? { targetOrigins: obj.targetOrigins.filter((x): x is string => typeof x === "string") } : {}),
    ...(obj.kept === "copy" ? { kept: "copy" as const } : {}),
    ...(typeof obj.usedAt === "number" ? { usedAt: obj.usedAt } : {}),
  };
}

function normalizeSealed(raw: unknown): Sealed | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const iv = asOptionalBytes(obj.iv);
  const ciphertext = asOptionalBytes(obj.ciphertext);
  if (typeof obj.type !== "string" || typeof obj.key !== "string" || !iv || !ciphertext) return undefined;
  return { type: obj.type, key: obj.key, iv, ciphertext };
}

function normalizeKeptDid(raw: unknown, cutoff: number): KeptDid | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (
    obj.v !== 1 ||
    typeof obj.did !== "string" ||
    typeof obj.directory !== "string" ||
    typeof obj.fetchedAt !== "number" ||
    obj.fetchedAt <= cutoff ||
    !Array.isArray(obj.keys) ||
    !Array.isArray(obj.handles) ||
    typeof obj.active !== "boolean" ||
    !Array.isArray(obj.removedAt) ||
    typeof obj.services !== "object" ||
    obj.services === null
  ) {
    return undefined;
  }
  const removedAt: [string, number][] = [];
  for (const item of obj.removedAt) {
    if (Array.isArray(item) && typeof item[0] === "string" && typeof item[1] === "number") {
      removedAt.push([item[0], item[1]]);
    }
  }
  return {
    v: 1,
    did: obj.did,
    directory: obj.directory,
    fetchedAt: obj.fetchedAt,
    keys: obj.keys.filter((k): k is string => typeof k === "string"),
    handles: obj.handles.filter((h): h is string => typeof h === "string"),
    services: obj.services as KeptDid["services"],
    active: obj.active,
    removedAt,
    ...(typeof obj.last === "string" ? { last: obj.last } : {}),
  };
}

/** Options passed to `moveAuxIndexedDb` for one-time `files`/`data`/`did` migration and ongoing `keys` reconciliation. */
export interface AuxMoveOptions {
  readonly idb: IDBFactory | undefined;
  readonly now: number;
  readonly progress?: ((copied: number) => void) | undefined;
}

/** Migrates legacy IndexedDB `files`, `data`, and `did` stores once, and reconciles `keys` with its IndexedDB mirror/fallback. */
export async function moveAuxIndexedDb(store: SqliteAuxStore, init: AuxInit, options: AuxMoveOptions): Promise<number> {
  if (store.kind === "files") {
    if (store.core.getMeta(MOVED_KEY) === MOVED_TEXT) return 0;
    if (!options.idb) {
      store.core.setMeta(MOVED_KEY, MOVED_TEXT);
      return 0;
    }
    const db = await openExistingIdb(options.idb, init.dbName, "files");
    if (!db) {
      store.core.setMeta(MOVED_KEY, MOVED_TEXT);
      return 0;
    }
    try {
      const rawFiles = await idbDone<unknown[]>(db.transaction("files", "readonly").objectStore("files").getAll());
      const files = rawFiles.map(normalizeStoredFile).filter((f): f is StoredFile => f !== undefined);
      let copied = 0;
      if (files.length > 0 && db.objectStoreNames.contains("bytes")) {
        for (let at = 0; at < files.length; at += FILE_LOT) {
          const slice = files.slice(at, at + FILE_LOT);
          const bytesStore = db.transaction("bytes", "readonly").objectStore("bytes");
          const rawBlobs = await Promise.all(slice.map((f) => idbDone<unknown>(bytesStore.get(f.cid))));
          const batch: { readonly file: StoredFile; readonly bytes: Uint8Array }[] = [];
          for (let i = 0; i < slice.length; i++) {
            const file = slice[i];
            const blob = asOptionalBytes(rawBlobs[i]);
            if (file && blob) batch.push({ file, bytes: blob });
          }
          copied += store.core.putMissingBatch(batch);
          options.progress?.(copied);
        }
      }
      store.core.setMeta(MOVED_KEY, MOVED_TEXT);
      return copied;
    } finally {
      db.close();
    }
  }

  if (store.kind === "data") {
    const rawKey = store.core.ensureRawKey();
    const moved = store.core.getMeta(MOVED_KEY);
    if (moved && moved.byteLength === 1 && moved[0] === 49) return 0;
    if (!options.idb) {
      store.core.setMeta(MOVED_KEY, MOVED_BLOB);
      return 0;
    }
    const db = await openExistingIdb(options.idb, init.dbName, "items");
    if (!db?.objectStoreNames.contains("meta")) {
      db?.close();
      store.core.setMeta(MOVED_KEY, MOVED_BLOB);
      return 0;
    }
    let legacyKey: unknown;
    let rawItems: unknown[];
    try {
      const tx = db.transaction(["meta", "items"], "readonly");
      [legacyKey, rawItems] = await Promise.all([
        idbDone<unknown>(tx.objectStore("meta").get("key")),
        idbDone<unknown[]>(tx.objectStore("items").getAll()),
      ]);
    } finally {
      db.close();
    }
    const legacyItems = rawItems.map(normalizeSealed).filter((item): item is Sealed => item !== undefined);
    if (!legacyKey || legacyItems.length === 0) {
      store.core.setMeta(MOVED_KEY, MOVED_BLOB);
      return 0;
    }
    const space = init.space ?? (init.dbName.includes(":") ? init.dbName.slice(init.dbName.lastIndexOf(":") + 1) : init.dbName);
    const targetKey = await globalThis.crypto.subtle.importKey("raw", rawKey.slice(), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    const migrated: Sealed[] = [];
    for (const item of legacyItems) {
      if (store.core.hasItem(item.type, item.key)) continue;
      const aad = utf8(`${space}\u0000${item.type}\u0000${item.key}`).slice();
      const plain = await globalThis.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: item.iv.slice(), additionalData: aad },
        legacyKey as CryptoKey,
        item.ciphertext.slice(),
      );
      const nextIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const nextCiphertext = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: nextIv, additionalData: aad }, targetKey, plain);
      migrated.push({ type: item.type, key: item.key, iv: nextIv, ciphertext: new Uint8Array(nextCiphertext) });
    }
    const copied = store.core.putMigratedBatch(migrated);
    options.progress?.(copied);
    return copied;
  }

  if (store.kind === "did") {
    const cutoff = options.now - DID_DROP_AFTER_MS;
    let copied = 0;
    if (store.core.getMeta(MOVED_KEY) !== MOVED_TEXT) {
      if (options.idb) {
        const db = await openExistingIdb(options.idb, init.dbName, "dids");
        if (db) {
          try {
            const rawRows = await idbDone<unknown[]>(db.transaction("dids", "readonly").objectStore("dids").getAll());
            const valid = rawRows.map((r) => normalizeKeptDid(r, cutoff)).filter((r): r is KeptDid => r !== undefined);
            copied = store.core.putMissingBatch(valid);
            if (copied > 0) options.progress?.(copied);
          } finally {
            db.close();
          }
        }
      }
      store.core.setMeta(MOVED_KEY, MOVED_TEXT);
    }
    store.core.pruneBefore(cutoff);
    return copied;
  }

  const idbName = idbKeyringName(init.dbName);
  const alreadyMoved = store.core.getMeta(MOVED_KEY) === MOVED_TEXT;
  if (!options.idb) {
    if (!alreadyMoved) store.core.setMeta(MOVED_KEY, MOVED_TEXT);
    return 0;
  }
  const opfsEntries = store.core.entries();
  const existingDb = await openExistingIdb(options.idb, idbName, "keys");
  if (!existingDb) {
    if (opfsEntries.length === 0) {
      if (!alreadyMoved) store.core.setMeta(MOVED_KEY, MOVED_TEXT);
      return 0;
    }
    const db = await openOrCreateKeyringIdb(options.idb, idbName);
    try {
      return await reconcileKeyringIdb(db, store.core, alreadyMoved, opfsEntries, options);
    } finally {
      db.close();
    }
  }
  try {
    return await reconcileKeyringIdb(existingDb, store.core, alreadyMoved, opfsEntries, options);
  } finally {
    existingDb.close();
  }
}
