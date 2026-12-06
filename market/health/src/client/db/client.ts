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
  open(): Promise<DbStatus>;
  close(o?: { now?: boolean }): Promise<void>;
  longOp<T>(fn: () => Promise<T>): Promise<T>;
  pin(): () => void;
  working(): boolean;
  yieldTo(): Promise<void>;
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
