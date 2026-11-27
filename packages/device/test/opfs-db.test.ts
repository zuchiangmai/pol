// Browser OPFS WASM SQLite `RecordDb` tests:
// 1. Real `@aztec/sqlite3mc-wasm` + `openWasmSqlDriver` + `SqliteCore` + `RecordClient` end-to-end.
// 2. Automatic one-time `IndexedDB` (`pol-records*`, both v1 and v2 rows, bodies, and sync sets) -> SQLite migration.
// 3. Multi-tab `OpfsRecordDb` Leader + Follower RPC forwarding over `BroadcastChannel`, `store/batch` watch propagation,
//    and automatic Follower -> Leader failover when the Leader tab closes.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sqlite3InitModule, { SQLITE3_WASM_URL } from "@aztec/sqlite3mc-wasm";
import { encode, recordCid } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import {
  IndexedDb,
  migrateIndexedDbToSqlite,
  type OpfsChannelLike,
  type OpfsLockManagerLike,
  OpfsRecordDb,
  type OpfsWorkerLike,
  opfsRecordSubdir,
  purgeOpfsRecordDb,
  RecordClient,
  recordCursor,
} from "../src/index.ts";
import { KeyService } from "../src/keys.ts";
import { executeCoreRpc, type OpfsWorkerRequest, type OpfsWorkerResponse } from "../src/opfs-rpc.ts";
import { SqliteCore } from "../src/sqlite-core.ts";
import { openWasmSqlDriver, type WasmSqlite3Module } from "../src/wasm-sqlite.ts";
import { FakeIndexedDb, FakeKeyRange } from "./fake-idb.ts";
import { ALICE, alice, BOB, bob, CITY, type Made, make, STORE, T } from "./rig.ts";

const NOTE = "pol/note";
const arrivals = (recs: readonly Made[]) => recs.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header }));

let wasmModule: WasmSqlite3Module;

beforeAll(async () => {
  const wasmBytes = readFileSync(fileURLToPath(SQLITE3_WASM_URL));
  wasmModule = await sqlite3InitModule({
    wasmBinary: wasmBytes,
    print() {},
    printErr() {},
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** In-process simulation of same-origin `BroadcastChannel` + `navigator.locks` + shared OPFS SQLite file across tabs. */
function createMultiTabHarness() {
  const channels = new Map<string, Set<FakeChannel>>();
  const locks = new Map<
    string,
    {
      held: boolean;
      queue: Array<{ signal?: AbortSignal; grant: () => void }>;
    }
  >();
  /** Simulated OPFS file bytes per `dbName`, persisted across Worker restarts / Leader failovers! */
  const persistedCores = new Map<string, SqliteCore>();
  let activeWorkers = 0;

  class FakeChannel implements OpfsChannelLike {
    private readonly name: string;
    private readonly listeners = new Set<(event: MessageEvent) => void>();
    private closed = false;

    constructor(name: string) {
      this.name = name;
      let group = channels.get(name);
      if (!group) {
        group = new Set();
        channels.set(name, group);
      }
      group.add(this);
    }

    postMessage(message: unknown): void {
      if (this.closed) return;
      const peers = [...(channels.get(this.name) ?? [])].filter((p) => p !== this && !p.closed);
      const cloned = structuredClone(message);
      queueMicrotask(() => {
        for (const peer of peers) {
          peer.deliver(structuredClone(cloned));
        }
      });
    }

    private deliver(data: unknown): void {
      if (this.closed) return;
      const ev = { data } as MessageEvent;
      for (const fn of [...this.listeners]) fn(ev);
    }

    addEventListener(_type: "message", listener: (event: MessageEvent) => void): void {
      this.listeners.add(listener);
    }

    removeEventListener(_type: "message", listener: (event: MessageEvent) => void): void {
      this.listeners.delete(listener);
    }

    close(): void {
      this.closed = true;
      channels.get(this.name)?.delete(this);
      this.listeners.clear();
    }
  }

  const lockManager: OpfsLockManagerLike = {
    request(name, options, callback) {
      let entry = locks.get(name);
      if (!entry) {
        entry = { held: false, queue: [] };
        locks.set(name, entry);
      }
      const state = entry;

      const runHolder = (): Promise<unknown> => {
        state.held = true;
        return Promise.resolve(callback({})).finally(() => {
          state.held = false;
          while (state.queue.length > 0) {
            const next = state.queue.shift();
            if (next && !next.signal?.aborted) {
              next.grant();
              break;
            }
          }
        });
      };

      if (options.ifAvailable) {
        if (state.held) return Promise.resolve(callback(null));
        return runHolder();
      }

      if (!state.held) return runHolder();

      return new Promise((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        const waiter = {
          ...(options.signal ? { signal: options.signal } : {}),
          grant: () => {
            runHolder().then(resolve, reject);
          },
        };
        options.signal?.addEventListener(
          "abort",
          () => {
            const idx = state.queue.indexOf(waiter);
            if (idx >= 0) state.queue.splice(idx, 1);
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
        state.queue.push(waiter);
      });
    },
  };

  const createWorker = (): OpfsWorkerLike => {
    let queue: Promise<void> = Promise.resolve();
    let core: SqliteCore | null = null;
    let terminated = false;

    const worker: OpfsWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(rawReq: OpfsWorkerRequest) {
        if (terminated) return;
        const req = structuredClone(rawReq);
        queue = queue.then(async () => {
          if (terminated) return;
          const reply = (msg: OpfsWorkerResponse): void => {
            if (terminated) return;
            const cloned = structuredClone(msg);
            queueMicrotask(() => worker.onmessage?.({ data: cloned } as MessageEvent<OpfsWorkerResponse>));
          };

          if (req.kind === "init") {
            // Assert single exclusive OPFS writer invariant across all tabs!
            activeWorkers += 1;
            if (activeWorkers > 1) {
              activeWorkers -= 1;
              reply({ kind: "init-error", message: "SyncAccessHandle collision: two Workers active at once" });
              return;
            }
            let shared = persistedCores.get(req.dbName);
            if (!shared) {
              shared = new SqliteCore(openWasmSqlDriver(wasmModule));
              await migrateIndexedDbToSqlite(shared, req.dbName);
              persistedCores.set(req.dbName, shared);
            }
            core = shared;
            reply({ kind: "ready" });
            return;
          }

          if (req.kind === "close") {
            if (core) {
              activeWorkers -= 1;
              core = null;
            }
            reply({ kind: "closed" });
            return;
          }

          if (req.kind === "rpc") {
            if (!core) {
              reply({ kind: "reply", id: req.id, ok: false, message: "not ready" });
              return;
            }
            try {
              const value = executeCoreRpc(core, req.op, req.args);
              reply({ kind: "reply", id: req.id, ok: true, value });
            } catch (err) {
              reply({ kind: "reply", id: req.id, ok: false, message: err instanceof Error ? err.message : String(err) });
            }
          }
        });
      },
      terminate() {
        if (!terminated && core) {
          activeWorkers -= 1;
          core = null;
        }
        terminated = true;
      },
    };
    return worker;
  };

  return {
    openTabDb: (name: string) =>
      new OpfsRecordDb(name, {
        locks: lockManager,
        createWorker,
        createChannel: (chName) => new FakeChannel(chName),
        followerTimeoutMs: 150,
      }),
    disposeAll() {
      for (const core of persistedCores.values()) core.close();
      persistedCores.clear();
    },
  };
}

describe("Browser OPFS WASM SQLite driver, IDB migration, and multi-tab RPC", () => {
  test("opfsRecordSubdir encodes colons and slashes collision-free and purgeOpfsRecordDb removes only the target account directory", async () => {
    const a = opfsRecordSubdir("pol-records:did:zu:ewvi7nxzyoun6zhxrhs64oiz");
    const b = opfsRecordSubdir("pol-records_did_zu_ewvi7nxzyoun6zhxrhs64oiz");
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[a-zA-Z0-9._-]+$/);

    const removed: Array<[string, boolean]> = [];
    vi.stubGlobal("navigator", {
      storage: {
        async getDirectory() {
          return {
            async getDirectoryHandle(name: string) {
              expect(name).toBe("pol-records");
              return {
                async removeEntry(entry: string, opts?: { recursive?: boolean }) {
                  removed.push([entry, opts?.recursive === true]);
                },
              };
            },
          };
        },
      },
    });
    await purgeOpfsRecordDb(`pol-records:${ALICE}`);
    expect(removed).toEqual([[opfsRecordSubdir(`pol-records:${ALICE}`), true]]);
  });

  test("WASM SQLite (`@aztec/sqlite3mc-wasm` + `SqliteCore`) executes paginated queries, binary-CID cursors, and local writes", async () => {
    const core = new SqliteCore(openWasmSqlDriver(wasmModule));
    try {
      const m1 = await make(bob, { by: BOB, type: NOTE, key: "n1", at: T + 10, to: CITY }, { text: "one" });
      const m2 = await make(bob, { by: BOB, type: NOTE, key: "n2", at: T + 20, to: CITY }, { text: "two" });
      const m1Edit = await make(
        bob,
        { by: BOB, type: NOTE, key: "n1", at: T + 30, to: CITY, prev: [recordCid(m1.header)] },
        { text: "one-v2" },
      );

      core.putAll({
        records: [m1, m2, m1Edit].map((m) => ({
          cid: m.id,
          header: encode(m.header),
          by: m.header.by,
          to: m.header.to ?? "",
          type: m.header.type,
          key: m.header.key,
          at: m.header.at,
          body: m.header.body?.toString() ?? "",
        })),
        bodies: [m1, m2, m1Edit].flatMap((m) => (m.body && m.header.body ? [[m.header.body.toString(), encode(m.body)] as const] : [])),
        dropped: [],
      });

      expect(core.open().ids).toEqual([]);
      expect(core.hasCids([m1.id, "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"])).toEqual(new Set([m1.id]));

      const p1 = core.queryCurrentPage({ to: CITY, type: "pol/*", limit: 1, nowMs: Date.now() });
      expect(p1.map((r) => [r.key, r.at])).toEqual([["n1", T + 30]]);

      const head = p1[0];
      if (!head) throw new Error("expected page 1 winner");
      const cursor = recordCursor(head.at, recordCid(m1Edit.header));
      expect(cursor).toContain(".");
      const p2 = core.queryCurrentPage({
        to: CITY,
        type: "pol/*",
        limit: 5,
        cursor: { at: BigInt(head.at), cidBytes: recordCid(m1Edit.header).bytes },
        nowMs: Date.now(),
      });
      expect(p2.map((r) => [r.key, r.at])).toEqual([["n2", T + 20]]);
      expect(core.negentropyItems({ to: CITY, type: "pol/*" })).toHaveLength(3);
    } finally {
      core.close();
    }
  });

  test("one-time automatic IndexedDB -> WASM SQLite migration copies v2 records, pending queue, bodies, and sync sets idempotently", async () => {
    const idb = new FakeIndexedDb();
    vi.stubGlobal("indexedDB", idb);
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);

    const dbName = `pol-records:${ALICE}`;
    const bobPost = await make(bob, { by: BOB, type: NOTE, key: "legacy-bob", at: T + 5, to: CITY }, { text: "from old idb" });

    // 1. Populate legacy `IndexedDb` store before upgrading to OPFS SQLite.
    const legacyCtx = new Context();
    legacyCtx.on("store/is-key", async () => true);
    await legacyCtx.plugin(KeyService, { sensitive: [] });
    await legacyCtx.plugin(RecordClient, { ...STORE, keep: "indexeddb", name: dbName });
    legacyCtx.keys.load({ did: ALICE, signer: alice });

    await legacyCtx.store.acceptAll(arrivals([bobPost]));
    await legacyCtx.intercept("keys", { types: [NOTE] }).store.write({
      type: NOTE,
      key: "legacy-pending",
      to: CITY,
      at: T + 15,
      body: { text: "unsent in idb" },
    });
    await legacyCtx.store.markSynced({ id: `|${CITY}|pol/*`, to: CITY, type: "pol/*", syncedAt: 777_000 });
    await legacyCtx.fiber.dispose();

    // Verify `IndexedDb` instance exists and holds the legacy data.
    const checkLegacy = new IndexedDb(dbName);
    expect((await checkLegacy.open()).ids).toHaveLength(2);
    checkLegacy.close();

    // 2. Boot `OpfsRecordDb` on the same `dbName` -> migrates legacy IDB into WASM SQLite automatically!
    const harness = createMultiTabHarness();
    const opfsCtx = new Context();
    opfsCtx.on("store/is-key", async () => true);
    opfsCtx.on("store/db", (n) => harness.openTabDb(n));
    await opfsCtx.plugin(KeyService, { sensitive: [] });
    await opfsCtx.plugin(RecordClient, { ...STORE, name: dbName });
    opfsCtx.keys.load({ did: ALICE, signer: alice });

    try {
      await opfsCtx.store.ready();
      expect(opfsCtx.store.pending().map((e) => e.key)).toEqual(["legacy-pending"]);
      expect(opfsCtx.store.sets()).toEqual([{ id: `|${CITY}|pol/*`, to: CITY, type: "pol/*", syncedAt: 777_000 }]);

      const rows = await opfsCtx.store.query({ to: CITY, type: NOTE });
      expect(rows.map((r) => [r.header.key, r.body?.text, r.pending ?? false])).toEqual([
        ["legacy-pending", "unsent in idb", true],
        ["legacy-bob", "from old idb", false],
      ]);
    } finally {
      await opfsCtx.fiber.dispose();
      harness.disposeAll();
    }
  });

  test("multi-tab OpfsRecordDb shares one exclusive Worker, propagates cross-tab writes, and promotes Follower on Leader close", async () => {
    const harness = createMultiTabHarness();
    const dbName = `pol-records:${ALICE}`;

    const openTab = async (): Promise<{ ctx: Context; db: OpfsRecordDb }> => {
      const db = harness.openTabDb(dbName);
      const ctx = new Context();
      ctx.on("store/is-key", async () => true);
      ctx.on("store/db", () => db);
      await ctx.plugin(KeyService, { sensitive: [] });
      await ctx.plugin(RecordClient, { ...STORE, name: dbName });
      ctx.keys.load({ did: ALICE, signer: alice });
      await ctx.store.ready();
      return { ctx, db };
    };

    const tab1 = await openTab();
    const tab2 = await openTab();

    try {
      const tab1Events: string[] = [];
      const tab2Events: string[] = [];
      tab1.ctx.on("store/changed", (h) => tab1Events.push(h.key));
      tab2.ctx.on("store/changed", (h) => tab2Events.push(h.key));

      // Tab 1 (Leader) writes -> Tab 2 (Follower) sees it via BroadcastChannel watch + Follower RPC!
      await tab1.ctx.intercept("keys", { types: [NOTE] }).store.write({
        type: NOTE,
        key: "from-leader",
        to: CITY,
        at: T + 10,
        body: { text: "hello from tab 1" },
      });

      await vi.waitFor(async () => {
        expect(tab2Events).toContain("from-leader");
        const seenIn2 = await tab2.ctx.store.query({ to: CITY, type: NOTE });
        expect(seenIn2.map((r) => r.header.key)).toEqual(["from-leader"]);
      });

      // Tab 2 (Follower) writes -> proxied through Tab 1's Worker, and Tab 1 receives `store/changed` notification!
      await tab2.ctx.intercept("keys", { types: [NOTE] }).store.write({
        type: NOTE,
        key: "from-follower",
        to: CITY,
        at: T + 20,
        body: { text: "hello from tab 2" },
      });

      await vi.waitFor(async () => {
        expect(tab1Events).toContain("from-follower");
        const seenIn1 = await tab1.ctx.store.query({ to: CITY, type: NOTE });
        expect(seenIn1.map((r) => r.header.key)).toEqual(["from-follower", "from-leader"]);
      });

      // Close Tab 1 (Leader)! Tab 1 releases its VFS + Web Lock; Tab 2 automatically promotes itself to Leader!
      await tab1.ctx.fiber.dispose();
      await tab1.db.closeAsync();

      await tab2.ctx.intercept("keys", { types: [NOTE] }).store.write({
        type: NOTE,
        key: "after-failover",
        to: CITY,
        at: T + 30,
        body: { text: "tab 2 is now leader" },
      });

      const afterFailover = await tab2.ctx.store.query({ to: CITY, type: NOTE });
      expect(afterFailover.map((r) => [r.header.key, r.body?.text])).toEqual([
        ["after-failover", "tab 2 is now leader"],
        ["from-follower", "hello from tab 2"],
        ["from-leader", "hello from tab 1"],
      ]);
    } finally {
      await tab1.ctx.fiber.dispose().catch(() => undefined);
      await tab2.ctx.fiber.dispose().catch(() => undefined);
      await tab1.db.closeAsync();
      await tab2.db.closeAsync();
      harness.disposeAll();
    }
  });

  test("multi-tab OpfsRecordDb notifies Follower tabs on late keepBodies, discard, and purgeForeignCache", async () => {
    const harness = createMultiTabHarness();
    const dbName = `pol-records:${ALICE}`;

    const openTab = async (): Promise<{ ctx: Context; db: OpfsRecordDb }> => {
      const db = harness.openTabDb(dbName);
      const ctx = new Context();
      ctx.on("store/is-key", async () => true);
      ctx.on("store/db", () => db);
      await ctx.plugin(KeyService, { sensitive: [] });
      await ctx.plugin(RecordClient, { ...STORE, name: dbName });
      ctx.keys.load({ did: ALICE, signer: alice });
      await ctx.store.ready();
      return { ctx, db };
    };

    const tab1 = await openTab();
    const tab2 = await openTab();

    try {
      const tab2ChangedKeys: string[] = [];
      tab2.ctx.on("store/changed", (h) => tab2ChangedKeys.push(h.key));

      const bobBare = await make(bob, { by: BOB, type: NOTE, key: "late-body-note", at: T + 10, to: CITY }, { text: "arrived-later" });
      await tab1.ctx.store.acceptAll([{ header: bobBare.header }]);
      await vi.waitFor(() => expect(tab2ChangedKeys).toContain("late-body-note"));
      expect((await tab2.ctx.store.query({ to: CITY, type: NOTE }))[0]?.body).toBeUndefined();

      tab2ChangedKeys.length = 0;
      await tab1.ctx.store.keepBodies([{ header: bobBare.header, body: { text: "arrived-later" } }]);

      await vi.waitFor(async () => {
        expect(tab2ChangedKeys).toContain("late-body-note");
        expect((await tab2.ctx.store.query({ to: CITY, type: NOTE }))[0]?.body?.text).toBe("arrived-later");
      });

      tab2ChangedKeys.length = 0;
      const purged = await tab1.ctx.store.purgeForeignCache(CITY, ALICE);
      expect(purged).toBe(1);

      await vi.waitFor(async () => {
        expect(tab2ChangedKeys).toContain("late-body-note");
        expect(await tab2.ctx.store.query({ to: CITY, type: NOTE })).toEqual([]);
      });

      const bobDiscard = await make(bob, { by: BOB, type: NOTE, key: "discarded-note", at: T + 20, to: CITY }, { text: "temp" });
      await tab1.ctx.store.acceptAll(arrivals([bobDiscard]));
      await vi.waitFor(() => expect(tab2ChangedKeys).toContain("discarded-note"));

      tab2ChangedKeys.length = 0;
      await tab1.ctx.store.discard(bobDiscard.id);

      await vi.waitFor(async () => {
        expect(tab2ChangedKeys).toContain("discarded-note");
        expect(await tab2.ctx.store.query({ to: CITY, type: NOTE })).toEqual([]);
      });
    } finally {
      await tab1.ctx.fiber.dispose().catch(() => undefined);
      await tab2.ctx.fiber.dispose().catch(() => undefined);
      await tab1.db.closeAsync();
      await tab2.db.closeAsync();
      harness.disposeAll();
    }
  });
});
