import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CITY_CARD_KEY, CITY_CARD_TYPE } from "@pol/contract/city";
import { purgePodStorage } from "@pol/contract/pod";
import { keyedUnit } from "@pol/contract/projection";
import { encode, ROLE_TYPE, recordCid } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import { checkpointDbName } from "../src/checkpoint-idb.ts";
import { CityService } from "../src/city.ts";
import { KeyService } from "../src/keys.ts";
import { LinkService } from "../src/link.ts";
import { ProjectionService } from "../src/projections.ts";
import { columnsOf, type PagedRecordDb, type RecordDb } from "../src/record-db.ts";
import { RecordClient } from "../src/records.ts";
import { selfKey } from "../src/self-key.ts";
import { SqliteRecordDb } from "../src/sqlite-db.ts";
import { FakeIndexedDb } from "./fake-idb.ts";
import { ALICE, alice, CITY, city, LINK, make, T } from "./rig.ts";

const POST = "notice/post";
const KEYS: Record<string, string[]> = { [ALICE]: [alice.pub], [CITY]: [city.pub] };

const dirs: string[] = [];
const cleanups: (() => void)[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-checkpoint-idb-"));
  dirs.push(dir);
  return dir;
}

function installFakeIdb(): FakeIndexedDb {
  const fake = new FakeIndexedDb();
  const prev = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { value: fake, configurable: true, writable: true });
  cleanups.push(() => {
    if (prev) Object.defineProperty(globalThis, "indexedDB", prev);
    else delete (globalThis as { indexedDB?: unknown }).indexedDB;
  });
  return fake;
}

function deferOpen(db: SqliteRecordDb): { readonly wrapped: PagedRecordDb; readonly release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wrapped = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "open") {
        return async () => {
          await gate;
          return target.open();
        };
      }
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { wrapped, release };
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("pre-WASM IndexedDB checkpoint mirror", () => {
  test("ProjectionService hydrates unit view before slow SQLite open finishes and reconciles delta on open", async () => {
    const fakeIdb = installFakeIdb();
    const dir = tempDir();
    const dbPath = join(dir, "records.db");
    const dbName = `pol-records:${ALICE}`;

    const titlesUnit = keyedUnit({
      key: "posts.checkpoint",
      reads: [{ type: POST, to: CITY }],
      localOnly: true,
      decode: (rec) => (typeof rec.body?.text === "string" ? rec.body.text : undefined),
      view: (paths) => [...paths.values()].map((e) => e.value).sort(),
    });

    const setupCtx = async (db: RecordDb) => {
      const ctx = new Context();
      ctx.on("link/fetch", async () => new Response(null, { status: 503 }));
      ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
      ctx.on("store/db", () => db);
      await ctx.plugin(KeyService, { sensitive: [] });
      ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
      await ctx.plugin(LinkService, LINK);
      await ctx.plugin(RecordClient, {
        directory: "http://dir.invalid",
        dev: true,
        keep: "auto",
        name: dbName,
        verifyWorkers: 0,
      });
      await ctx.plugin(ProjectionService, { settleMs: 0, snapshotDebounceMs: 0, evictAfterMs: 0 });
      return ctx;
    };

    const db1 = new SqliteRecordDb(dbPath);
    const ctx1 = await setupCtx(db1);
    await ctx1.store.ready();
    const r1 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "p1", at: T }, { text: "one" });
    const r2 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "p2", at: T + 1 }, { text: "two" });
    await ctx1.store.acceptAll([
      ...(r1.body ? [{ header: r1.header, body: r1.body }] : []),
      ...(r2.body ? [{ header: r2.header, body: r2.body }] : []),
    ]);
    const s1 = ctx1.projections.register(titlesUnit);
    expect(await s1.settled()).toEqual(["one", "two"]);
    await ctx1.projections.flushSnapshots();
    expect(fakeIdb.has(checkpointDbName(dbName))).toBe(true);
    await ctx1.fiber.dispose();

    const db2 = new SqliteRecordDb(dbPath);
    const r3 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "p3", at: T + 2 }, { text: "three" });
    await db2.putAll({
      records: [{ cid: recordCid(r3.header).toString(), header: encode(r3.header), ...columnsOf(r3.header) }],
      bodies: [[r3.header.body?.toString() ?? "", encode(r3.body)]],
      dropped: [],
    });

    const { wrapped, release } = deferOpen(db2);
    const ctx2 = await setupCtx(wrapped);
    expect(ctx2.store.isReady()).toBe(false);

    const s2 = ctx2.projections.register(titlesUnit);
    const unsub = s2.subscribe(() => undefined);
    await vi.waitFor(() => expect(s2.status.getSnapshot().ready).toBe(true), { timeout: 1_000 });
    expect(ctx2.store.isReady()).toBe(false);
    expect(s2.getSnapshot()).toEqual(["one", "two"]);

    release();
    expect(await s2.settled()).toEqual(["one", "three", "two"]);
    expect(ctx2.store.isReady()).toBe(true);

    unsub();
    await ctx2.fiber.dispose();
  });

  test("ProjectionService overwrites stale pre-WASM checkpoint when SQLite opens with a new dbEpoch", async () => {
    installFakeIdb();
    const dir = tempDir();
    const dbName = `pol-records:${ALICE}`;

    const titlesUnit = keyedUnit({
      key: "posts.epoch",
      reads: [{ type: POST, to: CITY }],
      localOnly: true,
      decode: (rec) => (typeof rec.body?.text === "string" ? rec.body.text : undefined),
      view: (paths) => [...paths.values()].map((e) => e.value).sort(),
    });

    const setupCtx = async (db: RecordDb) => {
      const ctx = new Context();
      ctx.on("link/fetch", async () => new Response(null, { status: 503 }));
      ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
      ctx.on("store/db", () => db);
      await ctx.plugin(KeyService, { sensitive: [] });
      ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
      await ctx.plugin(LinkService, LINK);
      await ctx.plugin(RecordClient, {
        directory: "http://dir.invalid",
        dev: true,
        keep: "auto",
        name: dbName,
        verifyWorkers: 0,
      });
      await ctx.plugin(ProjectionService, { settleMs: 0, snapshotDebounceMs: 0, evictAfterMs: 0 });
      return ctx;
    };

    const db1 = new SqliteRecordDb(join(dir, "old.db"));
    const ctx1 = await setupCtx(db1);
    await ctx1.store.ready();
    const r1 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "old", at: T }, { text: "stale" });
    if (r1.body) await ctx1.store.acceptAll([{ header: r1.header, body: r1.body }]);
    const s1 = ctx1.projections.register(titlesUnit);
    expect(await s1.settled()).toEqual(["stale"]);
    await ctx1.projections.flushSnapshots();
    await ctx1.fiber.dispose();

    const db2 = new SqliteRecordDb(join(dir, "fresh.db"));
    const r2 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "new", at: T + 1 }, { text: "fresh" });
    await db2.putAll({
      records: [{ cid: recordCid(r2.header).toString(), header: encode(r2.header), ...columnsOf(r2.header) }],
      bodies: [[r2.header.body?.toString() ?? "", encode(r2.body)]],
      dropped: [],
    });

    const { wrapped, release } = deferOpen(db2);
    const ctx2 = await setupCtx(wrapped);
    const s2 = ctx2.projections.register(titlesUnit);
    await vi.waitFor(() => expect(s2.getSnapshot()).toEqual(["stale"]), { timeout: 1_000 });

    release();
    expect(await s2.settled()).toEqual(["fresh"]);
    await ctx2.fiber.dispose();
  });

  test("CityService hydrates verified governance summary before SQLite open finishes and reconciles cleanly", async () => {
    installFakeIdb();
    const dir = tempDir();
    const dbPath = join(dir, "city.db");
    const dbName = `pol-records:${ALICE}`;

    const joinRec = await make(
      alice,
      { by: ALICE, to: CITY, type: ROLE_TYPE, key: "join-a", at: T },
      { who: ALICE, kind: "resident", ok: true },
    );
    const joinCid = recordCid(joinRec.header);
    const admit = await make(
      city,
      { by: CITY, to: CITY, type: ROLE_TYPE, key: "r-1", at: T + 1, prev: [joinCid] },
      { who: ALICE, kind: "resident", ok: true },
    );
    const admitCid = recordCid(admit.header);
    const grant = await make(
      city,
      { by: CITY, to: CITY, type: ROLE_TYPE, key: "r-2", at: T + 2, prev: [admitCid] },
      { who: ALICE, kind: "coordinator", ok: true },
    );
    const card = await make(
      city,
      { by: CITY, to: CITY, type: CITY_CARD_TYPE, key: CITY_CARD_KEY, at: T + 3 },
      { name: "Test City", closed: T + 100 },
    );

    const setupCityCtx = async (db: RecordDb) => {
      const ctx = new Context();
      ctx.on("link/fetch", async () => new Response(null, { status: 503 }));
      ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
      ctx.on("store/db", () => db);
      await ctx.plugin(KeyService, { sensitive: [] });
      ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
      await ctx.plugin(LinkService, LINK);
      await ctx.plugin(RecordClient, {
        directory: "http://dir.invalid",
        dev: true,
        keep: "auto",
        name: dbName,
        verifyWorkers: 0,
      });
      await ctx.plugin(CityService, { city: CITY, label: "Test City", freshMs: 5_000 });
      return ctx;
    };

    const db1 = new SqliteRecordDb(dbPath);
    const ctx1 = await setupCityCtx(db1);
    await ctx1.store.ready();
    await ctx1.store.acceptAll([
      { header: joinRec.header, ...(joinRec.body ? { body: joinRec.body } : {}) },
      { header: admit.header, ...(admit.body ? { body: admit.body } : {}) },
      { header: grant.header, ...(grant.body ? { body: grant.body } : {}) },
      { header: card.header, ...(card.body ? { body: card.body } : {}) },
    ]);
    await vi.waitFor(() => {
      const snap = ctx1.city.source.getSnapshot();
      expect(snap.loaded).toBe(true);
      expect(snap.resident).toBe(true);
      expect(snap.roles).toEqual(["coordinator"]);
      expect(snap.closed).toBe(T + 100);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await ctx1.fiber.dispose();

    const db2 = new SqliteRecordDb(dbPath);
    const { wrapped, release } = deferOpen(db2);
    const ctx2 = await setupCityCtx(wrapped);
    expect(ctx2.store.isReady()).toBe(false);

    await vi.waitFor(() => expect(ctx2.city.source.getSnapshot().loaded).toBe(true), { timeout: 1_000 });
    expect(ctx2.store.isReady()).toBe(false);
    const preWasmCity = ctx2.city.source.getSnapshot();
    expect(preWasmCity.resident).toBe(true);
    expect(preWasmCity.roles).toEqual(["coordinator"]);
    expect(preWasmCity.holders.coordinator).toEqual([ALICE]);
    expect(preWasmCity.closed).toBe(T + 100);

    release();
    const settledCity = await ctx2.city.settled();
    expect(ctx2.store.isReady()).toBe(true);
    expect(settledCity.loaded).toBe(true);
    expect(settledCity.resident).toBe(true);
    expect(settledCity.roles).toEqual(["coordinator"]);
    expect(settledCity.closed).toBe(T + 100);
    await ctx2.fiber.dispose();
  });

  test("memory keep creates zero checkpoint DBs and purgePodStorage and recoverViews clean up pol-views DBs", async () => {
    const fakeIdb = installFakeIdb();
    const dir = tempDir();
    const memName = `pol-records:${ALICE}`;

    const memCtx = new Context();
    memCtx.on("store/db", () => new SqliteRecordDb(":memory:"));
    await memCtx.plugin(KeyService, { sensitive: [] });
    memCtx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
    await memCtx.plugin(RecordClient, {
      directory: "http://dir.invalid",
      dev: true,
      keep: "memory",
      name: memName,
      verifyWorkers: 0,
    });
    await memCtx.plugin(ProjectionService, { settleMs: 0, snapshotDebounceMs: 0, evictAfterMs: 0 });
    await memCtx.store.ready();
    const unit = keyedUnit({
      key: "mem.only",
      reads: [{ type: POST, to: CITY }],
      localOnly: true,
      decode: (rec) => (typeof rec.body?.text === "string" ? rec.body.text : undefined),
      view: (paths) => paths.size,
    });
    const memSrc = memCtx.projections.register(unit);
    await memSrc.settled();
    await memCtx.projections.flushSnapshots();
    expect(fakeIdb.has(checkpointDbName(memName))).toBe(false);
    await memCtx.fiber.dispose();

    const dbPath = join(dir, "purge.db");
    const db = new SqliteRecordDb(dbPath);
    const persistCtx = new Context();
    persistCtx.on("store/db", () => db);
    await persistCtx.plugin(KeyService, { sensitive: [] });
    persistCtx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
    await persistCtx.plugin(RecordClient, {
      directory: "http://dir.invalid",
      dev: true,
      keep: "auto",
      name: memName,
      verifyWorkers: 0,
    });
    await persistCtx.plugin(ProjectionService, { settleMs: 0, snapshotDebounceMs: 0, evictAfterMs: 0 });
    await persistCtx.store.ready();
    const pSrc = persistCtx.projections.register(unit);
    await pSrc.settled();
    await persistCtx.projections.flushSnapshots();
    expect(fakeIdb.has(checkpointDbName(memName))).toBe(true);

    await persistCtx.store.recoverViews();
    expect(fakeIdb.has(checkpointDbName(memName))).toBe(false);

    await persistCtx.store.checkpoint()?.putCity({
      did: CITY,
      residents: [ALICE],
      holders: { coordinator: [ALICE], curator: [], inviter: [] },
      terms: [],
      updatedAt: T,
    });
    expect(fakeIdb.has(checkpointDbName(memName))).toBe(true);

    await purgePodStorage(ALICE);
    expect(fakeIdb.has(checkpointDbName(memName))).toBe(false);
    await persistCtx.fiber.dispose();
  });
});
