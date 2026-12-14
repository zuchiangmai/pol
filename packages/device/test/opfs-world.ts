import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sqlite3InitModule, { SQLITE3_WASM_URL } from "@aztec/sqlite3mc-wasm";
import {
  type AuxWorkerLike,
  type AuxWorkerRequest,
  type AuxWorkerResponse,
  type AuxWorkerScopeLike,
  createOpfsBlobStore,
  OPFS_FILE_BLOBS_ROOT,
  type OpfsAuxEnv,
  type OpfsChannelLike,
  type OpfsDirectoryHandleLike,
  type OpfsEnv,
  type OpfsFileHandleLike,
  type OpfsLockManagerLike,
  type OpfsPageLike,
  OpfsRecordDb,
  OpfsUnsupported,
  type OpfsWorkerLike,
  openSqliteAuxStore,
  opfsRecordSubdir,
  type SqliteAuxStore,
  serveAux,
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

export class Page implements OpfsPageLike {
  hidden = false;
  private readonly listeners = new Map<string, Set<PageListener>>();
  addEventListener(type: "pagehide" | "pageshow" | "freeze" | "resume" | "visibilitychange", listener: PageListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }
  removeEventListener(type: "pagehide" | "pageshow" | "freeze" | "resume" | "visibilitychange", listener: PageListener): void {
    this.listeners.get(type)?.delete(listener);
  }
  background(): void {
    this.hidden = true;
    for (const fn of [...(this.listeners.get("visibilitychange") ?? [])]) fn({});
  }
  foreground(): void {
    this.hidden = false;
    for (const fn of [...(this.listeners.get("visibilitychange") ?? [])]) fn({});
  }
  hide(persisted: boolean): void {
    this.hidden = persisted;
    for (const fn of [...(this.listeners.get("pagehide") ?? [])]) fn({ persisted });
  }
  show(): void {
    this.hidden = false;
    for (const fn of [...(this.listeners.get("pageshow") ?? [])]) fn({ persisted: true });
  }
  freeze(): void {
    this.hidden = true;
    for (const fn of [...(this.listeners.get("freeze") ?? [])]) fn({});
  }
  resume(): void {
    this.hidden = false;
    for (const fn of [...(this.listeners.get("resume") ?? [])]) fn({});
  }
}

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

class FakeOpfsDir implements OpfsDirectoryHandleLike {
  readonly dirs = new Map<string, FakeOpfsDir>();
  readonly files = new Map<string, Uint8Array>();

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandleLike> {
    let sub = this.dirs.get(name);
    if (!sub) {
      if (!options?.create) throw new DOMException(`Directory ${name} not found`, "NotFoundError");
      sub = new FakeOpfsDir();
      this.dirs.set(name, sub);
    }
    return sub;
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike> {
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException(`File ${name} not found`, "NotFoundError");
      this.files.set(name, new Uint8Array(0));
    }
    return {
      getFile: async () => {
        const cur = this.files.get(name);
        if (!cur) throw new DOMException(`File ${name} not found`, "NotFoundError");
        const copy = cur.slice();
        return { arrayBuffer: async () => copy.buffer };
      },
      createSyncAccessHandle: async () => {
        let buf = (this.files.get(name) ?? new Uint8Array(0)).slice();
        return {
          getSize: () => buf.byteLength,
          read: (target, opts) => {
            const at = opts?.at ?? 0;
            if (at >= buf.byteLength) return 0;
            const len = Math.min(target.byteLength, buf.byteLength - at);
            target.set(buf.subarray(at, at + len), 0);
            return len;
          },
          write: (source, opts) => {
            const at = opts?.at ?? 0;
            const end = at + source.byteLength;
            if (end > buf.byteLength) {
              const grown = new Uint8Array(end);
              grown.set(buf, 0);
              buf = grown;
            }
            buf.set(source, at);
            return source.byteLength;
          },
          truncate: (newSize) => {
            if (newSize < buf.byteLength) {
              buf = buf.slice(0, newSize);
            } else if (newSize > buf.byteLength) {
              const grown = new Uint8Array(newSize);
              grown.set(buf, 0);
              buf = grown;
            }
          },
          flush: () => {
            this.files.set(name, buf.slice());
          },
          close: () => {
            this.files.set(name, buf.slice());
          },
        };
      },
    };
  }

  async removeEntry(name: string, options?: { recursive?: boolean }): Promise<void> {
    if (this.files.delete(name)) return;
    const sub = this.dirs.get(name);
    if (!sub) throw new DOMException(`Entry ${name} not found`, "NotFoundError");
    if (!options?.recursive && (sub.files.size > 0 || sub.dirs.size > 0)) {
      throw new DOMException(`Directory ${name} is not empty`, "InvalidModificationError");
    }
    this.dirs.delete(name);
  }

  async *entries(): AsyncIterable<[string, unknown]> {
    for (const [k, v] of this.dirs) yield [k, v];
    for (const [k, v] of this.files) yield [k, v];
  }
}

export interface World {
  readonly idb: FakeIndexedDb;
  readonly locks: ReturnType<typeof fakeLocks>;
  readonly opfsRoot: FakeOpfsDir;
  unsupported: boolean;
  room: number | undefined;
  now: number;
  open: number;
  file(name: string): SqliteCore | undefined;
  auxStore(name: string): SqliteAuxStore | undefined;
  auxBlobFiles(dbName: string): ReadonlyMap<string, Uint8Array>;
  auxOpen(name?: string): number;
  env(page?: Page): OpfsEnv;
  auxEnv(page?: Page): OpfsAuxEnv;
  tab(name: string, page?: Page): { db: OpfsRecordDb; page: Page };
  dispose(): void;
}

export async function opfsWorld(): Promise<World> {
  const sqlite = await loadWasm();
  const groups = new Map<string, Set<Channel>>();
  const files = new Map<string, SqliteCore>();
  const auxDrivers = new Map<string, SqlDriver>();
  const auxStores = new Map<string, SqliteAuxStore>();
  const auxHeld = new Map<string, number>();
  const makeChannelFor = (page: Page) => (channel: string) => {
    let group = groups.get(channel);
    if (!group) {
      group = new Set();
      groups.set(channel, group);
    }
    return new Channel(group, page);
  };
  const opfsRoot = new FakeOpfsDir();
  const world: World = {
    idb: new FakeIndexedDb(),
    locks: fakeLocks(),
    opfsRoot,
    unsupported: false,
    room: undefined,
    now: Date.now(),
    open: 0,
    file: (name) => files.get(name),
    auxStore: (name) => auxStores.get(name),
    auxBlobFiles: (dbName) => opfsRoot.dirs.get(OPFS_FILE_BLOBS_ROOT)?.dirs.get(opfsRecordSubdir(dbName))?.files ?? new Map(),
    auxOpen: (name) => (name !== undefined ? (auxHeld.get(name) ?? 0) : [...auxHeld.values()].reduce((s, n) => s + n, 0)),
    env: (page = new Page()) => ({
      locks: world.locks,
      createWorker: createWorkerFor(page),
      createChannel: makeChannelFor(page),
      page,
      startMs: 1_500,
      rpcMs: 4_000,
    }),
    auxEnv: (page = new Page()) => ({
      locks: world.locks,
      createWorker: createAuxWorkerFor(page),
      createChannel: makeChannelFor(page),
      page,
      startMs: 1_500,
      rpcMs: 4_000,
    }),
    tab: (name, page = new Page()) => ({ db: new OpfsRecordDb(name, world.env(page)), page }),
    dispose() {
      for (const core of files.values()) core.close();
      files.clear();
      for (const drv of auxDrivers.values()) drv.close();
      auxDrivers.clear();
      auxStores.clear();
      auxHeld.clear();
      opfsRoot.dirs.clear();
      opfsRoot.files.clear();
    },
  };

  const createWorkerFor = (page: Page) => (): OpfsWorkerLike => {
    let holds = false;
    let gone = false;
    const workerChannels = new Set<Channel>();
    const makeWorkerChannel = (channel: string): OpfsChannelLike => {
      const ch = makeChannelFor(page)(channel);
      workerChannels.add(ch);
      return ch;
    };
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
        for (const ch of workerChannels) ch.close();
        workerChannels.clear();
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
      move: () => ({
        idb: typeof indexedDB === "undefined" ? undefined : indexedDB,
        ranges: typeof IDBKeyRange === "undefined" ? undefined : IDBKeyRange,
        locks: world.locks,
        lot: 250,
      }),
      now: () => world.now,
      createChannel: makeWorkerChannel,
    });
    return worker;
  };

  const createAuxWorkerFor = (page: Page) => (): AuxWorkerLike => {
    let heldName: string | undefined;
    let gone = false;
    const workerChannels = new Set<Channel>();
    const makeWorkerChannel = (channel: string): OpfsChannelLike => {
      const ch = makeChannelFor(page)(channel);
      workerChannels.add(ch);
      return ch;
    };
    const dropHold = (): void => {
      if (heldName === undefined) return;
      const next = (auxHeld.get(heldName) ?? 1) - 1;
      if (next <= 0) auxHeld.delete(heldName);
      else auxHeld.set(heldName, next);
      heldName = undefined;
    };
    const scope: AuxWorkerScopeLike = {
      onmessage: null,
      postMessage(message: AuxWorkerResponse) {
        if (gone) return;
        const cloned = structuredClone(message);
        queueMicrotask(() => {
          if (!gone) worker.onmessage?.({ data: cloned } as MessageEvent<AuxWorkerResponse>);
        });
      },
    };
    const worker: AuxWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(message: AuxWorkerRequest) {
        if (gone) return;
        const cloned = structuredClone(message);
        queueMicrotask(() => {
          if (!gone) scope.onmessage?.({ data: cloned } as MessageEvent<AuxWorkerRequest>);
        });
      },
      terminate() {
        if (gone) return;
        gone = true;
        for (const ch of workerChannels) ch.close();
        workerChannels.clear();
        dropHold();
      },
    };
    serveAux(scope, {
      async open(init) {
        if (world.unsupported) throw new OpfsUnsupported("no createSyncAccessHandle in this worker");
        if ((auxHeld.get(init.dbName) ?? 0) > 0) {
          throw new Error(`NoModificationAllowedError: another access handle is open for ${init.dbName}`);
        }
        auxHeld.set(init.dbName, 1);
        heldName = init.dbName;
        let driver = auxDrivers.get(init.dbName);
        if (!driver || !driver.isOpen) {
          driver = filling(openWasmSqlDriver(sqlite), world);
          auxDrivers.set(init.dbName, driver);
        }
        let store = auxStores.get(init.dbName);
        if (!store) {
          const blobs = init.kind === "files" ? createOpfsBlobStore(opfsRoot, init.dbName) : undefined;
          store = openSqliteAuxStore(driver, init.kind, blobs);
          auxStores.set(init.dbName, store);
        }
        return {
          store,
          release() {
            dropHold();
          },
        };
      },
      idb: () => (typeof indexedDB === "undefined" ? undefined : indexedDB),
      now: () => world.now,
      createChannel: makeWorkerChannel,
    });
    return worker;
  };
  return world;
}
