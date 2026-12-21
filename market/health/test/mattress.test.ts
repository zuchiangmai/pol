import { expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { begin, finish, type ObsRow, write } from "../src/client/lib/health/db/write.ts";
import { guestsOwn, showsInBed } from "../src/client/lib/health/metrics/bed.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const T0 = Date.UTC(2026, 11, 6, 14);
const H = 3_600_000;
const STAY = "AAAAAAAAAAAAAAAAAAAAAQ";
const pt = (metric: string, start_ms: number, value: number | null) => ({ metric, start_ms, end_ms: null, tz_min: 420, value });

function watch(db: NodeDb, rows: ObsRow[]) {
  const { importId } = begin(db, { connector: "oura", externalId: "w" }, "test");
  write(db, importId, rows);
  finish(db, importId);
}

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

it("shows the Eight Sleep heart rate on the home page only when there is no recent one from the person's own device", () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => T0 + 40 * H });
  h.importRoom({
    room: "e2-west",
    name: "E2 West",
    stay: STAY,
    rows: [pt("loinc:8867-4", T0 + 20 * H, 90), pt("x:room_temperature", T0 + H, 23)],
  });
  const heart = () => h.latest().filter((r) => r.code === "loinc:8867-4");
  expect(heart()).toMatchObject([{ value: 90, connector: "room", externalId: "e2-west/bed" }]);
  watch(db, [{ metric: "loinc:8867-4", start_ms: T0 + 10 * H, tz_min: 420, value: 61 }]);
  expect(heart()).toMatchObject([{ value: 61, connector: "oura" }]);
  h.importRoom({ room: "e2-west", name: "E2 West", stay: STAY, rows: [pt("loinc:8867-4", T0 + 23 * H, 88)] });
  expect(heart()).toMatchObject([{ value: 88, connector: "room" }]);
  expect(h.roomLatest({ room: "e2-west" }).find((r) => r.code === "loinc:8867-4")).toMatchObject({ side: null, value: 88 });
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
      { ...pt("x:bed_occupied", T0 + H, 1), ...(side ? { side } : {}) },
      { ...pt("x:bed_occupied", T0 + 8 * H, 0), ...(side ? { side } : {}) },
      { ...pt("loinc:8867-4", T0 + 9 * H, 90), ...(side ? { side } : {}) },
      { ...pt("x:daily_sleep_avg_hrv", T0 + 9 * H, 20), ...(side ? { side } : {}) },
    ],
  });
  return { db, h };
}

it("fills the sleep page with Eight Sleep HRV only on days the person's own device has none", () => {
  const { db, h } = withWatch();
  const daily = () => h.sleepPage({ today: "2026-12-07", age: null, days: 7 }).daily;
  expect(daily()).toEqual([{ code: "x:daily_sleep_avg_hrv", day: "2026-12-07", value: 20 }]);
  watch(db, [{ metric: "x:hrv_rmssd", start_ms: T0 + 9 * H, tz_min: 420, value: 48 }]);
  expect(daily()).toEqual([{ code: "x:hrv_rmssd", day: "2026-12-07", value: 48 }]);
});

it("keeps the Eight Sleep vitals behind a watch in the stored order when a bed side is put first", () => {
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
  expect(codes).toContain("loinc:8867-4");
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

const TODAY = "2026-12-07";

const slept = (o: { side?: "left" | "right"; stages?: boolean } = {}) => {
  const side = o.side ? { side: o.side } : {};
  const rows = [
    pt("x:bed_occupied", T0, 0),
    pt("x:bed_occupied", T0 + H, 1),
    pt("x:bed_occupied", T0 + 9 * H, 0),
    ...(o.stages === false
      ? []
      : [
          pt("x:bed_sleep_stage", T0 + H, 0),
          pt("x:bed_sleep_stage", T0 + 1.5 * H, 1),
          pt("x:bed_sleep_stage", T0 + 5 * H, 2),
          pt("x:bed_sleep_stage", T0 + 7 * H, 3),
          pt("x:bed_sleep_stage", T0 + 9 * H, 0),
        ]),
    pt("x:bed_time_slept", T0 + 9.5 * H, 7 * 3600),
    ...Array.from({ length: 16 }, (_, i) => pt("loinc:8867-4", T0 + 1.25 * H + (i * H) / 2, 50 + i)),
    pt("x:daily_sleep_avg_hrv", T0 + 9.5 * H, 42),
    pt("x:daily_sleep_respiratory_rate", T0 + 9.5 * H, 14),
  ];
  return rows.map((r) => ({ ...r, ...side }));
};
const open = () => {
  const db = freshDb();
  seedMetrics(db);
  return { db, h: createHandlers(db, { now: () => T0 + 12 * H }) };
};
const stayIn = (h: ReturnType<typeof createHandlers>, rows: ReturnType<typeof slept>) =>
  h.importRoom({ room: "e2-west", name: "E2 West", stay: STAY, rows });

it("turns an Eight Sleep night into a night on the sleep page, with its stages and vitals", () => {
  const { h } = open();
  stayIn(h, slept());
  const page = h.sleepPage({ today: TODAY, age: null, days: 7 });
  expect(page.nights).toHaveLength(1);
  expect(page.nights[0]).toMatchObject({ day: TODAY, kind: "staged", asleepMs: 7.5 * H, bedMs: 8 * H });
  expect(page.nights[0]?.stages).toMatchObject({ core: 3.5 * H, deep: 2 * H, rem: 2 * H });
  const of = (code: string) => page.daily.find((d) => d.code === code)?.value;
  expect(of("x:daily_sleep_avg_hrv")).toBe(42);
  expect(of("x:daily_sleep_respiratory_rate")).toBe(14);
  expect(of("loinc:8867-4")).toBeCloseTo(57.8, 1);
  expect(of("x:daily_sleep_lowest_heart_rate")).toBe(51);
  const codes = h.sleepSummary({ today: TODAY, age: null }).vitals.map((v) => v.code);
  expect(codes).toEqual(expect.arrayContaining(["loinc:8867-4", "x:daily_sleep_avg_hrv", "x:daily_sleep_respiratory_rate"]));
});

it("uses the time slept Eight Sleep reports when it sends no stages", () => {
  const { h } = open();
  stayIn(h, slept({ stages: false }));
  expect(h.sleepPage({ today: TODAY, age: null, days: 7 }).nights).toMatchObject([
    { kind: "total", asleepMs: 7 * H, bedMs: 8 * H, efficiency: 87.5, stages: null },
  ]);
});

it("doesn't count a night the guest is still in bed for", () => {
  const { h } = open();
  stayIn(h, [pt("x:bed_occupied", T0, 0), pt("x:bed_occupied", T0 + H, 1)]);
  expect(h.sleepPage({ today: TODAY, age: null, days: 7 }).nights).toEqual([]);
});

it("keeps the person's own night over a longer, more detailed one from Eight Sleep", () => {
  const { db, h } = open();
  stayIn(h, slept());
  watch(db, [
    { metric: "loinc:103213-5", start_ms: T0 + 2 * H, end_ms: T0 + 8 * H, tz_min: 420, value: null },
    { metric: "x:daily_total_sleep_time", start_ms: T0 + 8 * H, tz_min: 420, value: 5 * H, unit: "ms" },
  ]);
  expect(h.sleepPage({ today: TODAY, age: null, days: 7 }).nights).toMatchObject([{ kind: "total", asleepMs: 5 * H }]);
  expect(h.roomNights({ room: "e2-west", from: T0, to: T0 + 12 * H })).toMatchObject([{ side: null, nights: [{ asleepMs: 7.5 * H }] }]);
});

it("keeps both sides of a shared bed off the sleep page until the guest says which one is theirs", () => {
  const { h } = open();
  stayIn(h, [...slept({ side: "left" }), ...slept({ side: "right", stages: false })]);
  const page = () => h.sleepPage({ today: TODAY, age: null, days: 7 });
  expect(page().nights).toEqual([]);
  expect(page().daily).toEqual([]);
  expect(h.latest().some((r) => r.code === "loinc:8867-4")).toBe(false);
  expect(h.roomNights({ room: "e2-west", from: T0, to: T0 + 12 * H }).map((b) => b.side)).toEqual(["left", "right"]);
  h.setRoomFirst({ room: "e2-west", side: "right", first: true, set_at: "1", set_by: "a" });
  expect(page().nights).toMatchObject([{ kind: "total", asleepMs: 7 * H }]);
  expect(h.latest().find((r) => r.code === "loinc:8867-4")).toMatchObject({ externalId: "e2-west/bed-right" });
});

it("uses the only side someone slept on without asking", () => {
  const { h } = open();
  stayIn(h, [...slept({ side: "left" }), { ...pt("x:bed_occupied", T0, 0), side: "right" as const }]);
  expect(h.sleepPage({ today: TODAY, age: null, days: 7 }).nights).toHaveLength(1);
});

it("gives a stay only its own nights and results", () => {
  const { h } = open();
  stayIn(h, slept());
  expect(h.roomNights({ room: "e2-west", from: T0 + 10 * H, to: T0 + 12 * H })).toEqual([]);
  expect(h.roomNights({ room: "e1-west", from: T0, to: T0 + 12 * H })).toEqual([]);
});

it("keeps a whole-night result off the pages when the person only napped in that bed", () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => T0 + 12 * H });
  h.importRoom({
    room: "e1-west",
    name: "E1 West",
    stay: STAY,
    rows: [
      pt("x:bed_occupied", T0 + H, 1),
      pt("x:bed_occupied", T0 + 2.5 * H, 0),
      pt("x:daily_sleep_avg_hrv", T0 + 4 * H, 20),
      pt("x:bed_time_slept", T0 + 4.2 * H, 7 * 3600),
    ],
  });
  expect(h.roomNights({ room: "e1-west", from: T0, to: T0 + 6 * H })).toEqual([]);
  const page = h.sleepPage({ today: "2026-12-07", age: null, days: 7 });
  expect(page.daily).toEqual([]);
  expect(page.nights.every((n) => n.asleepMs === null)).toBe(true);
});

it("keeps each night's score with that night, even when the next night's first score comes before midnight", () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => T0 + 48 * H });
  h.importRoom({
    room: "e2-west",
    name: "E2 West",
    stay: STAY,
    rows: [
      pt("x:bed_occupied", T0, 1),
      pt("x:bed_occupied", T0 + 8 * H, 0),
      pt("x:bed_sleep_fitness_score", T0 + 8.5 * H, 80),
      pt("x:bed_occupied", T0 + 22.5 * H, 1),
      pt("x:bed_sleep_fitness_score", T0 + 25.5 * H, 40),
      pt("x:bed_occupied", T0 + 31 * H, 0),
      pt("x:bed_sleep_fitness_score", T0 + 31.5 * H, 75),
    ],
  });
  const daily = h.roomNights({ room: "e2-west", from: T0 - H, to: T0 + 40 * H })[0]?.daily ?? [];
  expect(daily.filter((d) => d.code === "x:bed_sleep_fitness_score").map((d) => d.value)).toEqual([80, 75]);
});

it("keeps a side bed's night whole when the room comes back after a room-wide outage through a later group of the same import", () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => T0 + 20 * H });
  const off = (metric: string, at: number, side?: "left") => ({
    ...pt(metric, at, null),
    detail: { s: "zh/x" },
    ...(side ? { side } : {}),
  });
  h.importRoom({
    room: "e2-west",
    name: "E2 West",
    stay: STAY,
    rows: [
      { ...pt("x:bed_occupied", T0 + 3 * H, 1), side: "left" },
      off("x:bed_occupied", T0 + 5 * H, "left"),
      off("x:room_co2", T0 + 5 * H),
      { ...pt("x:bed_occupied", T0 + 10 * H, 0), side: "left" },
      pt("x:room_co2", T0 + 5.1 * H, 650),
    ],
  });
  expect(h.roomNights({ room: "e2-west", from: T0, to: T0 + 12 * H })).toMatchObject([
    { side: "left", nights: [{ start: T0 + 3 * H, end: T0 + 10 * H }] },
  ]);
});
