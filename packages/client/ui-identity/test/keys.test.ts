import { encodeHeld, type KeyringKv } from "@pol/contract/identity";
import { decode, encode, randomRotationSecret, randomSecretKey, utf8, type ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import { type Held, keysHere } from "../src/keys.ts";
import {
  accountScope,
  activeAccount,
  migrateAccountStorage,
  migrateHealthToDevice,
  purgeAccountStorage,
  readActiveKeyringDid,
  readBootAccount,
  readExplicitKeyringHint,
  type WebStorage,
  writeActiveKeyringDid,
  writeKeyringHint,
  writeKeyringReconcileHint,
} from "../src/start.ts";

function memStorage(initial: Record<string, string> = {}): WebStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    get length() {
      return map.size;
    },
    key(i) {
      return [...map.keys()][i] ?? null;
    },
    getItem(k) {
      return map.get(k) ?? null;
    },
    setItem(k, v) {
      map.set(k, v);
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

const makeHeld = (did: string, name?: string): Held => ({
  did,
  secret: randomSecretKey(),
  rotation: { curve: "p256", secret: randomRotationSecret("p256") },
  ...(name ? { name } : {}),
});

test("keyring holds multiple accounts side by side, switches active account, signs out without dropping keys, and preserves rotation keys", async () => {
  const keys = keysHere(undefined);
  const lin = makeHeld("did:zu:lin", "lin");
  const kai = makeHeld("did:zu:kai", "kai");

  await keys.save(lin);
  expect((await keys.load())?.did).toBe("did:zu:lin");

  await keys.save(kai);
  expect((await keys.load())?.did).toBe("did:zu:kai");
  expect((await keys.list()).map((h) => h.did)).toEqual(["did:zu:kai", "did:zu:lin"]);

  await keys.save({ did: "did:zu:lin", secret: randomSecretKey() });
  expect((await keys.load())?.did).toBe("did:zu:lin");
  expect((await keys.load())?.rotation).toEqual(lin.rotation);
  expect((await keys.load())?.name).toBe("lin");

  await keys.deactivate();
  expect(await keys.load()).toBeUndefined();
  expect((await keys.list()).map((h) => h.did)).toEqual(["did:zu:lin", "did:zu:kai"]);

  expect(await keys.activate("did:zu:kai")).toBe(true);
  expect((await keys.load())?.did).toBe("did:zu:kai");
  await keys.forget("did:zu:lin");
  expect((await keys.list()).map((h) => h.did)).toEqual(["did:zu:kai"]);
  await keys.forget();
  expect(await keys.load()).toBeUndefined();
  expect(await keys.list()).toEqual([]);
});

test("accountScope isolates every signed-in DID into its own Pod and gives signed-out visitors read-only per-city public caches with zero personal persistence", () => {
  const guest = accountScope(undefined, "did:zu:city", false);
  expect(guest).toEqual({
    did: undefined,
    appsKey: "",
    placesKey: "",
    fsDbName: "",
    store: { keep: "auto", name: "pol-records:pub:did:zu:city" },
    files: { keep: "auto", name: "pol-files:pub:did:zu:city" },
    data: { keep: "memory", name: "pol-data:visitor" },
  });
  const guestOther = accountScope(undefined, "did:zu:other", true);
  expect(guestOther.appsKey).toBe("");
  expect(guestOther.store.name).toBe("pol-records:pub:did:zu:other");

  const lin = accountScope("did:zu:lin", "did:zu:city", false);
  const kai = accountScope("did:zu:kai", "did:zu:other", true);
  expect(lin).toEqual({
    did: "did:zu:lin",
    appsKey: "pol.apps:did:zu:lin",
    placesKey: "pol.places:did:zu:lin",
    fsDbName: "pod-fs:did:zu:lin",
    store: { keep: "auto", name: "pol-records:did:zu:lin" },
    files: { keep: "auto", name: "pol-files:did:zu:lin" },
    data: { keep: "auto", name: "pol-data:did:zu:lin" },
  });
  expect(kai.appsKey).toBe("pol.apps:did:zu:kai:did:zu:other");
  expect(kai.fsDbName).toBe("pod-fs:did:zu:kai");
  expect(kai.data.name).toBe("pol-data:did:zu:kai:did:zu:other");
  expect(kai.store.name).not.toBe(lin.store.name);
  expect(kai.data.name).not.toBe(lin.data.name);
});

test("migrateAccountStorage moves legacy unscoped keys without copying visitor residue and purgeAccountStorage deletes only that account's Pod + disk handle DB", async () => {
  const storage = memStorage({
    "pol.apps": '{"apps":["a"]}',
    "pol.apps.did:zu:othercity": '{"apps":["b"]}',
    "pol.places": '[{"did":"did:zu:city"}]',
    "pol.apps.carried": '["old1"]',
    "pol.apps:did:zu:kai": '{"apps":["k"]}',
  });

  migrateAccountStorage("did:zu:lin", storage);
  expect(storage.getItem("pol.apps")).toBeNull();
  expect(storage.getItem("pol.apps.did:zu:othercity")).toBeNull();
  expect(storage.getItem("pol.places")).toBeNull();
  expect(storage.getItem("pol.apps:did:zu:lin")).toBe('{"apps":["a"]}');
  expect(storage.getItem("pol.apps:did:zu:lin:did:zu:othercity")).toBe('{"apps":["b"]}');
  expect(storage.getItem("pol.places:did:zu:lin")).toBe('[{"did":"did:zu:city"}]');

  const deletedDbs: string[] = [];
  const fakeIdb = {
    databases: async () => [
      { name: "pol-records:did:zu:lin" },
      { name: "pod-fs:did:zu:lin" },
      { name: "pol-data:did:zu:lin:custom" },
      { name: "pol-data:did:zu:lin:health" },
      { name: "pol-data:device:health" },
      { name: "pol-records:did:zu:kai" },
      { name: "pod-fs:did:zu:kai" },
    ],
    deleteDatabase: (name: string) => {
      deletedDbs.push(name);
      const req = { onsuccess: null as (() => void) | null, onerror: null, onblocked: null };
      queueMicrotask(() => req.onsuccess?.());
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  await purgeAccountStorage("did:zu:lin", { storage, idb: fakeIdb });
  expect(storage.getItem("pol.apps:did:zu:lin")).toBeNull();
  expect(storage.getItem("pol.apps:did:zu:lin:did:zu:othercity")).toBeNull();
  expect(storage.getItem("pol.places:did:zu:lin")).toBeNull();
  expect(storage.getItem("pol.apps:did:zu:kai")).toBe('{"apps":["k"]}');
  expect(deletedDbs).toContain("pod-fs:did:zu:lin");
  expect(deletedDbs).toContain("pol-records:did:zu:lin");
  expect(deletedDbs).toContain("pol-files:did:zu:lin");
  expect(deletedDbs).toContain("pol-data:did:zu:lin:personal");
  expect(deletedDbs).toContain("pol-data:did:zu:lin:custom");
  expect(deletedDbs).not.toContain("pol-data:did:zu:lin:health");
  expect(deletedDbs).not.toContain("pol-data:device:health");
  expect(deletedDbs).not.toContain("pol-records:did:zu:kai");
  expect(deletedDbs).not.toContain("pod-fs:did:zu:kai");

  storage.setItem("pol.apps:device", '{"apps":["health"]}');
  migrateAccountStorage("did:zu:newbie", storage);
  expect(storage.getItem("pol.apps:did:zu:newbie")).toBeNull();
  expect(storage.getItem("pol.apps:device")).toBeNull();
});

test("migrateHealthToDevice re-seals legacy DID-scoped health secrets and scratch items into pol-data:device:health", async () => {
  const storage = memStorage();
  const dbs = new Map<string, { meta: Map<string, unknown>; items: Map<string, unknown> }>();
  const ensure = (name: string) => {
    let db = dbs.get(name);
    if (!db) {
      db = { meta: new Map(), items: new Map() };
      dbs.set(name, db);
    }
    return db;
  };
  const legacyKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const legacy = ensure("pol-data:did:zu:lin:health");
  legacy.meta.set("key", legacyKey);
  const seal = async (k: CryptoKey, type: string, key: string, val: ValueMap) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: utf8(`health\u0000${type}\u0000${key}`).slice() },
        k,
        encode(val).slice(),
      ),
    );
    return { type, key, iv, ciphertext: ct };
  };
  legacy.items.set("health/secret\u0000box", await seal(legacyKey, "health/secret", "box", { key: new Uint8Array(32).fill(9) }));
  legacy.items.set(
    "health/scratch\u0000p:did:zu:lin:amk",
    await seal(legacyKey, "health/scratch", "p:did:zu:lin:amk", { json: '"sealed-amk"' }),
  );

  const fakeIdb = {
    databases: async () => [...dbs.keys()].map((name) => ({ name })),
    open: (name: string) => {
      const held = ensure(name);
      const req = {
        result: {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({}),
          close: () => {},
          transaction: (storeName: "meta" | "items") => {
            const map = held[storeName];
            const tx = {
              oncomplete: null as (() => void) | null,
              onerror: null as (() => void) | null,
              onabort: null as (() => void) | null,
              objectStore: () => ({
                get: (k: string) => {
                  const r = { result: map.get(k), onsuccess: null as (() => void) | null, onerror: null };
                  queueMicrotask(() => r.onsuccess?.());
                  return r;
                },
                getAll: () => {
                  const r = { result: [...map.values()], onsuccess: null as (() => void) | null, onerror: null };
                  queueMicrotask(() => r.onsuccess?.());
                  return r;
                },
                put: (v: unknown, k: string) => {
                  map.set(k, v);
                },
              }),
            };
            queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
            return tx;
          },
        },
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null,
      };
      queueMicrotask(() => req.onsuccess?.());
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  await migrateHealthToDevice("did:zu:lin", { storage, idb: fakeIdb });
  expect(storage.getItem("pol.health.device-migrated")).toBe("1");
  const dst = dbs.get("pol-data:device:health");
  expect(dst).toBeDefined();
  const dstKey = dst?.meta.get("key") as CryptoKey;
  const amkEntry = dst?.items.get("health/scratch\u0000p:device:amk") as {
    type: string;
    key: string;
    iv: Uint8Array;
    ciphertext: Uint8Array;
  };
  expect(amkEntry).toBeDefined();
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: amkEntry.iv.slice(), additionalData: utf8("health\u0000health/scratch\u0000p:device:amk").slice() },
    dstKey,
    amkEntry.ciphertext.slice(),
  );
  expect(decode(new Uint8Array(plain))).toEqual({ json: '"sealed-amk"' });
});

test("the account's OPFS records are deleted once the page that has them open lets their lock go, or after waitMs", async () => {
  const removed: number[] = [];
  const getDirectory = async () => ({
    async getDirectoryHandle(name: string) {
      expect(name).toBe("pol-records");
      return {
        async removeEntry(entry: string) {
          expect(entry).toBe("pol-records_3adid_3azu_3alin");
          removed.push(Date.now());
        },
      };
    },
  });
  let held = true;
  const waiting: (() => void)[] = [];
  const asked: string[] = [];
  const locks = {
    request(name: string, options: { readonly signal: AbortSignal }, callback: () => Promise<void>): Promise<unknown> {
      asked.push(name);
      return new Promise((resolve, reject) => {
        const run = () => void callback().then(resolve, reject);
        if (!held) return run();
        waiting.push(run);
        options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    },
  };
  const release = (): void => {
    held = false;
    for (const run of waiting.splice(0)) run();
  };
  const purging = purgeAccountStorage("did:zu:lin", { opfs: { locks, getDirectory, waitMs: 2_000 } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(removed).toEqual([]);
  const letGo = Date.now();
  release();
  await purging;
  expect(asked).toEqual(["pol-opfs-lock:pol-records:did:zu:lin"]);
  expect(removed).toHaveLength(1);
  expect(removed[0]).toBeGreaterThanOrEqual(letGo);
  held = true;
  await purgeAccountStorage("did:zu:lin", { opfs: { locks, getDirectory, waitMs: 30 } });
  expect(removed).toHaveLength(2);
});

test("keysHere reuses a single IndexedDB connection per instance and activeAccount skips health database enumeration", async () => {
  const storeMap = new Map<string, unknown>();
  const opened: { name: string; version: number | undefined }[] = [];
  let databasesCalls = 0;
  const makeReq = <T>(result: T) => {
    const req = { result, error: null, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };
  const openImpl = (name: string, version?: number) => {
    opened.push({ name, version });
    const db = {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({}),
      onversionchange: null as (() => void) | null,
      onclose: null as (() => void) | null,
      close: () => {
        db.onclose?.();
      },
      transaction: () => {
        const tx = {
          oncomplete: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onabort: null as (() => void) | null,
          objectStore: () => ({
            get: (k: string) => makeReq(storeMap.get(k)),
            getAllKeys: () => makeReq([...storeMap.keys()]),
            getAll: () => makeReq([...storeMap.values()]),
            put: (v: unknown, k: string) => {
              storeMap.set(k, v);
            },
            delete: (k: string) => {
              storeMap.delete(k);
            },
          }),
        };
        setTimeout(() => tx.oncomplete?.(), 0);
        return tx;
      },
    };
    const req = {
      result: db,
      error: null,
      onupgradeneeded: null as (() => void) | null,
      onsuccess: null as (() => void) | null,
      onerror: null as (() => void) | null,
    };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };
  const fakeIdb: IDBFactory = vi.fn().mockReturnValue({
    open: openImpl,
    databases: async () => {
      databasesCalls += 1;
      return [];
    },
  })();

  const keys = keysHere(fakeIdb);
  const lin = makeHeld("did:zu:lin", "lin");
  await keys.save(lin);
  expect((await keys.load())?.did).toBe("did:zu:lin");
  expect((await keys.get("did:zu:lin"))?.did).toBe("did:zu:lin");
  expect((await keys.list()).map((h) => h.did)).toEqual(["did:zu:lin"]);
  await keys.note("did:zu:lin", { name: "Lin" });
  expect(await keys.activate("did:zu:lin")).toBe(true);
  await keys.deactivate();
  await keys.forget("did:zu:lin");

  expect(opened).toEqual([{ name: "pol", version: 1 }]);

  const storage = memStorage();
  await activeAccount({ storage, idb: fakeIdb });
  expect(databasesCalls).toBe(0);
});

test("keysHere over KeyringKv persists multiple accounts in DRISL, activeAccount reads from KeyringKv, and purgeAccountStorage drops pol-records, pol-files, and pol-data OPFS dirs while preserving health", async () => {
  const map = new Map<string, Uint8Array>();
  let batches = 0;
  const kv: KeyringKv = {
    get: async (k) => {
      const v = map.get(k);
      return v ? new Uint8Array(v) : undefined;
    },
    entries: async () => [...map.entries()].map(([k, v]) => [k, new Uint8Array(v)] as const),
    put: async (k, v) => {
      map.set(k, new Uint8Array(v));
    },
    delete: async (k) => {
      map.delete(k);
    },
    batch: async (puts, deletes) => {
      batches += 1;
      for (const k of deletes) map.delete(k);
      for (const [k, v] of puts) map.set(k, new Uint8Array(v));
    },
    close: () => {},
  };

  const keys = keysHere(kv);
  const alice = { ...makeHeld("did:zu:alice", "Alice"), homeCity: "did:zu:homecity" };
  const bob = makeHeld("did:zu:bob", "Bob");

  await keys.save(alice);
  await keys.save(bob, false);
  await kv.put(`services:${alice.did}`, new Uint8Array([1]));
  await kv.put(`services:${bob.did}`, new Uint8Array([2]));
  expect(batches).toBe(2);
  expect((await keys.load())?.did).toBe("did:zu:alice");
  expect((await keys.list()).map((h) => h.did)).toEqual(["did:zu:alice", "did:zu:bob"]);

  await keys.note("did:zu:alice", { city: "did:zu:homecity", name: "Alice C", handle: "alice.city" });
  expect((await keys.get("did:zu:alice"))?.profiles).toEqual({
    "did:zu:homecity": { name: "Alice C", handle: "alice.city" },
  });

  const storage = memStorage({ "pol.apps": '{"apps":["bulletin"]}' });
  expect(await activeAccount({ storage, kv })).toBe("did:zu:alice");
  expect(storage.getItem("pol.apps:did:zu:alice")).toBe('{"apps":["bulletin"]}');
  expect(storage.getItem("pol.pod.anchor:did:zu:alice")).toBe("did:zu:homecity");

  expect(await keys.activate("did:zu:bob")).toBe(true);
  expect((await keys.load())?.did).toBe("did:zu:bob");
  await keys.deactivate();
  expect(await keys.load()).toBeUndefined();
  expect((await keys.list()).map((h) => h.did)).toEqual(["did:zu:bob", "did:zu:alice"]);
  await keys.forget("did:zu:alice");
  expect(await kv.get(`services:${alice.did}`)).toBeUndefined();
  expect(await kv.get(`services:${bob.did}`)).toEqual(new Uint8Array([2]));
  expect((await keys.list()).map((h) => h.did)).toEqual(["did:zu:bob"]);

  const recordDirs = new Set(["pol-records_3adid_3azu_3aalice", "pol-records_3adid_3azu_3abob"]);
  const auxDirs = new Set([
    "pol-files_3adid_3azu_3aalice",
    "pol-data_3adid_3azu_3aalice_3apersonal",
    "pol-data_3adid_3azu_3aalice_3adid_3azu_3aother_3apersonal",
    "pol-data_3adid_3azu_3aalice_3ahealth",
    "pol-data_3adevice_3ahealth",
    "pol-files_3adid_3azu_3abob",
    "pol-keys",
  ]);
  const requestedLocks: string[] = [];
  await purgeAccountStorage("did:zu:alice", {
    storage,
    opfs: {
      locks: {
        async request(name, _options, callback) {
          requestedLocks.push(name);
          await callback();
        },
      },
      async getDirectory() {
        return {
          async getDirectoryHandle(name: string) {
            if (name === "pol-records") {
              return {
                async removeEntry(sub: string) {
                  recordDirs.delete(sub);
                },
              };
            }
            if (name === "pol-sqlite") {
              return {
                async *entries(): AsyncIterable<[string, unknown]> {
                  for (const sub of [...auxDirs]) yield [sub, {}];
                },
                async removeEntry(sub: string) {
                  auxDirs.delete(sub);
                },
              };
            }
            throw new Error(`unexpected dir ${name}`);
          },
        };
      },
    },
  });

  expect([...recordDirs]).toEqual(["pol-records_3adid_3azu_3abob"]);
  expect([...auxDirs].sort()).toEqual(
    ["pol-data_3adid_3azu_3aalice_3ahealth", "pol-data_3adevice_3ahealth", "pol-files_3adid_3azu_3abob", "pol-keys"].sort(),
  );
  expect(requestedLocks.sort()).toEqual(
    [
      "pol-opfs-lock:pol-records:did:zu:alice",
      "pol-opfs-lock:pol-files:did:zu:alice",
      "pol-opfs-lock:pol-data:did:zu:alice:personal",
      "pol-opfs-lock:pol-data:did:zu:alice:did:zu:other:personal",
    ].sort(),
  );
});

test("activeAccount skips touching KeyringKv on fresh browser storage or signed-out hint, and reads on upgrading storage", async () => {
  const makeBrowserStorage = (initial: Record<string, string> = {}) => {
    const map = new Map<string, string>(Object.entries(initial));
    return {
      get length() {
        return map.size;
      },
      key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    };
  };

  let kvReads = 0;
  const heldRecord = encodeHeld({
    did: "did:zu:alice",
    secret: randomSecretKey(),
    saved: 100,
    used: 100,
  });
  const kvMap = new Map<string, Uint8Array>([
    ["current", encode("did:zu:alice")],
    ["account:did:zu:alice", heldRecord],
  ]);
  const countedKv = {
    get: async (k: string) => {
      kvReads += 1;
      return kvMap.get(k);
    },
    entries: async () => {
      kvReads += 1;
      return [...kvMap.entries()];
    },
    put: async (k: string, v: Uint8Array) => void kvMap.set(k, v),
    delete: async (k: string) => void kvMap.delete(k),
    close: () => {},
  };

  const incognitoStorage = makeBrowserStorage({ "pol.city": '{"did":"did:zu:city"}', "pol.visit": "1" });
  expect(await activeAccount({ storage: incognitoStorage, kv: countedKv })).toBeUndefined();
  expect(kvReads).toBe(0);

  const signedOutStorage = makeBrowserStorage({ "pol.keyring.hint": "signed-out", "pol.apps:did:zu:alice": "[]" });
  expect(await activeAccount({ storage: signedOutStorage, kv: countedKv })).toBeUndefined();
  expect(kvReads).toBe(0);

  const upgradingStorage = makeBrowserStorage({ "pol.apps:did:zu:alice": "[]" });
  expect(await activeAccount({ storage: upgradingStorage, kv: countedKv })).toBe("did:zu:alice");
  expect(kvReads).toBeGreaterThan(0);
  expect(upgradingStorage.getItem("pol.keyring.hint")).toBe("active");
  expect(upgradingStorage.getItem("pol.keyring.did")).toBe("did:zu:alice");
});

test("readBootAccount resolves active DID, signed-out, and fresh visits synchronously in 0 ms and falls back for legacy/reconcile/poisoned hints", async () => {
  const fresh = memStorage({ "pol.city": '{"did":"did:zu:city"}', "pol.visit": "1" });
  expect(readBootAccount(fresh)).toEqual({ resolved: true, did: undefined });
  expect(fresh.getItem("pol.keyring.hint")).toBe("none");
  expect(fresh.getItem("pol.keyring.did")).toBeNull();

  const signedOut = memStorage({ "pol.keyring.hint": "signed-out", "pol.keyring.did": "did:zu:stale" });
  expect(readBootAccount(signedOut)).toEqual({ resolved: true, did: undefined });
  expect(signedOut.getItem("pol.keyring.did")).toBeNull();

  const activeFast = memStorage({
    "pol.keyring.hint": "active",
    "pol.keyring.did": "did:zu:alice",
    "pol.apps": '{"apps":["events"]}',
  });
  expect(readBootAccount(activeFast)).toEqual({ resolved: true, did: "did:zu:alice" });
  expect(activeFast.getItem("pol.apps")).toBeNull();
  expect(activeFast.getItem("pol.apps:did:zu:alice")).toBe('{"apps":["events"]}');

  const legacyActive = memStorage({ "pol.keyring.hint": "active" });
  expect(readBootAccount(legacyActive)).toEqual({ resolved: false, did: undefined });

  const invalidDid = memStorage({ "pol.keyring.hint": "active", "pol.keyring.did": "not-a-did" });
  expect(readBootAccount(invalidDid)).toEqual({ resolved: false, did: undefined });

  const reconcile = memStorage({ "pol.keyring.hint": "reconcile", "pol.keyring.did": "did:zu:alice" });
  expect(readBootAccount(reconcile)).toEqual({ resolved: false, did: undefined });

  const poisonedEmpty = memStorage({ "pol.keyring.hint": "empty", "pol.keyring.did": "did:zu:alice" });
  expect(readBootAccount(poisonedEmpty)).toEqual({ resolved: false, did: undefined });

  const poisonedNone = memStorage({ "pol.keyring.hint": "none", "pol.pod.anchor:did:zu:alice": "did:zu:city" });
  expect(readBootAccount(poisonedNone)).toEqual({ resolved: false, did: undefined });

  const v02 = memStorage({ "sibian-os:langs": '["zh-Hans"]' });
  expect(readBootAccount(v02)).toEqual({ resolved: false, did: undefined });

  const s = memStorage();
  writeKeyringHint(s, "active", "did:zu:alice");
  expect(readActiveKeyringDid(s)).toBe("did:zu:alice");
  writeKeyringHint(s, "signed-out");
  expect(readActiveKeyringDid(s)).toBeUndefined();

  writeActiveKeyringDid(s, "did:zu:alice");
  writeKeyringHint(s, "empty");
  expect(readActiveKeyringDid(s)).toBeUndefined();

  writeActiveKeyringDid(s, "did:zu:alice");
  writeKeyringReconcileHint(s);
  expect(s.getItem("pol.keyring.hint")).toBe("reconcile");
  expect(readActiveKeyringDid(s)).toBeUndefined();

  writeKeyringHint(s, "active", "did:zu:alice");
  await purgeAccountStorage("did:zu:bob", { storage: s });
  expect(readActiveKeyringDid(s)).toBe("did:zu:alice");
  await purgeAccountStorage("did:zu:alice", { storage: s });
  expect(readActiveKeyringDid(s)).toBeUndefined();
});

test("activeAccount never poisons keyring hint on transient errors or degraded fallback, and self-heals legacy empty hints", async () => {
  const heldRecord = encodeHeld({
    did: "did:zu:ernest",
    secret: randomSecretKey(),
    saved: 100,
    used: 100,
  });
  const kvMap = new Map<string, Uint8Array>([
    ["current", encode("did:zu:ernest")],
    ["account:did:zu:ernest", heldRecord],
  ]);

  let failing = true;
  const flakyKv: KeyringKv = {
    get: async (k: string) => {
      if (failing) throw new Error("OPFS SQLite Worker closed");
      return kvMap.get(k);
    },
    entries: async () => {
      if (failing) throw new Error("OPFS SQLite Worker closed");
      return [...kvMap.entries()];
    },
    put: async (k: string, v: Uint8Array) => void kvMap.set(k, v),
    delete: async (k: string) => void kvMap.delete(k),
    close: () => {},
  };

  const activeStorage = memStorage({ "pol.keyring.hint": "active", "sibian-os:langs": '["zh-Hans"]' });
  expect(await activeAccount({ storage: activeStorage, kv: flakyKv })).toBeUndefined();
  failing = false;
  expect(await activeAccount({ storage: activeStorage, kv: flakyKv })).toBe("did:zu:ernest");
  expect(activeStorage.getItem("pol.keyring.hint")).toBe("active");

  const poisonedStorage = memStorage({ "pol.keyring.hint": "empty", "sibian-os:langs": '["zh-Hans"]' });
  expect(await activeAccount({ storage: poisonedStorage, kv: flakyKv })).toBe("did:zu:ernest");
  expect(poisonedStorage.getItem("pol.keyring.hint")).toBe("active");

  let degradedFlag = true;
  const degradedEmptyKv: KeyringKv & { degraded(): boolean } = {
    degraded: () => degradedFlag,
    get: async (k: string) => (degradedFlag ? undefined : kvMap.get(k)),
    entries: async () => (degradedFlag ? [] : [...kvMap.entries()]),
    put: async () => {},
    delete: async () => {},
    close: () => {},
  };
  const v02Storage = memStorage({ "sibian-os:langs": '["zh-Hans"]' });
  expect(await activeAccount({ storage: v02Storage, kv: degradedEmptyKv })).toBeUndefined();
  expect(v02Storage.getItem("pol.keyring.hint")).toBeNull();
  degradedFlag = false;
  expect(await activeAccount({ storage: v02Storage, kv: degradedEmptyKv })).toBe("did:zu:ernest");

  const barePoisonedStorage = memStorage({ "pol.keyring.hint": "empty" });
  expect(await activeAccount({ storage: barePoisonedStorage, kv: degradedEmptyKv })).toBe("did:zu:ernest");
  expect(barePoisonedStorage.getItem("pol.keyring.hint")).toBe("active");

  const v02NoneStorage = memStorage({ "sibian-os:langs": '["zh-Hans"]' });
  writeKeyringHint(v02NoneStorage, "empty");
  expect(v02NoneStorage.getItem("pol.keyring.hint")).toBe("none");
  expect(readExplicitKeyringHint(v02NoneStorage)).toBe("empty");

  const poisonedNoneWithV03 = memStorage({ "pol.keyring.hint": "none", "pol.pod.anchor:did:zu:ernest": "did:zu:city" });
  expect(readExplicitKeyringHint(poisonedNoneWithV03)).toBeUndefined();
  expect(await activeAccount({ storage: poisonedNoneWithV03, kv: degradedEmptyKv })).toBe("did:zu:ernest");
  expect(poisonedNoneWithV03.getItem("pol.keyring.hint")).toBe("active");

  failing = true;
  const transientEmptyStorage = memStorage({ "pol.keyring.hint": "empty", "pol.city": '{"did":"did:zu:city"}' });
  expect(await activeAccount({ storage: transientEmptyStorage, kv: flakyKv })).toBeUndefined();
  expect(transientEmptyStorage.getItem("pol.keyring.hint")).toBe("empty");
  failing = false;
  expect(await activeAccount({ storage: transientEmptyStorage, kv: flakyKv })).toBe("did:zu:ernest");
  expect(transientEmptyStorage.getItem("pol.keyring.hint")).toBe("active");

  degradedFlag = true;
  const degradedBareStorage = memStorage({ "pol.keyring.hint": "empty" });
  expect(await activeAccount({ storage: degradedBareStorage, kv: degradedEmptyKv })).toBeUndefined();
  expect(degradedBareStorage.getItem("pol.keyring.hint")).toBe("empty");
  degradedFlag = false;
  expect(await activeAccount({ storage: degradedBareStorage, kv: degradedEmptyKv })).toBe("did:zu:ernest");
  expect(degradedBareStorage.getItem("pol.keyring.hint")).toBe("active");
});

test("purgeAccountStorage deletes standalone >16KB blob directories in pol-files-blobs and retries transient busy handles", async () => {
  const storage = memStorage({
    "pol.keyring.hint": "active",
    "pol.keyring.did": "did:zu:alice",
  });
  const recordDirs = new Set(["pol-records_3adid_3azu_3aalice", "pol-records_3adid_3azu_3abob"]);
  const auxDirs = new Set(["pol-files_3adid_3azu_3aalice", "pol-files_3adid_3azu_3abob"]);
  const blobDirs = new Set(["pol-files_3adid_3azu_3aalice", "pol-files_3adid_3azu_3abob"]);
  let busyAttempts = 0;

  await purgeAccountStorage("did:zu:alice", {
    storage,
    opfs: {
      locks: {
        async request(_name, _options, callback) {
          await callback();
        },
      },
      async getDirectory() {
        return {
          async getDirectoryHandle(name: string) {
            if (name === "pol-records") {
              return {
                async removeEntry(sub: string) {
                  recordDirs.delete(sub);
                },
              };
            }
            if (name === "pol-sqlite") {
              return {
                async *entries(): AsyncIterable<[string, unknown]> {
                  for (const sub of [...auxDirs]) yield [sub, {}];
                },
                async removeEntry(sub: string) {
                  if (busyAttempts < 2) {
                    busyAttempts += 1;
                    throw new DOMException("Handle still closing", "NoModificationAllowedError");
                  }
                  auxDirs.delete(sub);
                },
              };
            }
            if (name === "pol-files-blobs") {
              return {
                async *entries(): AsyncIterable<[string, unknown]> {
                  for (const sub of [...blobDirs]) yield [sub, {}];
                },
                async removeEntry(sub: string) {
                  blobDirs.delete(sub);
                },
              };
            }
            throw new DOMException("Not found", "NotFoundError");
          },
        };
      },
    },
  });

  expect([...recordDirs]).toEqual(["pol-records_3adid_3azu_3abob"]);
  expect([...auxDirs]).toEqual(["pol-files_3adid_3azu_3abob"]);
  expect([...blobDirs]).toEqual(["pol-files_3adid_3azu_3abob"]);
  expect(busyAttempts).toBe(2);
});
