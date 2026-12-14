import { decodeHeld, encodeHeld } from "@pol/contract/identity";
import { blobRef, decode, encode, randomSecretKey, utf8 } from "@pol/zu";
import { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { DataService } from "../src/data.ts";
import { openDataDb, type Sealed } from "../src/data-db.ts";
import { IndexedFileDb, openFileDb, type StoredFile } from "../src/file-db.ts";
import { FileService } from "../src/files.ts";
import { keyServiceWithKeyring } from "../src/keys.ts";
import { type AuxWorkerResponse, OpfsAuxClient, openKeyringKv } from "../src/opfs-aux.ts";
import { OpfsRecordDb } from "../src/opfs-db.ts";
import { OpfsUnsupported } from "../src/opfs-serve.ts";
import { chooseRecordDb } from "../src/record-db.ts";
import { RecordClient } from "../src/records.ts";
import { KEYRING_DB } from "../src/sqlite-aux.ts";
import { installOpfsSahPool, type WasmOpfsPool, type WasmSqlite3Module } from "../src/wasm-sqlite.ts";
import type { FakeIndexedDb } from "./fake-idb.ts";
import { opfsWorld, Page } from "./opfs-world.ts";

interface FakeTxHandle {
  oncomplete: (() => void) | null;
  onabort: (() => void) | null;
}

interface FakeDbHandle {
  readonly version: number;
  readonly objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string, options?: IDBObjectStoreParameters): void;
  transaction(stores: string | string[], mode?: IDBTransactionMode): FakeTxHandle;
  close(): void;
}

function isFakeDbHandle(val: unknown): val is FakeDbHandle {
  return (
    val !== null && typeof val === "object" && "transaction" in val && typeof val.transaction === "function" && "objectStoreNames" in val
  );
}

function wrapFakeOpen(
  idb: FakeIndexedDb,
  intercept: (
    name: string,
    version: number | undefined,
    orig: () => ReturnType<FakeIndexedDb["open"]>,
  ) => ReturnType<FakeIndexedDb["open"]>,
): () => void {
  const orig = idb.open.bind(idb);
  const spy = vi
    .spyOn(idb, "open")
    .mockImplementation((name: string, version?: number) => intercept(name, version, () => orig(name, version)));
  return () => spy.mockRestore();
}

test("keyServiceWithKeyring reuses a pre-opened KeyringKv without spawning a second OPFS worker and closes it on dispose", async () => {
  const world = await opfsWorld();
  try {
    let spawned = 0;
    const baseAuxEnv = world.auxEnv(new Page());
    const makeBaseWorker = baseAuxEnv.createWorker;
    if (!makeBaseWorker) throw new Error("missing worker factory");
    const countingEnv = {
      ...baseAuxEnv,
      createWorker: () => {
        spawned += 1;
        return makeBaseWorker();
      },
    };
    const bootKeyring = openKeyringKv("auto", KEYRING_DB, { opfs: countingEnv });
    await bootKeyring.put("current", new Uint8Array([1, 2, 3]));
    expect(spawned).toBe(1);

    let adopted = false;
    const BoundKeys = keyServiceWithKeyring(bootKeyring, () => {
      adopted = true;
    });
    const ctx = new Context();
    await ctx.use(BoundKeys, { sensitive: [] });
    expect(adopted).toBe(true);

    const wired = ctx.bail("identity/keyring");
    expect(wired).toBe(bootKeyring);
    expect(await wired?.get("current")).toEqual(new Uint8Array([1, 2, 3]));
    expect(spawned).toBe(1);

    await ctx.fiber.dispose();
    await expect(bootKeyring.get("current")).rejects.toThrow(/closed/);
  } finally {
    world.dispose();
  }
});

test("closing or freezing while startLeaderWorker is still initializing terminates the in-flight worker before releasing the lock", async () => {
  const world = await opfsWorld();
  try {
    let auxTerminated = 0;
    const pageA = new Page();
    const auxClient = new OpfsAuxClient(
      { kind: "keys", dbName: "pol-keys-inflight" },
      {
        locks: world.locks,
        page: pageA,
        startMs: 5_000,
        createWorker: () => ({
          onmessage: null,
          onerror: null,
          postMessage() {},
          terminate() {
            auxTerminated += 1;
          },
        }),
      },
    );
    await vi.waitFor(() => expect(world.locks.held("pol-opfs-lock:pol-keys-inflight")).toBe(true));
    await auxClient.closeAsync();
    expect(auxTerminated).toBe(1);
    expect(world.locks.held("pol-opfs-lock:pol-keys-inflight")).toBe(false);

    let recTerminated = 0;
    const pageB = new Page();
    const recDb = new OpfsRecordDb("pol-records:inflight", {
      locks: world.locks,
      page: pageB,
      startMs: 5_000,
      createWorker: () => ({
        onmessage: null,
        onerror: null,
        postMessage() {},
        terminate() {
          recTerminated += 1;
        },
      }),
    });
    await vi.waitFor(() => expect(world.locks.held("pol-opfs-lock:pol-records:inflight")).toBe(true));
    await recDb.closeAsync();
    expect(recTerminated).toBe(1);
    expect(world.locks.held("pol-opfs-lock:pol-records:inflight")).toBe(false);
  } finally {
    world.dispose();
  }
});

test("follower fails over quickly when a frozen tab holds the Web Lock without answering hello, while still waiting startMs for an active starting leader", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    let releaseFrozenAux!: () => void;
    void world.locks.request(
      "pol-opfs-lock:pol-keys-frozen",
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozenAux = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held("pol-opfs-lock:pol-keys-frozen")).toBe(true));

    const t0 = Date.now();
    const kv = openKeyringKv("auto", "pol-keys-frozen", {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    await kv.put("probe", new Uint8Array([9]));
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(await kv.get("probe")).toEqual(new Uint8Array([9]));
    await kv.closeAsync();
    releaseFrozenAux();

    let releaseFrozenRec!: () => void;
    void world.locks.request(
      "pol-opfs-lock:pol-records:frozen",
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozenRec = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held("pol-opfs-lock:pol-records:frozen")).toBe(true));

    const t1 = Date.now();
    const chosen = await chooseRecordDb("auto", "pol-records:frozen", {
      startMs: 10_000,
      keepIndexedDbDays: 30,
      opfs: { ...world.env(new Page()), startMs: 10_000, helloMs: 60 },
    });
    expect(Date.now() - t1).toBeLessThan(2_000);
    expect(chosen.backend).toBe("indexeddb");
    chosen.db.close();
    releaseFrozenRec();

    let releaseLiveLeader!: () => void;
    const livePage = new Page();
    const liveBus = world.auxEnv(livePage).createChannel?.("pol-opfs-bus:pol-keys-starting");
    liveBus?.addEventListener("message", (ev: MessageEvent) => {
      const data = ev.data as { kind?: string } | null;
      if (data?.kind === "hello") {
        liveBus.postMessage({ kind: "starting" });
        setTimeout(() => liveBus.postMessage({ kind: "leader", leaderId: "live-tab" }), 120);
      }
    });
    void world.locks.request(
      "pol-opfs-lock:pol-keys-starting",
      {},
      () =>
        new Promise<void>((r) => {
          releaseLiveLeader = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held("pol-opfs-lock:pol-keys-starting")).toBe(true));

    const follower = new OpfsAuxClient(
      { kind: "keys", dbName: "pol-keys-starting" },
      { ...world.auxEnv(new Page()), startMs: 2_000, helloMs: 50 },
    );
    await expect(follower.ready()).resolves.toBeUndefined();
    await follower.closeAsync();
    liveBus?.close();
    releaseLiveLeader();
  } finally {
    world.dispose();
  }
});

const DummyDb: WasmSqlite3Module["oo1"]["DB"] = class {
  exec(): void {}
  prepare(): ReturnType<InstanceType<WasmSqlite3Module["oo1"]["DB"]>["prepare"]> {
    throw new Error("unused");
  }
  close(): void {}
};
const dummyPool: WasmOpfsPool = { pauseVfs: () => undefined, unlink: () => true };

test.each([
  ["pol-records", "NoModificationAllowedError", "Previous tab is still closing"],
  ["pol-records", "NoModificationAllowedError", "Modifications are not allowed for this document"],
  ["pol-records", "InvalidStateError", "The object is in an invalid state."],
  ["pol-sqlite", "NoModificationAllowedError", "Previous tab is still closing"],
  ["pol-sqlite", "InvalidStateError", "The object is in an invalid state."],
])("%s waits for the last file held by the outgoing tab (%s: %s) before installing SQLite", async (name, errorName, message) => {
  let elapsed = 0;
  let held = 0;
  const busy = new DOMException(message, errorName);
  const file = (until: number) => ({
    kind: "file",
    async createSyncAccessHandle() {
      if (elapsed < until) throw busy;
      held++;
      return {
        close: () => {
          held--;
        },
      };
    },
  });
  const getDirectory = async () => {
    const path = [name, "test", ".opaque"];
    return {
      async getDirectoryHandle(part: string) {
        if (part !== path.shift()) throw new DOMException("Missing directory", "NotFoundError");
        return this;
      },
      async *values() {
        if (path.length) return;
        yield { kind: "directory" };
        yield file(0);
        yield file(1600);
      },
    };
  };
  vi.stubGlobal("navigator", { storage: { getDirectory } });
  const install = vi.fn(async () => {
    if (elapsed < 1600 || held) throw busy;
    return dummyPool;
  });
  const sqlite = { oo1: { DB: DummyDb }, installOpfsSAHPoolVfs: install };
  const options = {
    name,
    directory: `/${name}/test`,
    initialCapacity: 6,
    sleep: async (ms: number) => {
      expect(held).toBe(0);
      elapsed += ms;
    },
  };
  try {
    await expect(installOpfsSahPool(sqlite, options)).resolves.toBe(dummyPool);
    expect(install).toHaveBeenCalledTimes(1);
    expect(held).toBe(0);
    elapsed = 0;
    await expect(installOpfsSahPool(sqlite, { ...options, tries: 2 })).rejects.toBe(busy);
    expect(install).toHaveBeenCalledTimes(1);
    expect(held).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a missing pool can be created, but denied access never initializes a replacement", async () => {
  const denied = new DOMException("Permission denied", "NotAllowedError");
  const getDirectoryHandle = vi
    .fn()
    .mockRejectedValueOnce(new DOMException("No such directory", "NotFoundError"))
    .mockRejectedValue(denied);
  vi.stubGlobal("navigator", { storage: { getDirectory: async () => ({ getDirectoryHandle }) } });
  const install = vi.fn(async () => dummyPool);
  const sqlite = { oo1: { DB: DummyDb }, installOpfsSAHPoolVfs: install };
  const options = { name: "pol-records", directory: "/pol-records/test", initialCapacity: 10, sleep: vi.fn(async () => {}) };
  try {
    await expect(installOpfsSahPool(sqlite, options)).resolves.toBe(dummyPool);
    await expect(installOpfsSahPool(sqlite, options)).rejects.toBe(denied);
    expect(install).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledWith(expect.objectContaining({ clearOnInit: false }));
    expect(options.sleep).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("installOpfsSahPool fails immediately on permanent Safari OPFS errors and retries transient lock errors with forceReinitIfPreviouslyFailed", async () => {
  for (const permanent of [
    Object.assign(new Error("The operation is insecure."), { name: "SecurityError" }),
    Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }),
    new OpfsUnsupported("no SAH"),
    new Error("The local OPFS API is too old for opfs-sahpool"),
    new Error("Missing required OPFS APIs."),
  ]) {
    let calls = 0;
    let sleeps = 0;
    const sqlite3: WasmSqlite3Module = {
      oo1: { DB: DummyDb },
      async installOpfsSAHPoolVfs() {
        calls += 1;
        throw permanent;
      },
    };
    await expect(
      installOpfsSahPool(sqlite3, {
        name: "pol-sqlite",
        directory: "/pol-sqlite/test",
        initialCapacity: 6,
        sleep: async () => {
          sleeps += 1;
        },
      }),
    ).rejects.toThrow();
    expect(calls).toBe(1);
    expect(sleeps).toBe(0);
  }

  const seenForceReinit: (boolean | undefined)[] = [];
  let transientCalls = 0;
  let transientSleeps = 0;
  const transientSqlite: WasmSqlite3Module = {
    oo1: { DB: DummyDb },
    async installOpfsSAHPoolVfs(opts) {
      transientCalls += 1;
      seenForceReinit.push(opts.forceReinitIfPreviouslyFailed);
      if (transientCalls < 3) {
        throw Object.assign(new Error("handle locked"), { name: "NoModificationAllowedError" });
      }
      return dummyPool;
    },
  };
  const pool = await installOpfsSahPool(transientSqlite, {
    name: "pol-sqlite",
    directory: "/pol-sqlite/test",
    initialCapacity: 6,
    sleep: async () => {
      transientSleeps += 1;
    },
  });
  expect(pool).toBe(dummyPool);
  expect(transientCalls).toBe(3);
  expect(transientSleeps).toBe(2);
  expect(seenForceReinit).toEqual([true, true, true]);
});

test("rapid freeze followed by resume waits for worker teardown before re-electing instead of racing its own lock", async () => {
  const world = await opfsWorld();
  try {
    const page = new Page();
    const baseEnv = world.env(page);
    const makeBaseWorker = baseEnv.createWorker;
    if (!makeBaseWorker) throw new Error("missing worker factory");
    const slowCloseEnv = {
      ...baseEnv,
      helloMs: 80,
      createWorker: () => {
        const inner = makeBaseWorker();
        return {
          get onmessage() {
            return inner.onmessage;
          },
          set onmessage(fn) {
            inner.onmessage = fn;
          },
          get onerror() {
            return inner.onerror;
          },
          set onerror(fn) {
            inner.onerror = fn;
          },
          postMessage(msg: Parameters<typeof inner.postMessage>[0]) {
            if (msg.kind === "close") {
              setTimeout(() => inner.postMessage(msg), 220);
              return;
            }
            inner.postMessage(msg);
          },
          terminate() {
            inner.terminate();
          },
        };
      },
    };
    const db = new OpfsRecordDb("pol-records:rapid-resume", slowCloseEnv);
    await db.ready();
    expect(db.leads()).toBe(true);

    page.freeze();
    page.resume();
    await db.ready();
    expect(db.leads()).toBe(true);
    expect((await db.open()).sets).toEqual([]);
    await db.closeAsync();
  } finally {
    world.dispose();
  }
});

test("openKeyringKv mirrors OPFS mutations to IndexedDB for frozen-tab failover and reconciles degraded writes back to OPFS", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    const dbName = "pol-keys-mirror";
    const ernestDid = "did:zu:ernest";
    const bobDid = "did:zu:bob";
    const ernestHeld = { did: ernestDid, secret: randomSecretKey(), saved: 100, used: 100 };
    const bobHeld = { did: bobDid, secret: randomSecretKey(), saved: 200, used: 200 };

    const primary = openKeyringKv("auto", dbName, { opfs: world.auxEnv(new Page()) });
    await primary.batch?.(
      [
        [`account:${ernestDid}`, encodeHeld(ernestHeld)],
        ["current", encode(ernestDid)],
      ],
      [],
    );
    await primary.closeAsync();

    let releaseFrozen!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbName}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbName}`)).toBe(true));

    const degraded = openKeyringKv("auto", dbName, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    expect(degraded.degraded()).toBe(false);
    const curOnFallback = await degraded.get("current");
    expect(degraded.degraded()).toBe(true);
    expect(curOnFallback ? decode(curOnFallback) : undefined).toBe(ernestDid);
    const accOnFallback = await degraded.get(`account:${ernestDid}`);
    expect(accOnFallback ? decodeHeld(accOnFallback) : undefined).toEqual(ernestHeld);
    expect(await degraded.get("idb_dirty")).toBeUndefined();

    await degraded.batch?.(
      [
        [`account:${bobDid}`, encodeHeld(bobHeld)],
        ["current", encode(bobDid)],
      ],
      [],
    );
    expect((await degraded.entries()).map(([k]) => k)).toEqual([`account:${bobDid}`, `account:${ernestDid}`, "current"].sort());
    await degraded.closeAsync();
    releaseFrozen();
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbName}`)).toBe(false));

    const recovered = openKeyringKv("auto", dbName, { opfs: world.auxEnv(new Page()) });
    const curAfterRecover = await recovered.get("current");
    expect(recovered.degraded()).toBe(false);
    expect(curAfterRecover ? decode(curAfterRecover) : undefined).toBe(bobDid);
    const entriesAfterRecover = await recovered.entries();
    expect(entriesAfterRecover.map(([k]) => k)).toEqual([`account:${bobDid}`, `account:${ernestDid}`, "current"].sort());
    await recovered.closeAsync();

    let releaseFrozen2!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbName}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen2 = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbName}`)).toBe(true));
    const degradedSignOut = openKeyringKv("auto", dbName, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    await degradedSignOut.delete("current");
    expect(degradedSignOut.degraded()).toBe(true);
    await degradedSignOut.closeAsync();
    releaseFrozen2();
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbName}`)).toBe(false));

    const recoveredSignedOut = openKeyringKv("auto", dbName, { opfs: world.auxEnv(new Page()) });
    expect(await recoveredSignedOut.get("current")).toBeUndefined();
    expect((await recoveredSignedOut.entries()).map(([k]) => k)).toEqual([`account:${bobDid}`, `account:${ernestDid}`].sort());
    await recoveredSignedOut.closeAsync();

    world.unsupported = true;
    const permUnsupported = openKeyringKv("auto", `${dbName}-unsupported`, { opfs: world.auxEnv(new Page()) });
    expect(await permUnsupported.get("current")).toBeUndefined();
    expect(permUnsupported.degraded()).toBe(false);
    await permUnsupported.closeAsync();

    world.unsupported = false;
    const secBase = world.auxEnv(new Page());
    for (const permMessage of [
      "SecurityError: The operation is insecure.",
      "Error: The local OPFS API is too old for opfs-sahpool",
      "NotSupportedError: OPFS unsupported",
      "QuotaExceededError: disk quota exceeded",
    ]) {
      const permWorker = openKeyringKv("auto", `${dbName}-${permMessage.slice(0, 8)}`, {
        opfs: {
          ...secBase,
          createWorker: () => ({
            onmessage: null,
            onerror: null,
            postMessage() {
              queueMicrotask(() => {
                this.onmessage?.(
                  new MessageEvent<AuxWorkerResponse>("message", {
                    data: { kind: "init-error", reason: "failed", message: permMessage },
                  }),
                );
              });
            },
            terminate() {},
          }),
        },
      });
      expect(await permWorker.get("current")).toBeUndefined();
      expect(permWorker.degraded()).toBe(false);
      await permWorker.closeAsync();
    }
  } finally {
    world.dispose();
  }
});

test("recovery boot does not clobber concurrent degraded IndexedDB writes or stale follower snapshots", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    const alice = "did:zu:alice";
    const bob = "did:zu:bob";

    const dbRaceDegraded = "pol-keys-race-degraded";
    const primary = openKeyringKv("auto", dbRaceDegraded, { opfs: world.auxEnv(new Page()) });
    await primary.batch?.(
      [
        [`account:${alice}`, encodeHeld({ did: alice, secret: randomSecretKey(), saved: 100, used: 100 })],
        ["current", encode(alice)],
      ],
      [],
    );
    await primary.closeAsync();

    let releaseFrozen1!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbRaceDegraded}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen1 = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbRaceDegraded}`)).toBe(true));

    const degraded1 = openKeyringKv("auto", dbRaceDegraded, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    const degraded1Cur = await degraded1.get("current");
    expect(degraded1Cur ? decode(degraded1Cur) : undefined).toBe(alice);
    expect(degraded1.degraded()).toBe(true);

    releaseFrozen1();
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbRaceDegraded}`)).toBe(false));

    let injected1 = false;
    const restore1 = wrapFakeOpen(world.idb, (name, _version, orig) => {
      if (!injected1 && name === `pol:${dbRaceDegraded}`) {
        injected1 = true;
        void degraded1.batch?.(
          [
            [`account:${bob}`, encodeHeld({ did: bob, secret: randomSecretKey(), saved: 200, used: 200 })],
            ["current", encode(bob)],
          ],
          [],
        );
      }
      return orig();
    });

    const recovering1 = openKeyringKv("auto", dbRaceDegraded, { opfs: world.auxEnv(new Page()) });
    await recovering1.get("current");
    restore1();
    await recovering1.closeAsync();
    await degraded1.closeAsync();

    const check1 = openKeyringKv("auto", dbRaceDegraded, { opfs: world.auxEnv(new Page()) });
    const currentAfter1 = await check1.get("current");
    await check1.closeAsync();
    expect(currentAfter1 ? decode(currentAfter1) : undefined).toBe(bob);

    const dbFollower = "pol-keys-race-follower";
    const seed = openKeyringKv("auto", dbFollower, { opfs: world.auxEnv(new Page()) });
    await seed.batch?.(
      [
        [`account:${alice}`, encodeHeld({ did: alice, secret: randomSecretKey(), saved: 100, used: 100 })],
        ["current", encode(alice)],
      ],
      [],
    );
    await seed.closeAsync();

    let delayedLeaderOpen = false;
    const restoreFollower = wrapFakeOpen(world.idb, (name, _version, orig) => {
      const req = orig();
      if (name === `pol:${dbFollower}` && !delayedLeaderOpen) {
        delayedLeaderOpen = true;
        let onSuccess: (() => void) | null = null;
        Object.defineProperty(req, "onsuccess", {
          get: () => onSuccess,
          set(fn: (() => void) | null) {
            onSuccess = fn
              ? () => {
                  setTimeout(() => fn(), 40);
                }
              : null;
          },
          configurable: true,
        });
      }
      return req;
    });

    const leader = openKeyringKv("auto", dbFollower, { opfs: world.auxEnv(new Page()) });
    const follower = openKeyringKv("auto", dbFollower, { opfs: world.auxEnv(new Page()) });
    const leaderRead = leader.get("current");
    await follower.put("current", encode(bob));
    await leaderRead;
    restoreFollower();
    await leader.closeAsync();
    await follower.closeAsync();

    let releaseFrozen2!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbFollower}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen2 = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbFollower}`)).toBe(true));
    const failover = openKeyringKv("auto", dbFollower, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    const failoverCur = await failover.get("current");
    await failover.closeAsync();
    releaseFrozen2();
    expect(failoverCur ? decode(failoverCur) : undefined).toBe(bob);

    const dbMoveRace = "pol-keys-move-race";
    const seedMove = openKeyringKv("auto", dbMoveRace, { opfs: world.auxEnv(new Page()) });
    await seedMove.batch?.(
      [
        [`account:${alice}`, encodeHeld({ did: alice, secret: randomSecretKey(), saved: 100, used: 100 })],
        ["current", encode(alice)],
      ],
      [],
    );
    await seedMove.closeAsync();

    let releaseFrozen3!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbMoveRace}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen3 = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbMoveRace}`)).toBe(true));

    const degradedMove = openKeyringKv("auto", dbMoveRace, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    await degradedMove.put("current", encode(alice));
    releaseFrozen3();
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbMoveRace}`)).toBe(false));

    let injectedConcurrentWrite = false;
    let readonlyCountDuringMove = 0;
    let moveOpenCalls = 0;
    const restoreMove = wrapFakeOpen(world.idb, (name, _version, orig) => {
      const req = orig();
      if (name === `pol:${dbMoveRace}` && ++moveOpenCalls === 1 && isFakeDbHandle(req.result)) {
        const db = req.result;
        const origTx = db.transaction.bind(db);
        db.transaction = (stores, mode) => {
          if (mode === "readonly") readonlyCountDuringMove += 1;
          if (mode === "readwrite" && !injectedConcurrentWrite) {
            injectedConcurrentWrite = true;
            void degradedMove.batch?.(
              [
                [`account:${bob}`, encodeHeld({ did: bob, secret: randomSecretKey(), saved: 200, used: 200 })],
                ["current", encode(bob)],
              ],
              [],
            );
          }
          return origTx(stores, mode);
        };
      }
      return req;
    });

    const recoveringMove = openKeyringKv("auto", dbMoveRace, { opfs: world.auxEnv(new Page()) });
    await recoveringMove.get("current");
    restoreMove();
    await recoveringMove.closeAsync();
    await degradedMove.closeAsync();
    expect(readonlyCountDuringMove).toBe(0);

    const checkMove = openKeyringKv("auto", dbMoveRace, { opfs: world.auxEnv(new Page()) });
    const curMove = await checkMove.get("current");
    await checkMove.closeAsync();
    expect(curMove ? decode(curMove) : undefined).toBe(bob);
  } finally {
    vi.unstubAllGlobals();
    world.dispose();
  }
});

test("unfrozen Safari leader reconciles idb_dirty before mutating and empty visitor sessions never create IndexedDB", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    expect(world.idb.has("pol")).toBe(false);
    const kvOpfsEmpty = openKeyringKv("auto", KEYRING_DB, { opfs: world.auxEnv(new Page()) });
    expect(await kvOpfsEmpty.get("current")).toBeUndefined();
    expect(await kvOpfsEmpty.entries()).toEqual([]);
    await kvOpfsEmpty.closeAsync();
    expect(world.idb.has("pol")).toBe(false);

    world.unsupported = true;
    const kvUnsupported = openKeyringKv("auto", KEYRING_DB, { opfs: world.auxEnv(new Page()) });
    expect(await kvUnsupported.get("current")).toBeUndefined();
    expect(await kvUnsupported.entries()).toEqual([]);
    await kvUnsupported.closeAsync();
    expect(world.idb.has("pol")).toBe(false);
    world.unsupported = false;

    const dbUnfreeze = "pol-keys-safari-unfreeze";
    const alice = "did:zu:alice";
    const bob = "did:zu:bob";
    const aliceHeld = { did: alice, secret: randomSecretKey(), saved: 100, used: 100 };
    const bobHeld = { did: bob, secret: randomSecretKey(), saved: 200, used: 200 };

    const tab1Page = new Page();
    const tab1 = openKeyringKv("auto", dbUnfreeze, { opfs: world.auxEnv(tab1Page) });
    await tab1.batch?.(
      [
        [`account:${alice}`, encodeHeld(aliceHeld)],
        ["current", encode(alice)],
      ],
      [],
    );

    tab1Page.hidden = true;
    const tab2 = openKeyringKv("auto", dbUnfreeze, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    await tab2.batch?.(
      [
        [`account:${bob}`, encodeHeld(bobHeld)],
        ["current", encode(bob)],
      ],
      [],
    );
    expect(tab2.degraded()).toBe(true);
    await tab2.closeAsync();

    tab1Page.hidden = false;
    await tab1.put(`account:${alice}`, encodeHeld({ ...aliceHeld, name: "alice" }));
    const curAfterTab1Write = await tab1.get("current");
    await tab1.closeAsync();

    const tab3 = openKeyringKv("auto", dbUnfreeze, { opfs: world.auxEnv(new Page()) });
    const curAfterRecover = await tab3.get("current");
    await tab3.closeAsync();

    expect(curAfterTab1Write ? decode(curAfterTab1Write) : undefined).toBe(bob);
    expect(curAfterRecover ? decode(curAfterRecover) : undefined).toBe(bob);
  } finally {
    vi.unstubAllGlobals();
    world.dispose();
  }
});

test("passthrough cleanup, raw non-DRISL bytes at 'current', and closeAsync draining of IDB transactions", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    const dbPassthrough = "pol-keys-passthrough";
    const kv1 = openKeyringKv("auto", dbPassthrough, { opfs: world.auxEnv(new Page()) });
    await kv1.put("probe", new Uint8Array([9, 8, 7]));
    await kv1.closeAsync();

    const store = world.auxStore(dbPassthrough);
    expect(store?.kind).toBe("keys");
    if (store?.kind === "keys") store.core.delete("probe");

    const kv2 = openKeyringKv("auto", dbPassthrough, { opfs: world.auxEnv(new Page()) });
    expect(await kv2.get("probe")).toBeUndefined();
    await kv2.closeAsync();

    let releaseFrozen1!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbPassthrough}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen1 = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbPassthrough}`)).toBe(true));

    const degradedPass = openKeyringKv("auto", dbPassthrough, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    await degradedPass.put("current", encode("did:zu:alice"));
    await degradedPass.closeAsync();
    releaseFrozen1();
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbPassthrough}`)).toBe(false));

    const kv3 = openKeyringKv("auto", dbPassthrough, { opfs: world.auxEnv(new Page()) });
    expect(await kv3.get("probe")).toBeUndefined();
    await kv3.closeAsync();

    const dbRaw = "pol-keys-raw-current";
    const kvRaw = openKeyringKv("auto", dbRaw, { opfs: world.auxEnv(new Page()) });
    await kvRaw.put("current", new Uint8Array([1, 2, 3]));
    await kvRaw.closeAsync();

    let releaseFrozen2!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbRaw}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen2 = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbRaw}`)).toBe(true));

    const degradedRaw = openKeyringKv("auto", dbRaw, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    expect(await degradedRaw.get("current")).toEqual(new Uint8Array([1, 2, 3]));
    await degradedRaw.closeAsync();
    releaseFrozen2();
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbRaw}`)).toBe(false));

    const dbCloseRace = "pol-keys-close-race";
    const alice = "did:zu:alice";
    const bob = "did:zu:bob";
    const seedClose = openKeyringKv("auto", dbCloseRace, { opfs: world.auxEnv(new Page()) });
    await seedClose.put("current", encode(alice));
    await seedClose.closeAsync();

    let idbTxStarted = 0;
    let idbTxFinished = 0;
    const restoreClose = wrapFakeOpen(world.idb, (name, _version, orig) => {
      const req = orig();
      if (name === `pol:${dbCloseRace}` && isFakeDbHandle(req.result)) {
        const db = req.result;
        const origTx = db.transaction.bind(db);
        db.transaction = (stores, mode) => {
          idbTxStarted += 1;
          const tx = origTx(stores, mode);
          let cb: (() => void) | null = null;
          Object.defineProperty(tx, "oncomplete", {
            get: () => cb,
            set(fn: (() => void) | null) {
              cb = fn
                ? () => {
                    setTimeout(() => {
                      idbTxFinished += 1;
                      fn();
                    }, 50);
                  }
                : null;
            },
            configurable: true,
          });
          return tx;
        };
      }
      return req;
    });

    const kvClose = openKeyringKv("auto", dbCloseRace, { opfs: world.auxEnv(new Page()) });
    const getP = kvClose.get("current").catch(() => undefined);
    await vi.waitFor(() => expect(idbTxStarted).toBeGreaterThan(0));
    await kvClose.closeAsync();
    const finishedAtCloseReturn = idbTxFinished;
    restoreClose();
    await getP;
    await new Promise<void>((r) => setTimeout(r, 80));
    expect(finishedAtCloseReturn).toBe(idbTxStarted);

    const dbPutRace = "pol-keys-close-put-race";
    const baseEnv = world.auxEnv(new Page());
    const makeBaseWorker = baseEnv.createWorker;
    if (!makeBaseWorker) throw new Error("missing worker factory");
    let closePromise: Promise<void> | undefined;
    let watchNextPut = false;
    const kvPutRace = openKeyringKv("auto", dbPutRace, {
      opfs: {
        ...baseEnv,
        createWorker: () => {
          const w = makeBaseWorker();
          const origPost = w.postMessage.bind(w);
          w.postMessage = (msg) => {
            if (watchNextPut && msg.kind === "rpc" && msg.op === "keys.put") {
              const prevOnMsg = w.onmessage;
              w.onmessage = (ev) => {
                prevOnMsg?.(ev);
                if (ev.data?.kind === "reply" && !closePromise) {
                  closePromise = kvPutRace.closeAsync();
                }
              };
            }
            origPost(msg);
          };
          return w;
        },
      },
    });
    await kvPutRace.put("current", encode(alice));

    watchNextPut = true;
    await kvPutRace.put("current", encode(bob));
    await closePromise;

    let releaseFrozen3!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbPutRace}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen3 = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbPutRace}`)).toBe(true));
    const degradedPut = openKeyringKv("auto", dbPutRace, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    const idbVal = await degradedPut.get("current");
    await degradedPut.closeAsync();
    releaseFrozen3();

    const opfsStore = world.auxStore(dbPutRace);
    const opfsVal = opfsStore?.kind === "keys" ? opfsStore.core.get("current") : undefined;
    expect(opfsVal ? decode(opfsVal) : undefined).toBe(bob);
    expect(idbVal ? decode(idbVal) : undefined).toBe(bob);
  } finally {
    vi.unstubAllGlobals();
    world.dispose();
  }
});

async function sealTestItem(key: CryptoKey, space: string, type: string, itemKey: string, value: { readonly n: string }): Promise<Sealed> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: utf8(`${space}\u0000${type}\u0000${itemKey}`).slice() },
      key,
      encode(value).slice(),
    ),
  );
  return { type, key: itemKey, iv, ciphertext };
}

async function unsealTestMap(key: CryptoKey, space: string, items: readonly Sealed[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const item of items) {
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: item.iv.slice(), additionalData: utf8(`${space}\u0000${item.type}\u0000${item.key}`).slice() },
      key,
      item.ciphertext.slice(),
    );
    const decoded = decode(new Uint8Array(plain)) as { readonly n: string };
    out[item.key] = decoded.n;
  }
  return out;
}

test("openDataDb('auto') defers worker creation, shares AES key across frozen-tab failover, and reconciles degraded writes and removals", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    const baseEnv = world.auxEnv(new Page());
    const makeBaseWorker = baseEnv.createWorker;
    if (!makeBaseWorker) throw new Error("missing worker factory");
    let spawns = 0;
    const countedEnv = {
      ...baseEnv,
      createWorker: () => {
        spawns += 1;
        return makeBaseWorker();
      },
    };

    const unused = openDataDb("auto", "pol-data:did:zu:unused:personal", { space: "personal", opfs: countedEnv });
    expect(spawns).toBe(0);
    unused.close();
    expect(spawns).toBe(0);
    expect(world.idb.has("pol-data:did:zu:unused:personal")).toBe(false);

    const empty = openDataDb("auto", "pol-data:did:zu:empty:personal", { space: "personal", opfs: countedEnv });
    await empty.key(() => globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
    expect(await empty.load()).toEqual([]);
    expect(spawns).toBe(1);
    empty.close();
    await vi.waitFor(() => expect(world.auxOpen("pol-data:did:zu:empty:personal")).toBe(0));
    expect(world.idb.has("pol-data:did:zu:empty:personal")).toBe(false);

    const dbName = "pol-data:did:zu:ernest:personal";
    const tab1 = openDataDb("auto", dbName, { space: "personal", opfs: world.auxEnv(new Page()) });
    const key1 = await tab1.key(() =>
      globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
    );
    await tab1.put(await sealTestItem(key1, "personal", "notes/draft", "k1", { n: "from-opfs-1" }));
    await tab1.put(await sealTestItem(key1, "personal", "notes/draft", "k2", { n: "from-opfs-2" }));
    tab1.close();
    await vi.waitFor(() => expect(world.auxOpen(dbName)).toBe(0));

    let releaseFrozen!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbName}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbName}`)).toBe(true));

    const degraded = openDataDb("auto", dbName, {
      space: "personal",
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    let generatedInFallback = false;
    const key2 = await degraded.key(async () => {
      generatedInFallback = true;
      return globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    });
    expect(generatedInFallback).toBe(false);
    const degradedInitial = await degraded.load();
    expect(await unsealTestMap(key2, "personal", degradedInitial)).toEqual({
      k1: "from-opfs-1",
      k2: "from-opfs-2",
    });

    await degraded.put(await sealTestItem(key2, "personal", "notes/draft", "k3", { n: "from-degraded" }));
    await degraded.remove("notes/draft", "k1");
    expect(degraded.degraded()).toBe(true);
    await degraded.closeAsync();
    releaseFrozen();
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbName}`)).toBe(false));

    const recovered = openDataDb("auto", dbName, { space: "personal", opfs: world.auxEnv(new Page()) });
    const recKey = await recovered.key(() => {
      throw new Error("recovered OPFS DataDb must keep original AES key");
    });
    expect(recovered.degraded()).toBe(false);
    const recItems = await recovered.load();
    expect(await unsealTestMap(recKey, "personal", recItems)).toEqual({
      k2: "from-opfs-2",
      k3: "from-degraded",
    });
    await recovered.closeAsync();
    await vi.waitFor(() => expect(world.auxOpen(dbName)).toBe(0));

    const dbStale = "pol-data:did:zu:stale:personal";
    const stalePage = new Page();
    const staleTab = openDataDb("auto", dbStale, { space: "personal", opfs: world.auxEnv(stalePage) });
    const staleKey = await staleTab.key(() =>
      globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
    );
    await staleTab.put(await sealTestItem(staleKey, "personal", "notes/draft", "s1", { n: "initial" }));

    stalePage.hidden = true;
    const degStale = openDataDb("auto", dbStale, {
      space: "personal",
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    const degStaleKey = await degStale.key(() => {
      throw new Error("degraded tab must reuse mirrored AES key");
    });
    await degStale.put(await sealTestItem(degStaleKey, "personal", "notes/draft", "s2", { n: "degraded-write" }));
    await degStale.remove("notes/draft", "s1");
    degStale.close();

    stalePage.hidden = false;
    await staleTab.put(await sealTestItem(staleKey, "personal", "notes/draft", "s3", { n: "after-unfreeze" }));
    staleTab.close();
    await vi.waitFor(() => expect(world.auxOpen(dbStale)).toBe(0));

    const verifyStale = openDataDb("auto", dbStale, { space: "personal", opfs: world.auxEnv(new Page()) });
    const verifyStaleKey = await verifyStale.key(() => {
      throw new Error("stale OPFS tab must keep original AES key");
    });
    expect(await unsealTestMap(verifyStaleKey, "personal", await verifyStale.load())).toEqual({
      s2: "degraded-write",
      s3: "after-unfreeze",
    });
    verifyStale.close();
    await vi.waitFor(() => expect(world.auxOpen(dbStale)).toBe(0));

    const dbCold = "pol-data:did:zu:cold:personal";
    const coldTab = openDataDb("auto", dbCold, { space: "personal", opfs: world.auxEnv(new Page()) });
    await coldTab.key(() => globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
    expect(await coldTab.load()).toEqual([]);
    coldTab.close();
    await vi.waitFor(() => expect(world.auxOpen(dbCold)).toBe(0));
    expect(world.idb.has(dbCold)).toBe(false);

    let releaseColdFrozen!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbCold}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseColdFrozen = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbCold}`)).toBe(true));

    const coldDegraded = openDataDb("auto", dbCold, {
      space: "personal",
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    const coldFallbackKey = await coldDegraded.key(() =>
      globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
    );
    await coldDegraded.put(await sealTestItem(coldFallbackKey, "personal", "notes/draft", "c1", { n: "cold-degraded" }));
    coldDegraded.close();
    releaseColdFrozen();
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbCold}`)).toBe(false));

    const coldRecovered = openDataDb("auto", dbCold, { space: "personal", opfs: world.auxEnv(new Page()) });
    const coldRecKey = await coldRecovered.key(() => {
      throw new Error("cold recovery must keep OPFS AES key");
    });
    expect(await unsealTestMap(coldRecKey, "personal", await coldRecovered.load())).toEqual({
      c1: "cold-degraded",
    });
    await coldRecovered.closeAsync();
    await vi.waitFor(() => expect(world.auxOpen(dbCold)).toBe(0));

    world.unsupported = true;
    const permData = openDataDb("auto", "pol-data:did:zu:perm:personal", { space: "personal", opfs: world.auxEnv(new Page()) });
    await permData.key(() => globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
    expect(permData.degraded()).toBe(false);
    await permData.closeAsync();
    world.unsupported = false;
  } finally {
    vi.unstubAllGlobals();
    world.dispose();
  }
});

test("openFileDb('auto') reconciles degraded pending-blob writes into OpfsFileDb on recovery and cleans IDB", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    const dbName = "pol-files:did:zu:ernest";
    const opfsBytes = utf8("from-opfs");
    const opfsFile: StoredFile = {
      cid: blobRef(opfsBytes, "text/plain").ref.toString(),
      size: opfsBytes.byteLength,
      type: "text/plain",
      sentOrigins: ["https://city.one"],
    };

    const tab1 = openFileDb("auto", dbName, { opfs: world.auxEnv(new Page()) });
    await tab1.put(opfsFile, opfsBytes);
    expect(world.idb.has(dbName)).toBe(false);
    tab1.close();
    await vi.waitFor(() => expect(world.auxOpen(dbName)).toBe(0));

    let releaseFrozen!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbName}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbName}`)).toBe(true));

    const degraded = openFileDb("auto", dbName, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    const degBytes = utf8("pending-during-failover");
    const degFile: StoredFile = {
      cid: blobRef(degBytes, "text/plain").ref.toString(),
      size: degBytes.byteLength,
      type: "text/plain",
      delivery: "pending",
      queued: 500,
      targetOrigins: ["https://city.one"],
    };
    await degraded.put(degFile, degBytes);
    const updatedDegFile: StoredFile = { ...degFile, queued: 450, targetOrigins: ["https://city.one", "https://city.two"] };
    await degraded.update(updatedDegFile);
    expect(degraded.degraded()).toBe(true);
    expect(await degraded.load()).toEqual([updatedDegFile]);
    expect(await degraded.file("__idb_dirty__")).toBeUndefined();
    await degraded.closeAsync();
    releaseFrozen();
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbName}`)).toBe(false));

    const recovered = openFileDb("auto", dbName, { opfs: world.auxEnv(new Page()) });
    const recoveredFiles = await recovered.load();
    expect(recovered.degraded()).toBe(false);
    expect(recoveredFiles.map((f) => f.cid).sort()).toEqual([opfsFile.cid, degFile.cid].sort());
    expect(await recovered.bytes(degFile.cid)).toEqual(degBytes);
    expect(await recovered.file(degFile.cid)).toEqual(updatedDegFile);
    await recovered.closeAsync();
    await vi.waitFor(() => expect(world.auxOpen(dbName)).toBe(0));

    const idbCheck = new IndexedFileDb(dbName);
    expect(await idbCheck.load()).toEqual([]);
    expect(await idbCheck.bytes(degFile.cid)).toBeUndefined();
    idbCheck.close();

    const dbStale = "pol-files:did:zu:stale";
    const stalePage = new Page();
    const staleTab = openFileDb("auto", dbStale, { opfs: world.auxEnv(stalePage) });
    const b1 = utf8("file-1");
    const f1: StoredFile = { cid: blobRef(b1, "text/plain").ref.toString(), size: b1.byteLength, type: "text/plain" };
    await staleTab.put(f1, b1);
    const watched: string[] = [];
    const unwatch = staleTab.watch((cid) => watched.push(cid));

    stalePage.hidden = true;
    const deg2 = openFileDb("auto", dbStale, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    const b2 = utf8("file-2-pending");
    const f2: StoredFile = {
      cid: blobRef(b2, "text/plain").ref.toString(),
      size: b2.byteLength,
      type: "text/plain",
      delivery: "pending",
      queued: 600,
    };
    await deg2.put(f2, b2);
    deg2.close();

    stalePage.hidden = false;
    const staleLoaded = await staleTab.load();
    expect(staleLoaded.map((f) => f.cid).sort()).toEqual([f1.cid, f2.cid].sort());
    expect(await staleTab.bytes(f2.cid)).toEqual(b2);
    expect(watched).toContain(f2.cid);
    unwatch();
    await staleTab.closeAsync();
    await vi.waitFor(() => expect(world.auxOpen(dbStale)).toBe(0));

    world.unsupported = true;
    const permFiles = openFileDb("auto", "pol-files:did:zu:perm", { opfs: world.auxEnv(new Page()) });
    expect(await permFiles.load()).toEqual([]);
    expect(permFiles.degraded()).toBe(false);
    await permFiles.closeAsync();
    world.unsupported = false;
  } finally {
    vi.unstubAllGlobals();
    world.dispose();
  }
});

test("openKeyringKv marks wrapped worker busy-handle ('not allowed') and transient chunk TypeError failures as degraded", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    const base = world.auxEnv(new Page());
    for (const [idx, message] of [
      "NoModificationAllowedError: Modifications are not allowed for this document",
      "InvalidStateError: The object is in an invalid state.",
      "TypeError: Failed to fetch dynamically imported module",
    ].entries()) {
      const kv = openKeyringKv("auto", `pol-keys-busy-${idx}`, {
        opfs: {
          ...base,
          createWorker: () => ({
            onmessage: null,
            onerror: null,
            postMessage() {
              queueMicrotask(() => {
                this.onmessage?.(
                  new MessageEvent<AuxWorkerResponse>("message", {
                    data: { kind: "init-error", reason: "failed", message },
                  }),
                );
              });
            },
            terminate() {},
          }),
        },
      });
      expect(await kv.entries()).toEqual([]);
      expect(kv.degraded()).toBe(true);
      await kv.closeAsync();
    }
  } finally {
    vi.unstubAllGlobals();
    world.dispose();
  }
});

test("openKeyringKv recovers IndexedDB mirror when OPFS keyring opens empty without explicit clear and retains idb_dirty across aborted replace", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    const dbName = "pol-keys-recover-mirror";
    const ernestDid = "did:zu:ernest";
    const ernestHeld = { did: ernestDid, secret: randomSecretKey(), saved: 100, used: 100 };

    const emptyFirst = openKeyringKv("auto", dbName, { opfs: world.auxEnv(new Page()) });
    expect(await emptyFirst.entries()).toEqual([]);
    await emptyFirst.closeAsync();
    await vi.waitFor(() => expect(world.auxOpen(dbName)).toBe(0));

    const directIdb = openKeyringKv("indexeddb", dbName);
    await directIdb.batch?.(
      [
        [`account:${ernestDid}`, encodeHeld(ernestHeld)],
        ["current", encode(ernestDid)],
      ],
      [],
    );
    await directIdb.closeAsync();

    const reopened = openKeyringKv("auto", dbName, { opfs: world.auxEnv(new Page()) });
    const cur = await reopened.get("current");
    expect(cur ? decode(cur) : undefined).toBe(ernestDid);
    const acc = await reopened.get(`account:${ernestDid}`);
    expect(acc ? decodeHeld(acc) : undefined).toEqual(ernestHeld);
    await reopened.closeAsync();
    await vi.waitFor(() => expect(world.auxOpen(dbName)).toBe(0));

    const dbDirty = "pol-keys-dirty-abort";
    const bobDid = "did:zu:bob";
    const bobHeld = { did: bobDid, secret: randomSecretKey(), saved: 200, used: 200 };
    const tab1Page = new Page();
    const baseEnv = world.auxEnv(tab1Page);
    const makeBaseWorker = baseEnv.createWorker;
    if (!makeBaseWorker) throw new Error("missing worker factory");
    let failNextReplace = false;
    const tab1 = openKeyringKv("auto", dbDirty, {
      opfs: {
        ...baseEnv,
        createWorker: () => {
          const inner = makeBaseWorker();
          return {
            get onmessage() {
              return inner.onmessage;
            },
            set onmessage(fn) {
              inner.onmessage = fn;
            },
            get onerror() {
              return inner.onerror;
            },
            set onerror(fn) {
              inner.onerror = fn;
            },
            postMessage(msg) {
              if (failNextReplace && msg.kind === "rpc" && (msg.op === "keys.replace" || msg.op === "keys.batch")) {
                failNextReplace = false;
                queueMicrotask(() => {
                  inner.onmessage?.(
                    new MessageEvent<AuxWorkerResponse>("message", {
                      data: { kind: "reply", id: msg.id, ok: false, message: "simulated reload abort" },
                    }),
                  );
                });
                return;
              }
              inner.postMessage(msg);
            },
            terminate() {
              inner.terminate();
            },
          };
        },
      },
    });
    await tab1.batch?.(
      [
        [`account:${ernestDid}`, encodeHeld(ernestHeld)],
        ["current", encode(ernestDid)],
      ],
      [],
    );

    tab1Page.hidden = true;
    const degraded = openKeyringKv("auto", dbDirty, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    await degraded.batch?.(
      [
        [`account:${bobDid}`, encodeHeld(bobHeld)],
        ["current", encode(bobDid)],
      ],
      [],
    );
    await degraded.closeAsync();

    tab1Page.hidden = false;
    failNextReplace = true;
    await expect(tab1.get("current")).rejects.toThrow(/simulated reload abort/);
    await tab1.closeAsync();
    await vi.waitFor(() => expect(world.auxOpen(dbDirty)).toBe(0));

    const nextBoot = openKeyringKv("auto", dbDirty, { opfs: world.auxEnv(new Page()) });
    const afterAbort = await nextBoot.get("current");
    expect(afterAbort ? decode(afterAbort) : undefined).toBe(bobDid);
    await nextBoot.closeAsync();
  } finally {
    vi.unstubAllGlobals();
    world.dispose();
  }
});

test("standby promotion during outgoing lock handoff extends awaitLeader past helloMs and Cordis fiber.dispose awaits OPFS worker release", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    const recName = "pol-records:standby-handoff";
    const auxName = "pol-keys-standby-handoff";
    const baseRecEnv = world.env(new Page());
    const baseAuxEnv = world.auxEnv(new Page());
    const makeRecWorker = baseRecEnv.createWorker;
    const makeAuxWorker = baseAuxEnv.createWorker;
    if (!makeRecWorker || !makeAuxWorker) throw new Error("missing worker factory");

    let releaseOutgoingRec!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${recName}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseOutgoingRec = r;
        }),
    );
    let releaseOutgoingAux!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${auxName}`,
      {},
      () =>
        new Promise<void>((r) => {
          releaseOutgoingAux = r;
        }),
    );
    await vi.waitFor(() => {
      expect(world.locks.held(`pol-opfs-lock:${recName}`)).toBe(true);
      expect(world.locks.held(`pol-opfs-lock:${auxName}`)).toBe(true);
    });

    setTimeout(() => {
      releaseOutgoingRec();
      releaseOutgoingAux();
    }, 20);

    const slowBootRecEnv = {
      ...baseRecEnv,
      helloMs: 60,
      startMs: 3_000,
      createWorker: () => {
        const inner = makeRecWorker();
        const origPost = inner.postMessage.bind(inner);
        inner.postMessage = (msg) => {
          if (msg.kind === "init") {
            setTimeout(() => origPost(msg), 180);
            return;
          }
          origPost(msg);
        };
        return inner;
      },
    };
    const slowBootAuxEnv = {
      ...baseAuxEnv,
      helloMs: 60,
      startMs: 3_000,
      createWorker: () => {
        const inner = makeAuxWorker();
        const origPost = inner.postMessage.bind(inner);
        inner.postMessage = (msg) => {
          if (msg.kind === "init") {
            setTimeout(() => origPost(msg), 180);
            return;
          }
          origPost(msg);
        };
        return inner;
      },
    };

    const [chosenRec, promotedKv] = await Promise.all([
      chooseRecordDb("auto", recName, { startMs: 3_000, keepIndexedDbDays: 30, opfs: slowBootRecEnv }),
      (async () => {
        const kv = openKeyringKv("auto", auxName, { opfs: slowBootAuxEnv });
        await kv.put("probe", new Uint8Array([42]));
        return kv;
      })(),
    ]);

    expect(chosenRec.backend).toBe("opfs");
    expect(promotedKv.degraded()).toBe(false);
    expect(await promotedKv.get("probe")).toEqual(new Uint8Array([42]));
    await (chosenRec.db as OpfsRecordDb).closeAsync();
    await promotedKv.closeAsync();

    const slowCloseAuxEnv = {
      ...baseAuxEnv,
      createWorker: () => {
        const inner = makeAuxWorker();
        const origPost = inner.postMessage.bind(inner);
        inner.postMessage = (msg) => {
          if (msg.kind === "close") {
            setTimeout(() => origPost(msg), 120);
            return;
          }
          origPost(msg);
        };
        return inner;
      },
    };
    const slowCloseRecEnv = {
      ...baseRecEnv,
      createWorker: () => {
        const inner = makeRecWorker();
        const origPost = inner.postMessage.bind(inner);
        inner.postMessage = (msg) => {
          if (msg.kind === "close") {
            setTimeout(() => origPost(msg), 120);
            return;
          }
          origPost(msg);
        };
        return inner;
      },
    };

    const root = new Context();
    const didName = "pol-records:did:zu:cordis-reload";
    const dataName = "pol-data:did:zu:cordis-reload";
    const filesName = "pol-files:did:zu:cordis-reload";

    root.provide("link", {
      origin: "",
      state: () => "down",
      send: async () => new Response(null, { status: 503 }),
    });
    root.on("keys/keyring", () => undefined);
    root.on("store/db", (name) => new OpfsRecordDb(name, slowCloseRecEnv));
    root.on("data/db", (name) => openDataDb("auto", name, { space: "personal", opfs: slowCloseAuxEnv }));
    root.on("files/db", (name) => openFileDb("auto", name, { opfs: slowCloseAuxEnv }));

    const kvForKeys = openKeyringKv("auto", "pol-keys-cordis-reload", { opfs: slowCloseAuxEnv });
    const BoundKeys = keyServiceWithKeyring(kvForKeys);
    const keysFiber = await root.plugin(BoundKeys, { sensitive: [] });
    await kvForKeys.put("current", new Uint8Array([7]));

    const storeFiber = await root.plugin(RecordClient, {
      directory: "http://127.0.0.1:0",
      dev: true,
      keep: "auto",
      name: didName,
    });
    const dataFiber = await root.plugin(DataService, {
      keep: "auto",
      name: dataName,
      space: "personal",
      attachToPod: false,
    });
    const filesFiber = await root.plugin(FileService, {
      keep: "auto",
      name: filesName,
    });

    await root.get("store")?.ready();
    const granted = root.intercept("data", { read: ["draft"], write: ["draft"] }).intercept("files", {
      read: ["text/plain"],
      write: ["text/plain"],
    });
    await granted.get("data")?.write("draft", "k1", { ok: true });
    const sampleBytes = utf8("cordis-file");
    const kept = await granted.get("files")?.put(sampleBytes, "text/plain");
    expect(kept?.ref).toBeDefined();

    expect(world.locks.held("pol-opfs-lock:pol-keys-cordis-reload")).toBe(true);
    expect(world.locks.held(`pol-opfs-lock:${didName}`)).toBe(true);
    expect(world.locks.held(`pol-opfs-lock:${dataName}:personal`)).toBe(true);
    expect(world.locks.held(`pol-opfs-lock:${filesName}`)).toBe(true);

    await Promise.all([filesFiber.dispose(), dataFiber.dispose(), storeFiber.dispose(), keysFiber.dispose()]);

    expect(world.locks.held("pol-opfs-lock:pol-keys-cordis-reload")).toBe(false);
    expect(world.locks.held(`pol-opfs-lock:${didName}`)).toBe(false);
    expect(world.locks.held(`pol-opfs-lock:${dataName}:personal`)).toBe(false);
    expect(world.locks.held(`pol-opfs-lock:${filesName}`)).toBe(false);

    const kvReload = openKeyringKv("auto", "pol-keys-cordis-reload", { opfs: slowCloseAuxEnv });
    const keysReload = await root.plugin(keyServiceWithKeyring(kvReload), { sensitive: [] });
    const dataReload = await root.plugin(DataService, {
      keep: "auto",
      name: dataName,
      space: "personal",
      attachToPod: false,
    });
    const filesReload = await root.plugin(FileService, {
      keep: "auto",
      name: filesName,
    });
    expect(await kvReload.get("current")).toEqual(new Uint8Array([7]));
    expect(kvReload.degraded()).toBe(false);
    expect(await granted.get("data")?.read("draft")).toEqual([{ key: "k1", value: { ok: true } }]);
    expect(kept ? await granted.get("files")?.read(kept.ref.ref.toString()) : undefined).toEqual(sampleBytes);
    await Promise.all([filesReload.dispose(), dataReload.dispose(), keysReload.dispose()]);
    await root.fiber.dispose();

    let releaseFailRec!: () => void;
    void world.locks.request(
      "pol-opfs-lock:pol-records:standby-fail",
      {},
      () =>
        new Promise<void>((r) => {
          releaseFailRec = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held("pol-opfs-lock:pol-records:standby-fail")).toBe(true));
    setTimeout(() => releaseFailRec(), 20);
    const tFail = Date.now();
    const failChoice = await chooseRecordDb("auto", "pol-records:standby-fail", {
      startMs: 10_000,
      keepIndexedDbDays: 30,
      opfs: {
        ...baseRecEnv,
        helloMs: 80,
        createWorker: () => ({
          onmessage: null,
          onerror: null,
          postMessage() {
            queueMicrotask(() => {
              this.onmessage?.(
                new MessageEvent("message", {
                  data: { kind: "init-error", reason: "unsupported", message: "SecurityError: The operation is insecure." },
                }),
              );
            });
          },
          terminate() {},
        }),
      },
    });
    expect(failChoice.backend).toBe("indexeddb");
    expect(Date.now() - tFail).toBeLessThan(2_000);
    failChoice.db.close();
  } finally {
    vi.unstubAllGlobals();
    world.dispose();
  }
});
