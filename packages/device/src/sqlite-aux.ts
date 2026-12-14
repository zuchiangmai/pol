import { decodeHeld, encodeHeld, type Held, mergeHeld, normalizeHeld } from "@pol/contract/identity";
import { decode, encode, equalBytes, type KeptDid, utf8 } from "@pol/zu";
import type { Sealed } from "./data-db.ts";
import type { BlobRetry, StoredFile } from "./file-db.ts";
import { opfsRecordSubdir, purgeOpfsRecordDb } from "./idb-migrate.ts";
import { removeEntryWithRetry } from "./opfs-entry.ts";
import type { SqlDriver, SqlStatement } from "./sqlite-core.ts";

export const OPFS_AUX_ROOT = "pol-sqlite";

export const OPFS_FILE_BLOBS_ROOT = "pol-files-blobs";

export const OPFS_INLINE_BLOB_MAX_BYTES = 16 * 1024;

const EMPTY_BLOB_SENTINEL = new Uint8Array(0);

export const KEYRING_DB = "pol-keys";

export const LEGACY_KEYRING_IDB = "pol";

export const IDB_DIRTY_KEY = "idb_dirty";

export const IDB_DATA_KEY_FP = "key_fp";

export const IDB_FILE_DIRTY_CID = "__idb_dirty__";

export function idbKeyringName(dbName: string): string {
  return dbName === KEYRING_DB ? LEGACY_KEYRING_IDB : `${LEGACY_KEYRING_IDB}:${dbName}`;
}

export const DID_DROP_AFTER_MS = 30 * 24 * 60 * 60_000;

const MOVED_KEY = "idb_moved";
const MOVED_TEXT = "1";
const KEYS_CLEARED_KEY = "keys_cleared";
const MOVED_BLOB = Uint8Array.of(49);
const FILE_LOT = 250;

export type AuxKind = "files" | "data" | "did" | "keys";

export interface AuxInit {
  readonly kind: AuxKind;
  readonly dbName: string;
  readonly space?: string | undefined;
}

export type AuxOp =
  | "files.load"
  | "files.put"
  | "files.update"
  | "files.file"
  | "files.bytes"
  | "files.remove"
  | "files.clear"
  | "files.reconcile"
  | "data.key"
  | "data.load"
  | "data.put"
  | "data.remove"
  | "data.replace"
  | "data.batch"
  | "did.get"
  | "did.flush"
  | "keys.get"
  | "keys.entries"
  | "keys.put"
  | "keys.delete"
  | "keys.batch"
  | "keys.replace";

export interface ReconcileFileInput {
  readonly file: StoredFile;
  readonly bytes?: Uint8Array | undefined;
}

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

export function decodeOpfsSubdir(subdir: string): string {
  if (subdir === "default") return "";
  return subdir.replace(/_([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

export function belongsToAccount(dbName: string, did: string): boolean {
  if (did === "" || dbName === `pol-data:${did}:health` || dbName.startsWith("pol-data:device:")) return false;
  return (
    dbName === `pol-records:${did}` ||
    dbName === `pol-files:${did}` ||
    dbName === `pol-data:${did}` ||
    dbName.startsWith(`pol-data:${did}:`)
  );
}

export function accountOwnerOfDb(dbName: string): string | undefined {
  if (dbName.startsWith("pol-files:did:")) return dbName.slice("pol-files:".length);
  if (dbName.startsWith("pol-records:did:")) return dbName.slice("pol-records:".length);
  if (dbName.startsWith("pol-data:did:") && !dbName.endsWith(":health")) {
    const match = /^pol-data:(did:[^:]+:[^:]+)(?::|$)/.exec(dbName);
    return match?.[1];
  }
  return undefined;
}

export interface AuxBlobStore {
  put(cid: string, bytes: Uint8Array): Promise<void>;
  get(cid: string): Promise<Uint8Array | undefined>;
  remove(cid: string): Promise<void>;
  clear?(): Promise<void>;
}

export interface OpfsSyncAccessLike {
  getSize(): number;
  read(buffer: Uint8Array, options?: { at?: number }): number;
  write(buffer: Uint8Array, options?: { at?: number }): number;
  truncate(newSize: number): void;
  flush(): void;
  close(): void;
}

export interface OpfsWritableLike {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
}

export interface OpfsFileHandleLike {
  getFile?(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
  createSyncAccessHandle?(): Promise<OpfsSyncAccessLike>;
  createWritable?(): Promise<OpfsWritableLike>;
}

export interface OpfsDirectoryHandleLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
}

function isOpfsNotFound(err: unknown): boolean {
  if (err !== null && typeof err === "object" && "name" in err && err.name === "NotFoundError") return true;
  return err instanceof Error && /NotFoundError|not found|no such/i.test(err.message);
}

export function createOpfsBlobStore(root: OpfsDirectoryHandleLike, dbName: string): AuxBlobStore {
  const subdir = opfsRecordSubdir(dbName);
  const entryOf = (cid: string): string => opfsRecordSubdir(cid);
  const existingSubdir = async (): Promise<OpfsDirectoryHandleLike | undefined> => {
    try {
      const blobsRoot = await root.getDirectoryHandle(OPFS_FILE_BLOBS_ROOT);
      return await blobsRoot.getDirectoryHandle(subdir);
    } catch (err) {
      if (isOpfsNotFound(err)) return undefined;
      throw err;
    }
  };
  return {
    async put(cid, bytes) {
      const blobsRoot = await root.getDirectoryHandle(OPFS_FILE_BLOBS_ROOT, { create: true });
      const dir = await blobsRoot.getDirectoryHandle(subdir, { create: true });
      const fileHandle = await dir.getFileHandle(entryOf(cid), { create: true });
      if (typeof fileHandle.createSyncAccessHandle === "function") {
        const access = await fileHandle.createSyncAccessHandle();
        try {
          access.truncate(0);
          if (bytes.byteLength > 0) access.write(bytes, { at: 0 });
          access.flush();
        } finally {
          access.close();
        }
        return;
      }
      if (typeof fileHandle.createWritable === "function") {
        const writable = await fileHandle.createWritable();
        await writable.write(bytes.slice());
        await writable.close();
        return;
      }
      throw new Error("OPFS FileSystemFileHandle cannot write standalone blob");
    },
    async get(cid) {
      const dir = await existingSubdir();
      if (!dir) return undefined;
      let fileHandle: OpfsFileHandleLike;
      try {
        fileHandle = await dir.getFileHandle(entryOf(cid));
      } catch (err) {
        if (isOpfsNotFound(err)) return undefined;
        throw err;
      }
      if (typeof fileHandle.getFile === "function") {
        const file = await fileHandle.getFile();
        return new Uint8Array(await file.arrayBuffer());
      }
      if (typeof fileHandle.createSyncAccessHandle === "function") {
        const access = await fileHandle.createSyncAccessHandle();
        try {
          const size = access.getSize();
          const out = new Uint8Array(size);
          let at = 0;
          while (at < size) {
            const read = access.read(out.subarray(at), { at });
            if (read <= 0) break;
            at += read;
          }
          return at === size ? out : out.subarray(0, at);
        } finally {
          access.close();
        }
      }
      return undefined;
    },
    async remove(cid) {
      const dir = await existingSubdir();
      if (!dir) return;
      try {
        await dir.removeEntry(entryOf(cid));
      } catch (err) {
        if (!isOpfsNotFound(err)) throw err;
      }
    },
    async clear() {
      try {
        const blobsRoot = await root.getDirectoryHandle(OPFS_FILE_BLOBS_ROOT);
        await blobsRoot.removeEntry(subdir, { recursive: true });
      } catch (err) {
        if (!isOpfsNotFound(err)) throw err;
      }
    },
  };
}

export async function removeOpfsAuxDir(dbName: string): Promise<void> {
  const getDir = globalThis.navigator?.storage?.getDirectory;
  if (typeof getDir !== "function") return;
  const sub = opfsRecordSubdir(dbName);
  let root: FileSystemDirectoryHandle;
  try {
    root = await getDir.call(globalThis.navigator.storage);
  } catch {
    return;
  }
  try {
    const auxRoot = await root.getDirectoryHandle(OPFS_AUX_ROOT);
    await removeEntryWithRetry(auxRoot, sub, { recursive: true });
  } catch {}
  try {
    const blobsRoot = await root.getDirectoryHandle(OPFS_FILE_BLOBS_ROOT);
    await removeEntryWithRetry(blobsRoot, sub, { recursive: true });
  } catch {}
}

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

export async function purgeOpfsAccountStores(did: string, waitMs = 5_000): Promise<void> {
  if (did === "") return;
  await purgeOpfsRecordDb(`pol-records:${did}`, waitMs);
  const getDir = globalThis.navigator?.storage?.getDirectory;
  if (typeof getDir !== "function") return;
  const foundNames = new Set<string>();
  let root: FileSystemDirectoryHandle;
  try {
    root = await getDir.call(globalThis.navigator.storage);
  } catch {
    return;
  }
  try {
    const auxRoot = await root.getDirectoryHandle(OPFS_AUX_ROOT);
    const iter = (auxRoot as { entries?: () => AsyncIterable<[string, unknown]> }).entries;
    if (typeof iter === "function") {
      for await (const [subdir] of iter.call(auxRoot)) {
        const dbName = decodeOpfsSubdir(subdir);
        if (belongsToAccount(dbName, did)) foundNames.add(dbName);
      }
    } else {
      for (const fallback of [`pol-files:${did}`, `pol-data:${did}`, `pol-data:${did}:personal`]) foundNames.add(fallback);
    }
  } catch {}
  try {
    const blobsRoot = await root.getDirectoryHandle(OPFS_FILE_BLOBS_ROOT);
    const iter = (blobsRoot as { entries?: () => AsyncIterable<[string, unknown]> }).entries;
    if (typeof iter === "function") {
      for await (const [subdir] of iter.call(blobsRoot)) {
        const dbName = decodeOpfsSubdir(subdir);
        if (belongsToAccount(dbName, did)) foundNames.add(dbName);
      }
    }
  } catch {}
  await Promise.all([...foundNames].map((name) => purgeOpfsAuxDb(name, waitMs)));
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

  putMissing(file: StoredFile, bytes: Uint8Array): void {
    this.sql
      .stmt("insert into files (cid, json, bytes) values (?, ?, ?) on conflict (cid) do nothing")
      .run(file.cid, JSON.stringify(file), bytes);
  }

  reconcileBatch(entries: readonly ReconcileFileInput[]): string[] {
    if (entries.length === 0) return [];
    return this.sql.tx(() => {
      const changed: string[] = [];
      for (const { file, bytes } of entries) {
        const existing = this.file(file.cid);
        if (!existing) {
          if (!bytes) continue;
          this.put(file, bytes);
          changed.push(file.cid);
          continue;
        }
        const merged = mergeStoredFile(existing, file);
        if (!storedFilesEqual(existing, merged)) {
          this.update(merged);
          changed.push(file.cid);
        }
      }
      return changed;
    });
  }

  update(file: StoredFile): void {
    this.sql.stmt("update files set json = ? where cid = ?").run(JSON.stringify(file), file.cid);
  }

  file(cid: string): StoredFile | undefined {
    const row = this.sql.stmt("select json from files where cid = ?").get(cid);
    return typeof row?.json === "string" ? (JSON.parse(row.json) as StoredFile) : undefined;
  }

  row(cid: string): { readonly file: StoredFile; readonly bytes: Uint8Array } | undefined {
    const found = this.sql.stmt("select json, bytes from files where cid = ?").get(cid);
    if (!found || typeof found.json !== "string") return undefined;
    return { file: JSON.parse(found.json) as StoredFile, bytes: asBytes(found.bytes) };
  }

  bytes(cid: string): Uint8Array | undefined {
    const row = this.sql.stmt("select bytes from files where cid = ?").get(cid);
    return row ? asBytes(row.bytes) : undefined;
  }

  remove(cid: string): void {
    this.sql.stmt("delete from files where cid = ?").run(cid);
  }

  clear(): string[] {
    return this.sql.tx(() => {
      const rows = this.sql.stmt("select cid from files").all();
      this.sql.stmt("delete from files").run();
      return rows.map((r) => String(r.cid));
    });
  }

  close(): void {
    this.sql.close();
  }
}

const dataItemId = (type: string, key: string): string => `${type}\u0000${key}`;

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

  replaceAllDataBatch(entries: readonly Sealed[]): number {
    return this.sql.tx(() => {
      this.sql.stmt("delete from items").run();
      const ins = this.sql.stmt(
        "insert into items (id, type, item_key, iv, ciphertext) values (?, ?, ?, ?, ?) on conflict (id) do update set type = excluded.type, item_key = excluded.item_key, iv = excluded.iv, ciphertext = excluded.ciphertext",
      );
      let count = 0;
      for (const item of entries) {
        ins.run(dataItemId(item.type, item.key), item.type, item.key, item.iv, item.ciphertext);
        count += 1;
      }
      this.setMeta(MOVED_KEY, MOVED_BLOB);
      return count;
    });
  }

  batch(puts: readonly Sealed[], deletes: readonly (readonly [string, string])[]): number {
    return this.sql.tx(() => {
      const del = this.sql.stmt("delete from items where id = ?");
      const ins = this.sql.stmt(
        "insert into items (id, type, item_key, iv, ciphertext) values (?, ?, ?, ?, ?) on conflict (id) do update set type = excluded.type, item_key = excluded.item_key, iv = excluded.iv, ciphertext = excluded.ciphertext",
      );
      for (const [type, key] of deletes) del.run(dataItemId(type, key));
      let count = 0;
      for (const item of puts) {
        ins.run(dataItemId(item.type, item.key), item.type, item.key, item.iv, item.ciphertext);
        count += 1;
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

  private hasEntries(): boolean {
    return this.sql.stmt("select 1 as ok from kv limit 1").get() !== undefined;
  }

  isIntentionallyCleared(): boolean {
    return this.getMeta(KEYS_CLEARED_KEY) === MOVED_TEXT;
  }

  put(key: string, value: Uint8Array): void {
    this.sql.tx(() => {
      this.sql.stmt("insert into kv (k, v) values (?, ?) on conflict (k) do update set v = excluded.v").run(key, value);
      this.setMeta(KEYS_CLEARED_KEY, "0");
    });
  }

  delete(key: string): void {
    this.sql.tx(() => {
      this.sql.stmt("delete from kv where k = ?").run(key);
      if (!this.hasEntries()) this.setMeta(KEYS_CLEARED_KEY, MOVED_TEXT);
    });
  }

  batch(puts: readonly (readonly [string, Uint8Array])[], deletes: readonly string[]): void {
    this.sql.tx(() => {
      const del = this.sql.stmt("delete from kv where k = ?");
      const put = this.sql.stmt("insert into kv (k, v) values (?, ?) on conflict (k) do update set v = excluded.v");
      for (const k of deletes) del.run(k);
      for (const [k, v] of puts) put.run(k, v);
      if (puts.length > 0 || this.hasEntries()) this.setMeta(KEYS_CLEARED_KEY, "0");
      else if (deletes.length > 0) this.setMeta(KEYS_CLEARED_KEY, MOVED_TEXT);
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
      if (entries.length > 0 || this.hasEntries()) this.setMeta(KEYS_CLEARED_KEY, "0");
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
      this.setMeta(KEYS_CLEARED_KEY, entries.length === 0 ? MOVED_TEXT : "0");
      this.setMeta(MOVED_KEY, MOVED_TEXT);
      return copied;
    });
  }

  close(): void {
    this.sql.close();
  }
}

export type SqliteAuxStore =
  | { readonly kind: "files"; readonly core: SqliteFilesCore; readonly blobs?: AuxBlobStore | undefined }
  | { readonly kind: "data"; readonly core: SqliteDataCore }
  | { readonly kind: "did"; readonly core: SqliteDidCore }
  | { readonly kind: "keys"; readonly core: SqliteKeysCore };

export function openSqliteAuxStore(driver: SqlDriver, kind: AuxKind, blobs?: AuxBlobStore): SqliteAuxStore {
  switch (kind) {
    case "files":
      return { kind: "files", core: new SqliteFilesCore(driver), ...(blobs ? { blobs } : {}) };
    case "data":
      return { kind: "data", core: new SqliteDataCore(driver) };
    case "did":
      return { kind: "did", core: new SqliteDidCore(driver) };
    case "keys":
      return { kind: "keys", core: new SqliteKeysCore(driver) };
  }
}

async function putAuxFile(store: Extract<SqliteAuxStore, { readonly kind: "files" }>, file: StoredFile, bytes: Uint8Array): Promise<void> {
  if (store.blobs && bytes.byteLength > OPFS_INLINE_BLOB_MAX_BYTES && file.size > 0) {
    const hadBefore = store.core.file(file.cid) !== undefined;
    await store.blobs.put(file.cid, bytes);
    try {
      store.core.put(file, EMPTY_BLOB_SENTINEL);
    } catch (err) {
      if (!hadBefore) await store.blobs.remove(file.cid).catch(() => undefined);
      throw err;
    }
    return;
  }
  store.core.put(file, bytes);
  if (store.blobs) await store.blobs.remove(file.cid);
}

async function readAuxFileBytes(store: Extract<SqliteAuxStore, { readonly kind: "files" }>, cid: string): Promise<Uint8Array | undefined> {
  const row = store.core.row(cid);
  if (!row) return undefined;
  if (row.bytes.byteLength > 0 || row.file.size === 0 || !store.blobs) return row.bytes;
  return store.blobs.get(cid);
}

async function reconcileAuxFiles(
  store: Extract<SqliteAuxStore, { readonly kind: "files" }>,
  entries: readonly ReconcileFileInput[],
): Promise<string[]> {
  if (!store.blobs || entries.length === 0) return store.core.reconcileBatch(entries);
  const prepared: ReconcileFileInput[] = [];
  const writtenStandalone: string[] = [];
  for (const entry of entries) {
    const { file, bytes } = entry;
    if (bytes && bytes.byteLength > OPFS_INLINE_BLOB_MAX_BYTES && file.size > 0 && !store.core.file(file.cid)) {
      await store.blobs.put(file.cid, bytes);
      writtenStandalone.push(file.cid);
      prepared.push({ file, bytes: EMPTY_BLOB_SENTINEL });
    } else {
      prepared.push(entry);
    }
  }
  try {
    return store.core.reconcileBatch(prepared);
  } catch (err) {
    for (const cid of writtenStandalone) {
      if (!store.core.file(cid)) await store.blobs.remove(cid).catch(() => undefined);
    }
    throw err;
  }
}

export async function executeAuxRpc(store: SqliteAuxStore, op: AuxOp, args: readonly unknown[]): Promise<unknown> {
  switch (op) {
    case "files.load":
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      return store.core.load();
    case "files.put":
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      await putAuxFile(store, args[0] as StoredFile, args[1] as Uint8Array);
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
      return readAuxFileBytes(store, args[0] as string);
    case "files.remove":
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.remove(args[0] as string);
      if (store.blobs) await store.blobs.remove(args[0] as string);
      return undefined;
    case "files.clear": {
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      const removed = store.core.clear();
      if (store.blobs?.clear) await store.blobs.clear();
      else if (store.blobs) {
        for (const cid of removed) await store.blobs.remove(cid);
      }
      return removed;
    }
    case "files.reconcile":
      if (store.kind !== "files") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      return reconcileAuxFiles(store, args[0] as readonly ReconcileFileInput[]);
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
    case "data.replace":
      if (store.kind !== "data") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.replaceAllDataBatch(args[0] as readonly Sealed[]);
      return undefined;
    case "data.batch":
      if (store.kind !== "data") throw new Error(`wrong store kind ${store.kind} for ${op}`);
      store.core.batch(args[0] as readonly Sealed[], args[1] as readonly (readonly [string, string])[]);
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

export function rewriteIdbKeysStore(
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

export function extractDirtyKeyringDelta(
  log: DirtyKeyLog,
  normalized: readonly (readonly [string, Uint8Array])[],
): { readonly puts: [string, Uint8Array][]; readonly deletes: string[] } {
  const byKey = new Map(normalized);
  const putMap = new Map<string, Uint8Array>();
  const delSet = new Set<string>(log.deletes);
  for (const k of log.puts) {
    if (k === "me") {
      for (const [nk, nv] of normalized) {
        if (nk === "current" || nk.startsWith("account:")) {
          delSet.delete(nk);
          putMap.set(nk, nv);
        }
      }
      delSet.add("me");
      continue;
    }
    const val = byKey.get(k);
    if (val) {
      delSet.delete(k);
      putMap.set(k, val);
    } else {
      putMap.delete(k);
      delSet.add(k);
    }
  }
  return { puts: [...putMap.entries()], deletes: [...delSet] };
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
    if (isDirtyKeyLog(flag)) {
      const normalized = normalizeIdbKeyringEntries(rawKeys, rawValues, options.now);
      const delta = extractDirtyKeyringDelta(flag, normalized);
      core.batch(delta.puts, delta.deletes);
      core.setMeta(MOVED_KEY, MOVED_TEXT);
      rewriteIdbKeysStore(s, rawKeys, core.entries());
      s.delete(IDB_DIRTY_KEY);
      await done;
      if (delta.puts.length > 0) options.progress?.(delta.puts.length);
      return delta.puts.length;
    }
    if (typeof flag === "string" && flag !== "") {
      const toInsert = normalizeIdbKeyringEntries(rawKeys, rawValues, options.now);
      const copied = core.replaceAllBatch(toInsert);
      rewriteIdbKeysStore(s, rawKeys, toInsert);
      s.delete(IDB_DIRTY_KEY);
      await done;
      if (copied > 0) options.progress?.(copied);
      return copied;
    }
    if (opfsEntries.length === 0 && !core.isIntentionallyCleared()) {
      const toInsert = normalizeIdbKeyringEntries(rawKeys, rawValues, options.now);
      if (toInsert.length > 0) {
        const copied = core.putMigratedBatch(toInsert);
        rewriteIdbKeysStore(s, rawKeys, core.entries());
        await done;
        if (copied > 0) options.progress?.(copied);
        return copied;
      }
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

function isBlobRetry(value: unknown): value is BlobRetry {
  return (
    value !== null &&
    typeof value === "object" &&
    "origin" in value &&
    typeof value.origin === "string" &&
    "tries" in value &&
    typeof value.tries === "number" &&
    Number.isSafeInteger(value.tries) &&
    value.tries > 0 &&
    "retryAtMs" in value &&
    Number.isSafeInteger(value.retryAtMs)
  );
}

export function normalizeStoredFile(raw: unknown): StoredFile | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.cid !== "string" || typeof obj.size !== "number" || typeof obj.type !== "string") return undefined;
  const unreferenced = obj.delivery === "pending" && Array.isArray(obj.unreferenced) ? obj.unreferenced.filter(isBlobRetry) : [];
  return {
    cid: obj.cid,
    size: obj.size,
    type: obj.type,
    ...(typeof obj.delivery === "string" ? { delivery: obj.delivery } : {}),
    ...(typeof obj.queued === "number" ? { queued: obj.queued } : {}),
    ...(Array.isArray(obj.sentOrigins) ? { sentOrigins: obj.sentOrigins.filter((x): x is string => typeof x === "string") } : {}),
    ...(Array.isArray(obj.targetOrigins) ? { targetOrigins: obj.targetOrigins.filter((x): x is string => typeof x === "string") } : {}),
    ...(unreferenced.length > 0 ? { unreferenced } : {}),
    ...(obj.kept === "copy" ? { kept: "copy" as const } : {}),
    ...(typeof obj.usedAt === "number" ? { usedAt: obj.usedAt } : {}),
  };
}

export function storedFilesEqual(a: StoredFile, b: StoredFile): boolean {
  const sa = a.sentOrigins ?? [];
  const sb = b.sentOrigins ?? [];
  const ta = a.targetOrigins ?? [];
  const tb = b.targetOrigins ?? [];
  const ra = a.unreferenced ?? [];
  const rb = b.unreferenced ?? [];
  return (
    a.cid === b.cid &&
    a.size === b.size &&
    a.type === b.type &&
    a.delivery === b.delivery &&
    a.queued === b.queued &&
    a.kept === b.kept &&
    a.usedAt === b.usedAt &&
    sa.length === sb.length &&
    sa.every((v, i) => v === sb[i]) &&
    ta.length === tb.length &&
    ta.every((v, i) => v === tb[i]) &&
    ra.length === rb.length &&
    ra.every((v, i) => v.origin === rb[i]?.origin && v.tries === rb[i]?.tries && v.retryAtMs === rb[i]?.retryAtMs)
  );
}

function minDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

function maxDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

export function pendingBlobRetries(
  sent: ReadonlySet<string>,
  targets: readonly string[],
  existing: StoredFile,
  incoming: StoredFile,
): BlobRetry[] {
  const retries = new Map<string, BlobRetry>();
  for (const retry of [...(existing.unreferenced ?? []), ...(incoming.unreferenced ?? [])]) {
    if (sent.has(retry.origin) || (targets.length > 0 && !targets.includes(retry.origin))) continue;
    const prior = retries.get(retry.origin);
    if (!prior || prior.retryAtMs < retry.retryAtMs) retries.set(retry.origin, retry);
  }
  return [...retries.values()];
}

function mergeStoredFile(existing: StoredFile, incoming: StoredFile): StoredFile {
  const sentSet = new Set([...(existing.sentOrigins ?? []), ...(incoming.sentOrigins ?? [])]);
  const sentOrigins = [...sentSet];
  const targetOrigins = [...new Set([...(existing.targetOrigins ?? []), ...(incoming.targetOrigins ?? [])])].filter(
    (o) => o !== "" && !sentSet.has(o),
  );
  let delivery: string | undefined;
  if (incoming.delivery === "pending") {
    if (existing.delivery === undefined && targetOrigins.length === 0 && sentSet.size > 0) {
      delivery = undefined;
    } else {
      delivery = "pending";
    }
  } else if (incoming.delivery === undefined) {
    delivery = existing.delivery === "pending" && targetOrigins.length === 0 && sentSet.size > 0 ? undefined : existing.delivery;
  } else if (existing.delivery === "pending") {
    delivery = (incoming.usedAt ?? 0) >= (existing.usedAt ?? 0) && sentSet.size === 0 ? incoming.delivery : "pending";
  } else {
    delivery = incoming.delivery;
  }
  const queued = delivery === "pending" ? minDefined(existing.queued, incoming.queued) : undefined;
  const retries = delivery === "pending" ? pendingBlobRetries(sentSet, targetOrigins, existing, incoming) : [];
  const kept = existing.kept === "copy" && incoming.kept === "copy" ? ("copy" as const) : undefined;
  const usedAt = maxDefined(existing.usedAt, incoming.usedAt);
  const type = existing.type !== "application/octet-stream" ? existing.type : incoming.type;
  return {
    cid: existing.cid,
    size: existing.size,
    type,
    ...(delivery !== undefined ? { delivery } : {}),
    ...(queued !== undefined ? { queued } : {}),
    ...(sentOrigins.length > 0 ? { sentOrigins } : {}),
    ...(targetOrigins.length > 0 ? { targetOrigins } : {}),
    ...(retries.length > 0 ? { unreferenced: retries } : {}),
    ...(kept !== undefined ? { kept } : {}),
    ...(usedAt !== undefined ? { usedAt } : {}),
  };
}

export function isFileDirtyEntry(val: unknown): boolean {
  return val === "1" || (val !== null && typeof val === "object" && (val as { cid?: unknown }).cid === IDB_FILE_DIRTY_CID);
}

let nextDirtyLogSeq = 1;

export interface DirtyKeyLog {
  readonly dirty: "1";
  readonly token?: string | undefined;
  readonly puts: readonly string[];
  readonly deletes: readonly string[];
}

export function isDirtyKeyLog(val: unknown): val is DirtyKeyLog {
  if (val === null || typeof val !== "object") return false;
  const obj = val as Record<string, unknown>;
  return (
    obj.dirty === "1" &&
    (obj.token === undefined || typeof obj.token === "string") &&
    Array.isArray(obj.puts) &&
    obj.puts.every((x) => typeof x === "string") &&
    Array.isArray(obj.deletes) &&
    obj.deletes.every((x) => typeof x === "string")
  );
}

export function isKeyringDirtyFlag(val: unknown): boolean {
  return (typeof val === "string" && val !== "") || isDirtyKeyLog(val);
}

export function isDataDirtyFlag(val: unknown): boolean {
  return (typeof val === "string" && val !== "") || isDirtyKeyLog(val);
}

export function recordDirtyKeyOps(prev: unknown, puts: readonly string[], deletes: readonly string[]): DirtyKeyLog | string {
  if (typeof prev === "string" && prev !== "") return prev;
  const putSet = new Set<string>(isDirtyKeyLog(prev) ? prev.puts : []);
  const delSet = new Set<string>(isDirtyKeyLog(prev) ? prev.deletes : []);
  for (const k of deletes) {
    if (k === IDB_DIRTY_KEY) continue;
    putSet.delete(k);
    delSet.add(k);
  }
  for (const k of puts) {
    if (k === IDB_DIRTY_KEY) continue;
    delSet.delete(k);
    putSet.add(k);
  }
  return { dirty: "1", token: `1:${nextDirtyLogSeq++}`, puts: [...putSet], deletes: [...delSet] };
}

export function dirtyFlagsEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!isDirtyKeyLog(a) || !isDirtyKeyLog(b)) return false;
  return (
    a.token === b.token &&
    a.puts.length === b.puts.length &&
    a.deletes.length === b.deletes.length &&
    a.puts.every((v, i) => v === b.puts[i]) &&
    a.deletes.every((v, i) => v === b.deletes[i])
  );
}

export function parseDataItemId(id: string): readonly [string, string] | undefined {
  const sep = id.indexOf("\u0000");
  if (sep < 0) return undefined;
  return [id.slice(0, sep), id.slice(sep + 1)] as const;
}

export function extractDirtyDataDelta(
  log: DirtyKeyLog,
  items: readonly Sealed[],
): { readonly puts: Sealed[]; readonly deletes: [string, string][] } {
  const byId = new Map<string, Sealed>();
  for (const item of items) byId.set(dataItemId(item.type, item.key), item);
  const puts: Sealed[] = [];
  const delMap = new Map<string, [string, string]>();
  for (const id of log.deletes) {
    const parsed = parseDataItemId(id);
    if (parsed) delMap.set(id, [parsed[0], parsed[1]]);
  }
  for (const id of log.puts) {
    const item = byId.get(id);
    if (item) {
      delMap.delete(id);
      puts.push(item);
    } else {
      const parsed = parseDataItemId(id);
      if (parsed) delMap.set(id, [parsed[0], parsed[1]]);
    }
  }
  return { puts, deletes: [...delMap.values()] };
}

export function resolveDataSpace(dbName: string, space?: string): string {
  return space ?? (dbName.includes(":") ? dbName.slice(dbName.lastIndexOf(":") + 1) : dbName);
}

export async function importDataCryptoKey(rawKey: Uint8Array): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey("raw", rawKey.slice(), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function aesKeyFingerprint(rawKey: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", rawKey.slice());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function reencryptDataItems(items: readonly Sealed[], space: string, fromKey: CryptoKey, toKey: CryptoKey): Promise<Sealed[]> {
  const out: Sealed[] = [];
  for (const item of items) {
    const aad = utf8(`${space}\u0000${item.type}\u0000${item.key}`).slice();
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: item.iv.slice(), additionalData: aad },
      fromKey,
      item.ciphertext.slice(),
    );
    const nextIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const nextCiphertext = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: nextIv, additionalData: aad }, toKey, plain);
    out.push({ type: item.type, key: item.key, iv: nextIv, ciphertext: new Uint8Array(nextCiphertext) });
  }
  return out;
}

export function sealedListsEqual(a: readonly Sealed[], b: readonly Sealed[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map<string, Sealed>();
  for (const item of a) byId.set(dataItemId(item.type, item.key), item);
  for (const item of b) {
    const other = byId.get(dataItemId(item.type, item.key));
    if (!other || !equalBytes(other.iv, item.iv) || !equalBytes(other.ciphertext, item.ciphertext)) return false;
  }
  return true;
}

export function normalizeSealed(raw: unknown): Sealed | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const iv = asOptionalBytes(obj.iv);
  const ciphertext = asOptionalBytes(obj.ciphertext);
  if (typeof obj.type !== "string" || typeof obj.key !== "string" || !iv || !ciphertext) return undefined;
  return { type: obj.type, key: obj.key, iv, ciphertext };
}

export async function reconcileFilesFromIdbDb(
  db: IDBDatabase,
  apply: (batch: readonly ReconcileFileInput[]) => Promise<readonly string[]> | readonly string[],
  hasInTarget: (cid: string) => Promise<boolean> | boolean,
  progress?: (copied: number) => void,
): Promise<string[]> {
  const allChanged: string[] = [];
  const hasBytesStore = db.objectStoreNames.contains("bytes");
  for (;;) {
    const rawFiles = await idbDone<unknown[]>(db.transaction("files", "readonly").objectStore("files").getAll());
    const files = rawFiles.map(normalizeStoredFile).filter((f): f is StoredFile => f !== undefined && f.cid !== IDB_FILE_DIRTY_CID);
    const snapshot = new Map<string, StoredFile>();
    const reconciledCids = new Set<string>();
    for (let at = 0; at < files.length; at += FILE_LOT) {
      const slice = files.slice(at, at + FILE_LOT);
      const rawBlobs = hasBytesStore
        ? await (() => {
            const bytesStore = db.transaction("bytes", "readonly").objectStore("bytes");
            return Promise.all(slice.map((f) => idbDone<unknown>(bytesStore.get(f.cid))));
          })()
        : [];
      const batch: ReconcileFileInput[] = [];
      for (let i = 0; i < slice.length; i++) {
        const file = slice[i];
        if (!file) continue;
        snapshot.set(file.cid, file);
        const blob = asOptionalBytes(rawBlobs[i]);
        if (blob) {
          batch.push({ file, bytes: blob });
          reconciledCids.add(file.cid);
        } else if (await hasInTarget(file.cid)) {
          batch.push({ file });
          reconciledCids.add(file.cid);
        }
      }
      const changed = await apply(batch);
      for (const cid of changed) allChanged.push(cid);
      if (changed.length > 0) progress?.(allChanged.length);
    }
    const tx = db.transaction(hasBytesStore ? ["files", "bytes"] : ["files"], "readwrite");
    const done = idbTxComplete(tx);
    const filesStore = tx.objectStore("files");
    const bytesStore = hasBytesStore ? tx.objectStore("bytes") : undefined;
    const rawNow = await idbDone<unknown[]>(filesStore.getAll());
    const nowFiles = rawNow.map(normalizeStoredFile).filter((f): f is StoredFile => f !== undefined && f.cid !== IDB_FILE_DIRTY_CID);
    let raced = false;
    for (const f of nowFiles) {
      const prev = snapshot.get(f.cid);
      if (!prev || !storedFilesEqual(prev, f)) {
        raced = true;
        continue;
      }
      if (reconciledCids.has(f.cid)) {
        filesStore.delete(f.cid);
        bytesStore?.delete(f.cid);
      }
    }
    if (!raced) filesStore.delete(IDB_FILE_DIRTY_CID);
    await done;
    if (!raced) break;
  }
  return [...new Set(allChanged)];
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

export interface AuxMoveOptions {
  readonly idb: IDBFactory | undefined;
  readonly now: number;
  readonly progress?: ((copied: number) => void) | undefined;
}

function openOrCreateDataIdb(idb: IDBFactory, name: string): Promise<IDBDatabase> {
  const open = idb.open(name, 1);
  open.onupgradeneeded = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    if (!db.objectStoreNames.contains("items")) db.createObjectStore("items");
  };
  return idbDone(open);
}

function rewriteIdbDataItems(itemsStore: IDBObjectStore, existingKeys: readonly IDBValidKey[], entries: readonly Sealed[]): void {
  for (const k of existingKeys) itemsStore.delete(k);
  for (const item of entries) itemsStore.put(item, dataItemId(item.type, item.key));
}

async function reconcileDataIdb(
  db: IDBDatabase,
  core: SqliteDataCore,
  alreadyMoved: boolean,
  space: string,
  targetKey: CryptoKey,
  targetFp: string,
  options: AuxMoveOptions,
): Promise<number> {
  const tx = db.transaction(["meta", "items"], "readwrite");
  const done = idbTxComplete(tx);
  const metaStore = tx.objectStore("meta");
  const itemsStore = tx.objectStore("items");
  const [flag, idbKey, idbKeyFp, rawKeys, rawItems] = await Promise.all([
    idbDone<unknown>(metaStore.get(IDB_DIRTY_KEY)),
    idbDone<unknown>(metaStore.get("key")),
    idbDone<unknown>(metaStore.get(IDB_DATA_KEY_FP)),
    idbDone<IDBValidKey[]>(itemsStore.getAllKeys()),
    idbDone<unknown[]>(itemsStore.getAll()),
  ]);
  const idbItems = rawItems.map(normalizeSealed).filter((x): x is Sealed => x !== undefined);
  const opfsItems = core.load();

  if (alreadyMoved && !isDataDirtyFlag(flag)) {
    rewriteIdbDataItems(itemsStore, rawKeys, opfsItems);
    metaStore.put(targetKey, "key");
    metaStore.put(targetFp, IDB_DATA_KEY_FP);
    await done;
    return 0;
  }

  if (alreadyMoved && isDataDirtyFlag(flag) && (idbKeyFp === targetFp || idbItems.length === 0)) {
    let copied: number;
    try {
      if (isDirtyKeyLog(flag)) {
        const delta = extractDirtyDataDelta(flag, idbItems);
        copied = core.batch(delta.puts, delta.deletes);
        rewriteIdbDataItems(itemsStore, rawKeys, core.load());
        metaStore.put(targetKey, "key");
        metaStore.put(targetFp, IDB_DATA_KEY_FP);
      } else {
        copied = core.replaceAllDataBatch(idbItems);
        if (idbKeyFp !== targetFp) {
          metaStore.put(targetKey, "key");
          metaStore.put(targetFp, IDB_DATA_KEY_FP);
        }
      }
      metaStore.delete(IDB_DIRTY_KEY);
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

  if (!alreadyMoved && (!idbKey || idbItems.length === 0)) {
    rewriteIdbDataItems(itemsStore, rawKeys, opfsItems);
    metaStore.put(targetKey, "key");
    metaStore.put(targetFp, IDB_DATA_KEY_FP);
    metaStore.delete(IDB_DIRTY_KEY);
    core.setMeta(MOVED_KEY, MOVED_BLOB);
    await done;
    return 0;
  }

  await done;
  let curFlag: unknown = flag;
  let curDirty = isDataDirtyFlag(curFlag);
  let curKey = idbKey;
  let curKeyFp = idbKeyFp;
  let curItems = idbItems;

  for (;;) {
    if (!curKey || curItems.length === 0) {
      if (!alreadyMoved) {
        core.setMeta(MOVED_KEY, MOVED_BLOB);
        return 0;
      }
      if (!curDirty) return 0;
      const cleanTx = db.transaction(["meta", "items"], "readwrite");
      const cleanDone = idbTxComplete(cleanTx);
      const cleanMeta = cleanTx.objectStore("meta");
      const cleanItemsStore = cleanTx.objectStore("items");
      const [cFlag, cKeys, cRaw] = await Promise.all([
        idbDone<unknown>(cleanMeta.get(IDB_DIRTY_KEY)),
        idbDone<IDBValidKey[]>(cleanItemsStore.getAllKeys()),
        idbDone<unknown[]>(cleanItemsStore.getAll()),
      ]);
      const cItems = cRaw.map(normalizeSealed).filter((x): x is Sealed => x !== undefined);
      if (isDataDirtyFlag(cFlag) && cItems.length > 0) {
        curFlag = cFlag;
        curDirty = true;
        curKey = await idbDone<unknown>(cleanMeta.get("key"));
        curKeyFp = await idbDone<unknown>(cleanMeta.get(IDB_DATA_KEY_FP));
        curItems = cItems;
        await cleanDone;
        continue;
      }
      let copied = 0;
      if (isDirtyKeyLog(cFlag)) {
        const delta = extractDirtyDataDelta(cFlag, []);
        copied = core.batch([], delta.deletes);
        rewriteIdbDataItems(cleanItemsStore, cKeys, core.load());
      } else {
        copied = core.replaceAllDataBatch([]);
        rewriteIdbDataItems(cleanItemsStore, cKeys, []);
      }
      cleanMeta.put(targetKey, "key");
      cleanMeta.put(targetFp, IDB_DATA_KEY_FP);
      cleanMeta.delete(IDB_DIRTY_KEY);
      await cleanDone;
      if (copied > 0) options.progress?.(copied);
      return copied;
    }

    const logDelta = alreadyMoved && isDirtyKeyLog(curFlag) ? extractDirtyDataDelta(curFlag, curItems) : undefined;
    const rawToEncrypt = logDelta ? logDelta.puts : curDirty ? curItems : curItems.filter((item) => !core.hasItem(item.type, item.key));
    const prepared =
      curKeyFp === targetFp || rawToEncrypt.length === 0
        ? rawToEncrypt
        : await reencryptDataItems(rawToEncrypt, space, curKey as CryptoKey, targetKey);

    const checkTx = db.transaction(["meta", "items"], "readwrite");
    const checkDone = idbTxComplete(checkTx);
    const checkMeta = checkTx.objectStore("meta");
    const checkItemsStore = checkTx.objectStore("items");
    const [checkFlag, checkKey, checkFp, checkKeys, checkRaw] = await Promise.all([
      idbDone<unknown>(checkMeta.get(IDB_DIRTY_KEY)),
      idbDone<unknown>(checkMeta.get("key")),
      idbDone<unknown>(checkMeta.get(IDB_DATA_KEY_FP)),
      idbDone<IDBValidKey[]>(checkItemsStore.getAllKeys()),
      idbDone<unknown[]>(checkItemsStore.getAll()),
    ]);
    const checkItems = checkRaw.map(normalizeSealed).filter((x): x is Sealed => x !== undefined);
    const changed = !dirtyFlagsEqual(checkFlag, curFlag) || checkFp !== curKeyFp || !sealedListsEqual(checkItems, curItems);
    if (changed) {
      curFlag = checkFlag;
      curDirty = isDataDirtyFlag(checkFlag);
      curKey = checkKey;
      curKeyFp = checkFp;
      curItems = checkItems;
      await checkDone;
      continue;
    }

    let copied: number;
    try {
      if (logDelta) {
        copied = core.batch(prepared, logDelta.deletes);
        rewriteIdbDataItems(checkItemsStore, checkKeys, core.load());
      } else {
        copied = curDirty ? core.replaceAllDataBatch(prepared) : core.putMigratedBatch(prepared);
        const nextMirrorItems = curDirty ? prepared : core.load();
        rewriteIdbDataItems(checkItemsStore, checkKeys, nextMirrorItems);
      }
      checkMeta.put(targetKey, "key");
      checkMeta.put(targetFp, IDB_DATA_KEY_FP);
      checkMeta.delete(IDB_DIRTY_KEY);
    } catch (err) {
      try {
        checkTx.abort();
      } catch {}
      await checkDone.catch(() => undefined);
      throw err;
    }
    await checkDone;
    if (copied > 0) options.progress?.(copied);
    return copied;
  }
}

export async function moveAuxIndexedDb(store: SqliteAuxStore, init: AuxInit, options: AuxMoveOptions): Promise<number> {
  if (store.kind === "files") {
    const alreadyMoved = store.core.getMeta(MOVED_KEY) === MOVED_TEXT;
    if (!options.idb) {
      if (!alreadyMoved) store.core.setMeta(MOVED_KEY, MOVED_TEXT);
      return 0;
    }
    const db = await openExistingIdb(options.idb, init.dbName, "files");
    if (!db) {
      if (!alreadyMoved) store.core.setMeta(MOVED_KEY, MOVED_TEXT);
      return 0;
    }
    try {
      if (alreadyMoved) {
        const dirtyFlag = await idbDone<unknown>(db.transaction("files", "readonly").objectStore("files").get(IDB_FILE_DIRTY_CID));
        if (!isFileDirtyEntry(dirtyFlag)) return 0;
      }
      const changed = await reconcileFilesFromIdbDb(
        db,
        (batch) => reconcileAuxFiles(store, batch),
        (cid) => store.core.file(cid) !== undefined,
        options.progress,
      );
      if (!alreadyMoved) store.core.setMeta(MOVED_KEY, MOVED_TEXT);
      return changed.length;
    } finally {
      db.close();
    }
  }

  if (store.kind === "data") {
    const rawKey = store.core.ensureRawKey();
    const moved = store.core.getMeta(MOVED_KEY);
    const alreadyMoved = Boolean(moved && moved.byteLength === 1 && moved[0] === 49);
    const opfsItems = store.core.load();
    if (!options.idb) {
      if (!alreadyMoved) store.core.setMeta(MOVED_KEY, MOVED_BLOB);
      return 0;
    }
    const targetKey = await importDataCryptoKey(rawKey);
    const targetFp = await aesKeyFingerprint(rawKey);
    const existingDb = await openExistingIdb(options.idb, init.dbName, "items");
    const usableDb = existingDb?.objectStoreNames.contains("meta") ? existingDb : undefined;
    if (existingDb && !usableDb) existingDb.close();
    if (!usableDb) {
      if (opfsItems.length === 0) {
        if (!alreadyMoved) store.core.setMeta(MOVED_KEY, MOVED_BLOB);
        return 0;
      }
      const created = await openOrCreateDataIdb(options.idb, init.dbName);
      try {
        const tx = created.transaction(["meta", "items"], "readwrite");
        const done = idbTxComplete(tx);
        const metaStore = tx.objectStore("meta");
        const itemsStore = tx.objectStore("items");
        metaStore.put(targetKey, "key");
        metaStore.put(targetFp, IDB_DATA_KEY_FP);
        for (const item of opfsItems) itemsStore.put(item, dataItemId(item.type, item.key));
        if (!alreadyMoved) store.core.setMeta(MOVED_KEY, MOVED_BLOB);
        await done;
        return 0;
      } finally {
        created.close();
      }
    }
    try {
      return await reconcileDataIdb(
        usableDb,
        store.core,
        alreadyMoved,
        resolveDataSpace(init.dbName, init.space),
        targetKey,
        targetFp,
        options,
      );
    } finally {
      usableDb.close();
    }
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
