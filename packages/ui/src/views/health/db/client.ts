/* 主线程这一端：起 db.worker、交钥匙、等 ready、把请求变成带类型的方法。界面只经它读写库。
   第一次点开健康页面才会走到这里（index.ts 不 import 它）；开机时不开库、不载 wasm、不生成密钥。
   第一次开库时请求 navigator.storage.persist()，并告诉界面这是第一次（提示加到主屏幕、定期导出：需求 6）。
   长事务（导入、导出、合并）用 longOp 包起来，期间用 fresh.js 的 hold() 挡住新版自动重载。 */
import { hold } from "../../../v02/lib/fresh.js";
import type { HealthOs } from "../lib/health/os.ts";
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
export type DbStatus = { state: "idle" } | { state: "opening" } | { state: "ready"; first: boolean } | { state: "fail"; code: DbFail };

export interface DbDeps {
  os: Pick<HealthOs, "me" | "scratch" | "box">;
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
  /** 长事务：期间挡住新版自动重载 */
  longOp<T>(fn: () => Promise<T>): Promise<T>;
  /** 长操作（导入 Apple 健康）的进度 */
  onProgress(fn: (p: { op: string; done: number; total: number }) => void): () => void;
}

const K_OPENED = "opened";

const realWorker = (): WorkerLike => new Worker(new URL("../db.worker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike;

export function createDbClient(deps: DbDeps): DbClient {
  const { os } = deps;
  let status: DbStatus = { state: "idle" };
  let worker: WorkerLike | null = null;
  let opening: Promise<DbStatus> | null = null;
  /* close() 之后，还在等钥匙或等 worker 的那一次开库作废：不能再起一个 worker 去抢锁 */
  let gen = 0;
  const subs = new Set<(s: DbStatus) => void>();
  const progressSubs = new Set<(p: { op: string; done: number; total: number }) => void>();
  const set = (s: DbStatus) => {
    status = s;
    for (const fn of subs) fn(s);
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
    set({ state: "opening" });
    let hexkey: string;
    try {
      hexkey = await getDbKey(os);
    } catch {
      if (mine !== gen) return status;
      set({ state: "fail", code: "key" });
      return status;
    }
    if (mine !== gen) return status;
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
        if (mine !== gen) return resolve(status);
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
        end({ state: "ready", first: await first() });
      };
      w.onerror = () => {
        if (status.state === "opening") end({ state: "fail", code: "crash" });
        else {
          set({ state: "fail", code: "crash" });
          caller.failAll("crash");
        }
      };
      w.postMessage({ init: { uid: os.me().id, hexkey } });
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
      gen++;
      worker?.terminate();
      worker = null;
      caller.failAll("closed");
      opening = null;
      set({ state: "idle" });
    },
    async longOp(fn) {
      const release = (deps.hold ?? hold)();
      try {
        return await fn();
      } finally {
        release();
      }
    },
  };
}
