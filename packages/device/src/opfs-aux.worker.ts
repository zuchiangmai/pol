import sqlite3InitModule from "@aztec/sqlite3mc-wasm";
import { opfsRecordSubdir } from "./idb-migrate.ts";
import { type AuxWorkerScopeLike, serveAux } from "./opfs-aux.ts";
import { OpfsUnsupported } from "./opfs-serve.ts";
import { OPFS_AUX_ROOT, openSqliteAuxStore } from "./sqlite-aux.ts";
import { openWasmSqlDriver, type WasmOpfsPool, type WasmSqlite3Module } from "./wasm-sqlite.ts";

const VFS_NAME = "pol-sqlite";
const PRAGMAS = "pragma journal_mode = truncate; pragma synchronous = normal; pragma temp_store = memory; pragma cache_size = -4000;";
const POOL_TRIES = 6;

const workerSelf: AuxWorkerScopeLike = self as AuxWorkerScopeLike;

async function installAuxPool(sqlite3: WasmSqlite3Module, dbName: string): Promise<WasmOpfsPool> {
  const install = sqlite3.installOpfsSAHPoolVfs;
  if (typeof install !== "function") throw new OpfsUnsupported("this SQLite build has no OPFS SAHPool VFS");
  let last: unknown;
  for (let attempt = 0; attempt < POOL_TRIES; attempt++) {
    try {
      return await install.call(sqlite3, {
        name: VFS_NAME,
        directory: `/${OPFS_AUX_ROOT}/${opfsRecordSubdir(dbName)}`,
        initialCapacity: 6,
        clearOnInit: false,
      });
    } catch (err) {
      last = err;
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

serveAux(workerSelf, {
  async open(init) {
    if (typeof FileSystemFileHandle === "undefined" || !("createSyncAccessHandle" in FileSystemFileHandle.prototype)) {
      throw new OpfsUnsupported("this browser's workers have no createSyncAccessHandle");
    }
    if (typeof navigator === "undefined" || typeof navigator.storage?.getDirectory !== "function") {
      throw new OpfsUnsupported("this browser's workers have no OPFS");
    }
    const sqlite3: WasmSqlite3Module = await sqlite3InitModule({ print() {}, printErr() {} });
    const pool = await installAuxPool(sqlite3, init.dbName);
    let store: ReturnType<typeof openSqliteAuxStore>;
    try {
      store = openSqliteAuxStore(openWasmSqlDriver(sqlite3, { filename: "file:/store.db", vfs: VFS_NAME, pragmas: PRAGMAS }), init.kind);
    } catch (err) {
      pool.pauseVfs();
      throw err;
    }
    return {
      store,
      release() {
        try {
          store.core.close();
        } finally {
          pool.pauseVfs();
        }
      },
    };
  },
  idb: () => (typeof indexedDB === "undefined" ? undefined : indexedDB),
  now: () => Date.now(),
});
