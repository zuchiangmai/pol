import init from "@aztec/sqlite3mc-wasm";
import { type Dbs, dispatchOnce, prepareApplied } from "./db/applied.ts";
import { type CheckGate, checkGate } from "./db/check-gate.ts";
import { createHandlers, openPrepared, type PlainFiles, quickCheck } from "./db/handlers.ts";
import { dirOf, opfsUsable } from "./db/key.ts";
import { type LockApi, trackReservedLock } from "./db/reserved-lock.ts";
import { type FailCode, type HandlerMap, type InitMsg, isWire, type Reply, transfersOf, type WorkerEvent } from "./db/rpc.ts";
import { initLibrary, markCleared, rebuildStale } from "./lib/health/db/library.ts";
import { openWasm, type Sqlite3Like } from "./lib/health/db/wasm.ts";

const WASM = new URL("../../../../node_modules/@aztec/sqlite3mc-wasm/vendor/jswasm/sqlite3.wasm", import.meta.url).href;

interface Pool {
  exportFile(name: string): Uint8Array;
  importDb(name: string, bytes: Uint8Array): number | Promise<number>;
  unlink(name: string): boolean;
  reserveMinimumCapacity(n: number): Promise<number>;
  getFileNames(): string[];
  pauseVfs(): unknown;
}
type WithPool = Sqlite3Like &
  LockApi & {
    installOpfsSAHPoolVfs(o: { name: string; directory: string; initialCapacity: number; clearOnInit: boolean }): Promise<Pool>;
  };

const post = (m: WorkerEvent | Reply, transfer: Transferable[] = []) => self.postMessage(m, { transfer });
const fail = (code: FailCode, detail?: string) => post({ evt: "fail", code, ...(detail === undefined ? {} : { detail }) });

const hasStore = async (): Promise<boolean> =>
  typeof navigator !== "undefined" &&
  typeof FileSystemFileHandle !== "undefined" &&
  "createSyncAccessHandle" in FileSystemFileHandle.prototype &&
  (await opfsUsable(navigator.storage));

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
let dbs: Dbs | null = null;
let openDb: { close(): void } | null = null;
let openLib: { close(): void } | null = null;
let openPool: Pool | null = null;

function letGo() {
  handlers = null;
  dbs = null;
  try {
    openDb?.close();
  } catch {}
  openDb = null;
  try {
    openLib?.close();
  } catch {}
  openLib = null;
  try {
    openPool?.pauseVfs();
  } catch {}
  openPool = null;
  release?.();
  release = null;
}
let started = false;
let queue: Promise<unknown> = Promise.resolve();

const CHECK_AFTER_MS = 5_000;

let gate: CheckGate | null = null;

function damaged(bad: string[]): boolean {
  if (!bad.length) return false;
  letGo();
  fail("damaged", bad.join("; "));
  return true;
}

function checkLater() {
  if (!openDb || !gate) return;
  const at = performance.now();
  const bad = gate.run();
  if (!damaged(bad)) post({ evt: "checked", ms: Math.round(performance.now() - at) });
}

async function start(uid: string, hexkey: string, check: boolean) {
  if (started) return;
  started = true;
  if (!(await hasStore())) return fail("nostore");
  const t0 = performance.now();
  const ms: Record<string, number> = {};
  let mark = t0;
  const lap = (name: string) => {
    const now = performance.now();
    ms[name] = Math.round(now - mark);
    mark = now;
  };
  if (!(await lock(uid))) return fail("busy");
  lap("lock");
  try {
    const sqlite3: WithPool = await init({
      locateFile: (p: string) => (p.endsWith(".wasm") ? WASM : p),
      print() {},
      printErr() {},
    });
    lap("wasm");
    const pool = await sqlite3.installOpfsSAHPoolVfs({
      name: "health",
      directory: `/${dirOf(uid)}`,
      initialCapacity: 12,
      clearOnInit: false,
    });
    openPool = pool;
    trackReservedLock(sqlite3, "health", (n) => pool.unlink(n));
    lap("storage");
    const db = openWasm(sqlite3, { filename: "file:/health.db", hexkey, baseVfs: "health" });
    openDb = db;
    lap("decrypt");
    const version = Number(db.all<{ user_version: number }>("PRAGMA user_version")[0]?.user_version ?? 0);
    const crashed = version > 0 && db.all("SELECT 1 FROM import WHERE status = 'running' LIMIT 1").length > 0;
    const first = version < 3 || crashed;
    if (first && damaged(quickCheck(db))) return;
    gate = checkGate(() => quickCheck(db), check && !first);
    openPrepared(db);
    prepareApplied(db, Date.now());
    lap("prepare");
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
    let library: ReturnType<typeof openWasm> | undefined;
    for (const fresh of [false, true]) {
      try {
        if (fresh) files.remove("/reference.db");
        await pool.reserveMinimumCapacity(14);
        library = openWasm(sqlite3, { filename: "file:/reference.db", baseVfs: "health" });
        initLibrary(library);
        prepareApplied(library, Date.now());
        if (fresh) markCleared(library);
        openLib = library;
        break;
      } catch (e) {
        try {
          library?.close();
        } catch {}
        library = undefined;
        console.warn("health: reference library unavailable", e);
        if (!/not a database|malformed|corrupt/i.test(e instanceof Error ? e.message : String(e))) break;
      }
    }
    if (library && pool.getFileNames().includes("/library.db")) {
      let had = true;
      let old: ReturnType<typeof openWasm> | undefined;
      try {
        old = openWasm(sqlite3, { filename: "file:/library.db", hexkey, baseVfs: "health" });
        had = old.all("SELECT 1 FROM lib_doc LIMIT 1").length > 0;
      } catch {}
      try {
        old?.close();
      } catch {}
      if (had) markCleared(library);
      files.remove("/library.db");
    }
    lap("library");
    dbs = { main: db, lib: library };
    handlers = Object.fromEntries(
      Object.entries(createHandlers(db, { files, progress: (p) => post({ evt: "progress", ...p }), ...(library ? { library } : {}) })),
    );
    ms.total = Math.round(performance.now() - t0);
    post({ evt: "ready", ms });
    if (library) {
      const lib = library;
      void rebuildStale(lib, {
        open: () => openLib === lib,
        run: (job) =>
          new Promise<void>((done, fail) =>
            setTimeout(() => {
              const next = queue.then(job);
              queue = next.catch(() => {});
              next.then(done, fail);
            }, 0),
          ),
      });
    }
    if (check)
      setTimeout(() => {
        queue = queue.then(() => checkLater()).catch(() => {});
      }, CHECK_AFTER_MS);
  } catch (e) {
    letGo();
    fail("open", e instanceof Error ? e.message : String(e));
  }
}

self.onmessage = (ev: MessageEvent) => {
  const m: unknown = ev.data;
  if (m && typeof m === "object" && "init" in m) {
    const { uid, hexkey, check } = (m as InitMsg).init;
    void start(uid, hexkey, check !== false);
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
      if (!handlers || !dbs) return post({ id: m.id, ok: false, code: "not_ready" });
      const bad = gate?.before(m.op) ?? [];
      if (damaged(bad)) return post({ id: m.id, ok: false, code: "not_ready" });
      const r = await dispatchOnce(handlers, m, dbs, Date.now());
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
