import { createDbClient, type DbClient } from "../src/client/db/client.ts";
import type { TabChannel, TabEnv, TabLocks } from "../src/client/db/tabs.ts";
import type { Db } from "../src/client/lib/health/db/engine.ts";
import type { BoxApi } from "../src/client/lib/os-types.ts";
import { spaceScratch } from "../src/client/scratch.ts";
import { loopback } from "./loopback.ts";
import { nodeDb } from "./sqlite.ts";

type Waiter = {
  cb: (l: unknown) => Promise<void> | undefined | void;
  done: (v: unknown) => void;
  fail: (e: unknown) => void;
  signal?: AbortSignal;
};

export function fifoLocks(): TabLocks & { holder(name: string): boolean; waiting(name: string): number } {
  const held = new Set<string>();
  const queues = new Map<string, Waiter[]>();
  const q = (name: string) => {
    let x = queues.get(name);
    if (!x) {
      x = [];
      queues.set(name, x);
    }
    return x;
  };
  const grant = (name: string, w: Waiter) => {
    held.add(name);
    const lock = { name };
    Promise.resolve()
      .then(() => w.cb(lock))
      .then(
        (v) => {
          held.delete(name);
          w.done(v);
          next(name);
        },
        (e) => {
          held.delete(name);
          w.fail(e);
          next(name);
        },
      );
  };
  const next = (name: string) => {
    const w = q(name).shift();
    if (w) grant(name, w);
  };
  return {
    request(name, options, cb) {
      return new Promise((done, fail) => {
        const w: Waiter = { cb, done, fail, ...(options.signal ? { signal: options.signal } : {}) };
        if (options.ifAvailable) {
          if (held.has(name) || q(name).length) {
            Promise.resolve()
              .then(() => cb(null))
              .then(done, fail);
            return;
          }
          return grant(name, w);
        }
        if (options.signal?.aborted) return fail(new DOMException("aborted", "AbortError"));
        options.signal?.addEventListener("abort", () => {
          const list = q(name);
          const i = list.indexOf(w);
          if (i >= 0) {
            list.splice(i, 1);
            fail(new DOMException("aborted", "AbortError"));
          }
        });
        if (!held.has(name) && !q(name).length) grant(name, w);
        else q(name).push(w);
      });
    },
    holder: (name) => held.has(name),
    waiting: (name) => q(name).length,
  };
}

export function channels(): (name: string) => TabChannel {
  const all = new Map<string, Set<TabChannel & { closed: boolean }>>();
  return (name) => {
    const set = all.get(name) ?? new Set();
    all.set(name, set);
    const c: TabChannel & { closed: boolean } = {
      closed: false,
      onmessage: null,
      postMessage(m) {
        const copy = structuredClone(m);
        for (const o of set)
          if (o !== c && !o.closed)
            setTimeout(() => {
              if (!o.closed) o.onmessage?.({ data: structuredClone(copy) });
            }, 0);
      },
      close() {
        c.closed = true;
        set.delete(c);
      },
    };
    set.add(c);
    return c;
  };
}

export interface Tab {
  id: string;
  db: DbClient;
  env: TabEnv;
  show(shown: boolean): void;
  freeze(): void;
  spawned(): number;
}

export function world(o: { freezes?: boolean; fail?: "damaged"; poison?: string; crash?: boolean } = {}) {
  let openFails = 0;
  let hang: string | undefined;
  let stall = false;
  let slow: { op: string; ms: number } | undefined;
  let openMs = 0;
  const locks = fifoLocks();
  const channel = channels();
  const main: Db = nodeDb();
  const kept = new Map<string, string>();
  const delayed = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 1));
  const box: BoxApi = {
    seal: (value) => delayed(JSON.stringify(value)),
    open: (sealed) => delayed(JSON.parse(sealed)),
    sealFile: (bytes) => delayed(bytes.slice()),
    openFile: (bytes) => delayed(bytes.slice()),
  };
  const scratch = spaceScratch({
    get: async (k) => kept.get(k),
    set: async (k, json) => {
      if (json === undefined) kept.delete(k);
      else kept.set(k, json);
    },
  });
  const os = { me: () => ({ id: "device", name: "" }), scratch, box };
  let n = 0;
  let live = 0;
  let most = 0;
  const tab = (t: { version?: string } = {}): Tab => {
    const id = `tab-${++n}`;
    let shown = true;
    let frozen: number | null = null;
    const watchers = new Set<(v: boolean) => void>();
    let spawned = 0;
    const env: TabEnv = {
      id,
      locks,
      channel,
      visible: () => shown,
      onVisible(fn) {
        watchers.add(fn);
        return () => void watchers.delete(fn);
      },
      freezes: o.freezes ?? true,
      now: () => frozen ?? Date.now(),
    };
    const db = createDbClient({
      os,
      tabs: env,
      ...(t.version ? { version: t.version } : {}),
      hasDb: async () => false,
      storage: {},
      hold: () => () => {},
      spawn: () => {
        spawned++;
        let open = false;
        const opens = (yes: boolean) => {
          if (open === yes) return;
          open = yes;
          live += yes ? 1 : -1;
          most = Math.max(most, live);
        };
        const w = loopback({
          db: main,
          ...(o.fail ? { fail: { evt: "fail", code: o.fail } } : openFails-- > 0 ? { fail: { evt: "fail", code: "open" } } : {}),
          ...(o.poison ? { poison: o.poison } : {}),
          ...(o.crash ? { crash: true } : {}),
          ...(hang ? { hang } : {}),
          stall: () => stall,
          closed: () => opens(false),
          ...(slow ? { slow } : {}),
          ...(openMs ? { openMs } : {}),
        }).w;
        const end = w.terminate.bind(w);
        const send = w.postMessage.bind(w);
        w.postMessage = (m) => {
          if (m && typeof m === "object" && "init" in m) opens(true);
          send(m);
        };
        w.terminate = () => {
          opens(false);
          end();
        };
        return w;
      },
    });
    return {
      id,
      db,
      env,
      show(v) {
        shown = v;
        for (const fn of [...watchers]) fn(v);
      },
      freeze() {
        frozen = Date.now();
        shown = false;
        for (const fn of [...watchers]) fn(false);
      },
      spawned: () => spawned,
    };
  };
  return {
    tab,
    locks,
    main,
    most: () => most,
    live: () => live,
    slow(op: { op: string; ms: number } | undefined) {
      slow = op;
    },
    slowOpens(ms: number) {
      openMs = ms;
    },
    stallOpens(on: boolean) {
      stall = on;
    },
    hang(op: string | undefined) {
      hang = op;
    },
    failOpens(n: number) {
      openFails = n;
    },
  };
}
