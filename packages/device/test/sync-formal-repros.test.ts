import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler, DiffSets, deliver, LiveBus, Storage, staticKeys } from "@pol/host";
import { bodyCid, decode, encode, fromHex, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KeyService, LinkService, MemoryDb, RecordClient, SyncService, selfKey } from "../src/index.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const ALICE_SECRET = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
const alice = secretKeySigner(ALICE_SECRET);
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const KEYS: Record<string, string[]> = { [ALICE]: [alice.pub] };
const T0 = 1_795_100_000_000;

const LINK_CFG = {
  origin: "http://host.test",
  deadlineMs: 400,
  downAfterMs: 30,
  retryBaseMs: 5,
  retryMaxMs: 20,
  probe: "/.well-known/zu-svc",
};

const SYNC_CFG = {
  firstReadMs: 300,
  settleMs: 120,
  page: 10,
  maxPages: 100,
  fetchLimit: 64,
  deliverLimit: 100,
  deliverBytes: 512 * 1024,
  live: true,
  liveJitterMs: 0,
  liveQuietMs: 5_000,
  liveCarry: true,
  liveRetryMs: 20,
  liveRetryMaxMs: 1_000,
  liveSpreadMs: 0,
  hiddenGraceMs: 0,
  keepSorted: 200_000,
  city: "",
};

const STORE_CFG = { directory: "http://directory.test", dev: true, keep: "memory" as const, name: "test" };

class FakeChannel {
  private readonly listeners = new Set<(event: MessageEvent) => void>();
  private closed = false;
  private readonly group: Set<FakeChannel>;

  constructor(group: Set<FakeChannel>) {
    this.group = group;
  }

  postMessage(data: unknown): void {
    if (this.closed) return;
    for (const peer of [...this.group]) {
      if (peer === this || peer.closed) continue;
      queueMicrotask(() => {
        if (peer.closed) return;
        for (const fn of [...peer.listeners]) fn({ data } as MessageEvent);
      });
    }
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

class FakeBroadcastBus {
  private readonly channels = new Map<string, Set<FakeChannel>>();

  create(name: string): FakeChannel {
    let group = this.channels.get(name);
    if (!group) {
      group = new Set();
      this.channels.set(name, group);
    }
    const ch = new FakeChannel(group);
    group.add(ch);
    return ch;
  }
}

class FakePage {
  hidden = false;
  private readonly listeners = new Map<string, Set<(event: { readonly persisted?: boolean }) => void>>();

  addEventListener(type: string, listener: (event: { readonly persisted?: boolean }) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: { readonly persisted?: boolean }) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: { readonly persisted?: boolean } = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
  }
}

class AsyncWebLockManager {
  private heldBy: symbol | null = null;
  private readonly standbyQueue: Array<{
    readonly signal: AbortSignal | undefined;
    readonly grant: () => void;
  }> = [];
  private gatePromises: Array<() => void> = [];
  holdIfAvailable = false;

  releaseGates(): void {
    for (const wake of this.gatePromises.splice(0)) wake();
  }

  async request(
    _name: string,
    options: { readonly ifAvailable?: boolean; readonly signal?: AbortSignal },
    callback: (lock: object | null) => Promise<unknown> | unknown,
  ): Promise<unknown> {
    if (options.ifAvailable) {
      if (this.holdIfAvailable) {
        await new Promise<void>((resolve) => this.gatePromises.push(resolve));
      } else {
        await Promise.resolve();
      }
      if (this.heldBy !== null) return await callback(null);
      const token = Symbol("lock");
      this.heldBy = token;
      try {
        return await callback({});
      } finally {
        if (this.heldBy === token) {
          this.heldBy = null;
          this.pumpStandby();
        }
      }
    }

    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (this.heldBy === null) {
      await Promise.resolve();
      if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (this.heldBy === null) {
        const token = Symbol("lock");
        this.heldBy = token;
        try {
          return await callback({});
        } finally {
          if (this.heldBy === token) {
            this.heldBy = null;
            this.pumpStandby();
          }
        }
      }
    }

    return await new Promise<unknown>((resolve, reject) => {
      const entry = {
        signal: options.signal,
        grant: () => {
          if (options.signal?.aborted) {
            this.pumpStandby();
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
          const token = Symbol("lock");
          this.heldBy = token;
          Promise.resolve(callback({}))
            .then(resolve, reject)
            .finally(() => {
              if (this.heldBy === token) {
                this.heldBy = null;
                this.pumpStandby();
              }
            });
        },
      };
      if (options.signal) {
        options.signal.addEventListener(
          "abort",
          () => {
            const idx = this.standbyQueue.indexOf(entry);
            if (idx >= 0) this.standbyQueue.splice(idx, 1);
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      }
      this.standbyQueue.push(entry);
    });
  }

  private pumpStandby(): void {
    while (this.standbyQueue.length > 0 && this.heldBy === null) {
      const next = this.standbyQueue.shift();
      if (!next) break;
      if (next.signal?.aborted) continue;
      queueMicrotask(() => next.grant());
      return;
    }
  }
}

const coordWatchers = new WeakMap<
  MemoryDb,
  Set<{ readonly page?: FakePage | undefined; readonly fn: (cids: readonly string[]) => void }>
>();

function watchersOf(inner: MemoryDb) {
  let set = coordWatchers.get(inner);
  if (!set) {
    set = new Set();
    coordWatchers.set(inner, set);
  }
  return set;
}

function makeCoordDb(inner: MemoryDb, coordEnv: { readonly page?: FakePage | undefined; readonly [key: string]: unknown }): MemoryDb {
  const watchers = watchersOf(inner);
  let ownEntry: { readonly page?: FakePage | undefined; readonly fn: (cids: readonly string[]) => void } | undefined;
  const notifyPeers = (cids: readonly string[]): void => {
    if (cids.length === 0) return;
    for (const peer of [...watchers]) {
      if (peer === ownEntry || peer.page?.hidden === true) continue;
      queueMicrotask(() => {
        if (peer.page?.hidden === true) return;
        peer.fn(cids);
      });
    }
  };
  return new Proxy(inner, {
    has(target, prop) {
      if (
        prop === "paged" ||
        prop === "coordEnv" ||
        prop === "hasCids" ||
        prop === "queryCurrentPage" ||
        prop === "queryAllPage" ||
        prop === "negentropyItems" ||
        prop === "nextHeldBackReleaseAt" ||
        prop === "releaseHeldBack" ||
        prop === "purgeForeign" ||
        prop === "forgetSets" ||
        prop === "listSets"
      ) {
        return true;
      }
      return Reflect.has(target, prop);
    },
    get(target, prop, receiver) {
      if (prop === "paged") return true;
      if (prop === "coordEnv") return coordEnv;
      if (prop === "watch") {
        return (fn: (cids: readonly string[]) => void) => {
          const entry = { page: coordEnv.page, fn };
          ownEntry = entry;
          watchers.add(entry);
          return () => {
            watchers.delete(entry);
          };
        };
      }
      if (prop === "putAll") {
        return async (batch: Parameters<MemoryDb["putAll"]>[0]) => {
          await target.putAll(batch);
          notifyPeers(batch.records.map((r) => r.cid));
        };
      }
      if (prop === "putRecord") {
        return async (rec: Parameters<MemoryDb["putRecord"]>[0]) => {
          await target.putRecord(rec);
          notifyPeers([rec.cid]);
        };
      }
      if (prop === "deleteRecord") {
        return async (cid: string) => {
          await target.deleteRecord(cid);
          notifyPeers([cid]);
        };
      }
      if (prop === "hasCids") {
        return async (cids: readonly string[]) => {
          const rows = await target.records(cids);
          return new Set(rows.map((r) => r.cid));
        };
      }
      if (prop === "queryCurrentPage" || prop === "queryAllPage") {
        return async (q: { readonly by?: string; readonly to?: string; readonly type?: string }) => {
          const rows = await target.slices([
            {
              ...(q.by === undefined ? {} : { by: q.by }),
              ...(q.type === undefined ? {} : { type: q.type }),
            },
          ]);
          return rows.filter((r) => q.to === undefined || r.to === q.to);
        };
      }
      if (prop === "negentropyItems") return async () => [];
      if (prop === "nextHeldBackReleaseAt") return async () => undefined;
      if (prop === "releaseHeldBack") return async () => ({ released: [], nextReleaseAt: undefined });
      if (prop === "purgeForeign" || prop === "forgetSets") {
        return async () => ({ removed: [], droppedBodies: [], deletedSetIds: [] });
      }
      if (prop === "listSets") {
        return async () => (await target.open()).sets;
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
}

async function makeRec(key: string, at: number, title: string) {
  const body = { title };
  const header = await signRecord({ by: ALICE, type: "pol/note", key, at, prev: [], body: bodyCid(body) }, alice);
  return { header, body, id: recordCid(header).toString() };
}

describe("SyncService formal counterexample regressions", () => {
  const stops: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const stop of stops.splice(0).reverse()) await stop();
  });

  it("A1 (I2_SingleStreamLeader): follower tab does not open duplicate zu-live streams while initial Web Lock election is pending", async () => {
    const root = mkdtempSync(join(tmpdir(), "pol-sync-a1-"));
    const storage = new Storage(root);
    stops.push(() => {
      storage.close();
      rmSync(root, { recursive: true, force: true });
    });
    const opts = { storage, keys: staticKeys(KEYS), live: new LiveBus(), liveHeartbeatMs: 100, diffSets: new DiffSets(storage, 10_000) };
    const handler = createHandler(opts);
    const r1 = await makeRec("n1", T0, "First");
    await deliver(opts, decode(encode({ recs: [r1.header], blocks: { [bodyCid(r1.body).toString()]: r1.body } })));

    const locks = new AsyncWebLockManager();
    const bus = new FakeBroadcastBus();
    const page1 = new FakePage();
    const page2 = new FakePage();
    const sharedInner = new MemoryDb();

    const startTab = async (page: FakePage) => {
      const db = makeCoordDb(sharedInner, { dbName: "shared-a1", locks, createChannel: (n: string) => bus.create(n), page });
      const ctx = new Context();
      stops.push(() => ctx.fiber.dispose());
      ctx.on("link/fetch", (req) => handler(req));
      ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
      ctx.on("store/db", () => db);
      await ctx.use(KeyService, { sensitive: [] });
      ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(ALICE_SECRET) });
      await ctx.use(LinkService, LINK_CFG);
      await ctx.use(RecordClient, STORE_CFG);
      await ctx.use(SyncService, SYNC_CFG);
      return ctx;
    };

    const tab1 = await startTab(page1);
    await tab1.store.want({ by: ALICE, type: "pol/note" });
    await vi.waitFor(() => expect(tab1.sync.inspect().openStreams).toBe(1));

    locks.holdIfAvailable = true;
    const tab2 = await startTab(page2);
    await sleep(20);
    tab2.emit("keys/loaded", ALICE);
    await sleep(40);

    expect(tab1.sync.inspect().openStreams).toBe(1);
    expect(tab2.sync.inspect().leader).toBe(false);
    expect(tab2.sync.inspect().openStreams).toBe(0);

    locks.holdIfAvailable = false;
    locks.releaseGates();
  });

  it("A2 (I3_QuiescentConvergence): returning visible never drops records committed on host before zu-live connects", async () => {
    const root = mkdtempSync(join(tmpdir(), "pol-sync-a2-"));
    const storage = new Storage(root);
    stops.push(() => {
      storage.close();
      rmSync(root, { recursive: true, force: true });
    });
    const opts = { storage, keys: staticKeys(KEYS), live: new LiveBus(), liveHeartbeatMs: 100, diffSets: new DiffSets(storage, 10_000) };
    const handler = createHandler(opts);
    const r1 = await makeRec("n1", T0, "Initial");
    const r2 = await makeRec("n2", T0 + 100, "PublishedBeforeLiveConnects");
    await deliver(opts, decode(encode({ recs: [r1.header], blocks: { [bodyCid(r1.body).toString()]: r1.body } })));

    const docTarget = new EventTarget();
    let visState: "visible" | "hidden" = "visible";
    vi.stubGlobal("document", {
      get visibilityState() {
        return visState;
      },
      addEventListener: docTarget.addEventListener.bind(docTarget),
      removeEventListener: docTarget.removeEventListener.bind(docTarget),
    });

    let holdNextLive = false;
    let liveEntered: (() => void) | undefined;
    let releaseHeldLive: (() => void) | undefined;

    const db = new MemoryDb();
    const ctx = new Context();
    stops.push(() => ctx.fiber.dispose());
    ctx.on("link/fetch", async (req) => {
      const url = new URL(req.url);
      if (holdNextLive && url.pathname.endsWith("/zu-live")) {
        holdNextLive = false;
        liveEntered?.();
        await new Promise<void>((resolve) => {
          releaseHeldLive = resolve;
        });
      }
      return handler(req);
    });
    ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
    ctx.on("store/db", () => db);
    await ctx.use(KeyService, { sensitive: [] });
    ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(ALICE_SECRET) });
    await ctx.use(LinkService, LINK_CFG);
    await ctx.use(RecordClient, STORE_CFG);
    await ctx.use(SyncService, { ...SYNC_CFG, liveSpreadMs: 3_000 });

    await ctx.store.query({ by: ALICE, type: "pol/note" });
    await vi.waitFor(() => expect(ctx.sync.status().live).toBe(true));

    visState = "hidden";
    docTarget.dispatchEvent(new Event("visibilitychange"));
    await sleep(20);

    holdNextLive = true;
    const liveWaiting = new Promise<void>((resolve) => {
      liveEntered = resolve;
    });
    visState = "visible";
    docTarget.dispatchEvent(new Event("visibilitychange"));

    await liveWaiting;
    await sleep(30);
    await deliver(opts, decode(encode({ recs: [r2.header], blocks: { [bodyCid(r2.body).toString()]: r2.body } })));
    releaseHeldLive?.();

    await vi.waitFor(
      async () => {
        const held = await ctx.store.localQuery({ by: ALICE, type: "pol/note" });
        expect(held.map((r) => r.header.key).sort()).toEqual(["n1", "n2"]);
      },
      { timeout: 1_000 },
    );
  });

  it("A3 (I3_QuiescentConvergence): background-unfrozen hidden tab does not reclaim leader lock and starve visible tab", async () => {
    const root = mkdtempSync(join(tmpdir(), "pol-sync-a3-"));
    const storage = new Storage(root);
    stops.push(() => {
      storage.close();
      rmSync(root, { recursive: true, force: true });
    });
    const opts = { storage, keys: staticKeys(KEYS), live: new LiveBus(), liveHeartbeatMs: 100, diffSets: new DiffSets(storage, 10_000) };
    const handler = createHandler(opts);
    const r1 = await makeRec("n1", T0, "First");
    const r2 = await makeRec("n2", T0 + 100, "Second");
    await deliver(opts, decode(encode({ recs: [r1.header], blocks: { [bodyCid(r1.body).toString()]: r1.body } })));

    const locks = new AsyncWebLockManager();
    const bus = new FakeBroadcastBus();
    const page1 = new FakePage();
    const page2 = new FakePage();
    const sharedInner = new MemoryDb();

    const startTab = async (page: FakePage) => {
      const db = makeCoordDb(sharedInner, { dbName: "shared-a3", locks, createChannel: (n: string) => bus.create(n), page });
      const ctx = new Context();
      stops.push(() => ctx.fiber.dispose());
      ctx.on("link/fetch", (req) => handler(req));
      ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
      ctx.on("store/db", () => db);
      await ctx.use(KeyService, { sensitive: [] });
      ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(ALICE_SECRET) });
      await ctx.use(LinkService, LINK_CFG);
      await ctx.use(RecordClient, STORE_CFG);
      await ctx.use(SyncService, SYNC_CFG);
      return ctx;
    };

    const tab1 = await startTab(page1);
    await tab1.store.want({ by: ALICE, type: "pol/note" });
    await vi.waitFor(() => expect(tab1.sync.inspect().leader).toBe(true));

    page1.hidden = true;
    page1.dispatch("visibilitychange");
    await sleep(20);

    page1.dispatch("resume");
    await sleep(40);
    expect(tab1.sync.inspect().leader).toBe(false);

    const tab2 = await startTab(page2);
    await vi.waitFor(() => expect(tab2.sync.inspect().leader).toBe(true));
    await vi.waitFor(() => expect(tab2.sync.inspect().openStreams).toBe(1));

    await deliver(opts, decode(encode({ recs: [r2.header], blocks: { [bodyCid(r2.body).toString()]: r2.body } })));
    await vi.waitFor(async () => {
      const held = await tab2.store.localQuery({ by: ALICE, type: "pol/note" });
      expect(held.map((r) => r.header.key).sort()).toEqual(["n1", "n2"]);
    });
  });

  it("A4 (I4_NoDeadlock): rapid hide and show while initial lock election is pending never self-deadlocks visible tabs", async () => {
    const root = mkdtempSync(join(tmpdir(), "pol-sync-a4-"));
    const storage = new Storage(root);
    stops.push(() => {
      storage.close();
      rmSync(root, { recursive: true, force: true });
    });
    const opts = { storage, keys: staticKeys(KEYS), live: new LiveBus(), liveHeartbeatMs: 100, diffSets: new DiffSets(storage, 10_000) };
    const handler = createHandler(opts);
    const r1 = await makeRec("n1", T0, "Seed");
    await deliver(opts, decode(encode({ recs: [r1.header], blocks: { [bodyCid(r1.body).toString()]: r1.body } })));

    const locks = new AsyncWebLockManager();
    const bus = new FakeBroadcastBus();
    const page1 = new FakePage();
    const page2 = new FakePage();
    const sharedInner = new MemoryDb();

    const startTab = async (page: FakePage) => {
      const db = makeCoordDb(sharedInner, { dbName: "shared-a4", locks, createChannel: (n: string) => bus.create(n), page });
      const ctx = new Context();
      stops.push(() => ctx.fiber.dispose());
      ctx.on("link/fetch", (req) => handler(req));
      ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
      ctx.on("store/db", () => db);
      await ctx.use(KeyService, { sensitive: [] });
      ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(ALICE_SECRET) });
      await ctx.use(LinkService, LINK_CFG);
      await ctx.use(RecordClient, STORE_CFG);
      await ctx.use(SyncService, SYNC_CFG);
      return ctx;
    };

    const tab1 = await startTab(page1);
    await tab1.store.want({ by: ALICE, type: "pol/note" });
    await vi.waitFor(() => expect(tab1.sync.inspect().openStreams).toBe(1));

    locks.holdIfAvailable = true;
    const tab2 = await startTab(page2);
    await sleep(15);

    page1.hidden = true;
    page1.dispatch("visibilitychange");

    page2.hidden = true;
    page2.dispatch("visibilitychange");

    page2.hidden = false;
    page2.dispatch("visibilitychange");

    locks.holdIfAvailable = false;
    locks.releaseGates();

    await vi.waitFor(() => {
      expect(tab2.sync.inspect().leader).toBe(true);
      expect(tab2.sync.inspect().openStreams).toBe(1);
    });
  });

  it("A5 (I5_FollowerOutboxHandoverAndStatus): follower queueAll wakes leader delivery and follower emits sync/status to 0 when leader settles", async () => {
    const root = mkdtempSync(join(tmpdir(), "pol-sync-a5-"));
    const storage = new Storage(root);
    stops.push(() => {
      storage.close();
      rmSync(root, { recursive: true, force: true });
    });
    const opts = { storage, keys: staticKeys(KEYS), live: new LiveBus(), liveHeartbeatMs: 100, diffSets: new DiffSets(storage, 10_000) };
    const handler = createHandler(opts);

    const locks = new AsyncWebLockManager();
    const bus = new FakeBroadcastBus();
    const page1 = new FakePage();
    const page2 = new FakePage();
    const sharedInner = new MemoryDb();

    const startTab = async (page: FakePage) => {
      const db = makeCoordDb(sharedInner, { dbName: "shared-a5", locks, createChannel: (n: string) => bus.create(n), page });
      const ctx = new Context();
      stops.push(() => ctx.fiber.dispose());
      ctx.on("link/fetch", (req) => handler(req));
      ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
      ctx.on("store/db", () => db);
      await ctx.use(KeyService, { sensitive: [] });
      ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(ALICE_SECRET) });
      await ctx.use(LinkService, LINK_CFG);
      await ctx.use(RecordClient, STORE_CFG);
      await ctx.use(SyncService, SYNC_CFG);
      return ctx;
    };

    const tab1 = await startTab(page1);
    await tab1.store.want({ by: ALICE, type: "pol/note" });
    await vi.waitFor(() => {
      expect(tab1.sync.inspect().leader).toBe(true);
      expect(tab1.sync.inspect().openStreams).toBe(1);
    });

    const tab2 = await startTab(page2);
    await vi.waitFor(() => expect(tab2.sync.inspect().leader).toBe(false));

    let followerShownPending = tab2.sync.status().pending;
    tab2.on("sync/status", () => {
      followerShownPending = tab2.sync.status().pending;
    });

    const batch = await Promise.all(Array.from({ length: 18 }, (_, i) => makeRec(`item-${i}`, T0 + i + 1, `Item ${i}`)));
    await tab2.store.acceptAll(batch.map((r) => ({ header: r.header, body: r.body })));
    await tab2.store.queueAll(batch.map((r) => r.id));

    expect(followerShownPending).toBe(18);

    await vi.waitFor(
      () => {
        expect(tab1.sync.status().pending).toBe(0);
        expect(tab2.sync.status().pending).toBe(0);
        expect(followerShownPending).toBe(0);
      },
      { timeout: 1_500 },
    );
  });

  it("A6 (HiddenGraceTakeover): visible tab immediately pre-empts a hidden tab holding the leader lock inside hiddenGraceMs", async () => {
    const root = mkdtempSync(join(tmpdir(), "pol-sync-a6-"));
    const storage = new Storage(root);
    stops.push(() => {
      storage.close();
      rmSync(root, { recursive: true, force: true });
    });
    const opts = { storage, keys: staticKeys(KEYS), live: new LiveBus(), liveHeartbeatMs: 100, diffSets: new DiffSets(storage, 10_000) };
    const handler = createHandler(opts);
    const r1 = await makeRec("n1", T0, "First");
    await deliver(opts, decode(encode({ recs: [r1.header], blocks: { [bodyCid(r1.body).toString()]: r1.body } })));

    const locks = new AsyncWebLockManager();
    const bus = new FakeBroadcastBus();
    const page1 = new FakePage();
    const page2 = new FakePage();
    const page3 = new FakePage();
    const sharedInner = new MemoryDb();

    const startTab = async (page: FakePage) => {
      const db = makeCoordDb(sharedInner, { dbName: "shared-a6", locks, createChannel: (n: string) => bus.create(n), page });
      const ctx = new Context();
      stops.push(() => ctx.fiber.dispose());
      ctx.on("link/fetch", (req) => handler(req));
      ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
      ctx.on("store/db", () => db);
      await ctx.use(KeyService, { sensitive: [] });
      ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(ALICE_SECRET) });
      await ctx.use(LinkService, LINK_CFG);
      await ctx.use(RecordClient, STORE_CFG);
      await ctx.use(SyncService, { ...SYNC_CFG, hiddenGraceMs: 60_000 });
      return ctx;
    };

    const tab1 = await startTab(page1);
    await tab1.store.want({ by: ALICE, type: "pol/note" });
    await vi.waitFor(() => {
      expect(tab1.sync.inspect().leader).toBe(true);
      expect(tab1.sync.inspect().openStreams).toBe(1);
    });

    page1.hidden = true;
    page1.dispatch("visibilitychange");
    await sleep(30);
    expect(tab1.sync.inspect().leader).toBe(true);
    expect(tab1.sync.inspect().openStreams).toBe(1);

    const tab2 = await startTab(page2);
    await vi.waitFor(
      () => {
        expect(tab1.sync.inspect().leader).toBe(false);
        expect(tab1.sync.inspect().openStreams).toBe(0);
        expect(tab2.sync.inspect().leader).toBe(true);
        expect(tab2.sync.inspect().openStreams).toBe(1);
      },
      { timeout: 1_000 },
    );

    const tab3 = await startTab(page3);
    await vi.waitFor(() => expect(tab3.sync.inspect().leader).toBe(false));
    page3.hidden = true;
    page3.dispatch("visibilitychange");
    page2.hidden = true;
    page2.dispatch("visibilitychange");
    await sleep(30);
    expect(tab2.sync.inspect().leader).toBe(true);

    page3.hidden = false;
    page3.dispatch("visibilitychange");
    await vi.waitFor(
      () => {
        expect(tab2.sync.inspect().leader).toBe(false);
        expect(tab2.sync.inspect().openStreams).toBe(0);
        expect(tab3.sync.inspect().leader).toBe(true);
        expect(tab3.sync.inspect().openStreams).toBe(1);
      },
      { timeout: 1_000 },
    );
  });
});
