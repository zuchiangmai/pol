import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMPTY_PATHS, entriesOf, keyedUnit } from "@pol/contract/projection";
import { bodyCid, recordCid } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ClockService } from "../src/clock.ts";
import { RecordClient, recordCursor } from "../src/index.ts";
import { KeyService } from "../src/keys.ts";
import { ProjectionService } from "../src/projections.ts";
import { SqliteRecordDb } from "../src/sqlite-db.ts";
import { ALICE, alice, BOB, bob, CITY, type Made, make, rig, STORE, T } from "./rig.ts";

const EVENT = "ev/event";
const JOIN = "ev/join";

const arrivals = (recs: readonly Made[]) => recs.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header }));

describe("Device winning `current` range scan and SqliteRecordDb", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  test("contiguous range scan (`since`, `until`, `limit`, `from`) over winning `current` omits superseded and removed records and reads only page bodies", async () => {
    const r = await rig({ storeOnly: true });
    try {
      const e1v1 = await make(alice, { by: ALICE, type: EVENT, key: "e1", at: T + 10, to: CITY }, { title: "v1" });
      const e1v2 = await make(
        alice,
        { by: ALICE, type: EVENT, key: "e1", at: T + 40, to: CITY, prev: [recordCid(e1v1.header)] },
        { title: "v2" },
      );
      const e2 = await make(bob, { by: BOB, type: EVENT, key: "e2", at: T + 20, to: CITY }, { title: "e2" });
      const e3 = await make(bob, { by: BOB, type: EVENT, key: "e3", at: T + 30, to: CITY }, { title: "e3" });
      const gone = await make(alice, { by: ALICE, type: JOIN, key: "j1", at: T + 50, to: CITY }, { ok: true });
      const tomb = await make(alice, { by: ALICE, type: JOIN, key: "j1", at: T + 60, to: CITY, prev: [recordCid(gone.header)] }, null);
      const liveJoin = await make(bob, { by: BOB, type: JOIN, key: "j2", at: T + 55, to: CITY }, { ok: true });

      await r.device.store.acceptAll(arrivals([e1v1, e1v2, e2, e3, gone, tomb, liveJoin]));

      let bodiesFetched = 0;
      const origGetBodies = r.db.getBodies.bind(r.db);
      r.db.getBodies = async (cids) => {
        bodiesFetched += cids.length;
        return origGetBodies(cids);
      };
      const store = (await r.reopen()).store;

      const page1 = await store.query({ to: CITY, type: "ev/*", limit: 2 });
      expect(page1.map((x) => [x.header.key, x.body])).toEqual([
        ["j2", { ok: true }],
        ["e1", { title: "v2" }],
      ]);
      expect(bodiesFetched).toBe(2);

      const p1Second = page1[1];
      if (!p1Second) throw new Error("expected second item on page 1");
      const cursor = recordCursor(p1Second.header.at, p1Second.cid);
      const page2 = await store.query({ to: CITY, type: "ev/*", limit: 2, from: cursor });
      expect(page2.map((x) => x.header.key)).toEqual(["e3", "e2"]);
      expect(bodiesFetched).toBe(4);

      const window = await store.query({ to: CITY, type: "ev/*", since: T + 25, until: T + 50 });
      expect(window.map((x) => x.header.key)).toEqual(["e1", "e3"]);
    } finally {
      await r.stop();
    }
  });

  test("SqliteRecordDb persists shadow `records` and winning `current` in one SQLite file across restarts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-dev-sqlite-"));
    dirs.push(dir);
    const dbPath = join(dir, "pod.sqlite");

    const e1 = await make(alice, { by: ALICE, type: EVENT, key: "a", at: T + 10, to: CITY }, { n: 1 });
    const e1Next = await make(alice, { by: ALICE, type: EVENT, key: "a", at: T + 30, to: CITY, prev: [recordCid(e1.header)] }, { n: 2 });
    const e2 = await make(bob, { by: BOB, type: EVENT, key: "b", at: T + 20, to: CITY }, { n: 10 });
    const delBase = await make(bob, { by: BOB, type: JOIN, key: "c", at: T + 25, to: CITY }, { n: 99 });
    const delTomb = await make(bob, { by: BOB, type: JOIN, key: "c", at: T + 35, to: CITY, prev: [recordCid(delBase.header)] }, null);

    let sqlite = new SqliteRecordDb(dbPath);
    const dev1 = new Context();
    dev1.on("store/is-key", async () => true);
    dev1.on("store/db", () => sqlite);
    await dev1.plugin(RecordClient, { ...STORE, name: "sqlite-test" });
    await dev1.store.acceptAll(arrivals([e1, e1Next, e2, delBase, delTomb]));

    expect(sqlite.queryCurrent({ to: CITY, type: "ev/*" }).map((r) => [r.key, r.at])).toEqual([
      ["a", T + 30],
      ["b", T + 20],
    ]);
    expect(sqlite.queryCurrent({ to: CITY, type: "ev/*", since: T + 25 }).map((r) => r.key)).toEqual(["a"]);
    await sqlite.putSet({ id: `|${CITY}|ev/*|100|200`, to: CITY, type: "ev/*", since: 100, until: 200, syncedAt: 999 });
    await dev1.fiber.dispose();

    sqlite = new SqliteRecordDb(dbPath);
    const dev2 = new Context();
    dev2.on("store/is-key", async () => true);
    dev2.on("store/db", () => sqlite);
    await dev2.plugin(RecordClient, { ...STORE, name: "sqlite-test" });
    try {
      expect(dev2.store.sets()).toEqual([
        { id: `|${CITY}|ev/*|100|200`, to: CITY, type: "ev/*", since: 100, until: 200, syncedAt: 999, usedAt: expect.any(Number) },
      ]);
      const live = await dev2.store.query({ to: CITY, type: "ev/*" });
      expect(live.map((x) => [x.header.key, x.body])).toEqual([
        ["a", { n: 2 }],
        ["b", { n: 10 }],
      ]);
      const history = await dev2.store.query({ to: CITY, type: "ev/*", all: true });
      expect(history).toHaveLength(5);
    } finally {
      await dev2.fiber.dispose();
    }
  });

  test("paged SqliteRecordDb opens with zero full-table scan and bounds SQLite row reads to `limit` over thousands of records", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-dev-paged-"));
    dirs.push(dir);
    const dbPath = join(dir, "scale.sqlite");

    // Seed 1,200 records (including same-timestamp binary-CID ties and a pending local write).
    const total = 1_200;
    const seeded: Made[] = [];
    for (let i = 0; i < total; i++) {
      // Cluster 10 records per timestamp so cursor pagination exercises binary-CID tie-breaking (`cid_bin desc`).
      const at = T + Math.floor(i / 10) * 100;
      seeded.push(await make(bob, { by: BOB, type: EVENT, key: `k-${i}`, at, to: CITY }, { idx: i }));
    }

    let sqlite = new SqliteRecordDb(dbPath);
    const writer = new Context();
    writer.on("store/is-key", async () => true);
    writer.on("store/db", () => sqlite);
    await writer.plugin(KeyService, { sensitive: [] });
    await writer.plugin(RecordClient, { ...STORE, name: "scale" });
    writer.keys.load({ did: ALICE, signer: alice });

    for (let i = 0; i < seeded.length; i += 250) {
      await writer.store.acceptAll(arrivals(seeded.slice(i, i + 250)));
    }
    const minePending = await writer.intercept("keys", { types: [EVENT] }).store.write({
      type: EVENT,
      key: "mine-pending",
      to: CITY,
      at: T + 999_999,
      body: { idx: -1 },
    });
    await writer.fiber.dispose();

    // Cold reopen: `open()` must read ONLY the 1 unsettled `waiting` record, NOT scan the 2,500 settled records!
    sqlite = new SqliteRecordDb(dbPath);
    const cold = new Context();
    cold.on("store/is-key", async () => true);
    cold.on("store/db", () => sqlite);
    await cold.plugin(KeyService, { sensitive: [] });
    await cold.plugin(RecordClient, { ...STORE, name: "scale" });
    cold.keys.load({ did: ALICE, signer: alice });

    try {
      await cold.store.ready();
      expect(sqlite.rowsRead).toBe(1);
      expect(cold.store.pending().map((e) => e.key)).toEqual(["mine-pending"]);
      const firstSeeded = seeded[0];
      const lastSeeded = seeded[1_199];
      if (!firstSeeded || !lastSeeded) throw new Error("expected seeded records");
      expect(cold.store.has(firstSeeded.id)).toBe(true);
      expect(await cold.store.hasHeld(lastSeeded.id)).toBe(true);
      expect(await cold.store.hasHeld("bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBe(false);

      // Page 1 (`limit: 25`) reads ONLY 25 rows from SQLite `current` B-tree, NOT 1,201!
      sqlite.rowsRead = 0;
      const page1 = await cold.store.query({ to: CITY, type: "ev/*", limit: 25 });
      expect(page1).toHaveLength(25);
      expect(sqlite.rowsRead).toBe(25);
      expect(page1[0]?.header.key).toBe("mine-pending");

      // Walk through same-timestamp clusters via `recordCursor` and verify strict `(at DESC, binary cid DESC)` order.
      const last1 = page1[page1.length - 1];
      if (!last1) throw new Error("expected page 1 tail");
      sqlite.rowsRead = 0;
      const page2 = await cold.store.query({
        to: CITY,
        type: "ev/*",
        limit: 25,
        from: recordCursor(last1.header.at, last1.cid),
      });
      expect(page2).toHaveLength(25);
      expect(sqlite.rowsRead).toBe(25);

      const combined = [...page1, ...page2];
      expect(new Set(combined.map((r) => r.cid.toString())).size).toBe(50);
      for (let i = 1; i < combined.length; i++) {
        const prev = combined[i - 1];
        const curr = combined[i];
        if (!prev || !curr) continue;
        const byAt = BigInt(prev.header.at) - BigInt(curr.header.at);
        expect(byAt > 0n || (byAt === 0n && prev.cid.compare(curr.cid) > 0)).toBe(true);
      }

      // Negentropy `items()` streams `(at ASC, cid.digest)` directly from SQLite without loading `StoredRecord` rows.
      sqlite.rowsRead = 0;
      const items = await cold.store.items({ to: CITY, type: "ev/*" });
      expect(items).toHaveLength(1_201);
      expect(sqlite.rowsRead).toBe(0);

      // Settle, refuse, future hold-back, shared-body removal GC, and `purgeForeignCache` all work on paged SQLite.
      const pendingId = recordCid(minePending).toString();
      await cold.store.settle(pendingId, "deny");
      expect(cold.store.refused().map((r) => [r.entry.id, r.word])).toEqual([[pendingId, "deny"]]);
      // A refused record immediately disappears from `current` queries!
      const topAfterRefuse = await cold.store.query({ to: CITY, type: "ev/*", limit: 1 });
      expect(topAfterRefuse[0]?.header.key).not.toBe("mine-pending");
      await cold.store.discard(pendingId);
      expect(cold.store.refused()).toEqual([]);

      // Shared body across two paths: removing one keeps the shared body for the other; removing the second drops it.
      const sharedBody = { shared: "keep-until-both-removed" };
      const sharedCid = bodyCid(sharedBody).toString();
      const s1 = await make(bob, { by: BOB, type: JOIN, key: "s1", at: T + 500_000, to: CITY }, sharedBody);
      const s2 = await make(bob, { by: BOB, type: JOIN, key: "s2", at: T + 500_001, to: CITY }, sharedBody);
      await cold.store.acceptAll(arrivals([s1, s2]));
      const rmS1 = await make(bob, { by: BOB, type: JOIN, key: "s1", at: T + 500_002, to: CITY, prev: [recordCid(s1.header)] }, null);
      await cold.store.acceptAll(arrivals([rmS1]));
      expect(await cold.store.isRemoved(s1.id)).toBe(true);
      expect(await cold.store.isRemoved(s2.id)).toBe(false);
      expect(await sqlite.body(sharedCid)).toBeDefined();

      const rmS2 = await make(bob, { by: BOB, type: JOIN, key: "s2", at: T + 500_003, to: CITY, prev: [recordCid(s2.header)] }, null);
      await cold.store.acceptAll(arrivals([rmS2]));
      expect(await sqlite.body(sharedCid)).toBeUndefined();

      // Future-dated record (> 5m ahead) is held back from `query` until clock catches up, while included in `items`.
      const now = Date.now();
      const future = await make(bob, { by: BOB, type: JOIN, key: "future", at: now + 600_000, to: CITY }, { v: "later" });
      await cold.store.acceptAll(arrivals([future]));
      expect(await cold.store.query({ by: BOB, type: JOIN, key: "future" })).toEqual([]);
      expect((await sqlite.queryCurrentPage({ by: BOB, type: JOIN, key: "future", nowMs: now + 300_001 }))[0]?.key).toBe("future");

      // Authoring a settled record by ALICE, then calling `purgeForeignCache(CITY, ALICE)` evicts Bob's 2,505 records in SQLite!
      const aliceKeep = await cold.intercept("keys", { types: [EVENT] }).store.write({
        type: EVENT,
        key: "alice-stays",
        to: CITY,
        at: T + 600_000,
        body: { mine: true },
      });
      await cold.store.settle(recordCid(aliceKeep).toString(), "ok");
      const evicted = await cold.store.purgeForeignCache(CITY, ALICE);
      expect(evicted).toBe(1_205);
      const remaining = await cold.store.query({ to: CITY, type: "ev/*" });
      expect(remaining.map((r) => r.header.key)).toEqual(["alice-stays"]);
    } finally {
      await cold.fiber.dispose();
    }
  }, 30_000);

  test("SqliteRecordDb re-arms held-back release alarms across cold restarts and wakes projections at exact releaseAt", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-dev-heldback-"));
    dirs.push(dir);
    const dbPath = join(dir, "heldback.sqlite");

    let sqlite = new SqliteRecordDb(dbPath);
    const dev1 = new Context();
    dev1.on("store/is-key", async () => true);
    dev1.on("store/db", () => sqlite);
    await dev1.plugin(ClockService);
    const base = dev1.clock.now();
    dev1.clock.advanceTo(base);
    await dev1.plugin(RecordClient, { ...STORE, name: "sqlite-heldback" });

    const future = await make(bob, { by: BOB, type: EVENT, key: "future-ev", at: base + 360_000, to: CITY }, { title: "scheduled" });
    await dev1.store.acceptAll(arrivals([future]));
    await dev1.fiber.dispose();

    sqlite = new SqliteRecordDb(dbPath);
    const dev2 = new Context();
    dev2.on("store/is-key", async () => true);
    dev2.on("store/db", () => sqlite);
    await dev2.plugin(ClockService);
    dev2.clock.advanceTo(base);
    await dev2.plugin(RecordClient, { ...STORE, name: "sqlite-heldback" });
    await dev2.plugin(ProjectionService, { settleMs: 0 });

    try {
      const unit = keyedUnit({
        key: "sqlite.future.events",
        reads: [{ to: CITY, type: EVENT }],
        decode: (r) => (typeof r.body?.title === "string" ? r.body.title : undefined),
        view: (s) => entriesOf(s).map((e) => e.value),
      });
      const source = dev2.projections.register({ ...unit, init: () => EMPTY_PATHS });
      await source.settled();
      expect(source.getSnapshot()).toEqual([]);

      dev2.clock.advanceBy(59_999);
      await new Promise((r) => setTimeout(r, 10));
      expect(source.getSnapshot()).toEqual([]);

      dev2.clock.advanceBy(1);
      await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["scheduled"]));
    } finally {
      await dev2.fiber.dispose();
    }
  });
});
