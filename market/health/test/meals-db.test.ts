import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { createHandlers, openPrepared } from "../src/client/db/handlers.ts";
import { eraseConnector, sourceSummaries } from "../src/client/lib/health/db/batches.ts";
import { erase, eraseReplaced } from "../src/client/lib/health/db/erase.ts";
import { importMeals, MEAL_TABLES, type MealIn, mealsOf } from "../src/client/lib/health/db/meals.ts";
import { exportPlain, mergeFrom, upgradeForMerge } from "../src/client/lib/health/db/merge.ts";
import { exportPart, exportSubset } from "../src/client/lib/health/db/subset.ts";
import { inventory, parseInventory, wants, wire } from "../src/client/lib/health/db/sync.ts";
import { begin, finish, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { DIET_CODES } from "../src/client/lib/health/metrics/diet.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const T = Date.now();
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const file = (name: string) => {
  if (!dirs.length) dirs.push(mkdtempSync(join(tmpdir(), "pol-meals-")));
  return join(dirs[0] as string, `${name}-${Math.random().toString(36).slice(2)}.db`);
};
const device = (): NodeDb => {
  const db = freshDb();
  seedMetrics(db);
  upgradeForMerge(db, T);
  return db;
};
const SOURCE = { connector: "canteen", externalId: "member-1", name: "Canteen" };
const meal = (id: string, over: Partial<MealIn> = {}): MealIn => ({
  id,
  revision: 1,
  voided: false,
  start_ms: Date.parse("2026-12-20T05:30:00Z"),
  tz_min: 420,
  day: "2026-12-20",
  period: "lunch",
  detail: { no: "A12" },
  items: [
    {
      dish: "BOWL",
      name: "Beef Bowl",
      portions: 1,
      detail: { portion: "400 g" },
      nutrients: { [DIET_CODES.protein]: 38, [DIET_CODES.fiber]: 0 },
    },
    { dish: null, name: "Chef's Special", portions: 0.5, nutrients: {} },
  ],
  ...over,
});
const take = (db: NodeDb, meals: MealIn[], asOf = 1, parser = "canteen/1", source = SOURCE) =>
  importMeals(db, { source, parser, asOf, meals }, { now: T });
const imports = (db: NodeDb) => Number(db.all<{ n: number }>("SELECT count(*) AS n FROM import")[0]?.n);
const rows = (db: NodeDb) => MEAL_TABLES.map((t) => Number(db.all<{ n: number }>(`SELECT count(*) AS n FROM ${t}`)[0]?.n));
const names = (db: NodeDb) => mealsOf(db).map((m) => m.items.map((i) => i.name).join("+"));
const pull = (from: NodeDb, to: NodeDb): string[] => {
  const want = wants(
    inventory(to, () => true),
    inventory(from, () => true),
  ).imports;
  const path = file("pack");
  exportSubset(from, want, false, path);
  mergeFrom(to, path, { now: T });
  return want;
};
const print = (db: NodeDb) => wire(inventory(db, () => true));
const tables = (path: string) => {
  const db = freshDb();
  db.exec("ATTACH DATABASE ? AS f KEY ''", [path]);
  const out = db.all<{ name: string }>("SELECT name FROM f.sqlite_schema WHERE type = 'table' AND name GLOB 'meal*'").map((r) => r.name);
  db.exec("DETACH DATABASE f");
  return out.sort();
};

describe("meals: import", () => {
  it("keeps unknown apart from zero, and half portions as given", () => {
    const db = device();
    expect(take(db, [meal("a")])).toEqual({ written: 1, rejected: 0 });
    const [m] = mealsOf(db);
    expect(m?.items[0]?.per).toEqual({ protein: 38, fiber: 0 });
    expect(m?.items[1]).toMatchObject({ dish: null, portions: 0.5, per: {} });
    expect(m).toMatchObject({ day: "2026-12-20", period: "lunch", out: false, detail: { no: "A12" } });
  });

  it("leaves no import behind when nothing changed", () => {
    const db = device();
    take(db, [meal("a")]);
    expect(take(db, [meal("a")], 2)).toEqual({ written: 0, rejected: 0 });
    expect(imports(db)).toBe(1);
  });

  it("takes a newer revision whole and ignores an older one", () => {
    const db = device();
    take(db, [meal("a")]);
    const [only] = meal("a").items;
    take(db, [meal("a", { revision: 3, items: only ? [{ ...only, name: "Fish Bowl" }] : [] })], 2);
    expect(names(db)).toEqual(["Fish Bowl"]);
    expect(rows(db)).toEqual([1, 1, 2]);
    take(db, [meal("a", { revision: 2 })], 3);
    expect(names(db)).toEqual(["Fish Bowl"]);
  });

  it("at the same revision takes changed content only from a later answer, and never undoes a newer parser", () => {
    const db = device();
    take(db, [meal("a")], 10);
    const changed = meal("a", { day: "2026-12-19" });
    take(db, [changed], 5);
    expect(mealsOf(db)[0]?.day).toBe("2026-12-20");
    take(db, [changed], 11);
    expect(mealsOf(db)[0]?.day).toBe("2026-12-19");
    take(db, [meal("a")], 1, "canteen/2");
    expect(mealsOf(db)[0]?.day).toBe("2026-12-20");
    take(db, [changed], 99, "canteen/1");
    expect(mealsOf(db)[0]?.day).toBe("2026-12-20");
  });

  it("hides a voided order and keeps it as a tombstone", () => {
    const db = device();
    take(db, [meal("a")]);
    take(db, [meal("a", { revision: 2, voided: true })], 2);
    expect(mealsOf(db)).toEqual([]);
    expect(rows(db)).toEqual([1, 0, 0]);
  });

  it("refuses only the broken meal", () => {
    const db = device();
    const [first] = meal("x").items;
    const item = (over: object) => [{ ...(first as MealIn["items"][number]), ...over }];
    const bad = [
      meal("b1", { day: "2026-02-30" }),
      meal("b2", { items: item({ portions: 0 }) }),
      meal("b3", { items: item({ nutrients: { "loinc:8867-4": 60 } }) }),
      meal("b4", { items: item({ nutrients: { [DIET_CODES.fat]: -1 } }) }),
      meal("b5", { items: [] }),
      meal("b6", { tz_min: 9999 }),
      meal("b7", { items: item({ nutrients: { [DIET_CODES.fat]: Number.NaN } }) }),
    ];
    expect(take(db, [...bad, meal("ok")])).toEqual({ written: 1, rejected: bad.length });
    expect(mealsOf(db)).toHaveLength(1);
  });

  it("nutrients in food can't be entered as a measurement or found for manual entry", () => {
    const db = device();
    const h = createHandlers(db, { now: () => T });
    const { importId } = begin(db, { connector: "test", externalId: "" }, "test");
    expect(write(db, importId, [{ metric: DIET_CODES.protein, start_ms: T, tz_min: 0, value: 5 }]).rejected).toEqual({ metric: 1 });
    finish(db, importId);
    expect(h.searchMetrics({ q: "in food" })).toEqual([]);
  });
});

describe("meals: devices and backups", () => {
  it("upgrades an older database to the same tables as a new one", () => {
    const def = (db: NodeDb) => db.all("SELECT name, sql FROM sqlite_schema WHERE name GLOB 'meal*' ORDER BY name");
    for (const from of [5, 6]) {
      const old = freshDb();
      seedMetrics(old);
      for (const t of [...MEAL_TABLES].reverse()) old.exec(`DROP TABLE ${t}`);
      old.exec(`PRAGMA user_version = ${from}`);
      openPrepared(old, { now: T });
      expect(def(old)).toEqual(def(device()));
      expect(Number(old.all<{ user_version: number }>("PRAGMA user_version")[0]?.user_version)).toBe(7);
      expect(take(old, [meal("a")]).written).toBe(1);
    }
  });

  it("leaves the meal tables out of a backup and a pack without meals, and refuses a file with only some of them", () => {
    const db = device();
    const empty = file("empty");
    exportPlain(db, empty);
    expect(tables(empty)).toEqual([]);
    const pack = file("pack");
    exportSubset(db, [], true, pack);
    expect(tables(pack)).toEqual([]);
    take(db, [meal("a")]);
    const full = file("full");
    exportPlain(db, full);
    expect(tables(full)).toEqual([...MEAL_TABLES].sort());
    const back = device();
    mergeFrom(back, full, { now: T });
    expect(mealsOf(back)).toEqual(mealsOf(db));
    db.exec("ATTACH DATABASE ? AS f KEY ''", [full]);
    db.exec("DROP TABLE f.meal_nutrient");
    db.exec("DETACH DATABASE f");
    expect(() => mergeFrom(device(), full, { now: T })).toThrow("backup_db");
  });

  it("does not bring a voided order back from an old backup", () => {
    const db = device();
    take(db, [meal("a")]);
    const old = file("old");
    exportPlain(db, old);
    take(db, [meal("a", { revision: 2, voided: true })], 2);
    mergeFrom(db, old, { now: T });
    expect(mealsOf(db)).toEqual([]);
  });

  it("matches nutrients by code when the devices number them differently", () => {
    const a = device();
    const b = freshDb();
    b.exec("INSERT INTO metric (code, name, unit, agg) VALUES ('x:first', 'First', '', 'instant')");
    seedMetrics(b);
    upgradeForMerge(b, T);
    take(a, [meal("a")]);
    pull(a, b);
    expect(mealsOf(b)).toEqual(mealsOf(a));
    expect(pull(a, b)).toEqual([]);
    expect(print(a)).toBe(print(b));
  });

  it("carries meals once when an import goes in parts", () => {
    const db = device();
    take(db, [meal("a")]);
    const uid = String(db.all<{ uid: string }>("SELECT uid FROM import")[0]?.uid);
    const one = file("p1");
    expect(exportPart(db, uid, null, 10, one)).toBeNull();
    expect(tables(one)).toHaveLength(3);
    const two = file("p2");
    exportPart(db, uid, { code: "x:a", start_ms: 1 }, 10, two);
    expect(tables(two)).toEqual([]);
  });

  it("three devices end the same whatever the order they meet in", () => {
    const order = fc.array(fc.tuple(fc.nat(2), fc.nat(2)), { minLength: 0, maxLength: 6 });
    const step = fc.record({
      at: fc.nat(2),
      id: fc.constantFrom("a", "b"),
      revision: fc.integer({ min: 1, max: 3 }),
      voided: fc.boolean(),
      day: fc.constantFrom("2026-12-20", "2026-12-21"),
    });
    fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 6 }), order, (steps, meets) => {
        const d = [device(), device(), device()] as const;
        steps.forEach((s, i) => {
          take(d[s.at] as NodeDb, [meal(s.id, { revision: s.revision, voided: s.voided, day: s.day })], i + 1);
        });
        for (const [x, y] of meets) if (x !== y) pull(d[x] as NodeDb, d[y] as NodeDb);
        for (let round = 0; round < 3; round++)
          for (const x of [0, 1, 2]) for (const y of [0, 1, 2]) if (x !== y) pull(d[x] as NodeDb, d[y] as NodeDb);
        expect(new Set(d.map(print)).size).toBe(1);
        expect(parseInventory(new TextEncoder().encode(print(d[0]))).imports.size).toBeGreaterThan(0);
        expect(mealsOf(d[1])).toEqual(mealsOf(d[0]));
        for (const x of d) expect(x.all("PRAGMA foreign_key_check")).toEqual([]);
      }),
      { numRuns: 10 },
    );
  }, 60_000);
});

describe("meals: leaving out and deleting", () => {
  it("leaves a meal out on every device and can take it back", () => {
    const db = device();
    const h = createHandlers(db, { now: () => T });
    h.importMeals({ source: SOURCE, parser: "canteen/1", asOf: 1, meals: [meal("A".repeat(72)), meal("b")] });
    const key = h.meals({}).find((m) => m.key)?.key as string;
    h.leaveMealOut({ keys: [key], out: true });
    expect(
      h
        .meals({})
        .filter((m) => m.out)
        .map((m) => m.key),
    ).toEqual([key]);
    const other = device();
    const path = file("out");
    exportPlain(db, path);
    mergeFrom(other, path, { now: T });
    expect(mealsOf(other)).toEqual(mealsOf(db));
    h.leaveMealOut({ keys: [key], out: false });
    expect(h.meals({}).some((m) => m.out)).toBe(false);
    expect(() => h.leaveMealOut({ keys: ["nope"], out: true })).toThrow(RangeError);
  });

  it("deletes one member account without touching the other, and forgets what was left out", () => {
    const db = device();
    const h = createHandlers(db, { now: () => T });
    for (const account of ["one", "two"])
      h.importMeals({ source: { connector: "canteen", externalId: account }, parser: "canteen/1", asOf: 1, meals: [meal("a")] });
    for (const m of h.meals({})) h.leaveMealOut({ keys: [m.key], out: true });
    expect(h.eraseSource({ connector: "canteen", account: "one" })).toEqual({ deleted: 1, batches: 1 });
    expect(h.meals({}).map((m) => m.out)).toEqual([true]);
    expect(rows(db)).toEqual([1, 2, 2]);
    expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(db.all("SELECT 1 FROM setting WHERE key GLOB 'meal.out.*' AND value IS NOT NULL")).toHaveLength(1);
    eraseConnector(db, "canteen", { now: T });
    expect(rows(db)).toEqual([0, 0, 0]);
    expect(sourceSummaries(db)).toEqual([]);
  });

  it("keeps an import that still owns meals, and an erased one stays erased after a restore", () => {
    const db = device();
    take(db, [meal("a")]);
    const path = file("before");
    exportPlain(db, path);
    const { importId } = begin(db, SOURCE, "canteen/1");
    finish(db, importId);
    eraseReplaced(db, importId);
    expect(mealsOf(db)).toHaveLength(1);
    const own = Number(db.all<{ import_id: number }>("SELECT import_id FROM meal")[0]?.import_id);
    erase(db, own, { now: T });
    mergeFrom(db, path, { now: T });
    expect(mealsOf(db)).toEqual([]);
  });
});
