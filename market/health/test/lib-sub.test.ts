import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HLC_SHIFT } from "../src/client/lib/health/db/hlc.ts";
import { listSubs, setSub } from "../src/client/lib/health/db/lib-sub.ts";
import { exportPlain, mergeFrom, upgradeForMerge } from "../src/client/lib/health/db/merge.ts";
import { exportSubset } from "../src/client/lib/health/db/subset.ts";
import { inventory, nextAt, parseInventory, wire } from "../src/client/lib/health/db/sync.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const MEALS = ["meal_nutrient", "meal_item", "meal"];
const T = Date.now();
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const file = (name: string) => {
  if (!dirs.length) dirs.push(mkdtempSync(join(tmpdir(), "pol-libsub-")));
  return join(dirs[0] as string, `${name}-${Math.random().toString(36).slice(2)}.db`);
};
const device = (): NodeDb => {
  const db = freshDb();
  seedMetrics(db);
  upgradeForMerge(db, T);
  return db;
};
const at = (ms: number) => BigInt(ms) << HLC_SHIFT;
const sync = (from: NodeDb, to: NodeDb) => {
  const path = file("pack");
  exportSubset(from, [], false, path, true);
  mergeFrom(to, path, { now: T });
};

describe("patch 002: library subscriptions", () => {
  it("an older database gets lib_sub with the definition a new one has, and its backups still restore", () => {
    const old = freshDb();
    seedMetrics(old);
    old.exec("DROP TABLE lib_sub");
    old.exec("PRAGMA user_version = 3");
    upgradeForMerge(old, T);
    expect(old.all<{ user_version: number }>("PRAGMA user_version")[0]?.user_version).toBe(7);
    const def = (db: NodeDb) => db.all<{ sql: string }>("SELECT sql FROM sqlite_schema WHERE name = 'lib_sub'")[0]?.sql;
    expect(def(old)).toBe(def(device()));
    const path = file("v3");
    const plain = freshDb(path);
    for (const t of ["lib_sub", "setting", "sleep_night", ...MEALS]) plain.exec(`DROP TABLE ${t}`);
    plain.close();
    const here = device();
    setSub(here, "public.en", "all", at(T - 10));
    expect(() => mergeFrom(here, path, { now: T })).not.toThrow();
    expect(listSubs(here)).toEqual([{ pack: "public.en", picked: "all" }]);
  });

  it("keeps the later choice on either device, keeps an unsubscribe as a tombstone, and travels with backups and device sync", () => {
    const a = device();
    const b = device();
    setSub(a, "public.en", ["gout", "lipids", "gout"], at(T - 30));
    setSub(b, "public.en", "all", at(T - 20));
    setSub(a, "expert.a.diet", "all", at(T - 10));
    setSub(b, "expert.a.diet", null, at(T - 5));
    sync(a, b);
    sync(b, a);
    const want = [
      { pack: "expert.a.diet", picked: null },
      { pack: "public.en", picked: "all" },
    ];
    expect(listSubs(a)).toEqual(want);
    expect(listSubs(b)).toEqual(want);
    expect(inventory(a, () => true, []).chat).toEqual(inventory(b, () => true, []).chat);
    const sent = inventory(a, () => true, []);
    expect(sent.chat.some((l) => l.startsWith("h l "))).toBe(true);
    expect(parseInventory(new TextEncoder().encode(wire(sent))).chat).toEqual(sent.chat);
    expect(nextAt(a, T - 1000)).toBeGreaterThan(at(T - 5));
    const path = file("backup");
    exportPlain(a, path);
    const c = device();
    mergeFrom(c, path, { now: T });
    expect(listSubs(c)).toEqual(want);
    expect(() => setSub(c, "Bad Id", "all", at(T))).toThrow(RangeError);
    setSub(c, "public.zh-hans", ["gout", "Not ok"], at(T));
    expect(listSubs(c).find((s) => s.pack === "public.zh-hans")?.picked).toEqual(["gout"]);
  });

  it("ignores a subscription from the future and one with a broken choice", () => {
    const a = device();
    const b = device();
    setSub(a, "public.en", ["gout"], at(T - 10));
    b.exec("INSERT INTO lib_sub (pack, at, picked) VALUES ('public.en', CAST(? AS INTEGER), '\"all\"')", [
      at(T + 2 * 86_400_000).toString(),
    ]);
    b.exec("INSERT INTO lib_sub (pack, at, picked) VALUES ('expert.x.y', CAST(? AS INTEGER), 'not json')", [at(T - 1).toString()]);
    sync(b, a);
    expect(listSubs(a)).toEqual([{ pack: "public.en", picked: ["gout"] }]);
  });
});
