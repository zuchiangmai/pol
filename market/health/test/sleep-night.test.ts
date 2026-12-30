import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { createHandlers, openPrepared } from "../src/client/db/handlers.ts";
import { erase } from "../src/client/lib/health/db/erase.ts";
import { HLC_SHIFT } from "../src/client/lib/health/db/hlc.ts";
import { exportPlain, mergeFrom, upgradeForMerge } from "../src/client/lib/health/db/merge.ts";
import { getSettings, setSetting } from "../src/client/lib/health/db/setting.ts";
import { rebuildAllSleep, sleepStale } from "../src/client/lib/health/db/sleep-night.ts";
import { exportSubset } from "../src/client/lib/health/db/subset.ts";
import { inventory, nextAt, parseInventory, wants, wire } from "../src/client/lib/health/db/sync.ts";
import { begin, finish, type ObsRow, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const MEALS = ["meal_nutrient", "meal_item", "meal"];
const T = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const file = (name: string) => {
  if (!dirs.length) dirs.push(mkdtempSync(join(tmpdir(), "pol-sleep-")));
  return join(dirs[0] as string, `${name}-${Math.random().toString(36).slice(2)}.db`);
};
const device = (): NodeDb => {
  const db = freshDb();
  seedMetrics(db);
  upgradeForMerge(db, T);
  return db;
};
const at = (ms: number) => BigInt(ms) << HLC_SHIFT;
const iso = (day: string, hm: string) => Date.parse(`${day}T${hm}:00Z`);
const dayOf = (i: number) => new Date(Date.parse("2026-03-01T00:00:00Z") + i * 24 * HOUR).toISOString().slice(0, 10);
const put = (db: NodeDb, src: { connector: string; externalId: string }, rows: ObsRow[]) => {
  const { importId } = begin(db, src, "test");
  write(db, importId, rows);
  finish(db, importId);
  return importId;
};
const APPLE = { connector: "apple", externalId: "watch" };
const OURA = { connector: "oura", externalId: "ring" };
const stagedNight = (i: number, bed = "23:00", wake = "07:00"): ObsRow[] => {
  const wakeAt = iso(dayOf(i), wake);
  const bedAt = iso(dayOf(i - 1), bed);
  const mid = bedAt + Math.round((wakeAt - bedAt) / 2 / MIN) * MIN;
  return [
    { metric: "x:sleep_asleep_core", start_ms: bedAt, end_ms: mid, tz_min: 0, value: null },
    { metric: "x:sleep_asleep_deep", start_ms: mid, end_ms: wakeAt, tz_min: 0, value: null },
  ];
};
const ouraNight = (i: number): ObsRow[] => {
  const wakeAt = iso(dayOf(i), "07:30");
  return [
    { metric: "loinc:103213-5", start_ms: iso(dayOf(i - 1), "23:30"), end_ms: wakeAt, tz_min: 0, value: null },
    { metric: "x:daily_total_sleep_time", start_ms: wakeAt, tz_min: 0, value: 7 * HOUR, unit: "ms" },
  ];
};
const table = (db: NodeDb) => db.all("SELECT * FROM sleep_night ORDER BY day, source_id");
const sync = (from: NodeDb, to: NodeDb) => {
  const path = file("pack");
  exportSubset(from, [], false, path, false);
  mergeFrom(to, path, { now: T });
};

describe("sleep_night", () => {
  it("isn't rebuilt on every open for someone who only has naps", () => {
    const db = device();
    const start = iso(dayOf(1), "13:00");
    put(db, OURA, [{ metric: "x:sleep_nap", start_ms: start, end_ms: start + HOUR, tz_min: 0, value: null }]);
    expect(table(db)).toEqual([]);
    expect(sleepStale(db)).toBe(false);
    put(db, APPLE, stagedNight(1));
    db.exec("DELETE FROM sleep_night");
    expect(sleepStale(db)).toBe(true);
  });

  it("is filled when sleep is imported, one row per source per night", () => {
    const db = device();
    put(
      db,
      APPLE,
      [1, 2, 3].flatMap((i) => stagedNight(i)),
    );
    put(db, OURA, [2, 3].flatMap(ouraNight));
    const rows = db.all<{ day: string; kind: string; asleep_ms: number }>(
      "SELECT day, kind, asleep_ms FROM sleep_night ORDER BY day, source_id",
    );
    expect(rows.map((r) => [r.day, r.kind, Number(r.asleep_ms)])).toEqual([
      [dayOf(1), "staged", 8 * HOUR],
      [dayOf(2), "staged", 8 * HOUR],
      [dayOf(2), "total", 7 * HOUR],
      [dayOf(3), "staged", 8 * HOUR],
      [dayOf(3), "total", 7 * HOUR],
    ]);
  });

  it("drops a night when its import is erased", () => {
    const db = device();
    put(db, APPLE, stagedNight(1));
    const second = put(db, APPLE, stagedNight(2));
    erase(db, second);
    expect(db.all<{ day: string }>("SELECT day FROM sleep_night").map((r) => r.day)).toEqual([dayOf(1)]);
  });

  it("ends up the same whether built night by night or all at once", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ i: fc.integer({ min: 1, max: 20 }), shift: fc.integer({ min: -3, max: 3 }), len: fc.integer({ min: 2, max: 10 }) }),
          {
            minLength: 1,
            maxLength: 8,
          },
        ),
        (nights) => {
          const db = device();
          for (const n of nights) {
            const start = iso(dayOf(n.i - 1), "23:00") + n.shift * HOUR;
            put(db, APPLE, [{ metric: "x:sleep_asleep_core", start_ms: start, end_ms: start + n.len * HOUR, tz_min: 0, value: null }]);
          }
          const built = table(db);
          rebuildAllSleep(db);
          expect(built).toEqual(table(db));
        },
      ),
      { numRuns: 40 },
    );
  });

  it("is backfilled when an older database is upgraded", () => {
    const db = device();
    put(db, APPLE, stagedNight(1));
    db.exec("DROP TABLE sleep_night");
    db.exec("DROP TABLE setting");
    db.exec("PRAGMA user_version = 4");
    upgradeForMerge(db, T);
    expect(db.all<{ day: string }>("SELECT day FROM sleep_night").map((r) => r.day)).toEqual([dayOf(1)]);
  });

  it("is rebuilt on open when its rows come from another calculation version", () => {
    const db = device();
    put(db, APPLE, stagedNight(1));
    db.exec("UPDATE sleep_night SET version = 0, asleep_ms = 1");
    openPrepared(db, { now: T });
    expect(db.all<{ asleep_ms: number }>("SELECT asleep_ms FROM sleep_night").map((r) => Number(r.asleep_ms))).toEqual([8 * HOUR]);
  });

  it("is calculated on open when sleep is on file and an older calculation made no night of it", () => {
    const db = device();
    put(db, APPLE, stagedNight(1));
    db.exec("DELETE FROM sleep_night");
    openPrepared(db, { now: T });
    expect(db.all<{ day: string }>("SELECT day FROM sleep_night").map((r) => r.day)).toEqual([dayOf(1)]);
  });

  it("joins a night across an outage on a second device that gets the bed first and the room's air later", () => {
    const from = freshDb(file("from"));
    seedMetrics(from);
    upgradeForMerge(from, T);
    const start = iso(dayOf(1), "15:00");
    const row = (metric: string, h: number, value: number | null, side?: "left") => ({
      metric,
      start_ms: start + h * HOUR,
      tz_min: 420,
      value,
      detail: value === null ? { cut: 1 } : null,
      side,
    });
    createHandlers(from, { now: () => T }).importRoom({
      room: "r1",
      name: "R1",
      stay: "A".repeat(22),
      upTo: start + 20 * HOUR,
      rows: [
        row("x:bed_occupied", 0, 1, "left"),
        row("x:bed_occupied", 1, null, "left"),
        row("x:bed_occupied", 8, 1, "left"),
        row("x:bed_occupied", 9, 0, "left"),
        row("x:room_co2", 0, 600),
        row("x:room_co2", 1, null),
        row("x:room_co2", 1.5, 700),
      ],
    });
    const nights = (db: NodeDb) => db.all("SELECT day, kind, start_ms, end_ms FROM sleep_night ORDER BY start_ms");
    expect(nights(from)).toHaveLength(1);
    const uids = (bed: boolean) =>
      from
        .all<{ uid: string; e: string }>("SELECT i.uid, s.external_id AS e FROM import i JOIN source s ON s.id = i.source_id")
        .filter((u) => u.e.includes("/") === bed)
        .map((u) => u.uid);
    const to = device();
    for (const bed of [true, false]) {
      const path = file("pack");
      exportSubset(from, uids(bed), false, path);
      mergeFrom(to, path, { now: T });
    }
    expect(nights(to)).toEqual(nights(from));
  });

  it("is not carried in backups, and is rebuilt from the observations that are", () => {
    const db = device();
    put(db, APPLE, stagedNight(1));
    const path = file("backup");
    exportPlain(db, path);
    const other = device();
    other.exec("ATTACH DATABASE ? AS p KEY ''", [path]);
    expect(other.all("SELECT 1 FROM p.sleep_night")).toEqual([]);
    expect(other.all("SELECT 1 FROM p.observation").length).toBeGreaterThan(0);
    other.exec("DETACH DATABASE p");
    mergeFrom(other, path, { now: T });
    expect(table(other)).toEqual(table(db));
  });
});

describe("setting", () => {
  it("accepts only known keys with valid values", () => {
    const db = device();
    expect(() => setSetting(db, "sleep.unknown", 1, at(T))).toThrow("key");
    setSetting(db, "board.order", "cvd,sleep", at(T));
    expect(getSettings(db, ["board.order"])).toEqual({ "board.order": "cvd,sleep" });
    expect(() => setSetting(db, "board.order", "cvd;drop", at(T))).toThrow("value");
    expect(() => setSetting(db, "sleep.workdays", 200, at(T))).toThrow("value");
    expect(() => setSetting(db, "sleep.goal.min", 0, at(T))).toThrow("value");
    expect(() => setSetting(db, "stamp.bike", "yes", at(T))).toThrow("value");
    setSetting(db, "stamp.bike", T, at(T));
    expect(getSettings(db, ["stamp.bike", "stamp.fd"])).toEqual({ "stamp.bike": T, "stamp.fd": null });
    expect(() => setSetting(db, "sleep.source", '["oura"]', at(T))).toThrow("value");
    setSetting(db, "sleep.source", '["oura","ring"]', at(T));
    setSetting(db, "sleep.workdays", 0b1011111, at(T));
    expect(getSettings(db, ["sleep.source", "sleep.workdays", "sleep.goal.min"])).toEqual({
      "sleep.source": '["oura","ring"]',
      "sleep.workdays": 0b1011111,
      "sleep.goal.min": null,
    });
  });

  it("keeps the later change on both devices, through device sync and backups", () => {
    const a = device();
    const b = device();
    setSetting(a, "sleep.goal.min", 420, at(T - 30));
    setSetting(b, "sleep.goal.min", 450, at(T - 20));
    setSetting(a, "sleep.workdays", 15, at(T - 10));
    setSetting(b, "sleep.workdays", null, at(T - 5));
    expect(
      wants(
        inventory(a, () => true),
        inventory(b, () => true),
      ).settings,
    ).toBe(true);
    sync(a, b);
    sync(b, a);
    const keys = ["sleep.goal.min", "sleep.workdays"];
    const want = { "sleep.goal.min": 450, "sleep.workdays": null };
    expect(getSettings(a, keys)).toEqual(want);
    expect(getSettings(b, keys)).toEqual(want);
    expect(
      wants(
        inventory(a, () => true),
        inventory(b, () => true),
      ).settings,
    ).toBe(false);
    const c = device();
    const path = file("backup");
    exportPlain(a, path);
    mergeFrom(c, path, { now: T });
    expect(getSettings(c, keys)).toEqual(want);
  });

  it("breaks a tie on time with a value over a reset, then by the value", () => {
    const a = device();
    const b = device();
    setSetting(a, "sleep.goal.max", null, at(T - 10));
    setSetting(b, "sleep.goal.max", 500, at(T - 10));
    setSetting(a, "sleep.goal.min", 400, at(T - 10));
    setSetting(b, "sleep.goal.min", 410, at(T - 10));
    sync(a, b);
    sync(b, a);
    const want = { "sleep.goal.max": 500, "sleep.goal.min": 410 };
    expect(getSettings(a, Object.keys(want))).toEqual(want);
    expect(getSettings(b, Object.keys(want))).toEqual(want);
  });

  it("drops synced values a known setting would refuse, and keeps keys this version does not know", () => {
    const a = device();
    const b = device();
    const raw = (key: string, value: number | string, ms: number) =>
      a.exec("INSERT INTO setting (key, at, value) VALUES (?, CAST(? AS INTEGER), ?)", [key, at(ms).toString(), value]);
    raw("sleep.workdays", 999, T - 30);
    raw("sleep.goal.min", 0, T - 20);
    raw("sleep.goal.max", 480, T - 10);
    raw("later.option", "on", T - 5);
    a.exec(`INSERT INTO setting (key, at, value) VALUES ('later.real', CAST(? AS INTEGER), 2.0)`, [at(T - 4).toString()]);
    sync(a, b);
    expect(b.all("SELECT typeof(value) AS t FROM setting WHERE key = 'later.real'")).toEqual([{ t: "real" }]);
    expect(getSettings(b, ["sleep.workdays", "sleep.goal.min", "sleep.goal.max", "later.option"])).toEqual({
      "sleep.workdays": null,
      "sleep.goal.min": null,
      "sleep.goal.max": 480,
      "later.option": "on",
    });
  });

  it("saves several settings together or not at all", () => {
    const db = device();
    const h = createHandlers(db, { now: () => T });
    expect(() => h.setSettings({ values: { "sleep.goal.min": 420, "sleep.goal.max": 0 } })).toThrow("value");
    expect(h.getSettings({ keys: ["sleep.goal.min", "sleep.goal.max"] })).toEqual({ "sleep.goal.min": null, "sleep.goal.max": null });
    h.setSettings({ values: { "sleep.goal.min": 420, "sleep.goal.max": 510 } });
    expect(h.getSettings({ keys: ["sleep.goal.min", "sleep.goal.max"] })).toEqual({ "sleep.goal.min": 420, "sleep.goal.max": 510 });
  });

  it("refuses settings stamped too far in the future", () => {
    const a = device();
    const b = device();
    setSetting(a, "sleep.goal.min", 420, at(T + 48 * HOUR));
    sync(a, b);
    expect(getSettings(b, ["sleep.goal.min"])).toEqual({ "sleep.goal.min": null });
  });

  it("lists settings in the inventory in a form the parser reads back", () => {
    const a = device();
    setSetting(a, "sleep.source", '["oura","ring"]', at(T - 10));
    setSetting(a, "sleep.workdays", 31, at(T - 9));
    const inv = inventory(a, () => true);
    expect(inv.settings.filter((l) => l.startsWith("s setting "))).toHaveLength(2);
    expect(parseInventory(new TextEncoder().encode(wire(inv))).settings).toEqual(inv.settings);
    expect(nextAt(a, T - 1000)).toBeGreaterThan(at(T - 9));
  });

  it("merges a pack from a device without the setting table", () => {
    const here = device();
    setSetting(here, "sleep.goal.min", 420, at(T - 10));
    const path = file("v4");
    const plain = freshDb(path);
    for (const t of ["setting", "sleep_night", ...MEALS]) plain.exec(`DROP TABLE ${t}`);
    plain.close();
    expect(() => mergeFrom(here, path, { now: T })).not.toThrow();
    expect(getSettings(here, ["sleep.goal.min"])).toEqual({ "sleep.goal.min": 420 });
  });
});

describe("sleep handlers", () => {
  it("always pick the most detailed source, even with an old source preference stored, and read nights back", () => {
    const db = device();
    const h = createHandlers(db, { now: () => T });
    put(db, APPLE, Array.from({ length: 10 }, (_, i) => stagedNight(i + 1)).flat());
    put(db, OURA, Array.from({ length: 10 }, (_, i) => ouraNight(i + 1)).flat());
    const today = dayOf(10);
    expect(h.sleepSummary({ today, age: 40 }).summary.duration?.asleep).toBe(8 * 60);
    h.setSettings({ values: { "sleep.source": '["oura","ring"]' } });
    expect(h.sleepSummary({ today, age: 40 }).summary.duration?.asleep).toBe(8 * 60);
    expect(h.sleepSummary({ today, age: 40 }).sources.map((x) => x.connector)).toEqual(["apple", "oura"]);
    expect(h.getSettings({ keys: ["sleep.source"] })).toEqual({ "sleep.source": '["oura","ring"]' });
    expect(h.sleepNights({ from: dayOf(10), to: dayOf(10) }).map((n) => n.kind)).toEqual(["staged", "total"]);
    const p = h.sleepPage({ today, age: 40, days: 7 });
    expect(p.nights.map((n) => n.kind)).toEqual(Array(7).fill("staged"));
    expect(p.before.length).toBeGreaterThan(0);
    const first = p.nights[0]?.day ?? "";
    expect(p.before.every((n) => n.day < first && n.day >= dayOf(-3))).toBe(true);
  });
});
