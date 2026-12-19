import { expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { guestsOwn, showsInBed } from "../src/client/lib/health/metrics/bed.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

const T0 = Date.UTC(2026, 11, 6, 14);
const H = 3_600_000;
const STAY = "AAAAAAAAAAAAAAAAAAAAAQ";
const pt = (metric: string, start_ms: number, value: number | null) => ({ metric, start_ms, end_ms: null, tz_min: 420, value });

function night() {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => T0 + 12 * H });
  h.importRoom({
    room: "e2-west",
    name: "E2 West",
    stay: STAY,
    rows: [
      pt("x:bed_occupied", T0, 0),
      pt("x:bed_occupied", T0 + H, 1),
      pt("x:bed_occupied", T0 + 7 * H, 0),
      pt("loinc:8867-4", T0 + 2 * H, 55),
      pt("x:bed_sleep_quality_score", T0 + 8 * H, 88),
    ],
    end: { ms: T0 + 10 * H, tz_min: 420 },
  });
  return h;
}

it("counts a whole night in bed even though the mattress reports only when the state changes", () => {
  const s = night()
    .roomSeries({ room: "e2-west", from: T0, to: T0 + 10 * H, size: 600_000 })
    .find((x) => x.code === "x:bed_occupied");
  expect((s?.buckets ?? []).reduce((a, b) => a + b.avg * b.ms, 0)).toBe(6 * H);
});

it("doesn't stretch one heart rate reading over hours without one", () => {
  const s = night()
    .roomSeries({ room: "e2-west", from: T0, to: T0 + 10 * H, size: 600_000 })
    .find((x) => x.code === "loinc:8867-4");
  expect((s?.buckets ?? []).reduce((a, b) => a + b.ms, 0)).toBe(H / 2);
});

it("gives nightly results with the latest readings, up to a given moment, and marks the stay as one with a mattress", () => {
  const h = night();
  const score = (before?: number) =>
    h.roomLatest({ room: "e2-west", ...(before ? { before } : {}) }).find((r) => r.code === "x:bed_sleep_quality_score")?.value;
  expect(score()).toBe(88);
  expect(score(T0 + 7 * H)).toBeUndefined();
  expect(h.roomStays()[0]?.bed).toBe(true);
});

it("never lets the shared mattress's heart rate, HRV or breathing stand in for the person's own watch", () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => T0 + 12 * H });
  h.importRoom({
    room: "e2-west",
    name: "E2 West",
    stay: STAY,
    rows: [pt("loinc:8867-4", T0 + 2 * H, 90), pt("x:daily_sleep_avg_hrv", T0 + 8 * H, 20), pt("x:room_temperature", T0 + H, 23)],
  });
  const codes = () => h.latest().map((r) => r.code);
  expect(codes()).toContain("x:room_temperature");
  expect(codes()).not.toContain("loinc:8867-4");
  expect(codes()).not.toContain("x:daily_sleep_avg_hrv");
  db.exec("INSERT INTO source (connector, external_id, name, priority, meta) VALUES ('oura', 'w', 'Watch', 100, NULL)");
  const order = db.all<{ connector: string }>("SELECT connector FROM source WHERE external_id IN ('e2-west/bed', 'w') ORDER BY priority");
  expect(order.map((r) => r.connector)).toEqual(["oura", "room"]);
  expect(h.roomLatest({ room: "e2-west" }).find((r) => r.code === "loinc:8867-4")).toMatchObject({ side: null, value: 90 });
});

it("leaves out what may belong to the guest before", () => {
  const MIN = 60_000;
  for (const code of ["x:room_temperature", "x:room_humidity", "x:room_co2", "x:room_pm25"]) {
    expect(guestsOwn(code, T0 - 1, T0, null)).toBe(false);
    expect(guestsOwn(code, T0, T0, null)).toBe(true);
  }
  for (const code of [
    "x:bed_temperature",
    "x:bed_occupied",
    "x:bed_sleep_stage",
    "x:bed_target_temperature",
    "x:bed_level",
    "loinc:8867-4",
  ]) {
    expect(guestsOwn(code, T0 - H, T0, null)).toBe(false);
    expect(guestsOwn(code, T0 + MIN, T0, null)).toBe(false);
    expect(guestsOwn(code, T0 + 2 * MIN, T0, null)).toBe(true);
  }
  expect(guestsOwn("x:bed_sleep_quality_score", T0 + 2 * H, T0, T0 + H)).toBe(false);
  expect(guestsOwn("x:bed_sleep_quality_score", T0 + 4 * H, T0, null)).toBe(false);
  expect(guestsOwn("x:bed_sleep_quality_score", T0 + 4 * H, T0, T0 + 5 * H)).toBe(false);
  expect(guestsOwn("x:bed_sleep_quality_score", T0 + 9 * H, T0, T0 + H)).toBe(true);
});

function withWatch(side?: "left") {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => T0 + 12 * H });
  h.importRoom({
    room: "e1-west",
    name: "E1 West",
    stay: STAY,
    rows: [
      { ...pt("x:bed_temperature", T0 + H, 30), ...(side ? { side } : {}) },
      { ...pt("loinc:8867-4", T0 + 9 * H, 90), ...(side ? { side } : {}) },
      { ...pt("x:daily_sleep_avg_hrv", T0 + 9 * H, 20), ...(side ? { side } : {}) },
    ],
  });
  return { db, h };
}

it("never shows the mattress's HRV on the sleep page, even on a night without a watch", () => {
  const { h } = withWatch();
  expect(h.sleepPage({ today: "2026-12-07", age: null, days: 7 }).daily).toEqual([]);
});

it("keeps mattress vitals behind a watch when a bed side is put first", () => {
  const { db, h } = withWatch("left");
  h.setRoomFirst({ room: "e1-west", side: "left", first: true, set_at: "1", set_by: "a" });
  expect(
    db
      .all<{ external_id: string; priority: number }>("SELECT external_id, priority FROM source ORDER BY external_id")
      .map((r) => [r.external_id, Number(r.priority)]),
  ).toEqual([
    ["e1-west/bed-left", 150],
    ["e1-west/left", 50],
  ]);
  const codes = h.latest().map((r) => r.code);
  expect(codes).toContain("x:bed_temperature");
  expect(codes).not.toContain("loinc:8867-4");
  expect(h.roomLatest({ room: "e1-west" }).find((r) => r.code === "loinc:8867-4")).toMatchObject({ side: "left", value: 90 });
  expect(h.roomSeries({ room: "e1-west", from: T0, to: T0 + 12 * H, size: H }).find((r) => r.code === "loinc:8867-4")?.side).toBe("left");
});

it("gives the assistant's general record search nothing from a room", () => {
  const { h } = withWatch();
  expect(h.aiObservations({ codes: ["loinc:8867-4", "x:daily_sleep_avg_hrv", "x:bed_temperature"], from: T0, to: T0 + 12 * H })).toEqual(
    [],
  );
});

it("counts a nightly result once, in the night it arrived, at its latest value", () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => T0 + 30 * H });
  const noon = Date.UTC(2026, 11, 7, 5);
  h.importRoom({
    room: "e2-west",
    name: "E2 West",
    stay: STAY,
    rows: [pt("x:bed_sleep_quality_score", noon - 2 * H, 70), pt("x:bed_sleep_quality_score", noon - H / 2, 88)],
  });
  const s = h.roomSeries({ room: "e2-west", from: noon - 24 * H, to: noon + 24 * H, size: 24 * H, shift: 12 * H });
  expect(s[0]?.buckets.map((b) => [b.avg, b.min, b.max])).toEqual([[88, 88, 88]]);
});

it("takes leaving the bed or a heart rate well into the stay as proof the guest was in bed", () => {
  expect(showsInBed("x:bed_occupied", 1, T0 + 60_000, T0)).toBe(false);
  expect(showsInBed("x:bed_occupied", 1, T0 + 120_000, T0)).toBe(true);
  expect(showsInBed("x:bed_occupied", 0, T0 + H / 2, T0)).toBe(false);
  expect(showsInBed("x:bed_occupied", 0, T0 + 9 * H, T0)).toBe(true);
  expect(showsInBed("loinc:8867-4", 55, T0 + H / 2, T0)).toBe(false);
  expect(showsInBed("loinc:8867-4", 55, T0 + 2 * H, T0)).toBe(true);
  expect(showsInBed("loinc:8867-4", null, T0 + 2 * H, T0)).toBe(false);
  expect(showsInBed("x:room_co2", 900, T0 + 2 * H, T0)).toBe(false);
});

it("marks a disconnect as time nobody can vouch for, and the end of the stay as no such thing", () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => T0 + 12 * H });
  const seen = (start_ms: number, value: number | null) => ({ ...pt("x:bed_occupied", start_ms, value), detail: { s: "zh/sensor.bed" } });
  h.importRoom({
    room: "e2-west",
    name: "E2 West",
    stay: STAY,
    rows: [seen(T0 + H, 1), seen(T0 + 3 * H, null), seen(T0 + 8 * H, 0)],
    end: { ms: T0 + 10 * H, tz_min: 420 },
  });
  const s = h.roomSeries({ room: "e2-west", from: T0, to: T0 + 12 * H, size: H })[0];
  expect((s?.buckets ?? []).reduce((a, b) => a + b.avg * b.ms, 0)).toBe(2 * H);
  expect(s?.gaps).toEqual([[T0 + 3 * H, T0 + 8 * H]]);
});

it("doesn't carry a result that arrived just before noon into the next night", () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => T0 + 60 * H });
  const noon = Date.UTC(2026, 11, 7, 5);
  h.importRoom({
    room: "e2-west",
    name: "E2 West",
    stay: STAY,
    rows: [pt("x:bed_sleep_quality_score", noon - H / 2, 88), pt("x:bed_sleep_quality_score", noon + 22 * H, 60)],
  });
  const s = h.roomSeries({ room: "e2-west", from: noon, to: noon + 24 * H, size: 24 * H, shift: 12 * H });
  expect(s[0]?.buckets.map((b) => [b.avg, b.max])).toEqual([[60, 60]]);
});
