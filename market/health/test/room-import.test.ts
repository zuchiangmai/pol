import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { rebuildAllDaily } from "../src/client/lib/health/db/daily.ts";
import type { RoomRow } from "../src/client/lib/health/db/room.ts";
import { begin, finish, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

const DAY0 = Date.UTC(2026, 11, 6);
const H = 3_600_000;
const STAY = "AAAAAAAAAAAAAAAAAAAAAQ";

function setup(now = DAY0 + 3 * 24 * H) {
  const db = freshDb();
  seedMetrics(db);
  return { db, h: createHandlers(db, { now: () => now }) };
}

const pt = (metric: string, t: number, v: number | null, side?: "left" | "right"): RoomRow => ({
  metric,
  start_ms: t,
  end_ms: null,
  tz_min: 0,
  value: v,
  ...(v === null ? {} : { unit: metric === "x:room_humidity" ? "%" : "Cel" }),
  ...(side ? { side } : {}),
  detail: { s: `zh/sensor.${side ?? "room"}` },
});

const sources = (db: ReturnType<typeof setup>["db"]) =>
  db.all<{ external_id: string; priority: number; name: string }>(
    "SELECT external_id, priority, name FROM source WHERE connector = 'room' ORDER BY external_id",
  );
const imports = (db: ReturnType<typeof setup>["db"]) =>
  db.all<{ external_id: string; status: string; meta: string }>(
    "SELECT s.external_id, i.status, i.meta FROM import i JOIN source s ON s.id = i.source_id ORDER BY i.id",
  );

describe("importRoom", () => {
  it("writes shared readings and each bed side to their own sources, with the shared one ahead of wearables and the sides behind", () => {
    const { db, h } = setup();
    const r = h.importRoom({
      room: "e1-east",
      name: "East 1",
      stay: STAY,
      rows: [pt("x:room_temperature", DAY0, 24), pt("x:bed_temperature", DAY0, 30, "left"), pt("x:bed_temperature", DAY0, 33, "right")],
    });
    expect(r).toEqual({ written: 3, rejected: {} });
    expect(sources(db)).toEqual([
      { external_id: "e1-east", priority: 50, name: "East 1" },
      { external_id: "e1-east/left", priority: 150, name: "East 1" },
      { external_id: "e1-east/right", priority: 150, name: "East 1" },
    ]);
    const bed = db.all<{ external_id: string; value: number }>(
      `SELECT s.external_id, o.value FROM observation o JOIN source s ON s.id = o.source_id JOIN metric m ON m.id = o.metric_id
        WHERE m.code = 'x:bed_temperature' ORDER BY s.external_id`,
    );
    expect(bed).toEqual([
      { external_id: "e1-east/left", value: 30 },
      { external_id: "e1-east/right", value: 33 },
    ]);
  });

  it("keeps one import per stay, source and local day, adding later pulls to it", () => {
    const { db, h } = setup();
    const base = { room: "e1-east", name: "East 1", stay: STAY };
    h.importRoom({ ...base, rows: [pt("x:room_temperature", DAY0 + H, 24)] });
    h.importRoom({ ...base, rows: [pt("x:room_temperature", DAY0 + 2 * H, 25), pt("x:room_humidity", DAY0 + 2 * H, 50)] });
    h.importRoom({ ...base, rows: [pt("x:room_temperature", DAY0 + 25 * H, 23)] });
    const all = imports(db);
    expect(all.map((i) => [i.external_id, i.status, JSON.parse(i.meta).day])).toEqual([
      ["e1-east", "done", "2026-12-06"],
      ["e1-east", "done", "2026-12-07"],
    ]);
    expect(db.all("SELECT 1 FROM observation")).toHaveLength(4);
  });

  it("uses the local day of each reading to pick its import", () => {
    const { db, h } = setup();
    h.importRoom({
      room: "e1-east",
      name: "East 1",
      stay: STAY,
      rows: [{ ...pt("x:room_temperature", DAY0 + 20 * H, 24), tz_min: 420 }],
    });
    expect(JSON.parse(imports(db)[0]?.meta ?? "{}").day).toBe("2026-12-07");
  });

  it("does not add a row when the same pull comes back again", () => {
    const { db, h } = setup();
    const a = {
      room: "e1-east",
      name: "East 1",
      stay: STAY,
      rows: [pt("x:room_temperature", DAY0, 24), pt("x:room_temperature", DAY0 + H, 25)],
    };
    h.importRoom(a);
    h.importRoom(a);
    expect(db.all("SELECT 1 FROM observation")).toHaveLength(2);
    expect(imports(db)).toHaveLength(1);
  });

  it("closes every level reading of the stay at the end, so the last value does not run on after check-out", () => {
    const { db, h } = setup(DAY0 + 3 * 24 * H);
    const base = { room: "e1-east", name: "East 1", stay: STAY };
    h.importRoom({ ...base, rows: [pt("x:room_temperature", DAY0, 24), pt("x:bed_temperature", DAY0, 31, "left")] });
    const r = h.importRoom({
      ...base,
      rows: [pt("x:room_humidity", DAY0 + H, 40), pt("x:room_humidity", DAY0 + 6 * H, 70)],
      end: { ms: DAY0 + 6 * H, tz_min: 0 },
    });
    expect(r).toEqual({ written: 1, rejected: { time: 1 } });
    const ends = db.all<{ external_id: string; code: string }>(
      `SELECT s.external_id, m.code FROM observation o JOIN source s ON s.id = o.source_id JOIN metric m ON m.id = o.metric_id
        WHERE o.start_ms = ? AND o.value IS NULL ORDER BY s.external_id, m.code`,
      [DAY0 + 6 * H],
    );
    expect(ends).toEqual([
      { external_id: "e1-east", code: "x:room_humidity" },
      { external_id: "e1-east", code: "x:room_temperature" },
      { external_id: "e1-east/left", code: "x:bed_temperature" },
    ]);
    const later = db.all(
      "SELECT 1 FROM daily d JOIN metric m ON m.id = d.metric_id WHERE m.code = 'x:room_temperature' AND d.day > '2026-12-06'",
    );
    expect(later).toHaveLength(0);
    const day = db.all<{ seconds: number }>(
      "SELECT d.seconds FROM daily d JOIN metric m ON m.id = d.metric_id WHERE m.code = 'x:room_temperature' AND d.day = '2026-12-06'",
    )[0];
    expect(day?.seconds).toBe(6 * 3600);
  });

  it("drops readings it can't use and leaves no empty import behind", () => {
    const { db, h } = setup();
    const r = h.importRoom({
      room: "e1-east",
      name: "East 1",
      stay: STAY,
      rows: [
        pt("x:not_a_room_code", DAY0, 1),
        { ...pt("x:room_temperature", DAY0, 24), unit: "kg" },
        { ...pt("x:room_temperature", DAY0, 24), tz_min: 9999 },
      ],
    });
    expect(r).toEqual({ written: 0, rejected: { metric: 1, unit: 1, time: 1 } });
    expect(imports(db)).toHaveLength(0);
  });

  it("refuses a room or stay id it doesn't expect", () => {
    const { h } = setup();
    expect(() => h.importRoom({ room: "E1/../x", name: "x", stay: STAY, rows: [] })).toThrow(/room/);
    expect(() => h.importRoom({ room: "e1-east", name: "x", stay: "a b", rows: [] })).toThrow(/stay/);
  });
  it("clears readings stored at or after the end, which the server sent while the stay was open", () => {
    const { db, h } = setup();
    const base = { room: "e1-east", name: "East 1", stay: STAY };
    h.importRoom({ ...base, rows: [pt("x:room_temperature", DAY0, 24), pt("x:room_temperature", DAY0 + 3 * H, 26)] });
    h.importRoom({ ...base, rows: [], end: { ms: DAY0 + 2 * H, tz_min: 0 } });
    const rows = db.all<{ start_ms: number; value: number | null }>(
      "SELECT o.start_ms, o.value FROM observation o JOIN metric m ON m.id = o.metric_id WHERE m.code = 'x:room_temperature' ORDER BY o.start_ms",
    );
    expect(rows).toEqual([
      { start_ms: DAY0, value: 24 },
      { start_ms: DAY0 + 2 * H, value: null },
      { start_ms: DAY0 + 3 * H, value: null },
    ]);
  });

  it("counts an open stay's last reading only up to the time the sensors are known to have reached", () => {
    const { db, h } = setup(DAY0 + 20 * H);
    h.importRoom({ room: "e1-east", name: "East 1", stay: STAY, rows: [pt("x:room_temperature", DAY0, 24)], upTo: DAY0 + 4 * H });
    const d = db.all<{ seconds: number }>(
      "SELECT d.seconds FROM daily d JOIN metric m ON m.id = d.metric_id WHERE m.code = 'x:room_temperature'",
    )[0];
    expect(d?.seconds).toBe(4 * 3600);
  });

  it("adds to the newest import of a day when a merge left two, so later values still replace earlier ones", () => {
    const { db, h } = setup();
    const src = { connector: "room", externalId: "e1-east", name: "East 1", priority: 50 };
    for (const uid of ["0193f000-0000-7000-8000-00000000000b", "0193f000-0000-7000-8000-00000000000a"]) {
      const { importId } = begin(db, src, "room-v1", null, { uid });
      db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify({ stay: STAY, day: "2026-12-06" }), importId]);
      finish(db, importId, { now: DAY0 });
    }
    h.importRoom({ room: "e1-east", name: "East 1", stay: STAY, rows: [pt("x:room_temperature", DAY0, 24)] });
    const owner = db.all<{ uid: string }>("SELECT i.uid FROM observation o JOIN import i ON i.id = o.import_id")[0];
    expect(owner?.uid).toBe("0193f000-0000-7000-8000-00000000000b");
  });

  it("leaves bed sides out of the home screen's latest values until the user puts that side first", () => {
    const { db, h } = setup();
    h.importRoom({
      room: "e1-east",
      name: "East 1",
      stay: STAY,
      rows: [
        pt("x:bed_temperature", DAY0, 31),
        pt("x:bed_temperature", DAY0 + H, 30, "left"),
        pt("x:bed_temperature", DAY0 + 2 * H, 33, "right"),
      ],
    });
    const bed = () => h.latest().find((r) => r.code === "x:bed_temperature");
    expect(bed()).toMatchObject({ externalId: "e1-east", value: 31 });
    db.exec("UPDATE source SET priority = 50 WHERE external_id = 'e1-east/left'");
    expect(bed()).toMatchObject({ externalId: "e1-east/left", value: 30 });
  });

  it("shows no bed temperature in the latest values when only bed sides have one", () => {
    const { h } = setup();
    h.importRoom({ room: "e1-east", name: "East 1", stay: STAY, rows: [pt("x:bed_temperature", DAY0, 30, "left")] });
    expect(h.latest().find((r) => r.code === "x:bed_temperature")).toBeUndefined();
  });

  it("puts a changed reading in a new import, so it outranks the old copy on other devices", () => {
    const { db, h } = setup();
    const base = { room: "e1-east", name: "East 1", stay: STAY };
    h.importRoom({ ...base, rows: [pt("x:room_humidity", DAY0, 58)] });
    h.importRoom({ ...base, rows: [pt("x:room_humidity", DAY0 + H, 60)] });
    expect(imports(db)).toHaveLength(1);
    h.importRoom({ ...base, rows: [pt("x:room_humidity", DAY0, 57)] });
    const rows = db.all<{ start_ms: number; value: number; uid: string }>(
      "SELECT o.start_ms, o.value, i.uid FROM observation o JOIN import i ON i.id = o.import_id ORDER BY o.start_ms",
    );
    expect(imports(db)).toHaveLength(2);
    expect(rows.map((r) => r.value)).toEqual([57, 60]);
    expect((rows[0]?.uid ?? "") > (rows[1]?.uid ?? "")).toBe(true);
  });

  it("lets the user put one bed side first, stamped like any setting the user changes, and undo it", () => {
    const { db, h } = setup();
    h.importRoom({
      room: "e1-east",
      name: "East 1",
      stay: STAY,
      rows: [pt("x:bed_temperature", DAY0, 30, "left"), pt("x:bed_temperature", DAY0, 33, "right")],
    });
    expect(h.roomFirst({ room: "e1-east" })).toEqual([]);
    h.setRoomFirst({ room: "e1-east", side: "right", first: true, set_at: "123", set_by: "dev-a" });
    expect(h.roomFirst({ room: "e1-east" })).toEqual(["right"]);
    expect(h.latest().find((r) => r.code === "x:bed_temperature")).toMatchObject({ externalId: "e1-east/right", value: 33 });
    const meta = db.all<{ meta: string }>("SELECT meta FROM source WHERE external_id = 'e1-east/right'")[0]?.meta ?? "{}";
    expect(JSON.parse(meta)).toMatchObject({ set_at: "123", set_by: "dev-a" });
    h.setRoomFirst({ room: "e1-east", side: "right", first: false, set_at: "124", set_by: "dev-a" });
    expect(h.roomFirst({ room: "e1-east" })).toEqual([]);
    expect(h.latest().find((r) => r.code === "x:bed_temperature")).toBeUndefined();
    expect(() => h.setRoomFirst({ room: "e1-east", side: "left", first: true, set_at: "x", set_by: "" })).toThrow(/stamp/);
    expect(() => h.setRoomFirst({ room: "e2-west", side: "left", first: true, set_at: "1", set_by: "" })).toThrow(/source/);
  });

  it("lists every stay kept on this device, newest first, with its room, span, zone and whether it had a bed", () => {
    const { h } = setup();
    const OLD = "AAAAAAAAAAAAAAAAAAAAAg";
    h.importRoom({
      room: "e2-west",
      name: "West 2",
      stay: OLD,
      rows: [pt("x:room_temperature", DAY0 - 5 * 24 * H, 22), pt("x:room_temperature", DAY0 - 4 * 24 * H, 23)],
    });
    h.importRoom({
      room: "e1-east",
      name: "East 1",
      stay: STAY,
      rows: [pt("x:room_temperature", DAY0, 24), pt("x:bed_temperature", DAY0 + H, 30, "left"), pt("x:room_humidity", DAY0 + 30 * H, 50)],
      end: { ms: DAY0 + 40 * H, tz_min: 0 },
    });
    expect(h.roomStays()).toEqual([
      { stay: STAY, room: "e1-east", name: "East 1", from: DAY0, to: DAY0 + 40 * H, tz_min: 0, bed: true },
      { stay: OLD, room: "e2-west", name: "West 2", from: DAY0 - 5 * 24 * H, to: DAY0 - 4 * 24 * H, tz_min: 0, bed: false },
    ]);
  });

  it("leaves out a stay of less than ten minutes, keeping its readings", () => {
    const { db, h } = setup();
    const MIN = 60_000;
    const stay = (id: string, from: number, minutes: number) =>
      h.importRoom({
        room: "e1-east",
        name: "East 1",
        stay: id,
        rows: Array.from({ length: minutes }, (_, i) => pt("x:room_temperature", from + i * MIN, 24)),
      });
    stay("AAAAAAAAAAAAAAAAAAAAAg", DAY0, 9);
    stay("AAAAAAAAAAAAAAAAAAAAAw", DAY0 + H, 10);
    expect(h.roomStays().map((s) => s.stay)).toEqual(["AAAAAAAAAAAAAAAAAAAAAw"]);
    expect(db.all<{ n: number }>("SELECT count(*) AS n FROM observation")[0]?.n).toBe(19);
  });

  it("gives each side's newest reading, and the shared ones, for the stay details", () => {
    const { h } = setup();
    h.importRoom({
      room: "e1-east",
      name: "East 1",
      stay: STAY,
      rows: [pt("x:room_temperature", DAY0, 24), pt("x:room_temperature", DAY0 + H, 25), pt("x:bed_temperature", DAY0, 30, "left")],
    });
    expect(h.roomLatest({ room: "e1-east" })).toEqual([
      { side: null, code: "x:room_temperature", value: 25, at: DAY0 + H },
      { side: "left", code: "x:bed_temperature", value: 30, at: DAY0 },
    ]);
    expect(h.roomLatest({ room: "e2-west" })).toEqual([]);
  });

  it("keeps the last real reading on the home screen after the stay ends", () => {
    const { h } = setup();
    h.importRoom({
      room: "e1-east",
      name: "East 1",
      stay: STAY,
      rows: [pt("x:room_temperature", DAY0, 24)],
      end: { ms: DAY0 + H, tz_min: 0 },
    });
    expect(h.latest().find((r) => r.code === "x:room_temperature")).toMatchObject({ value: 24, start_ms: DAY0 });
  });

  it("builds the same daily table page by page as a full rebuild does", () => {
    const { db, h } = setup(DAY0 + 10 * 24 * H);
    let seed = 7;
    const rand = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    let t = DAY0;
    for (let page = 0; page < 12; page++) {
      const rows: RoomRow[] = [];
      for (let i = 0; i < 40; i++) {
        t += Math.floor(rand() * 2 * H);
        const v = rand() < 0.1 ? null : Math.round(rand() * 300) / 10;
        rows.push(pt("x:room_temperature", t, v));
      }
      if (page === 5) rows.push(pt("x:room_temperature", DAY0 + 30 * 60_000, 21));
      h.importRoom({ room: "e1-east", name: "East 1", stay: STAY, rows, ...(page === 11 ? { end: { ms: t - 6 * H, tz_min: 0 } } : {}) });
    }
    const daily = () => db.all("SELECT day, source_id, n, sum, min, max, seconds FROM daily ORDER BY source_id, day");
    const paged = daily();
    rebuildAllDaily(db, { now: DAY0 + 10 * 24 * H });
    expect(paged.length).toBeGreaterThan(5);
    expect(paged).toEqual(daily());
  });

  it("keeps the latest interval readings, which have no value, while hiding the end marker of a stay", () => {
    const { db, h } = setup();
    const { importId } = begin(db, { connector: "manual", externalId: "me", name: "Me" }, "manual");
    write(db, importId, [{ metric: "x:sleep_analysis_asleep_core", start_ms: DAY0, end_ms: DAY0 + H, tz_min: 0, value: null }]);
    finish(db, importId, { now: DAY0 + 2 * H });
    h.importRoom({
      room: "e1-east",
      name: "East 1",
      stay: STAY,
      rows: [pt("x:room_temperature", DAY0, 24)],
      end: { ms: DAY0 + H, tz_min: 0 },
    });
    const codes = h.latest().map((r) => r.code);
    expect(codes).toContain("x:sleep_analysis_asleep_core");
    expect(h.latest().find((r) => r.code === "x:room_temperature")?.value).toBe(24);
  });
});

describe("roomSeries", () => {
  const load = (rows: RoomRow[], tz_min = 0) => {
    const { db, h } = setup();
    h.importRoom({ room: "e1-east", name: "East 1", stay: STAY, rows: rows.map((r) => ({ ...r, tz_min })) });
    return { db, h };
  };

  it("averages each bucket by how long each value held, carries the value from before the window, and skips the time with no reading", () => {
    const { h } = load([
      pt("x:room_temperature", DAY0 - H, 20),
      pt("x:room_temperature", DAY0 + H / 2, 24),
      pt("x:room_temperature", DAY0 + H, null),
      pt("x:room_temperature", DAY0 + 2 * H, 22),
    ]);
    const [s] = h.roomSeries({ room: "e1-east", from: DAY0, to: DAY0 + 3 * H, size: H });
    expect(s).toMatchObject({ room: "e1-east", name: "East 1", side: null, code: "x:room_temperature", unit: "Cel" });
    expect(s?.buckets).toMatchObject([
      { at: DAY0, avg: 22, min: 20, max: 24, ms: H },
      { at: DAY0 + 2 * H, avg: 22, min: 22, max: 22, ms: H },
    ]);
  });

  it("keeps each bed side apart, and starts night buckets at local noon", () => {
    const tz = 420;
    const noon = DAY0 + 12 * H - tz * 60_000;
    const { h } = load(
      [
        pt("x:bed_temperature", noon - H, 25, "left"),
        pt("x:bed_temperature", noon + H, 32, "left"),
        pt("x:bed_temperature", noon + H, 30, "right"),
      ],
      tz,
    );
    const all = h.roomSeries({ from: noon - 2 * H, to: noon + 2 * H, size: 24 * H, shift: 12 * H });
    expect(all.map((s) => [s.side, s.tz_min, s.buckets.map((b) => [b.at, b.avg, b.ms])])).toEqual([
      [
        "left",
        tz,
        [
          [noon - 24 * H, 25, H],
          [noon, 28.5, 2 * H],
        ],
      ],
      ["right", tz, [[noon, 30, H]]],
    ]);
  });

  it("with until, widens the window to whole buckets in the room's time, and holds a value for at most six and a half hours", () => {
    const tz = 420;
    const noon = DAY0 + 12 * H - tz * 60_000;
    const { h } = load([pt("x:room_temperature", noon - H, 20), pt("x:room_temperature", noon + 3 * H, 24)], tz);
    const [s] = h.roomSeries({ from: noon + 2 * H, to: noon + 4 * H, size: 24 * H, shift: 12 * H, until: noon + 6 * H });
    expect(s?.buckets.map((b) => [b.at, b.avg, b.ms])).toEqual([[noon, 22, 6 * H]]);
  });

  it("refuses a bad room, an empty range and too many buckets", () => {
    const { h } = load([pt("x:room_temperature", DAY0, 20)]);
    expect(() => h.roomSeries({ room: "E1", from: DAY0, to: DAY0 + H, size: H })).toThrow(/room/);
    expect(() => h.roomSeries({ from: DAY0, to: DAY0, size: H })).toThrow(/range/);
    expect(() => h.roomSeries({ from: DAY0, to: DAY0 + 90 * 24 * H, size: 60_000 })).toThrow(/size/);
  });
});
