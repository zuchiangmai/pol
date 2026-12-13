import { guarded } from "@pol/boot/sandbox";
import { decodeHeld, encodeHeld, type Held } from "@pol/contract/identity";
import { onPodAccountPurge } from "@pol/contract/pod";
import { blobRef, decode, encode, type KeptDid, randomRotationSecret, randomSecretKey, utf8 } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import {
  type DataDb,
  DataService,
  type DataSpaceHandle,
  DID_DB,
  decodeOpfsSubdir,
  FileService,
  IndexedDataDb,
  IndexedDidStore,
  IndexedFileDb,
  KEYRING_DB,
  KeyService,
  OPFS_AUX_ROOT,
  OPFS_FILE_BLOBS_ROOT,
  OPFS_INLINE_BLOB_MAX_BYTES,
  OPFS_RECORDS_ROOT,
  OpfsDataDb,
  OpfsDidStore,
  OpfsFileDb,
  OpfsKeyringKv,
  openDataDb,
  openDidStore,
  openFileDb,
  openKeyringKv,
  opfsRecordSubdir,
  purgeOpfsAccountStores,
  type StoredFile,
} from "../src/index.ts";
import { FakeKeyRange } from "./fake-idb.ts";
import { opfsWorld, Page } from "./opfs-world.ts";
import { ALICE, BOB } from "./rig.ts";

const DAY_MS = 86_400_000;
const DIR_ORIGIN = "http://dir.test";

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeStoredFile(bytes: Uint8Array, type: string, extra: Partial<StoredFile> = {}): StoredFile {
  const ref = blobRef(bytes, type);
  return {
    cid: ref.ref.toString(),
    size: bytes.byteLength,
    type,
    ...extra,
  };
}

function makeKeptDid(did: string, fetchedAt: number): KeptDid {
  return {
    v: 1,
    did,
    directory: DIR_ORIGIN,
    fetchedAt,
    keys: ["z6MkhKey1"],
    handles: ["alice.test"],
    services: {},
    active: true,
    removedAt: [],
    last: "bafyreiaaa",
  };
}

async function mountDataVisit(
  db: DataDb,
  space = "personal",
  name = `pol-data:${ALICE}`,
): Promise<{
  app: Context;
  root: Context;
  handle: DataSpaceHandle;
  end: () => Promise<void>;
}> {
  const root = new Context();
  let capturedHandle!: DataSpaceHandle;
  root.provide("store", {
    registerDataSpace(h: DataSpaceHandle) {
      capturedHandle = h;
      return () => {};
    },
  });
  root.on("data/db", () => db);
  await root.use(DataService, { space, keep: "auto", name });
  let app!: Context;
  await root.intercept("data", { read: ["notes/draft", "clock/log"], write: ["notes/draft", "clock/log"] }).use(
    guarded(
      {
        inject: ["data"],
        apply(ctx: Context) {
          app = ctx;
        },
      },
      "notes",
    ),
  );
  return { app, root, handle: capturedHandle, end: async () => void (await root.fiber.dispose()) };
}

test("OpfsFileDb persists metadata and bytes, broadcasts cross-tab changes, fails over leaders, migrates legacy IndexedFileDb, and falls back when unsupported", async () => {
  const world = await opfsWorld();
  const dbName = `pol-files:${ALICE}`;
  try {
    vi.stubGlobal("indexedDB", world.idb);
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);

    const legacyBytesA = utf8("hello-from-legacy-idb-a");
    const legacyBytesB = new Uint8Array([0, 1, 2, 253, 254, 255]);
    const legacyFileA = makeStoredFile(legacyBytesA, "text/plain", {
      delivery: "pending",
      queued: 101,
      targetOrigins: ["https://city.one"],
      unreferenced: [{ origin: "https://city.one", tries: 3, retryAtMs: 100_000 }],
      usedAt: 1_000,
    });
    const legacyFileB = makeStoredFile(legacyBytesB, "application/octet-stream", {
      kept: "copy",
      sentOrigins: ["https://city.one"],
      usedAt: 2_000,
    });

    const oldIdb = new IndexedFileDb(dbName);
    await oldIdb.put(legacyFileA, legacyBytesA);
    await oldIdb.put(legacyFileB, legacyBytesB);
    oldIdb.close();

    const pageA = new Page();
    const pageB = new Page();
    const tabA = openFileDb("auto", dbName, { opfs: world.auxEnv(pageA) });
    const tabB = openFileDb("auto", dbName, { opfs: world.auxEnv(pageB) });

    const loadedInA = await tabA.load();
    expect(loadedInA.map((f) => f.cid).sort()).toEqual([legacyFileA.cid, legacyFileB.cid].sort());
    expect(await tabB.file(legacyFileA.cid)).toEqual(legacyFileA);
    expect(await tabA.bytes(legacyFileA.cid)).toEqual(legacyBytesA);
    expect(await tabB.bytes(legacyFileB.cid)).toEqual(legacyBytesB);
    expect(world.auxOpen(dbName)).toBe(1);

    const sqlFiles = world.auxStore(dbName);
    expect(sqlFiles?.kind).toBe("files");
    const backedOff = { ...legacyFileA, unreferenced: [{ origin: "https://city.one", tries: 4, retryAtMs: 200_000 }] };
    if (sqlFiles?.kind === "files") {
      expect(sqlFiles.core.getMeta("idb_moved")).toBe("1");
      expect(sqlFiles.core.reconcileBatch([{ file: backedOff }])).toEqual([legacyFileA.cid]);
      expect(sqlFiles.core.reconcileBatch([{ file: legacyFileA }])).toEqual([]);
    }

    const heardInB: string[] = [];
    const unwatchB = tabB.watch((cid) => heardInB.push(cid));

    const freshBytes = utf8("written-on-opfs-leader");
    const freshFile = makeStoredFile(freshBytes, "image/png", { delivery: "pending", queued: 202 });
    await tabA.put(freshFile, freshBytes);
    await vi.waitFor(() => expect(heardInB).toContain(freshFile.cid));
    expect(await tabB.file(freshFile.cid)).toEqual(freshFile);
    expect(await tabB.bytes(freshFile.cid)).toEqual(freshBytes);

    const { delivery: _cleared, ...restFresh } = freshFile;
    const updated: StoredFile = { ...restFresh, sentOrigins: ["https://city.two"] };
    await tabB.update(updated);
    expect((await tabA.file(freshFile.cid))?.sentOrigins).toEqual(["https://city.two"]);

    pageA.hide(false);
    await tabB.remove(legacyFileB.cid);
    expect(await tabB.file(legacyFileB.cid)).toBeUndefined();
    expect(await tabB.bytes(legacyFileB.cid)).toBeUndefined();
    expect(world.auxOpen(dbName)).toBe(1);

    unwatchB();
    tabB.close();
    await vi.waitFor(() => expect(world.auxOpen(dbName)).toBe(0));

    vi.stubGlobal("indexedDB", undefined);
    const reopened = new OpfsFileDb(dbName, world.auxEnv(new Page()));
    await reopened.ready();
    expect((await reopened.load()).map((f) => f.cid).sort()).toEqual([legacyFileA.cid, freshFile.cid].sort());
    expect(await reopened.file(legacyFileA.cid)).toEqual(backedOff);
    expect(await reopened.bytes(freshFile.cid)).toEqual(freshBytes);
    await reopened.closeAsync();

    vi.stubGlobal("indexedDB", world.idb);
    world.unsupported = true;
    const fallbackName = `pol-files:${BOB}`;
    const fallbackDb = openFileDb("auto", fallbackName, { opfs: world.auxEnv(new Page()) });
    const fbBytes = utf8("fallback-to-idb");
    const fbFile = makeStoredFile(fbBytes, "text/plain");
    await fallbackDb.put(fbFile, fbBytes);
    expect(await fallbackDb.bytes(fbFile.cid)).toEqual(fbBytes);
    expect(world.idb.has(fallbackName)).toBe(true);
    fallbackDb.close();

    const strictOpfs = openFileDb("opfs", fallbackName, { opfs: world.auxEnv(new Page()) });
    await expect(strictOpfs.load()).rejects.toThrow(/OPFS/);
    strictOpfs.close();
  } finally {
    world.dispose();
  }
});

test("OpfsDataDb seals items with a non-extractable SQLite AES-GCM key and losslessly migrates legacy IndexedDataDb encrypted with non-extractable CryptoKey", async () => {
  const world = await opfsWorld();
  const space = "personal";
  const baseName = `pol-data:${ALICE}`;
  const dbName = `${baseName}:${space}`;
  try {
    vi.stubGlobal("indexedDB", world.idb);
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);

    const legacyIdb = new IndexedDataDb(dbName);
    const legacyKey = await legacyIdb.key(() => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
    expect(legacyKey.extractable).toBe(false);

    const oldVisit = await mountDataVisit(legacyIdb, space, baseName);
    await oldVisit.app.data.write("notes/draft", "d1", { title: "First note", count: 42 });
    await oldVisit.app.data.write("clock/log", "t1", { entries: ["09:00", "12:30"] });
    await oldVisit.end();

    const page1 = new Page();
    const opfsDb1 = openDataDb("auto", dbName, { space, opfs: world.auxEnv(page1) });
    const sqlKey = await opfsDb1.key(() => {
      throw new Error("OpfsDataDb imports its own worker-generated raw key");
    });
    expect(sqlKey.extractable).toBe(false);

    const visit1 = await mountDataVisit(opfsDb1, space, baseName);
    expect(await visit1.app.data.read("notes/draft")).toEqual([{ key: "d1", value: { title: "First note", count: 42 } }]);
    expect(await visit1.app.data.read("clock/log")).toEqual([{ key: "t1", value: { entries: ["09:00", "12:30"] } }]);
    expect(await visit1.handle.exportItems(visit1.root)).toEqual([
      { type: "clock/log", key: "t1", value: { entries: ["09:00", "12:30"] } },
      { type: "notes/draft", key: "d1", value: { title: "First note", count: 42 } },
    ]);

    await visit1.app.data.write("notes/draft", "d2", { title: "Written in OPFS", tags: ["sqlite"] });
    await visit1.app.data.remove("clock/log", "t1");
    await visit1.end();
    await vi.waitFor(() => expect(world.auxOpen(dbName)).toBe(0));

    vi.stubGlobal("indexedDB", undefined);
    const opfsDb2 = new OpfsDataDb(dbName, { space, opfs: world.auxEnv(new Page()) });
    const visit2 = await mountDataVisit(opfsDb2, space, baseName);
    expect(await visit2.app.data.read("clock/log")).toEqual([]);
    expect((await visit2.app.data.read("notes/draft")).sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { key: "d1", value: { title: "First note", count: 42 } },
      { key: "d2", value: { title: "Written in OPFS", tags: ["sqlite"] } },
    ]);
    await visit2.end();
    await opfsDb2.closeAsync();
  } finally {
    world.dispose();
  }
});

test("OpfsDidStore coalesces writes into batched transactions, prunes entries older than 30 days, and migrates fresh legacy IndexedDidStore rows", async () => {
  const world = await opfsWorld();
  try {
    vi.stubGlobal("indexedDB", world.idb);
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);

    const legacy = new IndexedDidStore(DID_DB);
    await legacy.put(makeKeptDid("did:zu:fresh-idb", world.now - 2 * DAY_MS));
    await legacy.put(makeKeptDid("did:zu:expired-idb", world.now - 31 * DAY_MS));
    legacy.close();

    const first = new OpfsDidStore(DID_DB, world.auxEnv(new Page()));
    await first.ready();
    expect(await first.get("did:zu:fresh-idb")).toMatchObject({ did: "did:zu:fresh-idb" });
    expect(await first.get("did:zu:expired-idb")).toBeUndefined();

    const p1 = first.put(makeKeptDid("did:zu:batch-1", world.now - DAY_MS));
    const p2 = first.put(makeKeptDid("did:zu:batch-2", world.now - 40 * DAY_MS));
    const p3 = first.put(makeKeptDid("did:zu:to-delete", world.now));
    expect(await first.get("did:zu:batch-1")).toMatchObject({ did: "did:zu:batch-1" });
    const p4 = first.delete("did:zu:to-delete");
    expect(await first.get("did:zu:to-delete")).toBeUndefined();
    await Promise.all([p1, p2, p3, p4]);
    await first.closeAsync();

    vi.stubGlobal("indexedDB", undefined);
    const second = openDidStore("auto", DID_DB, { opfs: world.auxEnv(new Page()) });
    expect(second).toBeDefined();
    expect(await second?.get("did:zu:fresh-idb")).toMatchObject({ did: "did:zu:fresh-idb" });
    expect(await second?.get("did:zu:batch-1")).toMatchObject({ did: "did:zu:batch-1" });
    expect(await second?.get("did:zu:batch-2")).toBeUndefined();
    expect(await second?.get("did:zu:to-delete")).toBeUndefined();
    second?.close();
  } finally {
    world.dispose();
  }
});

test("OpfsKeyringKv migrates legacy 'pol' 'keys' store (including single-account 'me' slot and multi-account Held entries) with full Uint8Array fidelity and serves KeyService capability", async () => {
  const world = await opfsWorld();
  try {
    vi.stubGlobal("indexedDB", world.idb);
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);

    const legacyMe: Held = {
      did: ALICE,
      secret: randomSecretKey(),
      rotation: { curve: "p256", secret: randomRotationSecret("p256") },
      saved: 1_700_000_000,
      checked: 1_700_100_000,
      name: "Alice",
      handle: "alice.zuzalu.city",
      homeCity: "did:zu:city1",
      profiles: { "did:zu:city1": { name: "Alice", handle: "alice.zuzalu.city" } },
      used: 100,
    };
    const legacyBob: Held = {
      did: BOB,
      secret: randomSecretKey(),
      rotation: { curve: "k256", secret: randomRotationSecret("k256") },
      name: "Bob",
      homeCity: "",
      used: 200,
    };

    await new Promise<void>((resolve, reject) => {
      const openReq = world.idb.open("pol", 1);
      openReq.onupgradeneeded = () => {
        const db = openReq.result as IDBDatabase;
        if (!db.objectStoreNames.contains("keys")) db.createObjectStore("keys");
      };
      openReq.onsuccess = () => {
        const db = openReq.result as IDBDatabase;
        const tx = db.transaction("keys", "readwrite");
        const s = tx.objectStore("keys");
        s.put(legacyMe, "me");
        s.put(legacyBob, `account:${BOB}`);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      openReq.onerror = () => reject(openReq.error);
    });

    const kv = openKeyringKv("auto", KEYRING_DB, { opfs: world.auxEnv(new Page()) });
    const currentRaw = await kv.get("current");
    expect(currentRaw ? decode(currentRaw) : undefined).toBe(ALICE);

    const aliceRaw = await kv.get(`account:${ALICE}`);
    const bobRaw = await kv.get(`account:${BOB}`);
    expect(aliceRaw ? decodeHeld(aliceRaw) : undefined).toEqual(legacyMe);
    expect(bobRaw ? decodeHeld(bobRaw) : undefined).toEqual(legacyBob);

    await kv.batch?.(
      [
        ["current", encode(BOB)],
        [`account:${BOB}`, encodeHeld({ ...legacyBob, used: 300, name: "Bobby" })],
      ],
      [],
    );
    await kv.closeAsync();

    vi.stubGlobal("indexedDB", undefined);
    const kv2 = new OpfsKeyringKv(KEYRING_DB, world.auxEnv(new Page()));
    await kv2.ready();

    const ctx = new Context();
    ctx.on("keys/keyring", () => kv2);
    await ctx.use(KeyService, { sensitive: [] });
    const wired = ctx.bail("identity/keyring");
    expect(wired).toBe(kv2);

    const cur2 = await wired?.get("current");
    expect(cur2 ? decode(cur2) : undefined).toBe(BOB);
    const allEntries = await wired?.entries();
    expect(allEntries?.map(([k]) => k)).toEqual([`account:${BOB}`, `account:${ALICE}`, "current"].sort());
    const reloadedBob = allEntries?.find(([k]) => k === `account:${BOB}`)?.[1];
    expect(reloadedBob ? decodeHeld(reloadedBob) : undefined).toEqual({ ...legacyBob, used: 300, name: "Bobby" });

    await ctx.fiber.dispose();
    await kv2.closeAsync();
  } finally {
    world.dispose();
  }
});

test("account purge closes active OpfsFileDb and OpfsDataDb workers and removes only that account's OPFS directories while preserving pol-data:device:health", async () => {
  const world = await opfsWorld();
  try {
    const aliceFiles = new OpfsFileDb(`pol-files:${ALICE}`, world.auxEnv(new Page()));
    const aliceData = new OpfsDataDb(`pol-data:${ALICE}:personal`, { space: "personal", opfs: world.auxEnv(new Page()) });
    const healthData = new OpfsDataDb("pol-data:device:health", { space: "health", opfs: world.auxEnv(new Page()) });
    const bobFiles = new OpfsFileDb(`pol-files:${BOB}`, world.auxEnv(new Page()));
    await Promise.all([aliceFiles.ready(), aliceData.ready(), healthData.ready(), bobFiles.ready()]);
    expect(world.auxOpen()).toBe(4);

    const accountBus = world.auxEnv().createChannel?.("pol:account");
    accountBus?.postMessage({ activeDid: null, purgedDid: ALICE });
    await vi.waitFor(() => {
      expect(world.auxOpen(`pol-files:${ALICE}`)).toBe(0);
      expect(world.auxOpen(`pol-data:${ALICE}:personal`)).toBe(0);
    });
    expect(world.auxOpen("pol-data:device:health")).toBe(1);
    expect(world.auxOpen(`pol-files:${BOB}`)).toBe(1);

    const recordEntries = new Set([opfsRecordSubdir(`pol-records:${ALICE}`), opfsRecordSubdir(`pol-records:${BOB}`)]);
    const auxEntries = new Set([
      opfsRecordSubdir(`pol-files:${ALICE}`),
      opfsRecordSubdir(`pol-data:${ALICE}:personal`),
      opfsRecordSubdir(`pol-data:${ALICE}:did:zu:city2:personal`),
      opfsRecordSubdir(`pol-data:${ALICE}:health`),
      opfsRecordSubdir("pol-data:device:health"),
      opfsRecordSubdir(`pol-files:${BOB}`),
      opfsRecordSubdir(KEYRING_DB),
      opfsRecordSubdir(DID_DB),
    ]);

    for (const sub of auxEntries) {
      expect(opfsRecordSubdir(decodeOpfsSubdir(sub))).toBe(sub);
    }

    vi.stubGlobal("navigator", {
      locks: world.locks,
      storage: {
        async getDirectory() {
          return {
            async getDirectoryHandle(name: string) {
              if (name === OPFS_RECORDS_ROOT) {
                return {
                  async removeEntry(entry: string) {
                    recordEntries.delete(entry);
                  },
                };
              }
              if (name === OPFS_AUX_ROOT) {
                return {
                  async *entries(): AsyncIterable<[string, unknown]> {
                    for (const entry of [...auxEntries]) yield [entry, {}];
                  },
                  async removeEntry(entry: string) {
                    auxEntries.delete(entry);
                  },
                };
              }
              throw new Error(`unexpected dir ${name}`);
            },
          };
        },
      },
    });

    await purgeOpfsAccountStores(ALICE, 1_000);
    expect([...recordEntries]).toEqual([opfsRecordSubdir(`pol-records:${BOB}`)]);
    expect([...auxEntries].map(decodeOpfsSubdir).sort()).toEqual(
      [`pol-data:${ALICE}:health`, "pol-data:device:health", `pol-files:${BOB}`, KEYRING_DB, DID_DB].sort(),
    );

    const aliceDataSameTab = new OpfsDataDb(`pol-data:${ALICE}:personal`, { space: "personal", opfs: world.auxEnv(new Page()) });
    await aliceDataSameTab.ready();
    expect(world.auxOpen(`pol-data:${ALICE}:personal`)).toBe(1);
    let hookFired = false;
    const off = onPodAccountPurge(ALICE, () => {
      hookFired = true;
    });
    off();
    expect(hookFired).toBe(false);

    await aliceDataSameTab.closeAsync();
    await healthData.closeAsync();
    await bobFiles.closeAsync();
  } finally {
    world.dispose();
  }
});

test("OpfsAuxClient suspends on bfcache pagehide and resumes on pageshow, and FileService sweepIdle drops idle public OPFS and IndexedDB stores", async () => {
  const world = await opfsWorld();
  const dbName = `pol-files:${ALICE}`;
  try {
    const pageA = new Page();
    const tabA = new OpfsFileDb(dbName, world.auxEnv(pageA));
    await tabA.ready();
    const b1 = utf8("before-bfcache");
    const f1 = makeStoredFile(b1, "text/plain");
    await tabA.put(f1, b1);

    pageA.hide(true);
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${dbName}`)).toBe(false));

    const tabC = new OpfsFileDb(dbName, world.auxEnv(new Page()));
    await tabC.ready();
    const b2 = utf8("during-bfcache");
    const f2 = makeStoredFile(b2, "text/plain");
    await tabC.put(f2, b2);
    await tabC.closeAsync();

    pageA.show();
    expect((await tabA.load()).map((f) => f.cid).sort()).toEqual([f1.cid, f2.cid].sort());
    await tabA.closeAsync();

    vi.stubGlobal("indexedDB", world.idb);
    const stalePub = "pol-files:pub:did:zu:stale-city";
    const activePub = "pol-files:pub:did:zu:active-city";
    const oldPubIdb = new IndexedFileDb(stalePub);
    await oldPubIdb.put(f1, b1);
    oldPubIdb.close();

    const auxDirs = new Set([opfsRecordSubdir(stalePub), opfsRecordSubdir(activePub)]);
    const localMap = new Map<string, string>([
      ["pol.kept", JSON.stringify({ [stalePub]: Date.now() - 40 * DAY_MS, [activePub]: Date.now() })],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => localMap.get(k) ?? null,
      setItem: (k: string, v: string) => void localMap.set(k, v),
    });
    vi.stubGlobal("navigator", {
      locks: world.locks,
      storage: {
        async getDirectory() {
          return {
            async getDirectoryHandle(name: string) {
              if (name !== OPFS_AUX_ROOT) throw new Error(`unexpected ${name}`);
              return {
                async removeEntry(sub: string) {
                  auxDirs.delete(sub);
                },
              };
            },
          };
        },
      },
    });

    const ctx = new Context();
    ctx.provide("link", { origin: "https://city.test", state: "down", request: async () => new Response() });
    ctx.on("files/db", () => openFileDb("memory", activePub));
    await ctx.use(FileService, {
      maxBytes: 1_000_000,
      maxReadBytes: 1_000_000,
      keep: "memory",
      name: activePub,
      tickMs: 60_000,
      recheckMs: 60_000,
      uploadMs: 60_000,
      publicCacheDays: 30,
    });
    await ctx.files.ready();
    await vi.waitFor(() => {
      expect(auxDirs.has(opfsRecordSubdir(stalePub))).toBe(false);
      expect(world.idb.has(stalePub)).toBe(false);
    });
    expect(auxDirs.has(opfsRecordSubdir(activePub))).toBe(true);
    await ctx.fiber.dispose();
  } finally {
    world.dispose();
  }
});

test("openDidStore, openFileDb, and openKeyringKv defer OPFS worker creation until first operation", async () => {
  const world = await opfsWorld();
  try {
    vi.stubGlobal("indexedDB", world.idb);
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);
    const page = new Page();
    let spawns = 0;
    const baseEnv = world.auxEnv(page);
    const makeWorker = baseEnv.createWorker;
    if (!makeWorker) throw new Error("missing worker factory");
    const countedEnv = {
      ...baseEnv,
      createWorker: () => {
        spawns += 1;
        return makeWorker();
      },
    };

    const didUnused = openDidStore("auto", DID_DB, { opfs: countedEnv });
    const filesUnused = openFileDb("auto", `pol-files:pub:${ALICE}`, { opfs: countedEnv });
    const keysUnused = openKeyringKv("auto", KEYRING_DB, { opfs: countedEnv });
    const unwatch = filesUnused.watch(() => {});
    expect(spawns).toBe(0);
    unwatch();
    didUnused?.close();
    filesUnused.close();
    await keysUnused.closeAsync();
    expect(spawns).toBe(0);

    const didLazy = openDidStore("auto", DID_DB, { opfs: countedEnv });
    const filesLazy = openFileDb("auto", `pol-files:pub:${ALICE}`, { opfs: countedEnv });
    const keysLazy = openKeyringKv("auto", KEYRING_DB, { opfs: countedEnv });
    expect(spawns).toBe(0);

    await didLazy?.put(makeKeptDid(ALICE, 1_000));
    expect(spawns).toBe(1);
    expect(await didLazy?.get(ALICE)).toBeDefined();

    const payload = utf8("lazy-file-bytes");
    const meta = makeStoredFile(payload, "text/plain");
    await filesLazy.put(meta, payload);
    expect(spawns).toBe(2);
    expect(await filesLazy.bytes(meta.cid)).toEqual(payload);

    await keysLazy.put("current", utf8(ALICE));
    expect(spawns).toBe(3);
    expect(await keysLazy.get("current")).toEqual(utf8(ALICE));

    didLazy?.close();
    filesLazy.close();
    await keysLazy.closeAsync();
  } finally {
    world.dispose();
  }
});

test("FileService defers opening its OPFS worker on visitor boot and opens on demand or when pending hint is set", async () => {
  const world = await opfsWorld();
  try {
    vi.stubGlobal("indexedDB", world.idb);
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);
    const localMap = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => localMap.get(k) ?? null,
      setItem: (k: string, v: string) => void localMap.set(k, v),
      removeItem: (k: string) => void localMap.delete(k),
    });

    const page = new Page();
    let spawns = 0;
    const baseEnv = world.auxEnv(page);
    const makeWorker = baseEnv.createWorker;
    if (!makeWorker) throw new Error("missing worker factory");
    const countedEnv = {
      ...baseEnv,
      createWorker: () => {
        spawns += 1;
        return makeWorker();
      },
    };
    const pubName = `pol-files:pub:${ALICE}`;
    const ctx = new Context();
    ctx.provide("link", { origin: "https://city.test", state: "down", request: async () => new Response() });
    ctx.on("files/db", () => openFileDb("auto", pubName, { opfs: countedEnv }));
    await ctx.use(FileService, {
      maxBytes: 1_000_000,
      maxReadBytes: 1_000_000,
      keep: "auto",
      name: pubName,
      tickMs: 60_000,
      recheckMs: 60_000,
      uploadMs: 60_000,
      publicCacheDays: 30,
    });
    expect(spawns).toBe(0);

    const payload = utf8("on-demand-blob");
    const ref = blobRef(payload, "text/plain");
    expect(await ctx.files.state(ref.ref.toString())).toBe("absent");
    expect(spawns).toBe(1);
    await ctx.fiber.dispose();
  } finally {
    world.dispose();
  }
});

test("OpfsFileDb stores > 16 KiB blobs as standalone OPFS files, reads legacy inline SQLite rows, and cleans up standalone blobs on remove, eviction, clear, and purge", async () => {
  const world = await opfsWorld();
  const dbName = `pol-files:${ALICE}`;
  try {
    vi.stubGlobal("indexedDB", world.idb);
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);

    const idbLargeBytes = new Uint8Array(OPFS_INLINE_BLOB_MAX_BYTES + 2_048);
    for (let i = 0; i < idbLargeBytes.length; i++) idbLargeBytes[i] = (i * 17) & 0xff;
    const idbLargeFile = makeStoredFile(idbLargeBytes, "video/mp4", { kept: "copy", usedAt: 500 });
    const legacyIdb = new IndexedFileDb(dbName);
    await legacyIdb.put(idbLargeFile, idbLargeBytes);
    legacyIdb.close();

    const db = new OpfsFileDb(dbName, world.auxEnv(new Page()));
    await db.ready();

    const store = world.auxStore(dbName);
    expect(store?.kind).toBe("files");
    if (store?.kind !== "files") throw new Error("expected files aux store");

    expect(store.core.bytes(idbLargeFile.cid)?.byteLength).toBe(0);
    expect(world.auxBlobFiles(dbName).get(opfsRecordSubdir(idbLargeFile.cid))).toEqual(idbLargeBytes);
    expect(await db.bytes(idbLargeFile.cid)).toEqual(idbLargeBytes);

    const inlineLimitBytes = new Uint8Array(OPFS_INLINE_BLOB_MAX_BYTES).fill(0x42);
    const inlineLimitFile = makeStoredFile(inlineLimitBytes, "image/png", { kept: "copy", usedAt: 1_000 });
    await db.put(inlineLimitFile, inlineLimitBytes);
    expect(store.core.bytes(inlineLimitFile.cid)?.byteLength).toBe(OPFS_INLINE_BLOB_MAX_BYTES);
    expect(world.auxBlobFiles(dbName).has(opfsRecordSubdir(inlineLimitFile.cid))).toBe(false);
    expect(await db.bytes(inlineLimitFile.cid)).toEqual(inlineLimitBytes);

    const emptyBytes = new Uint8Array(0);
    const emptyFile = makeStoredFile(emptyBytes, "text/plain");
    await db.put(emptyFile, emptyBytes);
    expect(await db.bytes(emptyFile.cid)).toEqual(emptyBytes);

    const largeBytes = new Uint8Array(OPFS_INLINE_BLOB_MAX_BYTES + 8_192);
    for (let i = 0; i < largeBytes.length; i++) largeBytes[i] = (i * 31 + 7) & 0xff;
    const largeFile = makeStoredFile(largeBytes, "video/mp4", { kept: "copy", usedAt: 2_000 });
    await db.put(largeFile, largeBytes);
    expect(store.core.bytes(largeFile.cid)?.byteLength).toBe(0);
    expect(world.auxBlobFiles(dbName).get(opfsRecordSubdir(largeFile.cid))).toEqual(largeBytes);
    expect(await db.bytes(largeFile.cid)).toEqual(largeBytes);

    const legacyInlineLargeBytes = new Uint8Array(OPFS_INLINE_BLOB_MAX_BYTES + 4_096).fill(0x9a);
    const legacyInlineLargeFile = makeStoredFile(legacyInlineLargeBytes, "image/jpeg");
    store.core.put(legacyInlineLargeFile, legacyInlineLargeBytes);
    expect(world.auxBlobFiles(dbName).has(opfsRecordSubdir(legacyInlineLargeFile.cid))).toBe(false);
    expect(await db.bytes(legacyInlineLargeFile.cid)).toEqual(legacyInlineLargeBytes);

    await db.remove(largeFile.cid);
    expect(await db.file(largeFile.cid)).toBeUndefined();
    expect(await db.bytes(largeFile.cid)).toBeUndefined();
    expect(world.auxBlobFiles(dbName).has(opfsRecordSubdir(largeFile.cid))).toBe(false);

    const fetchedLarge = new Uint8Array(OPFS_INLINE_BLOB_MAX_BYTES + 6_000).fill(0x55);
    const fetchedRef = blobRef(fetchedLarge, "application/octet-stream");
    const ctx = new Context();
    ctx.provide("link", {
      origin: "https://city.test",
      state: "up",
      request: async () =>
        new Response(fetchedLarge.slice(), {
          status: 200,
          headers: { "content-length": String(fetchedLarge.byteLength) },
        }),
    });
    ctx.on("files/db", () => db);
    await ctx.use(FileService, {
      maxBytes: 1_000_000,
      maxReadBytes: 1_000_000,
      keep: "opfs",
      name: dbName,
      tickMs: 60_000,
      recheckMs: 60_000,
      uploadMs: 60_000,
      cacheBytes: fetchedLarge.byteLength + 100,
    });
    expect(await ctx.files.read(fetchedRef.ref.toString())).toEqual(fetchedLarge);
    expect(world.auxBlobFiles(dbName).has(opfsRecordSubdir(idbLargeFile.cid))).toBe(false);
    expect(world.auxBlobFiles(dbName).has(opfsRecordSubdir(fetchedRef.ref.toString()))).toBe(true);

    await db.clear();
    expect(await db.load()).toEqual([]);
    expect(world.auxBlobFiles(dbName).size).toBe(0);

    const purgeBytes = new Uint8Array(OPFS_INLINE_BLOB_MAX_BYTES + 1_024).fill(0x33);
    const purgeFile = makeStoredFile(purgeBytes, "video/mp4");
    await db.put(purgeFile, purgeBytes);
    expect(world.auxBlobFiles(dbName).has(opfsRecordSubdir(purgeFile.cid))).toBe(true);
    await ctx.fiber.dispose();
    await db.closeAsync();

    vi.stubGlobal("navigator", {
      locks: world.locks,
      storage: {
        getDirectory: async () => world.opfsRoot,
      },
    });
    await purgeOpfsAccountStores(ALICE, 1_000);
    expect(world.opfsRoot.dirs.get(OPFS_FILE_BLOBS_ROOT)?.dirs.has(opfsRecordSubdir(dbName))).toBe(false);
  } finally {
    world.dispose();
  }
});
