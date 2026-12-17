import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { keyedUnit, sliceUnit } from "@pol/contract/projection";
import { type PodIndexDef, PodRangeTable, type PodRow, type PodTableQuery } from "@pol/contract/table";
import { createHandler, DiffSets, deliver, type HandlerOptions, LiveBus, Storage, staticKeys } from "@pol/host";
import { bodyCid, decode, encode, recordCid, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import fc from "fast-check";
import { afterEach, describe, expect, test, vi } from "vitest";
import { KeyService, LinkService, ProjectionService, RecordClient, SyncService, selfKey } from "../src/index.ts";
import { columnsOf } from "../src/record-db.ts";
import { SqliteRecordDb } from "../src/sqlite-db.ts";
import { MAX_UNIT_SNAPSHOT_BYTES } from "../src/sqlite-views.ts";
import { opfsWorld, Page } from "./opfs-world.ts";
import { ALICE, alice, BOB, bob, CITY, LINK, make, SYNC, T } from "./rig.ts";

const POST = "ev/post";
const CITY_B = "did:zu:citybeta2345672345672345";
const KEYS: Record<string, string[]> = { [ALICE]: [alice.pub], [BOB]: [bob.pub] };
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-storage-redesign-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makePodRow(key: string, at: number, score: number, tag: string, by = ALICE): PodRow {
  return {
    cid: `cid-${key}-${at}`,
    by,
    to: CITY,
    key,
    at,
    body: { score, tag },
    pending: false,
  };
}

function naiveRangeQuery(rows: ReadonlyMap<string, PodRow>, q: PodTableQuery): PodRow[] {
  const order = q.order ?? (q.where ? "asc" : "desc");
  const range = q.where;
  const out: PodRow[] = [];
  for (const row of rows.values()) {
    if (q.by !== undefined && row.by !== q.by) continue;
    if (q.to !== undefined && row.to !== q.to) continue;
    if (q.key !== undefined && row.key !== q.key) continue;
    if (q.since !== undefined && row.at < q.since) continue;
    if (q.until !== undefined && row.at >= q.until) continue;
    if (range) {
      const val = row.body[range.index];
      if (typeof val !== "number" && typeof val !== "string") continue;
      if (range.eq !== undefined && val !== range.eq) continue;
      if (range.gt !== undefined && !(val > range.gt)) continue;
      if (range.gte !== undefined && !(val >= range.gte)) continue;
      if (range.lt !== undefined && !(val < range.lt)) continue;
      if (range.lte !== undefined && !(val <= range.lte)) continue;
      if (range.prefix !== undefined && (typeof val !== "string" || !val.startsWith(range.prefix))) continue;
    }
    out.push(row);
  }
  out.sort((a, b) => {
    if (range) {
      const va = a.body[range.index] as number | string;
      const vb = b.body[range.index] as number | string;
      if (va !== vb) {
        const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va) < String(vb) ? -1 : 1;
        return order === "asc" ? cmp : -cmp;
      }
    }
    if (a.at !== b.at) return order === "asc" ? a.at - b.at : b.at - a.at;
    const ca = a.cid ?? "";
    const cb = b.cid ?? "";
    return order === "asc" ? (ca < cb ? -1 : ca > cb ? 1 : 0) : ca > cb ? -1 : ca < cb ? 1 : 0;
  });
  return q.limit !== undefined ? out.slice(0, q.limit) : out;
}

function makeCityHost() {
  const dir = tempDir();
  const storage = new Storage(dir);
  const live = new LiveBus();
  const opts: HandlerOptions = {
    storage,
    keys: staticKeys(KEYS),
    live,
    diffSets: new DiffSets(storage, 10_000),
    dev: true,
  };
  const handler = createHandler(opts);
  return {
    storage,
    live,
    handler,
    async keep(rec: Awaited<ReturnType<typeof make>>) {
      const blocks: ValueMap = {};
      if (rec.body) blocks[bodyCid(rec.body).toString()] = rec.body;
      return deliver(opts, decode(encode({ recs: [rec.header], blocks })));
    },
    close() {
      storage.close();
    },
  };
}

describe("Part 1: SortedBTree PodRangeTable", () => {
  test("property: random inserts, updates, deletes, and range queries match naive sorted oracle", () => {
    const indexes: Readonly<Record<string, PodIndexDef>> = {
      score: { field: "score", kind: "number" },
      tag: { field: "tag", kind: "string" },
    };
    const opArb = fc.oneof(
      fc.record({
        kind: fc.constant("upsert" as const),
        key: fc.integer({ min: 0, max: 60 }).map((n) => `k${String(n).padStart(2, "0")}`),
        at: fc.integer({ min: 1_000, max: 1_050 }),
        score: fc.integer({ min: -10, max: 40 }),
        tag: fc.constantFrom("aa", "ab", "ba", "bb", "ca"),
      }),
      fc.record({
        kind: fc.constant("delete" as const),
        key: fc.integer({ min: 0, max: 60 }).map((n) => `k${String(n).padStart(2, "0")}`),
      }),
    );

    fc.assert(
      fc.property(fc.array(opArb, { minLength: 20, maxLength: 160 }), (ops) => {
        const table = new PodRangeTable(indexes);
        const oracle = new Map<string, PodRow>();
        for (const op of ops) {
          if (op.kind === "upsert") {
            const row = makePodRow(op.key, op.at, op.score, op.tag);
            table.upsert(row);
            oracle.set(`${row.by}\u0000${row.key}`, row);
          } else {
            table.delete(ALICE, op.key);
            oracle.delete(`${ALICE}\u0000${op.key}`);
          }
        }
        expect(table.size).toBe(oracle.size);

        const queries: PodTableQuery[] = [
          { order: "asc", limit: 25 },
          { order: "desc", limit: 25 },
          { order: "asc", since: 1_010, until: 1_040 },
          { order: "asc", where: { index: "score", gte: 0, lte: 20 }, limit: 20 },
          { order: "desc", where: { index: "score", gt: 5, lt: 30 }, limit: 20 },
          { order: "asc", where: { index: "tag", prefix: "a" } },
          { order: "desc", where: { index: "tag", eq: "ba" } },
        ];
        for (const q of queries) {
          expect(table.query(q).map((r) => r.key)).toEqual(naiveRangeQuery(oracle, q).map((r) => r.key));
        }
      }),
      { numRuns: 40 },
    );
  });
});

describe("Part 1: Multi-tab OPFS Worker direct bus, DeltaEnvelope, freeze handover, and per-(account, city) Sync Leader", () => {
  test("worker serves follower RPC directly over BroadcastChannel, heals sequence gaps, and hands off immediately on freeze", async () => {
    const world = await opfsWorld();
    try {
      const dbName = `pol-records:${ALICE}`;
      const tabA = world.tab(dbName, new Page());
      const tabB = world.tab(dbName, new Page());
      await Promise.all([tabA.db.ready(), tabB.db.ready()]);
      expect(tabA.db.leads()).toBe(true);
      expect(tabB.db.leads()).toBe(false);

      const seenDeltas: number[] = [];
      const stopWatch = tabA.db.watch((_cids, _removed, delta) => {
        if (delta) seenDeltas.push(delta.seqTo);
      });

      const signed = await make(alice, { by: ALICE, to: CITY, type: POST, key: "k1", at: T }, { text: "hello" });
      const cid = recordCid(signed.header).toString();
      const bodyBytes = encode(signed.body);
      await tabB.db.putAll({
        records: [
          {
            cid,
            header: encode(signed.header),
            ...columnsOf(signed.header),
            delivery: "pending",
            queued: 1,
          },
        ],
        bodies: [[signed.header.body?.toString() ?? "", bodyBytes]],
        dropped: [],
      });

      await vi.waitFor(() => expect(seenDeltas.length).toBeGreaterThan(0));
      const gotOnA = await tabA.db.record(cid);
      expect(gotOnA?.cid).toBe(cid);

      const delta = await tabB.db.deltaSince(0);
      expect(delta.gap).toBe(false);
      expect(delta.records.some((r) => r.cid === cid)).toBe(true);

      const t0 = performance.now();
      tabA.page.freeze();
      await vi.waitFor(() => expect(tabB.db.leads()).toBe(true), { timeout: 2_000 });
      expect(performance.now() - t0).toBeLessThan(1_000);
      expect(tabA.db.leads()).toBe(false);

      stopWatch();
      tabA.db.close();
      tabB.db.close();
    } finally {
      world.dispose();
    }
  });

  test("per-(account, city) Sync Leader: same city shares 1 leader across tabs while different cities elect independent leaders", async () => {
    const world = await opfsWorld();
    const hostA = makeCityHost();
    const hostB = makeCityHost();
    const contexts: Context[] = [];
    try {
      const dbName = `pol-records:${ALICE}`;
      const makeTab = async (cityDid: string, host: ReturnType<typeof makeCityHost>, origin: string) => {
        const page = new Page();
        const opfsDb = world.tab(dbName, page).db;
        const ctx = new Context();
        contexts.push(ctx);
        ctx.on("link/fetch", (req) => host.handler(req));
        ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
        ctx.on("store/db", () => opfsDb);
        await ctx.use(KeyService, { sensitive: [] });
        ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
        await ctx.use(LinkService, { ...LINK, origin });
        await ctx.use(RecordClient, {
          directory: "http://dir.invalid",
          dev: true,
          keep: "memory",
          name: dbName,
          verifyWorkers: 0,
        });
        await ctx.use(SyncService, {
          ...SYNC,
          city: cityDid,
          live: false,
          settleMs: 500,
          firstReadMs: 5_000,
        });
        await ctx.store.ready();
        return { ctx, page, opfsDb };
      };

      const tabA1 = await makeTab(CITY, hostA, "http://city-a.test");
      const tabA2 = await makeTab(CITY, hostA, "http://city-a.test");
      const tabB1 = await makeTab(CITY_B, hostB, "http://city-b.test");
      const tabB2 = await makeTab(CITY_B, hostB, "http://city-b.test");

      await vi.waitFor(
        () => {
          expect(tabA1.ctx.sync.inspect().leader).toBe(true);
          expect(tabA2.ctx.sync.inspect().leader).toBe(false);
          expect(tabB1.ctx.sync.inspect().leader).toBe(true);
          expect(tabB2.ctx.sync.inspect().leader).toBe(false);
        },
        { timeout: 1_500 },
      );

      expect(tabA1.ctx.store.isLeader()).toBe(true);
      expect(tabB1.ctx.store.isLeader()).toBe(false);

      const postA = await make(bob, { by: BOB, to: CITY, type: POST, key: "a1", at: T }, { text: "from-city-a" });
      const postB = await make(bob, { by: BOB, to: CITY_B, type: POST, key: "b1", at: T + 1 }, { text: "from-city-b" });
      await hostA.keep(postA);
      await hostB.keep(postB);

      await tabA2.ctx.sync.want({ type: POST, to: CITY });
      await tabB2.ctx.sync.want({ type: POST, to: CITY_B });

      await vi.waitFor(
        async () => {
          const gotA = await tabA2.ctx.store.localQuery({ type: POST, to: CITY });
          const gotB = await tabB2.ctx.store.localQuery({ type: POST, to: CITY_B });
          expect(gotA.map((r) => r.body?.text)).toEqual(["from-city-a"]);
          expect(gotB.map((r) => r.body?.text)).toEqual(["from-city-b"]);
        },
        { timeout: 2_000 },
      );

      expect(tabA2.ctx.sync.inspect().openStreams).toBe(0);
      expect(tabB2.ctx.sync.inspect().openStreams).toBe(0);
      await vi.waitFor(() => expect(tabA2.ctx.sync.status().syncedAt).toBeDefined(), { timeout: 1_500 });

      tabA1.page.background();
      tabA2.page.foreground();
      await vi.waitFor(() => expect(tabA2.ctx.sync.inspect().leader).toBe(true), { timeout: 1_500 });
      expect(tabA1.ctx.sync.inspect().leader).toBe(false);

      let written!: Promise<unknown>;
      await tabA2.ctx.intercept("keys", { types: [POST] }).use({
        name: "pwa-writer",
        inject: ["store"],
        apply(c: Context) {
          written = c.store.write({ type: POST, key: "pwa-1", to: CITY, at: T + 5, body: { text: "from-pwa" } });
        },
      });
      await written;
      await vi.waitFor(() => expect(tabA2.ctx.sync.status().pending).toBe(0), { timeout: 2_000 });
    } finally {
      for (const ctx of contexts) await ctx.fiber.dispose();
      hostA.close();
      hostB.close();
      world.dispose();
    }
  });
});

describe("Part 2: Disposable views.db, zero-contract-change Unit snapshots (<= 2 MiB), TTL eviction, and kernel-only inspect", () => {
  test("views.db isolates snapshots, enforces 2 MiB cap, and recovers from corruption without losing records.db", async () => {
    const dir = tempDir();
    const dbPath = join(dir, "records.db");
    const db = new SqliteRecordDb(dbPath);
    const signed = await make(alice, { by: ALICE, to: CITY, type: POST, key: "keep", at: T }, { text: "safe" });
    const cid = recordCid(signed.header).toString();
    await db.putRecord({ cid, header: encode(signed.header), ...columnsOf(signed.header) });

    const okSmall = await db.putUnitSnapshot({
      unitId: "u:small",
      fingerprint: "fp1",
      version: 1,
      readsHash: "rh1",
      dbEpoch: "ep1",
      watermarkSeq: 1,
      updatedAt: T,
      payload: new Uint8Array([1, 2, 3, 4]),
    });
    expect(okSmall).toBe(true);
    expect((await db.getUnitSnapshot("u:small"))?.payload).toEqual(new Uint8Array([1, 2, 3, 4]));

    const oversized = new Uint8Array(MAX_UNIT_SNAPSHOT_BYTES + 1);
    const okHuge = await db.putUnitSnapshot({
      unitId: "u:small",
      fingerprint: "fp1",
      version: 1,
      readsHash: "rh1",
      dbEpoch: "ep1",
      watermarkSeq: 2,
      updatedAt: T,
      payload: oversized,
    });
    expect(okHuge).toBe(false);
    expect(await db.getUnitSnapshot("u:small")).toBeUndefined();
    db.close();

    writeFileSync(`${dbPath}.views.db`, Buffer.from("not-a-valid-sqlite-database-file-corrupted-bytes"));
    const reopened = new SqliteRecordDb(dbPath);
    expect((await reopened.record(cid))?.cid).toBe(cid);
    expect(await reopened.getUnitSnapshot("u:small")).toBeUndefined();
    expect(
      await reopened.putUnitSnapshot({
        unitId: "u:after-recover",
        fingerprint: "fp2",
        version: 1,
        readsHash: "rh2",
        dbEpoch: "ep1",
        watermarkSeq: 1,
        updatedAt: T,
        payload: new Uint8Array([9, 8]),
      }),
    ).toBe(true);
    reopened.close();

    const rawViews = new DatabaseSync(`${dbPath}.views.db`);
    rawViews.exec("pragma user_version = 99;");
    rawViews.close();

    const migrated = new SqliteRecordDb(dbPath);
    expect((await migrated.record(cid))?.cid).toBe(cid);
    expect(await migrated.getUnitSnapshot("u:after-recover")).toBeUndefined();
    migrated.close();
  });

  test("oversize unit snapshot (> 2 MiB) is skipped cleanly without blocking eviction or re-hydration", async () => {
    const dir = tempDir();
    const dbPath = join(dir, "records.db");
    const db = new SqliteRecordDb(dbPath);
    const ctx = new Context();
    ctx.on("link/fetch", async () => new Response(null, { status: 503 }));
    ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
    ctx.on("store/db", () => db);
    await ctx.use(KeyService, { sensitive: [] });
    ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
    await ctx.use(LinkService, LINK);
    await ctx.use(RecordClient, {
      directory: "http://dir.invalid",
      dev: true,
      keep: "memory",
      name: `pol-records:${ALICE}`,
      verifyWorkers: 0,
    });
    await ctx.use(ProjectionService, { settleMs: 0, snapshotDebounceMs: 0, evictAfterMs: 0 });
    await ctx.store.ready();

    const bigPayload = "x".repeat(300_000);
    const arrivals: { readonly header: Awaited<ReturnType<typeof make>>["header"]; readonly body: ValueMap }[] = [];
    for (let i = 0; i < 8; i++) {
      const m = await make(alice, { by: ALICE, to: CITY, type: POST, key: `big-${i}`, at: T + i }, { text: bigPayload });
      if (m.body) arrivals.push({ header: m.header, body: m.body });
    }
    await ctx.store.acceptAll(arrivals);

    const bigUnit = keyedUnit({
      key: "posts.big",
      reads: [{ type: POST, to: CITY }],
      localOnly: true,
      decode: (rec) => (typeof rec.body?.text === "string" ? rec.body.text : undefined),
      view: (paths) => paths.size,
    });
    const src = ctx.projections.register(bigUnit);
    expect(await src.settled()).toBe(8);
    await ctx.projections.flushSnapshots();

    const diag = ctx.projections.inspect();
    expect(diag.oversizeSnapshots).toBe(1);
    expect(diag.units[0]?.skippedOversize).toBe(true);
    expect(await db.getUnitSnapshot(diag.units[0]?.id ?? "")).toBeUndefined();

    expect(await ctx.projections.evictInactive()).toBe(1);
    expect(await src.settled()).toBe(8);
    await ctx.fiber.dispose();
  });

  const setupCtx = async (db: SqliteRecordDb, evictAfterMs = 40) => {
    const ctx = new Context();
    ctx.on("link/fetch", async () => new Response(null, { status: 503 }));
    ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
    ctx.on("store/db", () => db);
    await ctx.use(KeyService, { sensitive: [] });
    ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
    await ctx.use(LinkService, LINK);
    await ctx.use(RecordClient, {
      directory: "http://dir.invalid",
      dev: true,
      keep: "memory",
      name: `pol-records:${ALICE}`,
      verifyWorkers: 0,
    });
    await ctx.use(ProjectionService, { settleMs: 0, snapshotDebounceMs: 0, evictAfterMs });
    await ctx.store.ready();
    return ctx;
  };

  test("large record slices restore within the snapshot budget and reject damaged snapshots", async () => {
    const dbPath = join(tempDir(), "records.db");
    const db = new SqliteRecordDb(dbPath);
    const ctx = await setupCtx(db, 0);
    const unit = sliceUnit("posts.records", [{ type: POST, to: CITY }], { localOnly: true });
    for (let i = 0; i < 8; i++) {
      const record = await make(alice, { by: ALICE, to: CITY, type: POST, key: String(i), at: T + i }, { text: String(i).repeat(300_000) });
      if (record.body) await ctx.store.acceptAll([{ header: record.header, body: record.body }]);
    }
    const initial = ctx.projections.register(unit);
    const rows = await initial.settled();
    expect(rows).toHaveLength(8);
    await ctx.projections.flushSnapshots();
    const id = ctx.projections.inspect().units[0]?.id ?? "";
    const saved = await db.getUnitSnapshot(id);
    expect(saved).toBeDefined();
    if (!saved) throw new Error("Missing snapshot");
    expect(saved.payload.byteLength).toBeLessThanOrEqual(MAX_UNIT_SNAPSHOT_BYTES);
    initial.dispose();
    db.rowsRead = 0;
    const restored = ctx.projections.register(unit);
    expect(await restored.settled()).toEqual(rows);
    expect(db.rowsRead).toBe(0);
    restored.dispose();

    const damaged = saved.payload.slice();
    damaged[damaged.length - 1] = (damaged.at(-1) ?? 0) ^ 1;
    await db.putUnitSnapshot({ ...saved, payload: damaged });
    const recovered = ctx.projections.register(unit);
    expect(await recovered.settled()).toEqual(rows);
    expect(db.rowsRead).toBeGreaterThan(0);
    await ctx.fiber.dispose();
  });

  test("keyedUnit and sliceUnit auto-hydrate from views.db + delta catch-up, evict on idle TTL, and gate inspect() to kernel", async () => {
    const dir = tempDir();
    const dbPath = join(dir, "records.db");
    const db1 = new SqliteRecordDb(dbPath);
    const ctx1 = await setupCtx(db1, 0);
    const r1 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "p1", at: T }, { text: "one" });
    const r2 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "p2", at: T + 1 }, { text: "two" });
    await ctx1.store.acceptAll([
      ...(r1.body ? [{ header: r1.header, body: r1.body }] : []),
      ...(r2.body ? [{ header: r2.header, body: r2.body }] : []),
    ]);

    const titlesUnit = keyedUnit({
      key: "posts.titles",
      reads: [{ type: POST, to: CITY }],
      localOnly: true,
      decode: (rec) => (typeof rec.body?.text === "string" ? rec.body.text : undefined),
      view: (paths) => [...paths.values()].map((e) => e.value).sort(),
    });
    const listUnit = sliceUnit("posts.list", [{ type: POST, to: CITY }], { localOnly: true });

    const s1 = ctx1.projections.register(titlesUnit);
    const s2 = ctx1.projections.register(listUnit);
    expect(await s1.settled()).toEqual(["one", "two"]);
    expect((await s2.settled()).length).toBe(2);
    await ctx1.projections.flushSnapshots();

    const storeDiag = ctx1.store.inspect();
    expect(storeDiag.paged).toBe(true);
    expect(storeDiag.seq).toBeGreaterThanOrEqual(2);
    const projDiag = ctx1.projections.inspect();
    expect(projDiag.activeUnits).toBe(2);
    expect(projDiag.oversizeSnapshots).toBe(0);

    const appCtx = ctx1.extend();
    (appCtx as { fiber: { name: string } }).fiber = { name: "@app/third-party" };
    expect(() => appCtx.projections.inspect()).toThrow(/may not inspect/);
    expect(() => appCtx.store.inspect()).toThrow();

    await ctx1.fiber.dispose();

    const db2 = new SqliteRecordDb(dbPath);
    const r3 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "p3", at: T + 2 }, { text: "three" });
    await db2.putAll({
      records: [{ cid: recordCid(r3.header).toString(), header: encode(r3.header), ...columnsOf(r3.header) }],
      bodies: [[r3.header.body?.toString() ?? "", encode(r3.body)]],
      dropped: [],
    });

    const ctx2 = await setupCtx(db2, 30);
    db2.rowsRead = 0;
    const restored = ctx2.projections.register(titlesUnit);
    const unsub = restored.subscribe(() => undefined);
    expect(await restored.settled()).toEqual(["one", "three", "two"]);
    expect(db2.rowsRead).toBeLessThanOrEqual(2);

    await ctx2.projections.flushSnapshots();
    unsub();
    await vi.waitFor(() => expect(ctx2.projections.inspect().evictedUnits).toBe(1), { timeout: 2_000 });
    expect(ctx2.projections.inspect().units[0]?.paths).toBe(0);

    expect(await restored.settled()).toEqual(["one", "three", "two"]);
    expect(ctx2.projections.inspect().evictedUnits).toBe(0);

    const r4 = await make(alice, { by: ALICE, to: CITY, type: POST, key: "p4", at: T + 3 }, { text: "four" });
    const unsub2 = restored.subscribe(() => undefined);
    const settleCtx = new Context();
    settleCtx.on("link/fetch", async () => new Response(null, { status: 503 }));
    settleCtx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
    const db3 = new SqliteRecordDb(":memory:");
    settleCtx.on("store/db", () => db3);
    await settleCtx.use(KeyService, { sensitive: [] });
    settleCtx.keys.load({ did: ALICE, signer: alice, self: selfKey(new Uint8Array(32).fill(7)) });
    await settleCtx.use(LinkService, LINK);
    await settleCtx.use(RecordClient, {
      directory: "http://dir.invalid",
      dev: true,
      keep: "memory",
      name: `pol-records:${ALICE}`,
      verifyWorkers: 0,
    });
    await settleCtx.use(ProjectionService, { settleMs: 80, snapshotDebounceMs: 0, evictAfterMs: 15 });
    await settleCtx.store.ready();
    let foldApplies = 0;
    const raceUnit = keyedUnit({
      key: "posts.race",
      reads: [{ type: POST, to: CITY }],
      localOnly: true,
      decode: (rec) => {
        foldApplies += 1;
        return typeof rec.body?.text === "string" ? rec.body.text : undefined;
      },
      view: (paths) => paths.size,
    });
    const raceSrc = settleCtx.projections.register(raceUnit);
    const raceUnsub = raceSrc.subscribe(() => undefined);
    await raceSrc.settled();
    if (r4.body) await settleCtx.store.acceptAll([{ header: r4.header, body: r4.body }]);
    raceUnsub();
    await vi.waitFor(() => expect(settleCtx.projections.inspect().evictedUnits).toBe(1), { timeout: 2_000 });
    const appliesAtEvict = foldApplies;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(foldApplies).toBe(appliesAtEvict);
    expect(settleCtx.projections.inspect().evictedUnits).toBe(1);
    await settleCtx.fiber.dispose();

    unsub2();
    await ctx2.fiber.dispose();
  });
});
