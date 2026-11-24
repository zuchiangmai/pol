/* 主线程这一端：起 db.worker、交钥匙、等 ready、把请求变成带类型的方法。界面只经它读写库。
   第一次点开健康页面才会走到这里（index.ts 不 import 它）；开机时不开库、不载 wasm、不生成密钥。
   第一次开库时请求 navigator.storage.persist()，并告诉界面这是第一次（提示加到主屏幕、定期导出：需求 6）。
   长事务（导入、导出、合并）用 longOp 包起来，期间用 fresh.js 的 hold() 挡住新版自动重载。 */
import { hold } from "@pol/ui/fresh";
import type { Scratch } from "../lib/account.ts";
import type { BoxApi } from "../lib/box.ts";
import type { Handlers } from "./handlers.ts";
import { getDbKey } from "./key.ts";
import { type Client, clientOf, createCaller, type FailCode, isEvent, isReply, RpcError, type Wire } from "./rpc.ts";

export interface WorkerLike {
  postMessage(m: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

/** busy 另一个标签页已打开；nostore 没有 OPFS；open 开库失败；crash worker 自己崩了；key 草稿区的库密钥解不开 */
export type DbFail = FailCode | "crash" | "key";
/** away：让给了另一个标签页（handoff.ts），这里不再自动重开 */
export type DbStatus =
  | { state: "idle" }
  | { state: "opening" }
  | { state: "ready"; first: boolean }
  | { state: "fail"; code: DbFail }
  | { state: "away" };

export interface DbDeps {
  os: { me(): { id: string; name: string }; scratch: Scratch; box: BoxApi };
  /** 起 worker；默认是真的 db.worker。测试给假的 */
  spawn?: () => WorkerLike;
  /** persist() 的来源；默认 navigator.storage */
  storage?: { persist?: () => Promise<boolean> };
  /** 默认 fresh.js 的 hold：返回 release */
  hold?: () => () => void;
}

export interface DbClient {
  rpc: Client<Handlers>;
  status(): DbStatus;
  subscribe(fn: (s: DbStatus) => void): () => void;
  /** 开库。重复调用拿到同一次的结果；失败后再调用会重新起一个 worker（比如另一个标签页关了） */
  open(): Promise<DbStatus>;
  close(): void;
  /** 长事务：期间挡住新版自动重载，也不让出库 */
  longOp<T>(fn: () => Promise<T>): Promise<T>;
  /** 有长事务在跑 */
  working(): boolean;
  /** 让给另一个标签页：等长事务都跑完，收掉 worker（锁和文件随之放开），状态记成 away */
  yieldTo(): Promise<void>;
  /** 长操作（导入 Apple 健康）的进度 */
  onProgress(fn: (p: { op: string; done: number; total: number }) => void): () => void;
}

const K_OPENED = "opened";

const realWorker = (): WorkerLike => {
  const w = new Worker(new URL("../db.worker.ts", import.meta.url), { type: "module" });
  let onMessage: WorkerLike["onmessage"] = null;
  let onError: WorkerLike["onerror"] = null;
  return {
    postMessage: (m, transfer) => w.postMessage(m, transfer ?? []),
    terminate: () => w.terminate(),
    get onmessage() {
      return onMessage;
    },
    set onmessage(fn) {
      onMessage = fn;
      w.onmessage = fn ? (ev) => fn(ev) : null;
    },
    get onerror() {
      return onError;
    },
    set onerror(fn) {
      onError = fn;
      w.onerror = fn ? (ev) => fn(ev) : null;
    },
  };
};

export function createDbClient(deps: DbDeps): DbClient {
  const { os } = deps;
  let status: DbStatus = { state: "idle" };
  let worker: WorkerLike | null = null;
  let opening: Promise<DbStatus> | null = null;
  /* close() 之后，还在等钥匙或等 worker 的那一次开库作废：不能再起一个 worker 去抢锁 */
  let gen = 0;
  /* 取库钥匙只取一次、大家共用：第一次用时钥匙还没有，开、关、再开两次一起取会各生成一把，
     后写的那把盖掉前一把，用前一把开的库就再也打不开了。取失败才放开，下次重取（close 不放开） */
  let keyP: { uid: string; p: Promise<string> } | null = null;
  const dbKey = (uid: string) => {
    /* 记着是谁的钥匙：换了身份就重取，不拿上一个人的钥匙去开这个人的库 */
    if (keyP?.uid !== uid) {
      const p = getDbKey(os).catch((e) => {
        if (keyP?.p === p) keyP = null;
        throw e;
      });
      keyP = { uid, p };
    }
    return keyP.p;
  };
  const subs = new Set<(s: DbStatus) => void>();
  const progressSubs = new Set<(p: { op: string; done: number; total: number }) => void>();
  const set = (s: DbStatus) => {
    status = s;
    for (const fn of subs) fn(s);
  };
  /* 在跑的长事务，和等它们跑完的人（yieldTo） */
  let running = 0;
  const idle: (() => void)[] = [];
  const shut = () => {
    gen++;
    worker?.terminate();
    worker = null;
    caller.failAll("closed");
    opening = null;
  };
  const caller = createCaller((m: Wire, transfer) => {
    if (!worker) throw new RpcError("closed");
    worker.postMessage(m, transfer);
  });

  const first = async (): Promise<boolean> => {
    try {
      if (await os.scratch.get(K_OPENED)) return false;
      await os.scratch.set(K_OPENED, Date.now());
      const storage = deps.storage ?? (typeof navigator !== "undefined" ? navigator.storage : undefined);
      await storage?.persist?.().catch(() => false);
      return true;
    } catch {
      return false;
    }
  };

  const doOpen = async (): Promise<DbStatus> => {
    const mine = gen;
    /* 这一次开谁的库只认一次：取钥匙和交给 worker 用的是同一个身份 */
    const uid = os.me().id;
    set({ state: "opening" });
    let hexkey: string;
    try {
      hexkey = await dbKey(uid);
    } catch {
      if (mine !== gen) return { state: "idle" };
      set({ state: "fail", code: "key" });
      /* 放开：下一次「重试」真的再取一次钥匙，不是原样交回这次的失败 */
      opening = null;
      return status;
    }
    if (mine !== gen) return { state: "idle" };
    let w: WorkerLike;
    try {
      w = (deps.spawn ?? realWorker)();
    } catch {
      /* 起不了 worker（比如页面的安全策略不许） */
      set({ state: "fail", code: "crash" });
      opening = null;
      return status;
    }
    worker = w;
    return new Promise<DbStatus>((resolve) => {
      const end = (s: DbStatus) => {
        /* close() 过了：这一次作废，告诉等着的人库没开着（不是新一次的 opening） */
        if (mine !== gen) return resolve({ state: "idle" });
        set(s);
        if (s.state === "fail") {
          w.terminate();
          if (worker === w) worker = null;
          caller.failAll(s.code);
        }
        opening = null;
        resolve(s);
      };
      w.onmessage = async ({ data }) => {
        if (isReply(data)) return caller.onReply(data);
        if (!isEvent(data)) return;
        /* 长操作的进度：转给订阅的界面，和开库无关 */
        if (data.evt === "progress") {
          for (const fn of [...progressSubs]) fn({ op: data.op, done: data.done, total: data.total });
          return;
        }
        if (data.evt === "fail") return end({ state: "fail", code: data.code });
        const isFirst = await first();
        /* 等的这一下 worker 崩了（onerror 已经记成 crash、收了尾），或者已经换了新的一次在开：不能再把它改回 ready。
           close() 了的（gen 变了）照样交给 end：它会把这次开库了结掉，等着的人不会一直等 */
        if (mine === gen && (status.state !== "opening" || worker !== w)) return;
        end({ state: "ready", first: isFirst });
      };
      w.onerror = () => {
        if (status.state === "opening") end({ state: "fail", code: "crash" });
        else {
          set({ state: "fail", code: "crash" });
          caller.failAll("crash");
        }
      };
      w.postMessage({ init: { uid, hexkey } });
    });
  };

  return {
    rpc: clientOf<Handlers>(caller),
    status: () => status,
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    onProgress(fn) {
      progressSubs.add(fn);
      return () => void progressSubs.delete(fn);
    },
    open() {
      if (status.state === "ready") return Promise.resolve(status);
      opening ??= doOpen();
      return opening;
    },
    close() {
      shut();
      set({ state: "idle" });
    },
    async longOp(fn) {
      const release = (deps.hold ?? hold)();
      running++;
      try {
        return await fn();
      } finally {
        running--;
        if (!running) for (const done of idle.splice(0)) done();
        release();
      }
    },
    working: () => running > 0,
    async yieldTo() {
      while (running) await new Promise<void>((done) => idle.push(done));
      shut();
      set({ state: "away" });
    },
  };
}
