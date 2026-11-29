import init from "@aztec/sqlite3mc-wasm";
import { createHandlers, openPrepared, type PlainFiles, quickCheck } from "./db/handlers.ts";
import { dirOf } from "./db/key.ts";
import { dispatch, type FailCode, type HandlerMap, type InitMsg, isWire, type Reply, transfersOf, type WorkerEvent } from "./db/rpc.ts";
import { openWasm, type Sqlite3Like } from "./lib/health/db/wasm.ts";

const WASM = new URL("../../../../node_modules/@aztec/sqlite3mc-wasm/vendor/jswasm/sqlite3.wasm", import.meta.url).href;

interface Pool {
  exportFile(name: string): Uint8Array;
  importDb(name: string, bytes: Uint8Array): number | Promise<number>;
  unlink(name: string): boolean;
  reserveMinimumCapacity(n: number): Promise<number>;
  pauseVfs(): unknown;
}
type WithPool = Sqlite3Like & {
  installOpfsSAHPoolVfs(o: { name: string; directory: string; initialCapacity: number; clearOnInit: boolean }): Promise<Pool>;
};

const post = (m: WorkerEvent | Reply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
const fail = (code: FailCode, detail?: string) => post({ evt: "fail", code, ...(detail === undefined ? {} : { detail }) });

const hasStore = (): boolean =>
  typeof navigator !== "undefined" &&
  typeof navigator.storage?.getDirectory === "function" &&
  typeof FileSystemFileHandle !== "undefined" &&
  "createSyncAccessHandle" in FileSystemFileHandle.prototype;

let release: (() => void) | null = null;
const lock = (uid: string): Promise<boolean> =>
  new Promise((resolve) => {
    if (!navigator.locks) return resolve(true);
    void navigator.locks.request(`health:${uid}`, { ifAvailable: true }, (l) => {
      resolve(!!l);
      return l
        ? new Promise<void>((done) => {
            release = done;
          })
        : undefined;
    });
  });

let handlers: HandlerMap | null = null;
let openDb: { close(): void } | null = null;
let openPool: Pool | null = null;

function letGo() {
  handlers = null;
  try {
    openDb?.close();
  } catch {}
  openDb = null;
  try {
    openPool?.pauseVfs();
  } catch {}
  openPool = null;
  release?.();
  release = null;
}
let started = false;
let queue: Promise<unknown> = Promise.resolve();

async function start(uid: string, hexkey: string) {
  if (started) return;
  started = true;
  if (!hasStore()) return fail("nostore");
  if (!(await lock(uid))) return fail("busy");
  try {
    const sqlite3 = (await init({
      locateFile: (p: string) => (p.endsWith(".wasm") ? WASM : p),
      print() {},
      printErr() {},
    })) as unknown as WithPool;
    const pool = await sqlite3.installOpfsSAHPoolVfs({
      name: "health",
      directory: `/${dirOf(uid)}`,
      initialCapacity: 12,
      clearOnInit: false,
    });
    openPool = pool;
    const db = openWasm(sqlite3, { filename: "file:/health.db", hexkey, baseVfs: "health" });
    openDb = db;
    const bad = quickCheck(db);
    if (bad.length) {
      letGo();
      return fail("damaged", bad.join("; "));
    }
    openPrepared(db);
    const files: PlainFiles = {
      path: (n) => `/${n}`,
      prepare: async () => void (await pool.reserveMinimumCapacity(12)),
      write: async (p, b) => void (await pool.importDb(p, b)),
      read: (p) => pool.exportFile(p),
      remove: (p) => {
        try {
          pool.unlink(p);
        } catch {}
      },
    };
    for (const name of ["export-plain.db", "import-plain.db"]) {
      try {
        await files.remove(files.path(name));
      } catch {}
    }
    handlers = createHandlers(db, { files, progress: (p) => post({ evt: "progress", ...p }) }) as unknown as HandlerMap;
    post({ evt: "ready" });
  } catch (e) {
    letGo();
    fail("open", e instanceof Error ? e.message : String(e));
  }
}

self.onmessage = (ev: MessageEvent) => {
  const m = ev.data as unknown;
  if (m && typeof m === "object" && "init" in m) {
    const { uid, hexkey } = (m as InitMsg).init;
    void start(uid, hexkey);
    return;
  }
  if (m && typeof m === "object" && "close" in m) {
    queue = queue
      .then(() => {
        letGo();
        post({ evt: "closed" });
      })
      .catch(() => {});
    return;
  }
  if (!isWire(m)) return;
  queue = queue
    .then(async () => {
      if (!handlers) return post({ id: m.id, ok: false, code: "not_ready" });
      const r = await dispatch(handlers, m);
      try {
        post(r, r.ok ? transfersOf(r.value) : []);
      } catch {
        try {
          post({ id: m.id, ok: false, code: "crash" });
        } catch {}
      }
    })
    .catch(() => {});
};
