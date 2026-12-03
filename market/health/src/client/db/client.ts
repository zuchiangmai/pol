import { hold } from "@pol/ui/fresh";
import type { HealthOs } from "../lib/health/os.ts";
import type { Handlers } from "./handlers.ts";
import { dirOf, getDbKey, opfsHasDb } from "./key.ts";
import { type Client, clientOf, createCaller, type FailCode, isEvent, isReply, RpcError, type Wire } from "./rpc.ts";

export interface WorkerLike {
  postMessage(m: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

type DbFail = FailCode | "crash" | "key";
/** away：让给了另一个标签页（handoff.ts），这里不再自动重开 */
export type DbStatus =
  | { state: "idle" }
  | { state: "opening" }
  | { state: "ready"; first: boolean }
  | { state: "fail"; code: DbFail; detail?: string }
  | { state: "away" };

interface DbDeps {
  os: Pick<HealthOs, "me" | "scratch" | "box">;
  spawn?: () => WorkerLike;
  storage?: { persist?: () => Promise<boolean> };
  hold?: () => () => void;
  closeMs?: number;
  hasDb?: () => Promise<boolean>;
}

export interface DbClient {
  rpc: Client<Handlers>;
  status(): DbStatus;
  subscribe(fn: (s: DbStatus) => void): () => void;
  /** 开库。重复调用拿到同一次的结果；失败后再调用会重新起一个 worker（比如另一个标签页关了） */
  open(): Promise<DbStatus>;
  /** 关库：状态马上是 idle；返回的 Promise 在 worker 关好（或等过了 closeMs 被终止）时结束。
      now：不等，马上终止 worker（页面要进浏览器的暂存或被冻住：之后计时器、消息都不再跑，等不到它回话） */
  close(o?: { now?: boolean }): Promise<void>;
  /** 长事务：期间挡住新版自动重载，也不让出库 */
  longOp<T>(fn: () => Promise<T>): Promise<T>;
  /** 自助检测进行中：从开始到结果存进库，和长事务一样不让出库、挡住自动重载；返回放开（可重复调用） */
  pin(): () => void;
  /** 有长事务在跑 */
  working(): boolean;
  /** 让给另一个标签页：等长事务都跑完，收掉 worker（锁和文件随之放开），状态记成 away */
  yieldTo(): Promise<void>;
  /** 长操作（导入 Apple 健康）的进度 */
  onProgress(fn: (p: { op: string; done: number; total: number }) => void): () => void;
}

const K_OPENED = "opened";
const K_CHECKED = "checked";
const CHECK_EVERY_MS = 86_400_000;
const CLOSE_MS = 1_000;

const realWorker = (): WorkerLike => {
  const w = new Worker(new URL("../db.worker.ts", import.meta.url), { type: "module" });
  let onmsg: ((e: { data: unknown }) => void) | null = null;
  let onerr: ((e: unknown) => void) | null = null;
  w.onmessage = (ev) => onmsg?.({ data: ev.data });
  w.onerror = (ev) => onerr?.(ev);
  return {
    postMessage: (m, transfer) => (transfer ? w.postMessage(m, transfer) : w.postMessage(m)),
    terminate: () => w.terminate(),
    get onmessage() {
      return onmsg;
    },
    set onmessage(fn) {
      onmsg = fn;
    },
    get onerror() {
      return onerr;
    },
    set onerror(fn) {
      onerr = fn;
    },
  };
};

export function createDbClient(deps: DbDeps): DbClient {
  const { os } = deps;
  let status: DbStatus = { state: "idle" };
  let worker: WorkerLike | null = null;
  let opening: Promise<DbStatus> | null = null;
  let gen = 0;
  let keyP: { uid: string; p: Promise<string> } | null = null;
  const dbKey = (uid: string) => {
    if (keyP?.uid !== uid) {
      const p = getDbKey(os, undefined, deps.hasDb ?? (() => opfsHasDb(dirOf(uid)))).catch((e) => {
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
  let running = 0;
  const idle: (() => void)[] = [];
  let closing: Promise<void> | null = null;
  const shut = (now = false): Promise<void> => {
    gen++;
    opening = null;
    const w = worker;
    worker = null;
    if (!w) {
      caller.failAll("closed");
      return closing ?? Promise.resolve();
    }
    if (now) {
      w.terminate();
      caller.failAll("closed");
      return Promise.resolve();
    }
    const done = new Promise<void>((resolve) => {
      let over = false;
      const finish = () => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        w.terminate();
        caller.failAll("closed");
        resolve();
      };
      const timer = setTimeout(finish, deps.closeMs ?? CLOSE_MS);
      w.onmessage = ({ data }) => {
        if (isReply(data)) return caller.onReply(data);
        if (isEvent(data) && data.evt === "closed") finish();
      };
      w.onerror = finish;
      try {
        w.postMessage({ close: true });
      } catch {
        finish();
      }
    });
    const mine = done.then(() => {
      if (closing === mine) closing = null;
    });
    closing = mine;
    return mine;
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
    const uid = os.me().id;
    set({ state: "opening" });
    let hexkey: string;
    const keyAt = performance.now();
    let keyMs = 0;
    try {
      hexkey = await dbKey(uid);
      keyMs = Math.round(performance.now() - keyAt);
    } catch (e) {
      if (mine !== gen) return { state: "idle" };
      set({ state: "fail", code: "key", detail: e instanceof Error ? e.message : String(e) });
      opening = null;
      return status;
    }
    if (mine !== gen) return { state: "idle" };
    let w: WorkerLike;
    try {
      w = (deps.spawn ?? realWorker)();
    } catch {
      set({ state: "fail", code: "crash" });
      opening = null;
      return status;
    }
    worker = w;
    const last = Number(await os.scratch.get(K_CHECKED).catch(() => 0)) || 0;
    const fresh = Date.now() - last < CHECK_EVERY_MS;
    return new Promise<DbStatus>((resolve) => {
      const end = (s: DbStatus) => {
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
        if (data.evt === "progress") {
          for (const fn of [...progressSubs]) fn({ op: data.op, done: data.done, total: data.total });
          return;
        }
        if (data.evt === "fail") return end({ state: "fail", code: data.code, ...(data.detail ? { detail: data.detail } : {}) });
        if (data.evt === "checked") {
          console.info(`health: database checked in the background (ms) ${data.ms}`);
          await os.scratch.set(K_CHECKED, Date.now()).catch(() => {});
          return;
        }
        if (data.evt !== "ready") return;
        if (data.ms) console.info(`health: database opened (ms) ${JSON.stringify({ key: keyMs, ...data.ms })}`);
        const isFirst = await first();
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
      w.postMessage({ init: { uid, hexkey, ...(fresh ? { check: false } : {}) } });
    });
  };

  const client: DbClient = {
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
      opening ??= closing ? closing.then(() => doOpen()) : doOpen();
      return opening;
    },
    close(o) {
      const p = shut(o?.now ?? false);
      set({ state: "idle" });
      return p;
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
    pin() {
      let done: (() => void) | null = null;
      void client.longOp(
        () =>
          new Promise<void>((r) => {
            done = r;
          }),
      );
      return () => {
        done?.();
        done = null;
      };
    },
    working: () => running > 0,
    async yieldTo() {
      while (running) await new Promise<void>((done) => idle.push(done));
      const p = shut();
      set({ state: "away" });
      await p;
    },
  };
  return client;
}
