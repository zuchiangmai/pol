import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordCid } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test } from "vitest";
import { RecordClient, recordCursor } from "../src/index.ts";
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

      // Reopen on existing MemoryDb so `m.bodies` starts empty; track `getBodies` calls to prove `limit` only loads matched page bodies.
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

      const cursor = recordCursor(page1[1]!.header.at, page1[1]!.cid);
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

    // Direct SQL `current` table holds only live winning paths (`a` at T+30, `b` at T+20), zero tombstones.
    expect(sqlite.queryCurrent({ to: CITY, type: "ev/*" }).map((r) => [r.key, r.at])).toEqual([
      ["a", T + 30],
      ["b", T + 20],
    ]);
    expect(sqlite.queryCurrent({ to: CITY, type: "ev/*", since: T + 25 }).map((r) => r.key)).toEqual(["a"]);
    await sqlite.putSet({ id: `|${CITY}|ev/*|100|200`, to: CITY, type: "ev/*", since: 100, until: 200, syncedAt: 999 });
    await dev1.fiber.dispose();

    // Reopen against the same SQLite file on disk and verify full state + range queries + windowed sets survive cleanly.
    sqlite = new SqliteRecordDb(dbPath);
    const dev2 = new Context();
    dev2.on("store/is-key", async () => true);
    dev2.on("store/db", () => sqlite);
    await dev2.plugin(RecordClient, { ...STORE, name: "sqlite-test" });
    try {
      expect(dev2.store.sets()).toEqual([{ id: `|${CITY}|ev/*|100|200`, to: CITY, type: "ev/*", since: 100, until: 200, syncedAt: 999 }]);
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
});
