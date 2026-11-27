// Dedicated Web Worker hosting the active Leader tab's OPFS WASM SQLite
// `RecordDb` (`opfs-sahpool` VFS + `SqliteCore`).
//
// Shutdown order is strictly `core.close()` -> `pool.pauseVfs()` -> `{ kind: "closed" }`
// before the Leader tab releases its `navigator.locks` mutex, ensuring a promoted
// sibling tab never collides with still-open `FileSystemSyncAccessHandle`s.

import sqlite3InitModule from "@aztec/sqlite3mc-wasm";
import { migrateIndexedDbToSqlite, OPFS_RECORDS_ROOT, opfsRecordSubdir } from "./idb-migrate.ts";
import { collectReplyTransfers, executeCoreRpc, type OpfsWorkerRequest, type OpfsWorkerResponse } from "./opfs-rpc.ts";
import { SqliteCore } from "./sqlite-core.ts";
import { openWasmSqlDriver, type WasmOpfsPool, type WasmSqlite3Module } from "./wasm-sqlite.ts";

interface WorkerScope {
  postMessage(message: OpfsWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<OpfsWorkerRequest>) => void) | null;
}

const workerSelf: WorkerScope = self as WorkerScope;

const VFS_NAME = "pol-records";
const PRAGMAS = "pragma journal_mode = truncate; pragma synchronous = normal; pragma temp_store = memory;";

let core: SqliteCore | null = null;
let pool: WasmOpfsPool | null = null;
let initialized = false;
let queue: Promise<void> = Promise.resolve();

function releaseHandles(): void {
  try {
    core?.close();
  } catch {
    // Already closed.
  }
  core = null;
  try {
    pool?.pauseVfs();
  } catch {
    // VFS was not initialized or already paused.
  }
  pool = null;
}

async function initWorker(dbName: string): Promise<void> {
  if (initialized) return;
  initialized = true;
  try {
    const sqlite3: WasmSqlite3Module = await sqlite3InitModule({
      print() {},
      printErr() {},
    });
    if (typeof sqlite3.installOpfsSAHPoolVfs !== "function") {
      throw new Error("OPFS SAHPool VFS is unavailable in this browser Worker");
    }
    const vfsPool = await sqlite3.installOpfsSAHPoolVfs({
      name: VFS_NAME,
      directory: `/${OPFS_RECORDS_ROOT}/${opfsRecordSubdir(dbName)}`,
      initialCapacity: 8,
      clearOnInit: false,
    });
    pool = vfsPool;
    const driver = openWasmSqlDriver(sqlite3, {
      filename: "file:/records.db",
      vfs: VFS_NAME,
      pragmas: PRAGMAS,
    });
    const nextCore = new SqliteCore(driver);
    core = nextCore;
    await migrateIndexedDbToSqlite(nextCore, dbName);
    workerSelf.postMessage({ kind: "ready" });
  } catch (err) {
    releaseHandles();
    workerSelf.postMessage({
      kind: "init-error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

workerSelf.onmessage = (event: MessageEvent<OpfsWorkerRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;

  if (msg.kind === "init") {
    queue = queue.then(() => initWorker(msg.dbName)).catch(() => undefined);
    return;
  }

  if (msg.kind === "close") {
    queue = queue
      .then(() => {
        releaseHandles();
        workerSelf.postMessage({ kind: "closed" });
      })
      .catch(() => undefined);
    return;
  }

  if (msg.kind === "rpc") {
    queue = queue
      .then(() => {
        if (!core) {
          workerSelf.postMessage({
            kind: "reply",
            id: msg.id,
            ok: false,
            message: "OPFS SQLite Worker is not ready",
          });
          return;
        }
        try {
          const value = executeCoreRpc(core, msg.op, msg.args);
          const transfers = collectReplyTransfers(value);
          workerSelf.postMessage({ kind: "reply", id: msg.id, ok: true, value }, transfers);
        } catch (err) {
          workerSelf.postMessage({
            kind: "reply",
            id: msg.id,
            ok: false,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      })
      .catch(() => undefined);
  }
};
