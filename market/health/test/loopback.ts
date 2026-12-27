import { dispatchOnce, prepareApplied } from "../src/client/db/applied.ts";
import type { WorkerLike } from "../src/client/db/client.ts";
import { createHandlers, openPrepared, type PlainFiles } from "../src/client/db/handlers.ts";
import { dumps } from "../src/client/db/ops.ts";
import { type HandlerMap, isWire, type WorkerEvent } from "../src/client/db/rpc.ts";
import type { Db } from "../src/client/lib/health/db/engine.ts";
import { nodeDb } from "./sqlite.ts";

export interface Loopback extends WorkerLike {
  terminated: boolean;
  inits: { uid: string; hexkey: string }[];
}

export function loopback(
  opts: {
    fail?: WorkerEvent;
    crash?: boolean;
    poison?: string;
    hang?: string;
    stall?: () => boolean;
    closed?: () => void;
    slow?: { op: string; ms: number };
    openMs?: number;
    files?: PlainFiles;
    now?: () => number;
    db?: Db;
    lib?: Db;
  } = {},
): {
  w: Loopback;
  log: unknown[];
} {
  const log: unknown[] = [];
  let handlers: HandlerMap | null = null;
  let main: Db | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let waited = false;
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
        queue = queue
          .then(() => {
            const kept = handlers !== null;
            handlers = null;
            opts.closed?.();
            reply({ evt: "closed", kept });
          })
          .catch(() => {});
        return;
      }
      if (m && typeof m === "object" && "init" in m) {
        w.inits.push((m as { init: { uid: string; hexkey: string } }).init);
        if (opts.stall?.()) return;
        if (opts.openMs && !waited) {
          waited = true;
          w.inits.pop();
          reply({ evt: "loaded" });
          return void setTimeout(() => w.postMessage(m), opts.openMs);
        }
        if (opts.crash) return queueMicrotask(() => w.onerror?.(new Error("x")));
        if (opts.fail) return reply(opts.fail);
        const db = opts.db ?? nodeDb();
        openPrepared(db);
        prepareApplied(db, (opts.now ?? Date.now)());
        if (opts.lib) prepareApplied(opts.lib, (opts.now ?? Date.now)());
        main = db;
        handlers = createHandlers(db, {
          ...(opts.lib ? { library: opts.lib } : {}),
          ...(opts.files ? { files: opts.files } : {}),
          ...(opts.now ? { now: opts.now } : {}),
          progress: (p) => reply({ evt: "progress", ...p }),
        }) as unknown as HandlerMap;
        return reply({ evt: "ready" });
      }
      if (isWire(m) && opts.poison === m.op) return queueMicrotask(() => w.onerror?.(new Error("x")));
      if (isWire(m) && opts.hang === m.op) return;
      if (isWire(m) && opts.slow?.op === m.op && handlers && main) {
        const h = handlers;
        const dbs = { main, lib: opts.lib };
        if (dumps(m.op)) reply({ evt: "long" });
        return void setTimeout(() => void dispatchOnce(h, m, dbs, (opts.now ?? Date.now)()).then(reply), opts.slow.ms);
      }
      if (isWire(m) && handlers && main) {
        const h = handlers;
        const dbs = { main, lib: opts.lib };
        queue = queue.then(() => dispatchOnce(h, m, dbs, (opts.now ?? Date.now)()).then(reply)).catch(() => {});
      }
    },
  };
  return { w, log };
}
