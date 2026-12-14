import { guarded } from "@pol/boot/sandbox";
import { encode, recordCid, utf8 } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { CheckpointOpfs } from "../src/checkpoint-opfs.ts";
import {
  chooseRecordDb,
  DataService,
  KeyService,
  LinkService,
  OpfsAuxClient,
  OpfsDataDb,
  OpfsDidStore,
  OpfsRecordDb,
  openDataDb,
  openKeyringKv,
  RecordClient,
  selfKey,
} from "../src/index.ts";
import { columnsOf } from "../src/record-db.ts";
import { FakeKeyRange } from "./fake-idb.ts";
import { opfsWorld, Page } from "./opfs-world.ts";
import { ALICE, alice, CITY, LINK, make, T } from "./rig.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  vi.unstubAllGlobals();
});

test("standby promotion switches from helloMs to startMs once the lock is acquired instead of degrading to IndexedDB", async () => {
  const world = await opfsWorld();
  try {
    vi.stubGlobal("indexedDB", world.idb);
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);
    const dbName = "pol-records:standby-budget";
    let releaseOutgoing!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbName}`,
      { ifAvailable: true },
      () =>
        new Promise<void>((resolve) => {
          releaseOutgoing = resolve;
        }),
    );
    setTimeout(() => releaseOutgoing(), 20);

    const pageB = new Page();
    const baseEnvB = world.env(pageB);
    const makeBaseWorker = baseEnvB.createWorker;
    if (!makeBaseWorker) throw new Error("missing worker factory");

    const chosenB = await chooseRecordDb("auto", dbName, {
      startMs: 2_000,
      keepIndexedDbDays: 30,
      opfs: {
        ...baseEnvB,
        helloMs: 70,
        startMs: 2_000,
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
              if (msg.kind === "init") {
                setTimeout(() => inner.postMessage(msg), 160);
                return;
              }
              inner.postMessage(msg);
            },
            terminate: () => inner.terminate(),
          };
        },
      },
    });
    expect(chosenB.backend).toBe("opfs");
    chosenB.db.close();
  } finally {
    world.dispose();
  }
});

test("backgrounding a tab during initial OPFS worker startup yields the lock without degrading the tab to IndexedDB", async () => {
  const world = await opfsWorld();
  try {
    vi.stubGlobal("indexedDB", world.idb);
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);
    const page = new Page();
    const baseEnv = world.env(page);
    const makeBaseWorker = baseEnv.createWorker;
    if (!makeBaseWorker) throw new Error("missing worker factory");

    const choosing = chooseRecordDb("auto", "pol-records:bg-boot", {
      startMs: 2_000,
      keepIndexedDbDays: 30,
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
              if (msg.kind === "init") {
                setTimeout(() => inner.postMessage(msg), 80);
                return;
              }
              inner.postMessage(msg);
            },
            terminate: () => inner.terminate(),
          };
        },
      },
    });

    await sleep(15);
    page.background();
    const chosen = await choosing;
    expect(chosen.backend).toBe("opfs");
    await vi.waitFor(() => expect(world.locks.held("pol-opfs-lock:pol-records:bg-boot")).toBe(false));

    page.foreground();
    expect((await chosen.db.open()).sets).toEqual([]);
    chosen.db.close();
  } finally {
    world.dispose();
  }
});

test("suspending while locks.request(ifAvailable) is in flight preserves suspended state and re-elects cleanly on foreground", async () => {
  const world = await opfsWorld();
  try {
    const dbName = "pol-records:suspend-mid-elect";
    let releaseA!: () => void;
    void world.locks.request(
      `pol-opfs-lock:${dbName}`,
      { ifAvailable: true },
      () =>
        new Promise<void>((resolve) => {
          releaseA = resolve;
        }),
    );

    const pageB = new Page();
    const baseEnvB = world.env(pageB);
    const delayedLocks = {
      request: async (
        name: string,
        opts: { readonly ifAvailable?: boolean; readonly signal?: AbortSignal },
        cb: (lock: object | null) => Promise<unknown> | unknown,
      ) => {
        await sleep(20);
        return world.locks.request(name, opts, cb);
      },
    };
    const dbB = new OpfsRecordDb(dbName, { ...baseEnvB, locks: delayedLocks, helloMs: 60 });
    await sleep(5);
    pageB.background();
    await sleep(100);
    releaseA();
    pageB.foreground();

    expect(await dbB.listSets()).toEqual([]);
    expect(dbB.leads()).toBe(true);
    await dbB.closeAsync();
  } finally {
    world.dispose();
  }
});

test("foreground follower OpfsAuxClient RPC fails over seamlessly when the outgoing leader tab backgrounds mid-call", async () => {
  const world = await opfsWorld();
  try {
    const pageA = new Page();
    const pageB = new Page();
    const baseEnvB = world.auxEnv(pageB);
    let releaseFollowerReq: (() => void) | undefined;

    const delayedSendEnvB = {
      ...baseEnvB,
      createChannel: (name: string) => {
        const ch = baseEnvB.createChannel?.(name);
        if (!ch || !name.startsWith("pol-opfs-bus:")) return ch;
        return {
          postMessage: (m: unknown) => {
            const d = m as { kind?: string; op?: string } | null;
            if (d?.kind === "follower-req" && d.op === "files.load" && !releaseFollowerReq) {
              releaseFollowerReq = () => ch.postMessage(m);
              return;
            }
            ch.postMessage(m);
          },
          close: () => ch.close(),
          addEventListener: (type: "message", fn: (ev: MessageEvent) => void) => ch.addEventListener(type, fn),
          removeEventListener: (type: "message", fn: (ev: MessageEvent) => void) => ch.removeEventListener(type, fn),
        };
      },
    };

    const clientA = new OpfsAuxClient({ kind: "files", dbName: "pol-files:failover-mid-rpc" }, world.auxEnv(pageA));
    const clientB = new OpfsAuxClient({ kind: "files", dbName: "pol-files:failover-mid-rpc" }, delayedSendEnvB);
    await Promise.all([clientA.ready(), clientB.ready()]);
    expect(clientA.leads()).toBe(true);
    expect(clientB.leads()).toBe(false);

    const bCall = clientB.call<unknown[]>("files.load");
    await vi.waitFor(() => expect(releaseFollowerReq).toBeDefined());
    pageA.background();
    releaseFollowerReq?.();

    expect(await bCall).toEqual([]);
    expect(clientB.leads()).toBe(true);
    await clientA.closeAsync();
    await clientB.closeAsync();
  } finally {
    world.dispose();
  }
});

test("rapid visibility toggles chain worker teardowns and survive in-flight leader RPCs across suspend/resume", async () => {
  const world = await opfsWorld();
  try {
    const page = new Page();
    const baseEnv = world.env(page);
    const makeBaseWorker = baseEnv.createWorker;
    if (!makeBaseWorker) throw new Error("missing worker factory");
    let delayedClose = true;

    const env = {
      ...baseEnv,
      helloMs: 70,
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
            if (msg.kind === "close" && delayedClose) {
              delayedClose = false;
              setTimeout(() => inner.postMessage(msg), 120);
              return;
            }
            inner.postMessage(msg);
          },
          terminate: () => inner.terminate(),
        };
      },
    };

    const db = new OpfsRecordDb("pol-records:rapid-toggle", env);
    await db.ready();
    const pendingList = db.listSets();
    page.background();
    await sleep(5);
    page.foreground();
    await sleep(5);
    page.background();
    await sleep(5);
    page.foreground();

    expect(await pendingList).toEqual([]);
    expect(await db.listSets()).toEqual([]);
    expect(db.leads()).toBe(true);
    await db.closeAsync();
  } finally {
    world.dispose();
  }
});

test("concurrent degraded IndexedDB writes do not wipe committed OPFS keys or DataDb items during dirty reconciliation", async () => {
  const world = await opfsWorld();
  try {
    let delayKeyPut: (() => void) | undefined;
    const baseKeyEnvA = world.auxEnv(new Page());
    const makeKeyWorkerA = baseKeyEnvA.createWorker;
    if (!makeKeyWorkerA) throw new Error("missing key worker factory");

    const idb = world.idb as unknown as IDBFactory;
    const tabKeyA = openKeyringKv("auto", "pol-keys-no-clobber", {
      idb,
      opfs: {
        ...baseKeyEnvA,
        createWorker: () => {
          const inner = makeKeyWorkerA();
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
              if (msg.kind === "rpc" && msg.op === "keys.put" && msg.args[0] === "account:newOnA") {
                delayKeyPut = () => inner.postMessage(msg);
                return;
              }
              inner.postMessage(msg);
            },
            terminate: () => inner.terminate(),
          };
        },
      },
    });
    await tabKeyA.put("account:init", new Uint8Array([1]));

    const isolatedLocks = {
      request: (_n: string, opts: { readonly ifAvailable?: boolean }, cb: (lock: object | null) => unknown) => {
        if (opts.ifAvailable) return Promise.resolve(cb(null));
        return new Promise(() => {});
      },
    };
    const tabKeyB = openKeyringKv("auto", "pol-keys-no-clobber", {
      idb,
      opfs: { ...world.auxEnv(new Page()), locks: isolatedLocks, createChannel: () => undefined, helloMs: 25 },
    });

    const putA = tabKeyA.put("account:newOnA", new Uint8Array([9, 9, 9]));
    await vi.waitFor(() => expect(delayKeyPut).toBeDefined());
    await tabKeyB.put("account:fromB", new Uint8Array([2]));
    delayKeyPut?.();
    await putA;

    expect(await tabKeyA.get("account:newOnA")).toEqual(new Uint8Array([9, 9, 9]));
    expect(await tabKeyA.get("account:fromB")).toEqual(new Uint8Array([2]));
    await tabKeyA.closeAsync();
    await tabKeyB.closeAsync();

    let delayDataPut: (() => void) | undefined;
    const baseDataEnvA = world.auxEnv(new Page());
    const makeDataWorkerA = baseDataEnvA.createWorker;
    if (!makeDataWorkerA) throw new Error("missing data worker factory");
    const dataDbName = "pol-data:did:zu:alice:personal";
    const tabDataA = openDataDb("auto", dataDbName, {
      space: "personal",
      idb,
      opfs: {
        ...baseDataEnvA,
        createWorker: () => {
          const inner = makeDataWorkerA();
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
              if (
                msg.kind === "rpc" &&
                msg.op === "data.put" &&
                typeof msg.args[0] === "object" &&
                msg.args[0] !== null &&
                (msg.args[0] as { key?: string }).key === "onA"
              ) {
                delayDataPut = () => inner.postMessage(msg);
                return;
              }
              inner.postMessage(msg);
            },
            terminate: () => inner.terminate(),
          };
        },
      },
    });
    const keyA = await tabDataA.key(() => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
    const sealItem = async (k: CryptoKey, itemKey: string, val: string) => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: utf8(`personal\u0000notes/draft\u0000${itemKey}`).slice() },
        k,
        encode({ val }).slice(),
      );
      return { type: "notes/draft", key: itemKey, iv, ciphertext: new Uint8Array(ct) };
    };
    await tabDataA.put(await sealItem(keyA, "seed", "s0"));

    const tabDataB = openDataDb("auto", dataDbName, {
      space: "personal",
      idb,
      opfs: { ...world.auxEnv(new Page()), locks: isolatedLocks, createChannel: () => undefined, helloMs: 25 },
    });
    const keyB = await tabDataB.key(() => {
      throw new Error("expected mirrored key");
    });

    const writeOnA = tabDataA.put(await sealItem(keyA, "onA", "vA"));
    await vi.waitFor(() => expect(delayDataPut).toBeDefined());
    await tabDataB.put(await sealItem(keyB, "onB", "vB"));
    delayDataPut?.();
    await writeOnA;

    const mergedKeys = (await tabDataA.load()).map((x) => x.key).sort();
    expect(mergedKeys).toEqual(["onA", "onB", "seed"]);
    await tabDataA.closeAsync();
    await tabDataB.closeAsync();
  } finally {
    world.dispose();
  }
});

test("worker broadcasts DeltaEnvelope on commit so leader RecordClient observes follower writes even if follower tab closes immediately", async () => {
  const world = await opfsWorld();
  try {
    const dbName = `pol-records:${ALICE}`;
    const pageA = new Page();
    const pageB = new Page();
    const opfsA = world.tab(dbName, pageA).db;
    const baseEnvB = world.env(pageB);
    let interceptRes = false;

    const opfsB = new OpfsRecordDb(dbName, {
      ...baseEnvB,
      createChannel: (name) => {
        const ch = baseEnvB.createChannel?.(name);
        if (!ch || !name.startsWith("pol-opfs-bus:")) return ch;
        return {
          postMessage: (m) => ch.postMessage(m),
          close: () => ch.close(),
          addEventListener: (type, fn) => {
            ch.addEventListener(type, (ev) => {
              const d = ev.data as { kind?: string } | null;
              if (interceptRes && d?.kind === "follower-res") {
                opfsB.close();
                return;
              }
              fn(ev);
            });
          },
          removeEventListener: (type, fn) => ch.removeEventListener(type, fn),
        };
      },
    });

    const ctxA = new Context();
    ctxA.on("link/fetch", async () => new Response(null, { status: 503 }));
    ctxA.on("store/is-key", async () => true);
    ctxA.on("store/db", () => opfsA);
    await ctxA.use(KeyService, { sensitive: [] });
    ctxA.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
    await ctxA.use(LinkService, LINK);
    await ctxA.use(RecordClient, { directory: "http://dir.invalid", dev: true, keep: "memory", name: dbName, verifyWorkers: 0 });
    await ctxA.store.ready();
    await opfsB.ready();

    const signed = await make(alice, { by: ALICE, to: CITY, type: "ev/post", key: "k-follower-close", at: T }, { text: "saved" });
    const cid = recordCid(signed.header).toString();
    interceptRes = true;
    await opfsB
      .putAll({
        records: [{ cid, header: encode(signed.header), ...columnsOf(signed.header), delivery: "pending", queued: 1 }],
        bodies: [[signed.header.body?.toString() ?? "", encode(signed.body)]],
        dropped: [],
      })
      .catch(() => {});

    await vi.waitFor(() => {
      const snap = ctxA.store.inspect();
      expect(snap.waitingCount).toBe(1);
      expect(snap.seq).toBeGreaterThan(0);
    });

    await ctxA.fiber.dispose();
    await opfsA.closeAsync();
  } finally {
    world.dispose();
  }
});

test("DataService invalidates and reloads across tabs when another tab mutates OpfsDataDb", async () => {
  const world = await opfsWorld();
  try {
    const dbName = "pol-data:did:zu:alice:personal";
    const dbA = new OpfsDataDb(dbName, { space: "personal", opfs: world.auxEnv(new Page()) });
    const dbB = new OpfsDataDb(dbName, { space: "personal", opfs: world.auxEnv(new Page()) });

    const mount = async (db: OpfsDataDb) => {
      const root = new Context();
      root.on("data/db", () => db);
      await root.use(DataService, { space: "personal", keep: "auto", name: "pol-data:did:zu:alice", attachToPod: false });
      let app!: Context;
      await root.intercept("data", { read: ["notes/draft"], write: ["notes/draft"] }).use(
        guarded(
          {
            inject: ["data"],
            apply(c: Context) {
              app = c;
            },
          },
          "notes",
        ),
      );
      return { root, app };
    };

    const tabA = await mount(dbA);
    const tabB = await mount(dbB);

    await tabA.app.data.write("notes/draft", "k1", { v: 1 });
    expect(await tabB.app.data.read("notes/draft")).toEqual([{ key: "k1", value: { v: 1 } }]);

    let changedCountOnB = 0;
    tabB.root.on("data/changed", () => {
      changedCountOnB += 1;
    });

    await tabA.app.data.write("notes/draft", "k1", { v: 2 });
    await tabA.app.data.write("notes/draft", "k2", { v: 3 });

    await vi.waitFor(async () => {
      const got = (await tabB.app.data.read("notes/draft")).sort((a, b) => a.key.localeCompare(b.key));
      expect(got).toEqual([
        { key: "k1", value: { v: 2 } },
        { key: "k2", value: { v: 3 } },
      ]);
      expect(changedCountOnB).toBeGreaterThan(0);
    });

    await tabA.app.data.remove("notes/draft", "k1");
    await vi.waitFor(async () => {
      expect(await tabB.app.data.read("notes/draft")).toEqual([{ key: "k2", value: { v: 3 } }]);
    });

    await tabA.root.fiber.dispose();
    await tabB.root.fiber.dispose();
    await dbA.closeAsync();
    await dbB.closeAsync();
  } finally {
    world.dispose();
  }
});

test("CheckpointOpfs serializes writes across tabs via Web Locks and refuses stale watermarkSeq or updatedAt regressions", async () => {
  const world = await opfsWorld();
  try {
    const wrapWritable = (dir: typeof world.opfsRoot): unknown => ({
      getDirectoryHandle: async (n: string, o?: { create?: boolean }) =>
        wrapWritable((await dir.getDirectoryHandle(n, o)) as typeof world.opfsRoot),
      removeEntry: (n: string, o?: { recursive?: boolean }) => dir.removeEntry(n, o),
      getFileHandle: async (n: string, o?: { create?: boolean }) => {
        const fh = await dir.getFileHandle(n, o);
        return {
          getFile: () => {
            if (!fh.getFile) throw new Error("missing getFile");
            return fh.getFile();
          },
          createWritable: async () => {
            let buf = new Uint8Array(0);
            return {
              write: async (d: Uint8Array) => {
                buf = d.slice();
              },
              close: async () => {
                if (!fh.createSyncAccessHandle) throw new Error("missing createSyncAccessHandle");
                const sah = await fh.createSyncAccessHandle();
                sah.truncate(0);
                sah.write(buf, { at: 0 });
                sah.flush();
                sah.close();
              },
            };
          },
        };
      },
    });

    const cpA = new CheckpointOpfs("pol-records:cp-multitab", {
      getRoot: async () => wrapWritable(world.opfsRoot) as never,
      locks: world.locks,
    });
    const cpB = new CheckpointOpfs("pol-records:cp-multitab", {
      getRoot: async () => wrapWritable(world.opfsRoot) as never,
      locks: world.locks,
    });

    await cpA.putUnit({
      unitId: "u1",
      fingerprint: "fp1",
      version: 1,
      readsHash: "rh1",
      dbEpoch: "ep1",
      watermarkSeq: 50,
      updatedAt: 2_000,
      payload: new Uint8Array([50]),
    });
    await cpB.putUnit({
      unitId: "u1",
      fingerprint: "fp1",
      version: 1,
      readsHash: "rh1",
      dbEpoch: "ep1",
      watermarkSeq: 10,
      updatedAt: 1_000,
      payload: new Uint8Array([10]),
    });
    expect((await cpA.getUnit("u1"))?.watermarkSeq).toBe(50);

    await cpA.putCity({
      did: CITY,
      residents: [ALICE],
      holders: { coordinator: [ALICE], curator: [], inviter: [] },
      terms: [],
      dbEpoch: "ep1",
      updatedAt: 5_000,
    });
    await cpB.putCity({
      did: CITY,
      residents: [],
      holders: { coordinator: [], curator: [], inviter: [] },
      terms: [],
      dbEpoch: "ep1",
      updatedAt: 1_000,
    });
    expect((await cpA.getCity(CITY))?.residents).toEqual([ALICE]);

    cpA.close();
    cpB.close();
  } finally {
    world.dispose();
  }
});

test("OpfsDidStore flushes queued pending resolutions before closeAsync completes", async () => {
  const world = await opfsWorld();
  try {
    const store1 = new OpfsDidStore("pol-did", world.auxEnv(new Page()));
    await store1.ready();
    void store1.put({
      v: 1,
      did: ALICE,
      directory: "http://dir.test",
      fetchedAt: world.now,
      keys: ["z6MkhKey1"],
      handles: ["alice.test"],
      services: {},
      active: true,
      removedAt: [],
      last: "bafyreiaaa",
    });
    await store1.closeAsync();

    const store2 = new OpfsDidStore("pol-did", world.auxEnv(new Page()));
    await store2.ready();
    expect(await store2.get(ALICE)).toMatchObject({ did: ALICE });
    await store2.closeAsync();
  } finally {
    world.dispose();
  }
});
