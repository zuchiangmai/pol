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
