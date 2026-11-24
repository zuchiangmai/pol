/* 健康库的 worker：唯一的写入者（开发指导 M1 第 3 步）。这里只做接线，数据库的行为都在 db/handlers.ts。
   开库顺序（不能换）：
     1. 探测 OPFS 的同步访问句柄，没有就报 nostore（应用不启用）；
     2. Web Locks 抢 "health:<身份号>"，抢不到报 busy（别的标签页已打开）；锁由 worker 自己占着，worker 终止就释放；
     3. 取 wasm、装 opfs-sahpool（目录 health/<身份号前 16 位>）、建加密 VFS、开库、建表或补目录、清崩溃残留。
   库密钥由主线程解封后经 init 消息交给这里：worker 拿不到 os。 */
import init from "@aztec/sqlite3mc-wasm";
import { createHandlers, openPrepared, type PlainFiles, quickCheck } from "./db/handlers.ts";
import { dirOf } from "./db/key.ts";
import { dispatch, type FailCode, type HandlerMap, type InitMsg, isWire, type Reply, transfersOf, type WorkerEvent } from "./db/rpc.ts";
import { openWasm, type Sqlite3Like } from "./lib/health/db/wasm.ts";

/* wasm 经相对路径从 node_modules 引入：不拷进应用目录、不放 public/（开发指导 2.7）。构建时它是 .wasm 资源，service worker 不预存 */
const WASM = new URL("../../../../node_modules/@aztec/sqlite3mc-wasm/vendor/jswasm/sqlite3.wasm", import.meta.url).href;

/** 装 opfs-sahpool 后拿到的那一小部分接口 */
interface Pool {
  exportFile(name: string): Uint8Array;
  importDb(name: string, bytes: Uint8Array): number | Promise<number>;
  unlink(name: string): boolean;
  reserveMinimumCapacity(n: number): Promise<number>;
}
type WithPool = Sqlite3Like & {
  installOpfsSAHPoolVfs(o: { name: string; directory: string; initialCapacity: number; clearOnInit: boolean }): Promise<Pool>;
};

const hasPool = (v: unknown): v is WithPool =>
  !!v && typeof v === "object" && "installOpfsSAHPoolVfs" in v && typeof v.installOpfsSAHPoolVfs === "function";

const post = (m: WorkerEvent | Reply, transfer: Transferable[] = []) => self.postMessage(m, { transfer });
const fail = (code: FailCode, detail?: string) => post({ evt: "fail", code, ...(detail === undefined ? {} : { detail }) });

const hasStore = (): boolean =>
  typeof navigator !== "undefined" &&
  typeof navigator.storage?.getDirectory === "function" &&
  typeof FileSystemFileHandle !== "undefined" &&
  "createSyncAccessHandle" in FileSystemFileHandle.prototype;

/** 抢锁：抢到的话让回调的 Promise 永不结束，锁就一直占到 worker 终止 */
const lock = (uid: string): Promise<boolean> =>
  new Promise((resolve) => {
    if (!navigator.locks) return resolve(true);
    void navigator.locks.request(`health:${uid}`, { ifAvailable: true }, (l) => {
      resolve(!!l);
      return l ? new Promise<never>(() => {}) : undefined;
    });
  });

// Module state here belongs to this worker thread: one worker is one open database, ended with it.
let handlers: HandlerMap | null = null;
let started = false;
let queue: Promise<unknown> = Promise.resolve();

async function start(uid: string, hexkey: string) {
  if (started) return;
  started = true;
  if (!hasStore()) return fail("nostore");
  if (!(await lock(uid))) return fail("busy");
  try {
    const sqlite3: unknown = await init({
      locateFile: (p: string) => (p.endsWith(".wasm") ? WASM : p),
      print() {},
      printErr() {},
    });
    if (!hasPool(sqlite3)) return fail("open", "sqlite3 wasm has no opfs-sahpool");
    const pool = await sqlite3.installOpfsSAHPoolVfs({
      name: "health",
      directory: `/${dirOf(uid)}`,
      initialCapacity: 12,
      clearOnInit: false,
    });
    const db = openWasm(sqlite3, { filename: "file:/health.db", hexkey, baseVfs: "health" });
    /* A file that fails its check is left as it is: nothing is written to it, and the person is told */
    const bad = quickCheck(db);
    if (bad.length) {
      db.close();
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
        } catch {
          /* 本来就没有 */
        }
      },
    };
    /* 上次导出或合并被打断时可能留下的明文副本：开库就清掉 */
    for (const name of ["export-plain.db", "import-plain.db"]) {
      try {
        await files.remove(files.path(name));
      } catch {
        /* 本来就没有 */
      }
    }
    handlers = { ...createHandlers(db, { files, progress: (p) => post({ evt: "progress", ...p }) }) };
    post({ evt: "ready" });
  } catch (e) {
    fail("open", e instanceof Error ? e.message : String(e));
  }
}

self.onmessage = (ev: MessageEvent) => {
  const m: unknown = ev.data;
  if (m && typeof m === "object" && "init" in m) {
    const { uid, hexkey } = (m as InitMsg).init;
    void start(uid, hexkey);
    return;
  }
  if (!isWire(m)) return;
  /* 一个一个来：导出、合并中间有 await，别的请求不插进去 */
  queue = queue
    .then(async () => {
      if (!handlers) return post({ id: m.id, ok: false, code: "not_ready" });
      const r = await dispatch(handlers, m);
      /* post 本身抛错（例如回应克隆不了）：这一个请求回 crash；不接住的话整条队列一直是失败的，之后所有请求都不再有回应 */
      try {
        post(r, r.ok ? transfersOf(r.value) : []);
      } catch {
        try {
          post({ id: m.id, ok: false, code: "crash" });
        } catch {
          /* 连错误都发不出去：放弃这一个，队列照常往下 */
        }
      }
    })
    .catch(() => {});
};
