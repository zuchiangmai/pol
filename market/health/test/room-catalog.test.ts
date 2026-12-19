import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { begin, finish, write } from "../src/client/lib/health/db/write.ts";
import { CATALOG, seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { shownOf } from "../src/client/model.ts";
import { metricName } from "../src/client/names.ts";
import { freshDb } from "./sqlite.ts";

const ROOM: [string, string][] = [
  ["x:room_temperature", "Cel"],
  ["x:room_humidity", "%"],
  ["x:room_co2", "[ppm]"],
  ["x:room_pm25", "ug/m3"],
  ["x:bed_temperature", "Cel"],
  ["x:bed_occupied", "{state}"],
  ["x:bed_sleep_stage", "{state}"],
  ["x:bed_target_temperature", "Cel"],
  ["x:bed_level_temperature", "Cel"],
  ["x:bed_level", "%"],
  ["x:bed_mode", "{state}"],
];
const NIGHTLY = [
  "x:bed_sleep_fitness_score",
  "x:bed_sleep_quality_score",
  "x:bed_sleep_routine_score",
  "x:bed_time_slept",
  "loinc:8867-4",
  "x:daily_sleep_avg_hrv",
  "x:daily_sleep_respiratory_rate",
];
const DAY0 = Date.UTC(2026, 11, 6);
const H = 3_600_000;

function room() {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => DAY0 + 2 * 24 * H });
  const { importId } = begin(db, { connector: "room", externalId: "e1-east", name: "e1-east" }, "room-v1");
  return { db, h, importId };
}

const CODES = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "room", "codes.json"), "utf8")) as {
  code: string;
  u: string;
  kind: string;
}[];

describe("room sensor codes", () => {
  it("cover every code the backend accepts from rooms, with the same unit and kind", () => {
    for (const c of CODES)
      expect([c.code, c.u, c.kind]).toEqual([c.code, CATALOG.find((r) => r[0] === c.code)?.[2], CATALOG.find((r) => r[0] === c.code)?.[3]]);
    expect(CODES.map((c) => c.code).sort()).toEqual([...ROOM.map(([code]) => code), ...NIGHTLY].sort());
    expect(
      CODES.filter((c) => c.kind === "instant")
        .map((c) => c.code)
        .sort(),
    ).toEqual([...NIGHTLY].sort());
  });

  it("are level codes in the catalog, with the units the room collector sends, and have their own names", () => {
    for (const [code, unit] of ROOM) {
      expect(CATALOG.find((r) => r[0] === code)).toEqual([code, expect.any(String), unit, "level"]);
      expect(metricName(code, "")).not.toBe("");
    }
  });

  it("take a null reading as a sensor with no reading, and show it as nothing rather than zero", () => {
    const { db, h, importId } = room();
    const r = write(db, importId, [
      { metric: "x:room_co2", start_ms: DAY0, end_ms: null, tz_min: 0, value: 620, unit: "[ppm]" },
      { metric: "x:room_co2", start_ms: DAY0 + H, end_ms: null, tz_min: 0, value: null, detail: { s: "zh/sensor.co2" } },
    ]);
    finish(db, importId, { now: DAY0 + 2 * H });
    expect(r).toMatchObject({ written: 2, rejected: {} });
    const last = h.latest().find((x) => x.code === "x:room_co2");
    expect(last && shownOf(last)).toEqual({ kind: "none" });
  });

  it("turns Fahrenheit into Celsius for room and bed temperature", () => {
    const { db, h, importId } = room();
    write(db, importId, [{ metric: "x:room_temperature", start_ms: DAY0, end_ms: null, tz_min: 0, value: 77, unit: "[degF]" }]);
    finish(db, importId, { now: DAY0 + H });
    expect(h.latest().find((x) => x.code === "x:room_temperature")?.value).toBeCloseTo(25, 6);
  });

  it("keeps PM2.5 in micrograms per cubic metre and labels the unit", () => {
    const { db, h, importId } = room();
    const r = write(db, importId, [{ metric: "x:room_pm25", start_ms: DAY0, end_ms: null, tz_min: 0, value: 12, unit: "ug/m3" }]);
    finish(db, importId, { now: DAY0 + H });
    expect(r).toMatchObject({ written: 1, rejected: {} });
    const last = h.latest().find((x) => x.code === "x:room_pm25");
    expect(last && shownOf(last)).toEqual({ kind: "num", value: 12, unit: "µg/m³" });
  });

  it("averages a day by how long each value held, and leaves out the time the sensor had no reading", () => {
    const { db, importId } = room();
    write(db, importId, [
      { metric: "x:room_humidity", start_ms: DAY0, end_ms: null, tz_min: 0, value: 40, unit: "%" },
      { metric: "x:room_humidity", start_ms: DAY0 + 6 * H, end_ms: null, tz_min: 0, value: 60, unit: "%" },
      { metric: "x:room_humidity", start_ms: DAY0 + 12 * H, end_ms: null, tz_min: 0, value: null },
      { metric: "x:room_humidity", start_ms: DAY0 + 18 * H, end_ms: null, tz_min: 0, value: 50, unit: "%" },
    ]);
    finish(db, importId, { now: DAY0 + 24 * H });
    const d = db.all<{ day: string; sum: number; seconds: number; min: number; max: number }>(
      "SELECT d.day, d.sum, d.seconds, d.min, d.max FROM v_daily d JOIN metric m ON m.id = d.metric_id WHERE m.code = 'x:room_humidity' AND d.day = '2026-12-06'",
    )[0];
    expect(d).toMatchObject({ seconds: 18 * 3600, min: 40, max: 60 });
    expect((d?.sum ?? 0) / (d?.seconds ?? 1)).toBeCloseTo((40 * 6 + 60 * 6 + 50 * 6) / 18, 6);
  });
});
