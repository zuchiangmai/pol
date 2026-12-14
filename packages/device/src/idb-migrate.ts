import { removeEntryWithRetry } from "./opfs-entry.ts";
import { idbLockName, readColumns, type StoredRecord, type StoredSet } from "./record-db.ts";
import type { SqliteCore } from "./sqlite-core.ts";

export const OPFS_RECORDS_ROOT = "pol-records";
const MOVED_AT = "idb_moved_at";
const MOVED_UP_TO = "idb_moved_up_to";
const DAY_MS = 86_400_000;
const LOT = 2_000;

export function opfsRecordSubdir(dbName: string): string {
  let out = "";
  for (let i = 0; i < dbName.length; i++) {
    const code = dbName.charCodeAt(i);
    const ch = dbName[i] ?? "";
    const safe = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === "-" || ch === ".";
    if (safe) {
      out += ch;
    } else {
      out += `_${code.toString(16).padStart(2, "0")}`;
    }
  }
  return out === "" ? "default" : out;
}

export async function purgeOpfsRecordDb(dbName: string, waitMs = 5_000): Promise<void> {
  if (typeof globalThis.navigator?.storage?.getDirectory !== "function") return;
  const remove = (): Promise<void> => removeOpfsRecordDir(dbName);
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

export { removeEntryWithRetry };

export async function removeOpfsRecordDir(dbName: string): Promise<void> {
  const getDir = globalThis.navigator?.storage?.getDirectory;
  if (typeof getDir !== "function") return;
  try {
    const root = await getDir.call(globalThis.navigator.storage);
    const recordsRoot = await root.getDirectoryHandle(OPFS_RECORDS_ROOT);
    await removeEntryWithRetry(recordsRoot, opfsRecordSubdir(dbName), { recursive: true });
  } catch {}
}

function idbDone<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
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

function asBytes(val: unknown): Uint8Array | undefined {
  if (val instanceof Uint8Array) return new Uint8Array(val);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength).slice();
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0));
  return undefined;
}

export function normalizeLegacyRecord(raw: unknown): StoredRecord | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const cid = typeof obj.cid === "string" ? obj.cid : undefined;
  const header = asBytes(obj.header);
  if (!cid || !header) return undefined;

  const delivery = typeof obj.delivery === "string" ? obj.delivery : undefined;
  const queued = typeof obj.queued === "number" ? obj.queued : undefined;

  if (
    typeof obj.by === "string" &&
    typeof obj.type === "string" &&
    typeof obj.key === "string" &&
    typeof obj.to === "string" &&
    (typeof obj.at === "number" || typeof obj.at === "bigint") &&
    typeof obj.body === "string"
  ) {
    return {
      cid,
      header,
      by: obj.by,
      type: obj.type,
      key: obj.key,
      to: obj.to,
      at: obj.at,
      body: obj.body,
      ...(delivery === undefined ? {} : { delivery }),
      ...(queued === undefined ? {} : { queued }),
    };
  }

  const cols = readColumns(cid, header);
  if (!cols) return undefined;
  return {
    cid,
    header,
    ...cols,
    ...(delivery === undefined ? {} : { delivery }),
    ...(queued === undefined ? {} : { queued }),
  };
}

function normalizeLegacySet(raw: unknown): StoredSet | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || typeof obj.syncedAt !== "number") return undefined;
  return {
    id: obj.id,
    syncedAt: obj.syncedAt,
    ...(typeof obj.by === "string" ? { by: obj.by } : {}),
    ...(typeof obj.to === "string" ? { to: obj.to } : {}),
    ...(typeof obj.type === "string" ? { type: obj.type } : {}),
    ...(typeof obj.since === "number" ? { since: obj.since } : {}),
    ...(typeof obj.until === "number" ? { until: obj.until } : {}),
    ...(typeof obj.from === "string" ? { from: obj.from } : {}),
    ...(typeof obj.usedAt === "number" ? { usedAt: obj.usedAt } : {}),
  };
}

export interface MoveLocks {
  request(name: string, options: { readonly ifAvailable: true }, callback: (lock: object | null) => Promise<unknown>): Promise<unknown>;
}

export interface MoveOptions {
  readonly idb: IDBFactory | undefined;
  readonly ranges: Pick<typeof IDBKeyRange, "lowerBound"> | undefined;
  readonly locks: MoveLocks | undefined;
  readonly now: number;
  readonly keepDays: number;
  readonly lot?: number | undefined;
  readonly progress?: (copied: number) => void;
}

export interface Moved {
  readonly copied: number;
  readonly swept: number;
  readonly unread: number;
  readonly done: boolean;
  readonly deleted: boolean;
}

const NOTHING: Moved = { copied: 0, swept: 0, unread: 0, done: true, deleted: false };

async function openExisting(idb: IDBFactory, name: string): Promise<IDBDatabase | undefined> {
  if (typeof idb.databases === "function") {
    try {
      const listed = await idb.databases();
      if (!listed.some((entry) => entry.name === name)) return undefined;
    } catch {}
  }
  let made = false;
  const open = idb.open(name);
  open.onupgradeneeded = (event) => {
    if (event.oldVersion === 0) made = true;
  };
  const db = await idbDone(open);
  if (made || !db.objectStoreNames.contains("records")) {
    db.close();
    if (made) await idbDelete(idb, name);
    return undefined;
  }
  return db;
}

async function copyMissing(core: SqliteCore, db: IDBDatabase, rows: readonly StoredRecord[]): Promise<number> {
  if (rows.length === 0) return 0;
  const have = core.hasCids(rows.map((r) => r.cid));
  const records = rows.filter((r) => !have.has(r.cid));
  if (records.length === 0) return 0;
  const bodyIds = [...new Set(records.map((r) => r.body).filter((body) => body !== ""))];
  const bodies: [string, Uint8Array][] = [];
  if (bodyIds.length > 0 && db.objectStoreNames.contains("bodies")) {
    const store = db.transaction("bodies", "readonly").objectStore("bodies");
    const found = await Promise.all(bodyIds.map((cid) => idbDone<unknown>(store.get(cid))));
    for (const [i, cid] of bodyIds.entries()) {
      const bytes = asBytes(found[i]);
      if (bytes) bodies.push([cid, bytes]);
    }
  }
  records.sort((a, b) => (BigInt(a.at) < BigInt(b.at) ? -1 : BigInt(a.at) > BigInt(b.at) ? 1 : 0));
  core.putAll({ records, bodies, dropped: [] });
  const kept = core.hasCids(records.map((r) => r.cid));
  const keptBodies = core.bodiesHeld(bodies.map(([cid]) => cid));
  if (kept.size !== records.length || keptBodies.size !== bodies.length) {
    throw new Error(`the move kept ${kept.size} of ${records.length} records and ${keptBodies.size} of ${bodies.length} bodies`);
  }
  return records.length;
}

export async function moveIndexedDb(core: SqliteCore, dbName: string, options: MoveOptions): Promise<Moved> {
  const movedAt = Number(core.getMeta(MOVED_AT) ?? Number.NaN);
  const { idb, ranges } = options;
  if (!idb || !ranges) {
    if (Number.isNaN(movedAt)) core.setMeta(MOVED_AT, String(options.now));
    return NOTHING;
  }
  const db = await openExisting(idb, dbName);
  if (!db) {
    if (Number.isNaN(movedAt)) core.setMeta(MOVED_AT, String(options.now));
    return NOTHING;
  }
  try {
    if (!Number.isNaN(movedAt)) return await sweep(core, db, dbName, movedAt, options);
    const lot = options.lot ?? LOT;
    let copied = 0;
    let unread = 0;
    let upTo = core.getMeta(MOVED_UP_TO);
    for (;;) {
      const range = upTo === undefined ? undefined : ranges.lowerBound(upTo, true);
      const raw = await idbDone<unknown[]>(db.transaction("records", "readonly").objectStore("records").getAll(range, lot));
      if (raw.length === 0) break;
      const rows: StoredRecord[] = [];
      for (const value of raw) {
        const row = normalizeLegacyRecord(value);
        if (row) rows.push(row);
        else unread += 1;
      }
      copied += await copyMissing(core, db, rows);
      const last = raw[raw.length - 1] as { cid?: unknown };
      if (typeof last.cid !== "string") throw new Error("an IndexedDB record has no CID");
      upTo = last.cid;
      core.setMeta(MOVED_UP_TO, upTo);
      options.progress?.(copied);
      if (raw.length < lot) break;
    }
    unread = 0;
    let after: string | undefined;
    for (;;) {
      const range = after === undefined ? undefined : ranges.lowerBound(after, true);
      const keys = await idbDone<IDBValidKey[]>(db.transaction("records", "readonly").objectStore("records").getAllKeys(range, lot));
      if (keys.length === 0) break;
      const cids = keys.filter((key): key is string => typeof key === "string");
      const have = core.hasCids(cids);
      const lacking = cids.filter((cid) => !have.has(cid));
      if (lacking.length > 0) {
        const store = db.transaction("records", "readonly").objectStore("records");
        const raw = await Promise.all(lacking.map((cid) => idbDone<unknown>(store.get(cid))));
        const rows: StoredRecord[] = [];
        for (const value of raw) {
          const row = value === undefined ? undefined : normalizeLegacyRecord(value);
          if (row) rows.push(row);
          else if (value !== undefined) unread += 1;
        }
        copied += await copyMissing(core, db, rows);
      }
      after = cids[cids.length - 1];
      if (keys.length < lot || after === undefined) break;
    }
    if (db.objectStoreNames.contains("sets")) {
      for (const raw of await idbDone<unknown[]>(db.transaction("sets", "readonly").objectStore("sets").getAll())) {
        const set = normalizeLegacySet(raw);
        if (set) core.putSet(set);
      }
    }
    core.setMeta(MOVED_AT, String(options.now));
    return { copied, swept: 0, unread, done: true, deleted: false };
  } finally {
    db.close();
  }
}

async function sweep(core: SqliteCore, db: IDBDatabase, dbName: string, movedAt: number, options: MoveOptions): Promise<Moved> {
  let swept = 0;
  const records = db.transaction("records", "readonly").objectStore("records");
  if (records.indexNames.contains("delivery")) {
    const raw = await idbDone<unknown[]>(records.index("delivery").getAll());
    const rows = raw.map(normalizeLegacyRecord).filter((row): row is StoredRecord => row !== undefined);
    swept = await copyMissing(core, db, rows);
  }
  let deleted = false;
  const { idb, locks } = options;
  if (options.keepDays > 0 && options.now - movedAt >= options.keepDays * DAY_MS && idb && locks) {
    db.close();
    await locks.request(idbLockName(dbName), { ifAvailable: true }, async (lock) => {
      if (lock) deleted = await idbDelete(idb, dbName);
    });
  }
  return { copied: 0, swept, unread: 0, done: true, deleted };
}
