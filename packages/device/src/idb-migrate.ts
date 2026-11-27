// OPFS directory naming, account-purge cleanup, and one-time automatic migration
// of existing `IndexedDB` (`pol-records*`) databases into `SqliteCore`.

import { readColumns, type StoredRecord, type StoredSet } from "./record-db.ts";
import type { SqliteCore } from "./sqlite-core.ts";

export const OPFS_RECORDS_ROOT = "pol-records";
const IDB_MIGRATED_META = "idb_migrated";
const MIGRATE_BATCH_SIZE = 250;

/**
 * Maps an arbitrary database name (such as `pol-records:did:zu:...`) to a safe,
 * collision-free OPFS directory component containing only `[a-zA-Z0-9.-]` and `_xx` hex escapes.
 */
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

/**
 * Deletes the OPFS directory `/pol-records/<subdir>` owned by `dbName` (used when
 * permanently removing an account from this device). Best-effort when OPFS is absent.
 */
export async function purgeOpfsRecordDb(dbName: string): Promise<void> {
  const getDir = globalThis.navigator?.storage?.getDirectory;
  if (typeof getDir !== "function") return;
  try {
    const root = await getDir.call(globalThis.navigator.storage);
    const recordsRoot = await root.getDirectoryHandle(OPFS_RECORDS_ROOT);
    await recordsRoot.removeEntry(opfsRecordSubdir(dbName), { recursive: true });
  } catch {
    // Directory did not exist or browser denied OPFS removal.
  }
}

function idbDone<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function idbDeleteQuietly(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = factory.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

function asBytes(val: unknown): Uint8Array | undefined {
  if (val instanceof Uint8Array) return new Uint8Array(val);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength).slice();
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0));
  return undefined;
}

function normalizeLegacyRecord(raw: unknown): StoredRecord | undefined {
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

  // Upgrade v1 rows (kept before IndexedDB schema v2 added sidecar columns).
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
  };
}

/**
 * Copies any pre-existing `IndexedDB` store named `dbName` (`records`, `bodies`, `sets`)
 * into `core` once, then records `meta('idb_migrated', '1')` so subsequent boots skip IDB entirely.
 */
export async function migrateIndexedDbToSqlite(
  core: SqliteCore,
  dbName: string,
  idb: IDBFactory | undefined = typeof indexedDB !== "undefined" ? indexedDB : undefined,
): Promise<number> {
  if (core.getMeta(IDB_MIGRATED_META) === "1") return 0;
  if (!idb) {
    core.setMeta(IDB_MIGRATED_META, "1");
    return 0;
  }

  try {
    if (typeof idb.databases === "function") {
      const listed = await idb.databases();
      if (!listed.some((entry) => entry.name === dbName)) {
        core.setMeta(IDB_MIGRATED_META, "1");
        return 0;
      }
    }

    let createdEmpty = false;
    const openReq = idb.open(dbName);
    openReq.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) createdEmpty = true;
    };
    const db = await idbDone(openReq);

    if (createdEmpty || !db.objectStoreNames.contains("records")) {
      db.close();
      if (createdEmpty) await idbDeleteQuietly(idb, dbName);
      core.setMeta(IDB_MIGRATED_META, "1");
      return 0;
    }

    let migratedCount = 0;
    try {
      if (db.objectStoreNames.contains("sets")) {
        const rawSets = await idbDone<unknown[]>(db.transaction("sets", "readonly").objectStore("sets").getAll());
        for (const raw of rawSets) {
          const parsed = normalizeLegacySet(raw);
          if (parsed) core.putSet(parsed);
        }
      }

      const rawRecords = await idbDone<unknown[]>(db.transaction("records", "readonly").objectStore("records").getAll());
      const hasBodiesStore = db.objectStoreNames.contains("bodies");

      for (let i = 0; i < rawRecords.length; i += MIGRATE_BATCH_SIZE) {
        const records: StoredRecord[] = [];
        const bodyIds = new Set<string>();
        for (const raw of rawRecords.slice(i, i + MIGRATE_BATCH_SIZE)) {
          const rec = normalizeLegacyRecord(raw);
          if (!rec) continue;
          records.push(rec);
          if (rec.body !== "") bodyIds.add(rec.body);
        }
        if (records.length === 0) continue;

        const bodies: [string, Uint8Array][] = [];
        if (hasBodiesStore && bodyIds.size > 0) {
          const bodyStore = db.transaction("bodies", "readonly").objectStore("bodies");
          const cids = [...bodyIds];
          const fetched = await Promise.all(cids.map((cid) => idbDone<unknown>(bodyStore.get(cid))));
          for (let j = 0; j < cids.length; j++) {
            const bytes = asBytes(fetched[j]);
            const cid = cids[j];
            if (cid && bytes) bodies.push([cid, bytes]);
          }
        }

        core.putAll({ records, bodies, dropped: [] });
        migratedCount += records.length;
      }
    } finally {
      db.close();
    }

    core.setMeta(IDB_MIGRATED_META, "1");
    return migratedCount;
  } catch {
    // If IndexedDB is disabled by browser privacy settings, proceed cleanly on OPFS SQLite.
    core.setMeta(IDB_MIGRATED_META, "1");
    return 0;
  }
}
