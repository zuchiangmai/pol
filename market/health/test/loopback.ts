/* 测试用：在本进程里扮演 db.worker 的假 Worker。收到 init 回 ready（或指定的失败），之后的请求交给真的 handlers，数据库是 node:sqlite。 */

import type { WorkerLike } from "../src/client/db/client.ts";
import { createHandlers, openPrepared, type PlainFiles } from "../src/client/db/handlers.ts";
import { dispatch, type HandlerMap, isWire, type WorkerEvent } from "../src/client/db/rpc.ts";
import { nodeDb } from "./sqlite.ts";

export interface Loopback extends WorkerLike {
  terminated: boolean;
  inits: { uid: string; hexkey: string }[];
}

export function loopback(opts: { fail?: WorkerEvent; crash?: boolean; files?: PlainFiles; now?: () => number } = {}): {
  w: Loopback;
  log: unknown[];
} {
  const log: unknown[] = [];
  let handlers: HandlerMap | null = null;
  /* 和真的 db.worker 一样一个一个来：异步的长操作（导入 Apple 健康）开着事务时，别的请求不能插进去 */
  let queue: Promise<unknown> = Promise.resolve();
  const w: Loopback = {
    terminated: false,
    inits: [],
    onmessage: null,
    onerror: null,
    terminate() {
      w.terminated = true;
    },
    postMessage(m) {
      log.push(m);
      const reply = (x: unknown) => queueMicrotask(() => w.onmessage?.({ data: x }));
      /* as db.worker.ts: after what is queued, closed */
      if (m && typeof m === "object" && "close" in m) {
        queue = queue.then(() => reply({ evt: "closed" })).catch(() => {});
        return;
      }
      if (m && typeof m === "object" && "init" in m) {
        w.inits.push((m as { init: { uid: string; hexkey: string } }).init);
        if (opts.crash) return queueMicrotask(() => w.onerror?.(new Error("x")));
        if (opts.fail) return reply(opts.fail);
        const db = nodeDb();
        openPrepared(db);
        handlers = createHandlers(db, {
          ...(opts.files ? { files: opts.files } : {}),
          ...(opts.now ? { now: opts.now } : {}),
          progress: (p) => reply({ evt: "progress", ...p }),
        }) as unknown as HandlerMap;
        return reply({ evt: "ready" });
      }
      if (isWire(m) && handlers) {
        const h = handlers;
        queue = queue.then(() => dispatch(h, m).then(reply)).catch(() => {});
      }
    },
  };
  return { w, log };
}
