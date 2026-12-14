import sqlite3InitModule from "@aztec/sqlite3mc-wasm";
import { opfsRecordSubdir } from "./idb-migrate.ts";
import { type AuxWorkerScopeLike, serveAux } from "./opfs-aux.ts";
import { OpfsUnsupported } from "./opfs-serve.ts";
import { createOpfsBlobStore, OPFS_AUX_ROOT, openSqliteAuxStore } from "./sqlite-aux.ts";
import { installOpfsSahPool, openWasmSqlDriver, type WasmSqlite3Module } from "./wasm-sqlite.ts";

const VFS_NAME = "pol-sqlite";
const PRAGMAS = "pragma journal_mode = truncate; pragma synchronous = normal; pragma temp_store = memory; pragma cache_size = -4000;";

const workerSelf: AuxWorkerScopeLike = self as AuxWorkerScopeLike;

serveAux(workerSelf, {
  async open(init) {
    if (typeof FileSystemFileHandle === "undefined" || !("createSyncAccessHandle" in FileSystemFileHandle.prototype)) {
      throw new OpfsUnsupported("this browser's workers have no createSyncAccessHandle");
    }
    if (typeof navigator === "undefined" || typeof navigator.storage?.getDirectory !== "function") {
      throw new OpfsUnsupported("this browser's workers have no OPFS");
    }
    const blobs = init.kind === "files" ? createOpfsBlobStore(await navigator.storage.getDirectory(), init.dbName) : undefined;
    const sqlite3: WasmSqlite3Module = await sqlite3InitModule({ print() {}, printErr() {} });
    const pool = await installOpfsSahPool(sqlite3, {
      name: VFS_NAME,
      directory: `/${OPFS_AUX_ROOT}/${opfsRecordSubdir(init.dbName)}`,
      initialCapacity: 6,
    });
    let store: ReturnType<typeof openSqliteAuxStore>;
    try {
      store = openSqliteAuxStore(
        openWasmSqlDriver(sqlite3, { filename: "file:/store.db", vfs: VFS_NAME, pragmas: PRAGMAS }),
        init.kind,
        blobs,
      );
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
  createChannel: (name) => (typeof BroadcastChannel === "function" ? new BroadcastChannel(name) : undefined),
});
