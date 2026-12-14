import { chmodSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { encodeHeld } from "@pol/contract/identity";
import { EMPTY_PATHS, entriesOf, latest, type Paths, type Unit } from "@pol/contract/projection";
import { randomSecretKey, utf8 } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import {
  CityService,
  DataService,
  FileService,
  identityOf,
  KeyService,
  LinkService,
  ProjectionService,
  RecordClient,
} from "../src/index.ts";
import {
  defaultPolDataDir,
  NodeStorageService,
  openNodeDataDb,
  openNodeDidStore,
  openNodeFileDb,
  openNodeIdempotencyStore,
  openNodeKeyringKv,
  openNodeRecordDb,
} from "../src/node-storage.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bc57kuynij5us2z5llvflxqm";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = join(tmpdir(), `pol-node-storage-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function noteCountUnit(): Unit<Paths<string>, readonly string[]> {
  return {
    key: "test.notes",
    reads: [{ type: "pol/note" }],
    version: 1,
    localOnly: true,
    init: () => EMPTY_PATHS,
    apply(state, rec) {
      if (rec.header.type !== "pol/note") return state;
      return latest(state, rec, (r) => (typeof r.body?.text === "string" ? r.body.text : ""));
    },
    view(state) {
      return entriesOf(state).map((e) => e.value);
    },
  };
}

async function bootNodeKernel(dir: string, secret: Uint8Array, keep = "auto"): Promise<Context> {
  const root = new Context();
  root.on("link/fetch", () => Promise.reject(new TypeError("offline")));
  await root.use(NodeStorageService, { dir });
  await root.use(KeyService, { sensitive: [] });
  root.keys.load(identityOf(ALICE, secret));
  await root.use(LinkService, { origin: "http://127.0.0.1:9" });
  await root.use(CityService, { city: CITY, label: "Test City" });
  await root.use(RecordClient, { directory: "http://127.0.0.1:9", dev: true, keep, name: `pol-records:${ALICE}` });
  await root.use(DataService, { space: "personal", keep, name: `pol-data:${ALICE}` });
  await root.use(FileService, { keep, name: `pol-files:${ALICE}` });
  await root.use(ProjectionService, { settleMs: 0 });
  return root;
}

test("defaultPolDataDir honors XDG_DATA_HOME and falls back to ~/.local/share/pol", () => {
  expect(defaultPolDataDir({ XDG_DATA_HOME: "/tmp/custom-xdg" })).toBe("/tmp/custom-xdg/pol");
  expect(defaultPolDataDir({})).toMatch(/\.local\/share\/pol$/);
});

test("NodeStorageService enforces 0700 directory mode and 0600 SQLite/WAL/SHM/keyring permissions, persisting records, encrypted data, files, and keyrings across restarts", async () => {
  const dir = makeTempDir();
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  chmodSync(dir, 0o755);

  const aliceSecret = randomSecretKey();
  const bobSecret = randomSecretKey();
  let savedCid = "";

  const root1 = await bootNodeKernel(dir, aliceSecret);
  expect(statSync(dir).mode & 0o777).toBe(0o700);

  const keyring1 = root1.bail("identity/keyring");
  expect(keyring1).toBeDefined();
  await keyring1?.batch?.(
    [
      [`account:${ALICE}`, encodeHeld({ did: ALICE, secret: aliceSecret, name: "alice" })],
      [`account:${BOB}`, encodeHeld({ did: BOB, secret: bobSecret, name: "bob" })],
    ],
    [],
  );

  const didStore1 = root1.nodeStorage.didStore();
  await didStore1.put({
    v: 1,
    did: ALICE,
    directory: "http://127.0.0.1:9",
    keys: ["z6MkTest"],
    handles: ["alice.test"],
    services: {},
    active: true,
    removedAt: [],
    fetchedAt: 1_700_000_000_000,
  });

  await root1
    .intercept("keys", { types: ["pol/note"] })
    .intercept("data", { read: ["draft/item"], write: ["draft/item"] })
    .intercept("files", { write: ["text/plain"] })
    .use({
      name: "@app/writer",
      inject: ["store", "data", "files"],
      async apply(ctx: Context) {
        await ctx.store.write({ type: "pol/note", key: "n-1", to: CITY, body: { text: "hello node sqlite" } });
        await ctx.data.write("draft/item", "d-1", { secretNote: "encrypted-value" });
        const kept = await ctx.files.put(utf8("file-payload-bytes"), "text/plain");
        savedCid = kept.cid;
      },
    });

  for (const name of readdirSync(dir)) {
    const mode = statSync(join(dir, name)).mode & 0o777;
    expect(mode, `${name} should be 0600`).toBe(0o600);
  }

  await root1.fiber.dispose();

  const root2 = await bootNodeKernel(dir, aliceSecret);
  const keyring2 = root2.keys.keyring();
  const entries = await keyring2?.entries();
  expect(entries?.map(([k]) => k)).toEqual([`account:${BOB}`, `account:${ALICE}`]);

  const cachedDid = await root2.nodeStorage.didStore().get(ALICE);
  expect(cachedDid).toMatchObject({ did: ALICE, handles: ["alice.test"] });

  let readRecords: unknown[] = [];
  let readData: unknown[] = [];
  let readBytes: Uint8Array | undefined;

  await root2
    .intercept("keys", { types: ["pol/note"] })
    .intercept("data", { read: ["draft/item"], write: ["draft/item"] })
    .intercept("files", { write: ["text/plain"] })
    .use({
      name: "@app/writer",
      inject: ["store", "data", "files"],
      async apply(ctx: Context) {
        readRecords = await ctx.store.localQuery({ by: ALICE, type: "pol/note" });
        readData = await ctx.data.read("draft/item");
        readBytes = await ctx.files.read(savedCid);
      },
    });

  expect(readRecords).toMatchObject([{ body: { text: "hello node sqlite" } }]);
  expect(readData).toEqual([{ key: "d-1", value: { secretNote: "encrypted-value" } }]);
  expect(readBytes).toEqual(utf8("file-payload-bytes"));

  await root2.fiber.dispose();
});

test("SQLite reads preserve explicit empty destinations in cached paths and paged results", async () => {
  const dir = makeTempDir();
  const secret = randomSecretKey();
  const type = "pol/note";
  const check = async (ctx: Context) => {
    const q = { type, to: "" };
    const rows = await ctx.store.localQueryAll([
      { ...q, by: ALICE, key: "local" },
      { ...q, by: ALICE, key: "absent" },
      q,
      { ...q, limit: 1 },
      { ...q, all: true },
    ]);
    expect(rows.map((records) => records.map((record) => record.header.key))).toEqual([["local"], [], ["local"], ["local"], ["local"]]);
  };

  const root = await bootNodeKernel(dir, secret);
  try {
    await root.intercept("keys", { types: [type] }).use({
      name: "local-writer",
      inject: ["store"],
      async apply(ctx: Context) {
        await ctx.store.write({ type, key: "local", body: {}, to: "" });
        await ctx.store.write({ type, key: "absent", body: {} });
        await ctx.store.write({ type, key: "city", body: {}, to: CITY });
      },
    });
    await check(root);
  } finally {
    await root.fiber.dispose();
  }
  const reopened = await bootNodeKernel(dir, secret);
  try {
    await check(reopened);
  } finally {
    await reopened.fiber.dispose();
  }
});

test("views.db unit snapshot hydrates on warm reopen with zero record-table reads and recovers cleanly", async () => {
  const dir = makeTempDir();
  const secret = randomSecretKey();

  const root1 = await bootNodeKernel(dir, secret);
  let initialView: readonly string[] = [];
  await root1.intercept("keys", { types: ["pol/note"] }).use({
    name: "notes-bench",
    inject: ["store", "projections"],
    async apply(ctx: Context) {
      for (let i = 0; i < 1000; i++) {
        await ctx.store.write({ type: "pol/note", key: `k-${i}`, to: CITY, body: { text: `note-${i}` } });
      }
      const src = ctx.projections.register(noteCountUnit());
      initialView = await src.settled();
    },
  });
  expect(initialView).toHaveLength(1000);
  await root1.nodeStorage.flush();
  await root1.fiber.dispose();

  const root2 = await bootNodeKernel(dir, secret);
  await root2.store.ready();
  const rawRecordDb = root2.nodeStorage.recordDb(`pol-records:${ALICE}`);
  rawRecordDb.rowsRead = 0;

  let warmView: readonly string[] = [];
  await root2.intercept("keys", { types: ["pol/note"] }).use({
    name: "notes-bench",
    inject: ["projections"],
    async apply(ctx: Context) {
      const src = ctx.projections.register(noteCountUnit());
      warmView = await src.settled();
    },
  });
  expect(warmView).toHaveLength(1000);
  expect(rawRecordDb.rowsRead).toBe(0);

  await rawRecordDb.recoverViews();
  for (const name of readdirSync(dir)) {
    expect(statSync(join(dir, name)).mode & 0o777, name).toBe(0o600);
  }
  await root2.fiber.dispose();

  const standaloneDir = makeTempDir();
  const recDb = openNodeRecordDb(join(standaloneDir, "r.sqlite"));
  const dataDb = openNodeDataDb(join(standaloneDir, "d.sqlite"));
  const fileDb = openNodeFileDb(join(standaloneDir, "f.sqlite"));
  const keyKv = openNodeKeyringKv(join(standaloneDir, "k.sqlite"));
  const didDb = openNodeDidStore(join(standaloneDir, "did.sqlite"));
  await keyKv.put("k1", Uint8Array.of(1, 2, 3));
  expect(await keyKv.get("k1")).toEqual(Uint8Array.of(1, 2, 3));
  await keyKv.delete("k1");
  expect(await keyKv.get("k1")).toBeUndefined();
  await didDb.delete(ALICE);
  recDb.close();
  dataDb.close();
  fileDb.close();
  keyKv.close();
  didDb.close();
}, 15_000);

test("NodeStorageService and node storage helpers reject pre-existing symlinks without modifying target permissions", async () => {
  const base = makeTempDir();
  mkdirSync(base, { recursive: true });

  const outsideDir = join(base, "outside-dir");
  mkdirSync(outsideDir, { mode: 0o755 });
  chmodSync(outsideDir, 0o755);
  const symlinkDir = join(base, "symlink-dir");
  symlinkSync(outsideDir, symlinkDir);

  const rootBadDir = new Context();
  await expect(rootBadDir.use(NodeStorageService, { dir: symlinkDir })).rejects.toThrow(/symlink/i);
  expect(statSync(outsideDir).mode & 0o777).toBe(0o755);
  await rootBadDir.fiber.dispose();

  const outsideFile = join(base, "outside.txt");
  writeFileSync(outsideFile, "keep-me");
  chmodSync(outsideFile, 0o644);

  const dataDir = join(base, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  const symlinkDb = join(dataDir, "keys-pol-keys.sqlite");
  symlinkSync(outsideFile, symlinkDb);

  const rootBadDb = new Context();
  await rootBadDb.use(NodeStorageService, { dir: dataDir });
  expect(() => rootBadDb.nodeStorage.keyring()).toThrow(/symlink/i);
  expect(statSync(outsideFile).mode & 0o777).toBe(0o644);
  await rootBadDb.fiber.dispose();

  const sidecarDir = join(base, "sidecar");
  mkdirSync(sidecarDir, { mode: 0o700 });
  const recordPath = join(sidecarDir, "r.sqlite");
  symlinkSync(outsideFile, `${recordPath}.views.db`);
  expect(() => openNodeRecordDb(recordPath)).toThrow(/symlink/i);
  expect(statSync(outsideFile).mode & 0o777).toBe(0o644);
});

test("NodeStorageService idempotencyStore persists outcomes in views.db with 0600 permissions and first-write-wins semantics across restarts", async () => {
  const dir = makeTempDir();
  const root1 = new Context();
  await root1.use(NodeStorageService, { dir });
  const store1 = root1.nodeStorage.idempotencyStore();
  store1.set({
    app: "notes",
    command: "write",
    key: "k-persist",
    requestHash: "hash-a",
    outcome: { ok: true, data: { written: true } },
    createdAt: 1_700_000_000_000,
  });
  store1.set({
    app: "notes",
    command: "write",
    key: "k-persist",
    requestHash: "hash-b",
    outcome: { ok: true, data: { written: false } },
    createdAt: 1_700_000_001_000,
  });
  expect(store1.get("notes", "write", "k-persist")).toEqual({
    requestHash: "hash-a",
    outcome: { ok: true, data: { written: true } },
    createdAt: 1_700_000_000_000,
  });
  await root1.fiber.dispose();

  for (const name of readdirSync(dir)) {
    expect(statSync(join(dir, name)).mode & 0o777, name).toBe(0o600);
  }

  const reopened = openNodeIdempotencyStore(join(dir, "views.db"));
  try {
    expect(reopened.get("notes", "write", "k-persist")).toEqual({
      requestHash: "hash-a",
      outcome: { ok: true, data: { written: true } },
      createdAt: 1_700_000_000_000,
    });
    expect(reopened.get("notes", "write", "missing")).toBeUndefined();
  } finally {
    reopened.close();
  }
});

test("opens an existing device SQLite database containing legacy cells tables cleanly", async () => {
  const dir = makeTempDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dbPath = join(dir, "legacy.sqlite");
  const raw = new DatabaseSync(dbPath);
  raw.exec("create table cells (by_did text not null, slot text not null, cid blob not null, bytes blob not null)");
  raw.close();
  chmodSync(dbPath, 0o600);

  const recDb = openNodeRecordDb(dbPath);
  try {
    expect((await recDb.open()).ids).toEqual([]);
  } finally {
    recDb.close();
  }
});

test("the Node adapter honors memory-only data spaces while keeping explicit test or host injection available", async () => {
  const dir = makeTempDir();
  const ctx = new Context();
  try {
    await ctx.use(NodeStorageService, { dir });
    await ctx.use(DataService, { name: "pol-data:visitor", space: "personal", keep: "memory" });
    const data = ctx.intercept("data", { read: ["draft/item"], write: ["draft/item"] }).data;
    await data.write("draft/item", "sample", { text: "only in memory" });
    expect(await data.read("draft/item")).toMatchObject([{ value: { text: "only in memory" } }]);
    expect(readdirSync(dir).filter((file) => file.startsWith("data-"))).toEqual([]);
  } finally {
    await ctx.fiber.dispose();
  }
});

test("an explicitly memory-only Node host keeps records, app data and attached files off disk", async () => {
  const dir = makeTempDir();
  const secret = randomSecretKey();
  const root = await bootNodeKernel(dir, secret, "memory");
  try {
    const app = root
      .intercept("keys", { types: ["pol/note"] })
      .intercept("data", { read: ["draft/item"], write: ["draft/item"] })
      .intercept("files", { write: ["text/plain"] });
    const file = await app.files.put(utf8("ephemeral file"), "text/plain");
    await app.store.write({ type: "pol/note", key: "one", to: CITY, body: { text: "ephemeral record", file: file.ref } });
    await app.data.write("draft/item", "sample", { text: "ephemeral draft" });
    expect(await root.store.localQuery({ by: ALICE, type: "pol/note" })).toHaveLength(1);
    expect(await root.files.bytesLocal(file.cid)).toEqual(utf8("ephemeral file"));
    expect(await app.data.read("draft/item")).toHaveLength(1);
    expect(readdirSync(dir).filter((name) => /^(records|files|data)-/.test(name))).toEqual([]);
    expect(root.store.inspect().backend).toBe("memory");
  } finally {
    await root.fiber.dispose();
  }
});

test("a Node Pod finishes its last encrypted write before disposal and cannot reopen through an old reference", async () => {
  const dir = makeTempDir();
  const open = async () => {
    const ctx = new Context();
    await ctx.use(NodeStorageService, { dir });
    await ctx.use(DataService, { name: `pol-data:${ALICE}`, space: "personal" });
    const data = ctx.intercept("data", { read: ["draft/item"], write: ["draft/item"] }).data;
    return { ctx, data };
  };
  const active = await open();
  const writing = active.data.write("draft/item", "saved", { text: "before switch" });
  await Promise.all([active.ctx.fiber.dispose(), writing]);
  await expect(active.data.write("draft/item", "stale", { text: "after switch" })).rejects.toThrow();
  const reopened = await open();
  try {
    expect(await reopened.data.read("draft/item")).toEqual([{ key: "saved", value: { text: "before switch" } }]);
  } finally {
    await reopened.ctx.fiber.dispose();
  }
});

test("NodeStorageService closeIdempotencyStores closes evicted account handles while preserving persisted entries", async () => {
  const dir = makeTempDir();
  const root = new Context();
  try {
    await root.use(NodeStorageService, { dir });
    const storeA = root.nodeStorage.idempotencyStore(`pol.apps:${ALICE}`);
    const storeB = root.nodeStorage.idempotencyStore(`pol.apps:${BOB}`);
    storeA.set({
      app: "memo",
      command: "write",
      key: "k-a",
      requestHash: "hash-a",
      outcome: { ok: true, data: { who: "alice" } },
      createdAt: 1_700_000_000_000,
    });
    storeB.set({
      app: "memo",
      command: "write",
      key: "k-b",
      requestHash: "hash-b",
      outcome: { ok: true, data: { who: "bob" } },
      createdAt: 1_700_000_000_001,
    });

    const handles = (root.nodeStorage as unknown as { m: { idempotencyStores: Map<string, unknown> } }).m.idempotencyStores;
    expect(handles.size).toBe(2);

    root.nodeStorage.closeIdempotencyStores(`pol.apps:${BOB}`);
    expect([...handles.keys()]).toEqual([`pol.apps:${BOB}`]);

    root.nodeStorage.closeIdempotencyStores();
    expect(handles.size).toBe(0);

    const reopenedA = root.nodeStorage.idempotencyStore(`pol.apps:${ALICE}`);
    expect(reopenedA.get("memo", "write", "k-a")).toEqual({
      requestHash: "hash-a",
      outcome: { ok: true, data: { who: "alice" } },
      createdAt: 1_700_000_000_000,
    });
  } finally {
    await root.fiber.dispose();
  }
});
