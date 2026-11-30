import sqlite3InitModule from "@aztec/sqlite3mc-wasm";
import { OPFS_RECORDS_ROOT, opfsRecordSubdir } from "./idb-migrate.ts";
import { OpfsUnsupported, serveRecords, type WorkerScopeLike } from "./opfs-serve.ts";
import { SqliteCore } from "./sqlite-core.ts";
import { openWasmSqlDriver, type WasmOpfsPool, type WasmSqlite3Module } from "./wasm-sqlite.ts";

const VFS_NAME = "pol-records";
const PRAGMAS = "pragma journal_mode = truncate; pragma synchronous = normal; pragma temp_store = memory; pragma cache_size = -8000;";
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
        initialCapacity: 10,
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
