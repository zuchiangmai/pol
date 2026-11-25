/* 健康库的 worker：唯一的写入者（开发指导 M1 第 3 步）。这里只做接线，数据库的行为都在 db/handlers.ts。
   开库顺序（不能换）：
     1. 探测 OPFS 的同步访问句柄，没有就报 nostore（应用不启用）；
     2. Web Locks 抢 "health:<身份号>"，抢不到报 busy（别的标签页已打开）；锁由 worker 自己占着；
      收到 { close } 时，先把排着的请求做完，关库、放开 OPFS 的文件句柄，最后才放锁，回 closed（主线程这才终止 worker）。
      不按这个顺序的话，另一页（或这一页新起的 worker）可能先拿到锁、再打不开还被占着的文件，或者把写到一半的库收掉；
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
  /** Lets go of every file handle; throws while a database file is still open */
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

/* 抢到的锁：回调的 Promise 一直不结束，锁就一直占着；release 让它结束（关库之后） */
let release: (() => void) | null = null;
/** 抢锁，抢不到是 false */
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

/** 关库、放开文件句柄，再放锁：顺序不能换（见文件头）。每一步出错都接着往下走，锁一定放 */
function letGo() {
  handlers = null;
  try {
    openDb?.close();
  } catch {
    /* 已经关了 */
  }
  openDb = null;
  try {
    openPool?.pauseVfs();
  } catch {
    /* 没装好，或者已经停了 */
  }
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
    /* A file that fails its check is left as it is: nothing is written to it, and the person is told */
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
    handlers = createHandlers(db, { files, progress: (p) => post({ evt: "progress", ...p }) }) as unknown as HandlerMap;
    post({ evt: "ready" });
  } catch (e) {
    /* the lock is let go here, not when the worker is terminated: a retry right after must not find it busy */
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
    /* after what is queued: a write already asked for is finished, not cut */
    queue = queue
      .then(() => {
        letGo();
        post({ evt: "closed" });
      })
      .catch(() => {});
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
