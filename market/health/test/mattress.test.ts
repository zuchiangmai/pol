import { expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { guestsOwn } from "../src/client/lib/health/metrics/bed.ts";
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
  for (const code of ["x:bed_occupied", "x:bed_sleep_stage", "x:bed_target_temperature", "x:bed_level", "loinc:8867-4"]) {
    expect(guestsOwn(code, T0 - H, T0, null)).toBe(false);
    expect(guestsOwn(code, T0 + MIN, T0, null)).toBe(false);
    expect(guestsOwn(code, T0 + 2 * MIN, T0, null)).toBe(true);
  }
  expect(guestsOwn("x:bed_sleep_quality_score", T0 + 2 * H, T0, T0 + H)).toBe(false);
  expect(guestsOwn("x:bed_sleep_quality_score", T0 + 4 * H, T0, null)).toBe(false);
  expect(guestsOwn("x:bed_sleep_quality_score", T0 + 4 * H, T0, T0 + 5 * H)).toBe(false);
  expect(guestsOwn("x:bed_sleep_quality_score", T0 + 9 * H, T0, T0 + H)).toBe(true);
  expect(guestsOwn("x:room_temperature", T0 - H, T0, null)).toBe(true);
});
