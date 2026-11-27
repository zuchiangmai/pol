// Dedicated Web Worker hosting the active Leader tab's OPFS WASM SQLite
// `RecordDb` (`opfs-sahpool` VFS + `SqliteCore`), served by opfs-serve.ts.
//
// Whether the browser can keep SQLite on OPFS is found out here: `createSyncAccessHandle` is exposed in dedicated
// workers only, so the page cannot tell, and starts this worker to learn it (record-db.ts `chooseRecordDb`).
//
// Shutdown order is strictly `core.close()` -> `pool.pauseVfs()` -> `{ kind: "closed" }`
// before the Leader tab releases its `navigator.locks` mutex, ensuring a promoted
// sibling tab never collides with still-open `FileSystemSyncAccessHandle`s.

import sqlite3InitModule from "@aztec/sqlite3mc-wasm";
import { OPFS_RECORDS_ROOT, opfsRecordSubdir } from "./idb-migrate.ts";
import { OpfsUnsupported, serveRecords, type WorkerScopeLike } from "./opfs-serve.ts";
import { SqliteCore } from "./sqlite-core.ts";
import { openWasmSqlDriver, type WasmOpfsPool, type WasmSqlite3Module } from "./wasm-sqlite.ts";

const VFS_NAME = "pol-records";
const PRAGMAS = "pragma journal_mode = truncate; pragma synchronous = normal; pragma temp_store = memory; pragma cache_size = -8000;";
/** Opening the VFS is tried this many times: the handles of a leader that just closed may not be let go yet. */
const POOL_TRIES = 6;

const workerSelf: WorkerScopeLike = self as WorkerScopeLike;

async function installPool(sqlite3: WasmSqlite3Module, dbName: string): Promise<WasmOpfsPool> {
  const install = sqlite3.installOpfsSAHPoolVfs;
  if (typeof install !== "function") throw new OpfsUnsupported("this SQLite build has no OPFS SAHPool VFS");
  let last: unknown;
  for (let attempt = 0; attempt < POOL_TRIES; attempt++) {
    try {
      return await install.call(sqlite3, {
        name: VFS_NAME,
        directory: `/${OPFS_RECORDS_ROOT}/${opfsRecordSubdir(dbName)}`,
        initialCapacity: 8,
        clearOnInit: false,
      });
    } catch (err) {
      last = err;
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

serveRecords(workerSelf, {
  async open(init) {
    if (typeof FileSystemFileHandle === "undefined" || !("createSyncAccessHandle" in FileSystemFileHandle.prototype)) {
      throw new OpfsUnsupported("this browser's workers have no createSyncAccessHandle");
    }
    if (typeof navigator === "undefined" || typeof navigator.storage?.getDirectory !== "function") {
      throw new OpfsUnsupported("this browser's workers have no OPFS");
    }
    const sqlite3: WasmSqlite3Module = await sqlite3InitModule({ print() {}, printErr() {} });
    const pool = await installPool(sqlite3, init.dbName);
    let core: SqliteCore;
    try {
      core = new SqliteCore(openWasmSqlDriver(sqlite3, { filename: "file:/records.db", vfs: VFS_NAME, pragmas: PRAGMAS }));
    } catch (err) {
      pool.pauseVfs();
      throw err;
    }
    return {
      core,
      release() {
        try {
          core.close();
        } finally {
          pool.pauseVfs();
        }
      },
    };
  },
  move: () => ({
    idb: typeof indexedDB === "undefined" ? undefined : indexedDB,
    ranges: typeof IDBKeyRange === "undefined" ? undefined : IDBKeyRange,
    locks: typeof navigator === "undefined" ? undefined : navigator.locks,
  }),
  now: () => Date.now(),
});
