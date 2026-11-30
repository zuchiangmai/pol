import sqlite3InitModule from "@aztec/sqlite3mc-wasm";
import { OPFS_RECORDS_ROOT, opfsRecordSubdir } from "./idb-migrate.ts";
import { OpfsUnsupported, serveRecords, type WorkerScopeLike } from "./opfs-serve.ts";
import { SqliteCore } from "./sqlite-core.ts";
import { installOpfsSahPool, openWasmSqlDriver, type WasmSqlite3Module } from "./wasm-sqlite.ts";

const VFS_NAME = "pol-records";
const PRAGMAS = "pragma journal_mode = truncate; pragma synchronous = normal; pragma temp_store = memory; pragma cache_size = -8000;";

const workerSelf: WorkerScopeLike = self as WorkerScopeLike;

serveRecords(workerSelf, {
  async open(init) {
    if (typeof FileSystemFileHandle === "undefined" || !("createSyncAccessHandle" in FileSystemFileHandle.prototype)) {
      throw new OpfsUnsupported("this browser's workers have no createSyncAccessHandle");
    }
    if (typeof navigator === "undefined" || typeof navigator.storage?.getDirectory !== "function") {
      throw new OpfsUnsupported("this browser's workers have no OPFS");
    }
    const sqlite3: WasmSqlite3Module = await sqlite3InitModule({ print() {}, printErr() {} });
    const pool = await installOpfsSahPool(sqlite3, {
      name: VFS_NAME,
      directory: `/${OPFS_RECORDS_ROOT}/${opfsRecordSubdir(init.dbName)}`,
      initialCapacity: 10,
    });
    let core: SqliteCore;
    try {
      core = new SqliteCore(openWasmSqlDriver(sqlite3, { filename: "file:/records.db", vfs: VFS_NAME, pragmas: PRAGMAS }), {
        views: {
          filename: `file:/views.db?vfs=${VFS_NAME}`,
          unlink: () => {
            pool.unlink("/views.db");
          },
        },
      });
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
  createChannel: (name) => (typeof BroadcastChannel === "function" ? new BroadcastChannel(name) : undefined),
});
