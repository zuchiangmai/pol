// Several pages of one origin in one process, as far as OpfsRecordDb (opfs-db.ts) meets them: BroadcastChannels
// between them, Web Locks, back-forward cache events, and the OPFS worker. The worker is the real one's logic
// (opfs-serve.ts, idb-migrate.ts) over WASM SQLite in memory, and the database's files outlive a worker as files on
// OPFS do; only one worker at a time may have them open, as `createSyncAccessHandle` allows. A test can make the
// browser lack `createSyncAccessHandle`, fill the disk after some writes, or slow the move down.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sqlite3InitModule, { SQLITE3_WASM_URL } from "@aztec/sqlite3mc-wasm";
import {
  type OpfsChannelLike,
  type OpfsEnv,
  type OpfsLockManagerLike,
  type OpfsPageLike,
  OpfsRecordDb,
  OpfsUnsupported,
  type OpfsWorkerLike,
  serveRecords,
  type WorkerScopeLike,
} from "../src/index.ts";
import type { OpfsWorkerRequest, OpfsWorkerResponse } from "../src/opfs-rpc.ts";
import { type SqlDriver, SqliteCore } from "../src/sqlite-core.ts";
import { openWasmSqlDriver, type WasmSqlite3Module } from "../src/wasm-sqlite.ts";
import { FakeIndexedDb } from "./fake-idb.ts";

let wasm: WasmSqlite3Module | undefined;

export async function loadWasm(): Promise<WasmSqlite3Module> {
  const loaded =
    wasm ?? (await sqlite3InitModule({ wasmBinary: readFileSync(fileURLToPath(SQLITE3_WASM_URL)), print() {}, printErr() {} }));
  wasm = loaded;
  return loaded;
}

class Channel implements OpfsChannelLike {
  private readonly listeners = new Set<(event: MessageEvent) => void>();
  private readonly group: Set<Channel>;
  private readonly page: Page;
  closed = false;
  constructor(group: Set<Channel>, page: Page) {
    this.group = group;
    this.page = page;
    group.add(this);
  }
  postMessage(message: unknown): void {
    if (this.closed) return;
    const peers = [...this.group].filter((p) => p !== this && !p.closed);
    const cloned = structuredClone(message);
    queueMicrotask(() => {
      for (const peer of peers) peer.deliver(structuredClone(cloned));
    });
  }
  private deliver(data: unknown): void {
    // A page in the back-forward cache hears nothing.
    if (this.closed || this.page.hidden) return;
    for (const fn of [...this.listeners]) fn({ data } as MessageEvent);
  }
  addEventListener(_type: "message", listener: (event: MessageEvent) => void): void {
    this.listeners.add(listener);
  }
  removeEventListener(_type: "message", listener: (event: MessageEvent) => void): void {
    this.listeners.delete(listener);
  }
  close(): void {
    this.closed = true;
    this.group.delete(this);
    this.listeners.clear();
  }
}

type PageListener = (event: { readonly persisted?: boolean }) => void;

/** One page of the origin: what it hears of the back-forward cache. */
export class Page implements OpfsPageLike {
  hidden = false;
  private readonly listeners = new Map<string, Set<PageListener>>();
  addEventListener(type: "pagehide" | "pageshow", listener: PageListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }
  removeEventListener(type: "pagehide" | "pageshow", listener: PageListener): void {
    this.listeners.get(type)?.delete(listener);
  }
  /** Into the back-forward cache (`persisted`), or closed. */
  hide(persisted: boolean): void {
    this.hidden = persisted;
    for (const fn of [...(this.listeners.get("pagehide") ?? [])]) fn({ persisted });
  }
  show(): void {
    this.hidden = false;
    for (const fn of [...(this.listeners.get("pageshow") ?? [])]) fn({ persisted: true });
  }
}

/** Web Locks, exclusive only, with `ifAvailable` and `signal` as OpfsRecordDb and idb-migrate.ts use them. */
export function fakeLocks(): OpfsLockManagerLike & { held(name: string): boolean } {
  const locks = new Map<string, { held: boolean; queue: { signal?: AbortSignal; grant: () => void }[] }>();
  return {
    held: (name) => locks.get(name)?.held === true,
    request(name, options, callback) {
      let state = locks.get(name);
      if (!state) {
        state = { held: false, queue: [] };
        locks.set(name, state);
      }
      const entry = state;
      const run = (): Promise<unknown> => {
        entry.held = true;
        return Promise.resolve(callback({})).finally(() => {
          entry.held = false;
          while (entry.queue.length > 0) {
            const next = entry.queue.shift();
            if (next && !next.signal?.aborted) {
              next.grant();
              break;
            }
          }
        });
      };
      if (options.ifAvailable) return entry.held ? Promise.resolve(callback(null)) : run();
      if (!entry.held) return run();
      return new Promise((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        const waiter = { ...(options.signal ? { signal: options.signal } : {}), grant: () => void run().then(resolve, reject) };
        options.signal?.addEventListener(
          "abort",
          () => {
            const at = entry.queue.indexOf(waiter);
            if (at >= 0) entry.queue.splice(at, 1);
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
        entry.queue.push(waiter);
      });
    },
  };
}

/** A driver that fails every write after `room` more statements that write, as SQLite on a full disk does. */
function filling(driver: SqlDriver, world: World): SqlDriver {
  const spend = (sql: string): void => {
    if (!/^\s*(insert|update|delete)/i.test(sql) || world.room === undefined) return;
    if (world.room <= 0) throw new Error("SQLITE_FULL: database or disk is full");
    world.room -= 1;
  };
  return {
    get isOpen() {
      return driver.isOpen;
    },
    exec: (sql) => driver.exec(sql),
    prepare(sql) {
      const st = driver.prepare(sql);
      return {
        run: (...args) => {
          spend(sql);
          st.run(...args);
        },
        get: (...args) => st.get(...args),
        all: (...args) => st.all(...args),
      };
    },
    close: () => driver.close(),
  };
}

export interface World {
  readonly idb: FakeIndexedDb;
  readonly locks: ReturnType<typeof fakeLocks>;
  /** The browser's workers lack `createSyncAccessHandle`. */
  unsupported: boolean;
  /** Statements that write before the disk is full; undefined for room enough. */
  room: number | undefined;
  /** The worker's clock. */
  now: number;
  /** How many workers have the database's files open now (never more than one). */
  open: number;
  /** The SQLite file of a database, as the worker left it. */
  file(name: string): SqliteCore | undefined;
  /** What an OpfsRecordDb of a page (a new one when none is given) is made with, for `chooseRecordDb`. */
  env(page?: Page): OpfsEnv;
  /** A page and its OpfsRecordDb. */
  tab(name: string, page?: Page): { db: OpfsRecordDb; page: Page };
  dispose(): void;
}

export async function opfsWorld(): Promise<World> {
  const sqlite = await loadWasm();
  const groups = new Map<string, Set<Channel>>();
  const files = new Map<string, SqliteCore>();
  const world: World = {
    idb: new FakeIndexedDb(),
    locks: fakeLocks(),
    unsupported: false,
    room: undefined,
    now: Date.now(),
    open: 0,
    file: (name) => files.get(name),
    env: (page = new Page()) => ({
      locks: world.locks,
      createWorker,
      createChannel: (channel) => {
        let group = groups.get(channel);
        if (!group) {
          group = new Set();
          groups.set(channel, group);
        }
        return new Channel(group, page);
      },
      page,
      startMs: 1_500,
      rpcMs: 4_000,
    }),
    tab: (name, page = new Page()) => ({ db: new OpfsRecordDb(name, world.env(page)), page }),
    dispose() {
      for (const core of files.values()) core.close();
      files.clear();
    },
  };

  const createWorker = (): OpfsWorkerLike => {
    let holds = false;
    let gone = false;
    const scope: WorkerScopeLike = {
      onmessage: null,
      postMessage(message: OpfsWorkerResponse) {
        if (gone) return;
        const cloned = structuredClone(message);
        queueMicrotask(() => {
          if (!gone) worker.onmessage?.({ data: cloned } as MessageEvent<OpfsWorkerResponse>);
        });
      },
    };
    const worker: OpfsWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(message: OpfsWorkerRequest) {
        if (gone) return;
        const cloned = structuredClone(message);
        queueMicrotask(() => {
          if (!gone) scope.onmessage?.({ data: cloned } as MessageEvent<OpfsWorkerRequest>);
        });
      },
      terminate() {
        if (gone) return;
        gone = true;
        // The browser lets a worker's access handles go when the worker goes.
        if (holds) world.open -= 1;
        holds = false;
      },
    };
    serveRecords(scope, {
      async open(init) {
        if (world.unsupported) throw new OpfsUnsupported("no createSyncAccessHandle in this worker");
        if (world.open > 0) throw new Error("NoModificationAllowedError: another access handle is open");
        world.open += 1;
        holds = true;
        let core = files.get(init.dbName);
        if (!core) {
          core = new SqliteCore(filling(openWasmSqlDriver(sqlite), world));
          files.set(init.dbName, core);
        }
        return {
          core,
          release() {
            if (holds) world.open -= 1;
            holds = false;
          },
        };
      },
      // IndexedDB as the test stubbed it in globally (vi.stubGlobal), when it did.
      move: () => ({
        idb: typeof indexedDB === "undefined" ? undefined : indexedDB,
        ranges: typeof IDBKeyRange === "undefined" ? undefined : IDBKeyRange,
        locks: world.locks,
        lot: 250,
      }),
      now: () => world.now,
    });
    return worker;
  };
  return world;
}
