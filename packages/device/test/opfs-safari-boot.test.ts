import { decodeHeld, encodeHeld } from "@pol/contract/identity";
import { decode, encode, randomSecretKey } from "@pol/zu";
import { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { keyServiceWithKeyring } from "../src/keys.ts";
import { OpfsAuxClient, openKeyringKv } from "../src/opfs-aux.ts";
import { OpfsRecordDb } from "../src/opfs-db.ts";
import { OpfsUnsupported } from "../src/opfs-serve.ts";
import { chooseRecordDb } from "../src/record-db.ts";
import { KEYRING_DB } from "../src/sqlite-aux.ts";
import { installOpfsSahPool, type WasmOpfsPool, type WasmSqlite3Module } from "../src/wasm-sqlite.ts";
import { opfsWorld, Page } from "./opfs-world.ts";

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
    await ctx.plugin(BoundKeys, { sensitive: [] });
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

test("installOpfsSahPool fails immediately on permanent Safari OPFS errors and retries transient lock errors with forceReinitIfPreviouslyFailed", async () => {
  const DummyDb: WasmSqlite3Module["oo1"]["DB"] = class {
    exec(): void {}
    prepare(): ReturnType<InstanceType<WasmSqlite3Module["oo1"]["DB"]>["prepare"]> {
      throw new Error("unused");
    }
    close(): void {}
  };
  const dummyPool: WasmOpfsPool = { pauseVfs: () => undefined, unlink: () => true };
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
    const permSecurity = openKeyringKv("auto", `${dbName}-security`, {
      opfs: {
        ...secBase,
        createWorker: () => ({
          onmessage: null,
          onerror: null,
          postMessage() {
            queueMicrotask(() => {
              this.onmessage?.({
                data: { kind: "init-error", reason: "failed", message: "SecurityError: The operation is insecure." },
              } as MessageEvent);
            });
          },
          terminate() {},
        }),
      },
    });
    expect(await permSecurity.get("current")).toBeUndefined();
    expect(permSecurity.degraded()).toBe(false);
    await permSecurity.closeAsync();
  } finally {
    world.dispose();
  }
});
