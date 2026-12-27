import init from "@aztec/sqlite3mc-wasm";
import { type Dbs, dispatchOnce, prepareApplied } from "./db/applied.ts";
import { type CheckGate, checkGate } from "./db/check-gate.ts";
import { createHandlers, openPrepared, PLAIN_NAMES, type PlainFiles, quickCheck } from "./db/handlers.ts";
import { dirOf, opfsUsable } from "./db/key.ts";
import { dumps } from "./db/ops.ts";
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
  pauseVfs(): unknown;
  unpauseVfs(): Promise<unknown>;
  isPaused(): boolean;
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

let handlers: HandlerMap | null = null;
let dbs: Dbs | null = null;
let openDb: { close(): void } | null = null;
let openLib: { close(): void } | null = null;
let openPool: Pool | null = null;
let engine: { sqlite3: WithPool; pool: Pool } | null = null;

function letGo(): boolean {
  const opened = handlers !== null;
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
  started = false;
  return opened && engine?.pool.isPaused() === true;
}

async function loadEngine(uid: string, lap: (name: string) => void): Promise<{ sqlite3: WithPool; pool: Pool }> {
  if (engine) {
    await engine.pool.unpauseVfs();
    return engine;
  }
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
  engine = { sqlite3, pool };
  return engine;
}
let started = false;
let queue: Promise<unknown> = Promise.resolve();

const CHECK_AFTER_MS = 5_000;
const BEAT_MS = 2_000;

let beat = 0;
const working = () => {
  const now = performance.now();
  if (now - beat < BEAT_MS) return;
  beat = now;
  post({ evt: "long" });
};

let gate: CheckGate | null = null;

function checkNow(db: Parameters<typeof quickCheck>[0]): string[] {
  post({ evt: "long" });
  return quickCheck(db);
}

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
  try {
    const { sqlite3, pool } = await loadEngine(uid, lap);
    openPool = pool;
    for (const name of PLAIN_NAMES)
      try {
        pool.unlink(`/${name}`);
      } catch {}
    trackReservedLock(sqlite3, "health", (n) => pool.unlink(n));
    lap("storage");
    post({ evt: "loaded" });
    const db = openWasm(sqlite3, { filename: "file:/health.db", hexkey, baseVfs: "health", working });
    openDb = db;
    lap("decrypt");
    const version = Number(db.all<{ user_version: number }>("PRAGMA user_version")[0]?.user_version ?? 0);
    const crashed = version > 0 && db.all("SELECT 1 FROM import WHERE status = 'running' LIMIT 1").length > 0;
    const first = version < 3 || crashed;
    if (first && damaged(checkNow(db))) return;
    if (first) post({ evt: "loaded" });
    gate = checkGate(() => checkNow(db), check && !first);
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
    let library: ReturnType<typeof openWasm> | undefined;
    for (const fresh of [false, true]) {
      try {
        if (fresh) files.remove("/reference.db");
        await pool.reserveMinimumCapacity(14);
        library = openWasm(sqlite3, { filename: "file:/reference.db", baseVfs: "health", working });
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
        post({ evt: "closed", kept: letGo() });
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
      if (dumps(m.op)) post({ evt: "long" });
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
