import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { begin, finish, type ObsRow, write } from "../src/client/lib/health/db/write.ts";
import { holdOf } from "../src/client/lib/health/metrics/bed.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { airLevel } from "../src/client/lib/health/score/room/bands.ts";
import { clockNights, type DailyValue, findingsOf, vitalsOf } from "../src/client/lib/health/score/room/report.ts";
import { addDays } from "../src/client/lib/health/score/sleep/clock.ts";
import { offsetIn } from "../src/client/lib/health/withings/decode.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;
const EVE = Date.UTC(2026, 11, 6, 13);
const MORNING = EVE + 12 * H;
const STAY = "AAAAAAAAAAAAAAAAAAAAAQ";
const ROOM = "e2-west";
const TZ = "Asia/Bangkok";

type Row = ObsRow & { side?: "left" | "right" };
const pt = (metric: string, start_ms: number, value: number | null, side?: "left" | "right"): Row => ({
  metric,
  start_ms,
  end_ms: null,
  tz_min: 420,
  value,
  ...(side ? { side } : {}),
});

function setup(rows: Row[], room = ROOM, stay = STAY) {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => MORNING });
  h.importRoom({ room, name: room, stay, rows });
  return { db, h };
}

function watch(db: NodeDb, from: number, to: number) {
  const { importId } = begin(db, { connector: "oura", externalId: "w", name: "Oura" }, "test");
  write(db, importId, [{ metric: "x:sleep_asleep_core", start_ms: from, end_ms: to, tz_min: 420, value: null }]);
  finish(db, importId);
}

const air = (at: number, co2 = 700, temperature = 23, humidity = 50, pm = 6) => [
  pt("x:room_co2", at, co2),
  pt("x:room_temperature", at, temperature),
  pt("x:room_humidity", at, humidity),
  pt("x:room_pm25", at, pm),
];
const inBed = (from: number, to: number, side?: "left" | "right") => [
  pt("x:bed_occupied", from, 1, side),
  pt("x:bed_occupied", to, 0, side),
];
const ask = (h: ReturnType<typeof setup>["h"], more: Partial<Parameters<typeof h.roomReport>[0]> = {}) =>
  h.roomReport({ room: ROOM, from: EVE, to: MORNING, ended: false, tz: TZ, ...more });

it("reports on the air from 22:00 to 07:00 when there is no sleep data", () => {
  const r = ask(setup([...air(EVE), ...air(EVE + 6 * H)]).h);
  expect(r.nights).toHaveLength(1);
  expect(r.nights[0]).toMatchObject({
    day: "2026-12-07",
    basis: "clock",
    sleep: null,
    window: { start: Date.UTC(2026, 11, 6, 15), end: Date.UTC(2026, 11, 7, 0), tz: 420 },
  });
  expect(r.nights[0]?.findings).toEqual([{ id: "calm" }]);
});

it("keeps a steady sensor covered until its next six-hour snapshot, but never past the last upload", () => {
  const { h } = setup([...air(EVE + 2 * H), ...air(EVE + 8 * H)]);
  expect(ask(h).nights[0]?.air.every((a) => a.ms === 9 * H && a.enough)).toBe(true);
  const cut = ask(setup(air(EVE + 2 * H)).h, { heard: EVE + 5 * H }).nights[0];
  expect(cut?.air[0]).toMatchObject({ ms: 3 * H, enough: false });
  expect(cut?.findings).toEqual([]);
  expect(holdOf("x:bed_temperature")).toBe(2 * H);
});

it("stops at a gap in the sensor", () => {
  const { h } = setup([...air(EVE + 2 * H), pt("x:room_co2", EVE + 4 * H, null)]);
  expect(ask(h).nights[0]?.air.find((a) => a.code === "x:room_co2")?.ms).toBe(2 * H);
});

it("doesn't report on a night before 07:00 in the room, whatever the last readings say", () => {
  const { h } = setup(air(EVE));
  expect(ask(h, { to: Date.UTC(2026, 11, 6, 23, 59) }).nights).toMatchObject([{ kind: "stay" }]);
  expect(ask(h, { to: Date.UTC(2026, 11, 6, 23, 59), ended: true }).nights).toHaveLength(1);
});

it("works out each night in the room's own time zone, also across a clock change", () => {
  const offset = (at: number) => offsetIn("America/New_York", at) ?? 0;
  const nights = clockNights({ from: Date.UTC(2026, 9, 30, 20), to: Date.UTC(2026, 10, 3, 20), ended: false }, offset);
  expect(nights.map((n) => n.day)).toEqual(["2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"]);
  expect(nights.map((n) => (n.window.end - n.window.start) / H)).toEqual([9, 10, 9, 9]);
});

it("needs three hours of a night after a late check-in", () => {
  const offset = () => 420;
  const close = Date.UTC(2026, 11, 7, 0);
  expect(clockNights({ from: close - 3 * H, to: close, ended: false }, offset)).toHaveLength(1);
  expect(clockNights({ from: close - 3 * H + 1, to: close, ended: false }, offset)).toHaveLength(0);
});

it("says when the air was out of range the longest", () => {
  const { h } = setup([...air(EVE), pt("x:room_co2", EVE + 6 * H, 1400), pt("x:room_co2", EVE + 9 * H, 700)]);
  const n = ask(h).nights[0];
  expect(n?.findings).toEqual([
    { id: "air:x:room_co2", code: "x:room_co2", way: "over", avg: expect.any(Number), from: EVE + 6 * H, to: EVE + 9 * H, awake: null },
  ]);
  expect(n?.air.find((a) => a.code === "x:room_co2")).toMatchObject({ max: 1400, min: 700 });
});

it("uses the time asleep on the bed, with the stages and the times awake", () => {
  const bed = EVE + 3 * H;
  const { h } = setup([
    ...air(EVE),
    ...air(EVE + 6 * H),
    ...inBed(bed, bed + 7 * H),
    pt("x:bed_sleep_stage", bed, 0),
    pt("x:bed_sleep_stage", bed + 15 * MIN, 1),
    pt("x:bed_sleep_stage", bed + 2 * H, 2),
    pt("x:bed_sleep_stage", bed + 3 * H, 0),
    pt("x:bed_sleep_stage", bed + 3 * H + 10 * MIN, 3),
    pt("x:bed_sleep_stage", bed + 7 * H, 0),
  ]);
  const n = ask(h, { heard: MORNING }).nights[0];
  expect(n).toMatchObject({ basis: "bed", early: false, wakes: 1 });
  expect(n?.sleep?.asleepMs).toBe(7 * H - 25 * MIN);
  expect(n?.stages.map((s) => s.stage)).toEqual(expect.arrayContaining(["light", "deep", "awake", "rem"]));
});

it("marks a night as early until an hour after getting up, and holds back what could still change", () => {
  const { h } = setup([...air(EVE), ...inBed(EVE + 3 * H, EVE + 7 * H), pt("x:bed_time_slept", EVE + 7 * H, 4 * 3600)]);
  const early = ask(h, { to: EVE + 7.5 * H, heard: EVE + 7.5 * H }).nights[0];
  expect(early).toMatchObject({ basis: "bed", early: true });
  expect(early?.findings.some((f) => f.id === "short")).toBe(false);
  const later = ask(h, { heard: EVE + 9 * H }).nights[0];
  expect(later?.early).toBe(false);
  expect(later?.findings.some((f) => f.id === "short")).toBe(true);
});

it("doesn't take an afternoon nap for a night, but follows someone who sleeps in the day", () => {
  const nap = setup([...air(EVE), ...air(EVE + 6 * H), ...inBed(EVE + 13 * H, EVE + 14.5 * H)]);
  expect(ask(nap.h, { to: EVE + 20 * H }).nights.map((n) => n.basis)).toEqual(["clock"]);
  const day = setup([...air(EVE), ...air(EVE + 12 * H), ...air(EVE + 18 * H), ...inBed(EVE + 14 * H, EVE + 21 * H)]);
  expect(ask(day.h, { to: EVE + 23 * H }).nights).toMatchObject([{ day: "2026-12-07", basis: "bed" }]);
});

it("asks which side is the person's when both sides were slept on, and answers after they choose", () => {
  const { h } = setup([
    ...air(EVE),
    ...air(EVE + 6 * H),
    pt("x:bed_temperature", EVE + 3 * H, 30, "left"),
    pt("x:bed_temperature", EVE + 3 * H, 30, "right"),
    ...inBed(EVE + 3 * H, EVE + 10 * H, "left"),
    ...inBed(EVE + 4 * H, EVE + 11 * H, "right"),
  ]);
  expect(ask(h)).toMatchObject({ unsure: true, side: null, nights: [{ basis: "clock", sleep: null }] });
  h.setRoomFirst({ room: ROOM, side: "right", first: true, set_at: "1", set_by: "d" });
  expect(ask(h)).toMatchObject({ unsure: false, side: "right", nights: [{ basis: "bed", window: { start: EVE + 4 * H } }] });
});

it("takes the person's own watch first, like the sleep page, and only for the time in this room", () => {
  const bed = [...air(EVE), ...air(EVE + 6 * H), ...inBed(EVE + 3 * H, EVE + 10 * H), pt("x:bed_time_slept", EVE + 10 * H, 6 * 3600)];
  const both = setup(bed);
  watch(both.db, EVE + 3.5 * H, EVE + 10 * H);
  expect(ask(both.h).nights[0]).toMatchObject({ basis: "own", source: "Oura", bedAsleepMs: 6 * H, window: { start: EVE + 3.5 * H } });
  const away = setup([...air(EVE), ...air(EVE + 6 * H)]);
  watch(away.db, EVE - 8 * H, EVE + 1 * H);
  expect(ask(away.h).nights[0]).toMatchObject({ basis: "clock", sleep: null });
});

it("uses the Eight Sleep night when the watch's sleep that day was somewhere else", () => {
  const checkIn = EVE + 12 * H;
  const bed = [...air(checkIn), ...air(checkIn + 4 * H), ...inBed(checkIn + H, checkIn + 8 * H)];
  const late = setup(bed);
  watch(late.db, EVE + 3 * H, EVE + 11 * H);
  expect(ask(late.h, { from: checkIn, to: checkIn + 11 * H }).nights.at(-1)).toMatchObject({
    basis: "bed",
    window: { start: checkIn + H, end: checkIn + 8 * H },
  });
  const apart = setup([...air(EVE), ...air(EVE + 6 * H), ...inBed(EVE + 3 * H, EVE + 8 * H)]);
  watch(apart.db, EVE + 8.5 * H, EVE + 12.5 * H);
  expect(ask(apart.h, { to: MORNING + 2 * H }).nights[0]).toMatchObject({ basis: "bed", window: { start: EVE + 3 * H, end: EVE + 8 * H } });
});

it("names no side while the guest hasn't said which is theirs, even after an earlier stay", () => {
  const { h } = setup([...air(EVE), ...inBed(EVE + 3 * H, EVE + 11 * H, "left")]);
  expect(ask(h)).toMatchObject({ side: "left", unsure: false });
  const next = EVE + 3 * DAY;
  const rows = [...air(next), ...inBed(next + 3 * H, next + 11 * H, "left"), ...inBed(next + 3 * H, next + 11 * H, "right")];
  h.importRoom({ room: ROOM, name: ROOM, stay: "BBBBBBBBBBBBBBBBBBBBBQ", rows });
  expect(ask(h, { from: next, to: next + 13 * H })).toMatchObject({ side: null, unsure: true });
});

it("falls back to the last night that has data, and pages back through a long stay", () => {
  const rows = Array.from({ length: 40 }, (_, i) => [...air(EVE + i * DAY), ...air(EVE + i * DAY + 6 * H)]).flat();
  const { h } = setup(rows);
  const to = EVE + 41 * DAY;
  const last = ask(h, { to, limit: 1 });
  expect(last.nights.map((n) => n.day)).toEqual([addDays("2026-12-07", 39)]);
  const page = ask(h, { to });
  expect(page.nights).toHaveLength(30);
  expect(page.more).toBe(true);
  const rest = ask(h, { to, before: page.nights[0]?.day });
  expect(rest.nights).toHaveLength(10);
  expect(rest.more).toBe(false);
});

const series = (code: string, values: readonly number[], end = "2026-12-20"): DailyValue[] =>
  values.map((value, i) => ({ code, value, day: addDays(end, i - values.length + 1) }));
const HR = "loinc:8867-4";
const HRV = "x:daily_sleep_avg_hrv";
const BREATH = "x:daily_sleep_respiratory_rate";
const found = (daily: DailyValue[]) =>
  findingsOf({ sleep: null, early: false, brief: false, air: [], vitals: vitalsOf("2026-12-20", daily), stages: [] });

it("compares with the person's own nights only once there are seven before", () => {
  expect(vitalsOf("2026-12-20", series(HR, [...Array(6).fill(55), 70]))[0]).toMatchObject({ usual: null, nights: 6, off: null });
  expect(vitalsOf("2026-12-20", series(HR, [...Array(7).fill(55), 70]))[0]).toMatchObject({ usual: 55, delta: 15, off: "up", worse: true });
});

it("still needs a real difference when every earlier night was the same", () => {
  const flat = Array(10).fill(14);
  expect(vitalsOf("2026-12-20", series(BREATH, [...flat, 15]))[0]?.off).toBeNull();
  expect(vitalsOf("2026-12-20", series(BREATH, [...flat, 15.5]))[0]?.off).toBe("up");
});

it("brings up a change only when two measures agree or one lasts three nights in a row", () => {
  const calm = Array(14).fill(55);
  expect(found(series(HR, [...calm, 62]))).toEqual([]);
  expect(found([...series(HR, [...calm, 62]), ...series(HRV, [...Array(14).fill(60), 40])])).toEqual([
    {
      id: "vitals",
      items: [
        { key: "hr", way: "up", delta: 7 },
        { key: "hrv", way: "down", delta: -20 },
      ],
      run: 1,
      early: false,
    },
  ]);
  expect(found(series(HR, [...calm, 62, 62, 62]))).toMatchObject([{ id: "vitals", run: 3 }]);
  const mixed = found([...series(HR, [...calm, 62, 62, 62]), ...series(HRV, [...Array(12).fill(50), 30])]);
  expect(mixed).toMatchObject([{ id: "vitals", run: 3, items: [{ key: "hr" }] }]);
  const missed = series(HR, [...calm, 62, 62, 62, 62]).filter((d) => d.day !== "2026-12-18");
  expect(found(missed)).toEqual([]);
});

it("doesn't bring up a change for the better", () => {
  expect(found([...series(HR, [...Array(14).fill(60), 50]), ...series(HRV, [...Array(14).fill(40), 70])])).toEqual([]);
});

it("doesn't let one odd heart beat reading set the night's lowest heart rate", () => {
  const bed = EVE + 3 * H;
  const beats = Array.from({ length: 80 }, (_, i) => pt(HR, bed + i * 5 * MIN, 56));
  const { h } = setup([...inBed(bed, bed + 7 * H), ...beats, pt(HR, bed + 2 * H + 10_000, 31), pt(HR, bed + 2 * H + 20_000, 56)]);
  const low = ask(h).nights[0]?.vitals.find((v) => v.key === "low")?.value ?? 0;
  expect(low).toBeGreaterThan(54);
});

it("doesn't flip a level back and forth right at its edge", () => {
  expect(airLevel("x:room_co2", 810)).toBe("high");
  expect(airLevel("x:room_co2", 810, "ok")).toBe("ok");
  expect(airLevel("x:room_co2", 860, "ok")).toBe("high");
  expect(airLevel("x:room_co2", 780, "high")).toBe("high");
});

it("reports on the whole stay when there has been no night yet, however short", () => {
  const { h } = setup(air(EVE));
  const soon = ask(h, { to: EVE + 20 * MIN, heard: EVE + 20 * MIN });
  expect(soon.nights).toMatchObject([
    { kind: "stay", basis: "clock", sleep: null, vitals: [], findings: [], window: { start: EVE, end: EVE + 20 * MIN } },
  ]);
  expect(soon.nights[0]?.air[0]).toMatchObject({ ms: 20 * MIN, enough: false });
  expect(ask(h, { to: EVE + 20 * MIN, before: "2026-12-07" }).nights).toEqual([]);
  expect(ask(h, { to: EVE + 2 * H, limit: 1 }).nights[0]).toMatchObject({ kind: "stay", findings: [{ id: "calm" }] });
  expect(ask(h).nights.map((n) => n.kind)).toEqual(["night"]);
  expect(ask(setup([]).h, { to: EVE + H }).nights).toEqual([]);
});

const noon = EVE + 16 * H;

it("reports on a nap with its own heart rate only, never a whole-night result that arrived that day", () => {
  const beats = Array.from({ length: 24 }, (_, i) => pt(HR, noon + H + i * 5 * MIN, 58));
  const { h } = setup([
    ...air(noon),
    ...inBed(noon + H, noon + 3 * H),
    ...beats,
    pt(HRV, noon + 3.5 * H, 22),
    pt(BREATH, noon + 3.5 * H, 19),
    pt("x:bed_time_slept", noon + 4.5 * H, 7 * 3600),
  ]);
  const [nap, ...rest] = ask(h, { from: noon, to: noon + 6 * H }).nights;
  expect(rest).toEqual([]);
  expect(nap).toMatchObject({ kind: "nap", brief: true, basis: "bed", window: { start: noon + H, end: noon + 3 * H } });
  expect(nap?.sleep).toMatchObject({ asleepMs: null, efficiency: null });
  expect(nap?.vitals.map((v) => [v.key, v.usual, v.run])).toEqual([
    ["hr", null, 0],
    ["low", null, 0],
  ]);
  expect(nap?.findings.some((f) => ["short", "restless", "vitals", "steady"].includes(f.id))).toBe(false);
});

it("shows how long a nap was asleep when the Eight Sleep followed its stages", () => {
  const stages = [pt("x:bed_sleep_stage", noon + H, 1), pt("x:bed_sleep_stage", noon + 2 * H, 2), pt("x:bed_sleep_stage", noon + 3 * H, 0)];
  const { h } = setup([...air(noon), ...inBed(noon + H, noon + 3 * H), ...stages]);
  expect(ask(h, { from: noon, to: noon + 6 * H }).nights[0]).toMatchObject({ kind: "nap", sleep: { asleepMs: 2 * H } });
});

it("keeps a short sleep inside the night it belongs to", () => {
  const { h } = setup([...air(EVE + 4 * H), ...inBed(EVE + 5 * H, EVE + 7.75 * H)]);
  const args = { from: EVE + 4 * H };
  expect(ask(h, { ...args, to: EVE + 8 * H }).nights).toMatchObject([{ kind: "stay" }]);
  expect(ask(h, args).nights).toMatchObject([
    { kind: "night", brief: true, basis: "bed", window: { start: EVE + 4 * H, end: EVE + 11 * H }, sleep: { bedMs: 2.75 * H } },
  ]);
});

it("doesn't call a night slept elsewhere a nap in this room", () => {
  const { h, db } = setup(air(EVE + 9 * H));
  watch(db, EVE + 3 * H, EVE + 11 * H);
  expect(ask(h, { from: EVE + 9 * H, to: EVE + 14 * H }).nights).toMatchObject([{ kind: "stay", sleep: null }]);
});

it("leaves naps and results without a night in bed out of the person's usual", () => {
  const full = (i: number) => {
    const bed = EVE + 3 * H + i * DAY;
    return [...air(bed - H), ...inBed(bed, bed + 7 * H), pt(HRV, bed + 7.5 * H, 50)];
  };
  const nights = Array.from({ length: 8 }, (_, i) => full(i)).flat();
  const lone = setup([...nights, pt(HRV, EVE + 11 * H + 8 * DAY, 10), ...full(9)]);
  const last = ask(lone.h, { to: EVE + 10 * DAY }).nights.at(-1);
  expect(last?.vitals.find((v) => v.key === "hrv")).toMatchObject({ usual: 50, nights: 8 });
});

describe("a mattress that drops off the network during the night", () => {
  const cut = (at: number) => ({ ...pt("x:bed_occupied", at, null), detail: { s: "zh/sensor.bed" } });
  const night = (rows: Row[]) =>
    ask(setup([...air(EVE), ...air(EVE + 6 * H), ...rows, pt("x:bed_time_slept", EVE + 10.2 * H, 6 * 3600)]).h).nights[0];

  it("keeps the person in bed through a short outage, without an efficiency figure", () => {
    const n = night([
      pt("x:bed_occupied", EVE + 3 * H, 1),
      cut(EVE + 6 * H),
      pt("x:bed_occupied", EVE + 8 * H, 1),
      pt("x:bed_occupied", EVE + 10 * H, 0),
    ]);
    expect(n?.window).toMatchObject({ start: EVE + 3 * H, end: EVE + 10 * H });
    expect(n?.sleep).toMatchObject({ asleepMs: 6 * H, efficiency: null });
    expect(n?.findings.some((f) => f.id === "restless")).toBe(false);
  });

  it("also bridges an outage that the bed ends by sending out of bed", () => {
    const n = night([
      pt("x:bed_occupied", EVE + 3 * H, 1),
      cut(EVE + 3.5 * H),
      pt("x:bed_occupied", EVE + 6 * H, 1),
      pt("x:bed_occupied", EVE + 10 * H, 0),
    ]);
    expect(n?.window).toMatchObject({ start: EVE + 3 * H, end: EVE + 10 * H });
  });

  it("doesn't guess through an outage longer than three hours", () => {
    const n = night([pt("x:bed_occupied", EVE + 3 * H, 1), cut(EVE + 6 * H), pt("x:bed_occupied", EVE + 10 * H, 0)]);
    expect(n?.window?.end).toBe(EVE + 6 * H);
    expect(n?.sleep?.efficiency ?? null).toBeNull();
  });

  it("doesn't bridge the gap a checkout leaves", () => {
    const n = night([pt("x:bed_occupied", EVE + 3 * H, 1), pt("x:bed_occupied", EVE + 6 * H, null), pt("x:bed_occupied", EVE + 7 * H, 0)]);
    expect(n?.window?.end).toBe(EVE + 6 * H);
  });
  it("gives no efficiency to a night that starts when the mattress comes back", () => {
    const n = night([
      pt("x:bed_occupied", EVE + 2 * H, 0),
      cut(EVE + 2.5 * H),
      pt("x:bed_occupied", EVE + 4 * H, 1),
      pt("x:bed_occupied", EVE + 10 * H, 0),
    ]);
    expect(n?.window).toMatchObject({ start: EVE + 4 * H, end: EVE + 10 * H });
    expect(n?.sleep?.efficiency ?? null).toBeNull();
  });

  it("never bridges past a checkout that comes during the outage", () => {
    const n = night([
      pt("x:bed_occupied", EVE + 3 * H, 1),
      cut(EVE + 6 * H),
      pt("x:bed_occupied", EVE + 6.5 * H, null),
      pt("x:bed_occupied", EVE + 7 * H, 0),
    ]);
    expect(n?.window?.end).toBe(EVE + 6 * H);
  });

  it("keeps the bed's own sleep time when the night is cut short by an outage", () => {
    const n = night([pt("x:bed_occupied", EVE + 3 * H, 1), cut(EVE + 8 * H)]);
    expect(n?.window?.end).toBe(EVE + 8 * H);
    expect(n?.sleep).toMatchObject({ asleepMs: 6 * H, efficiency: null });
  });
  it("keeps a night whole when the bed comes back quietly and only says out of bed in the morning", () => {
    const n = night([
      pt("x:bed_occupied", EVE + 3 * H, 1),
      cut(EVE + 5 * H),
      { ...pt("x:room_co2", EVE + 5 * H + 60_000, null), detail: { s: "zh/sensor.co2" } },
      pt("x:room_co2", EVE + 5.2 * H, 650),
      pt("x:bed_occupied", EVE + 10 * H, 0),
    ]);
    expect(n?.window).toMatchObject({ start: EVE + 3 * H, end: EVE + 10 * H });
    expect(n?.sleep).toMatchObject({ asleepMs: 6 * H, efficiency: null });
  });

  it("doesn't carry the night on when all of the mattress drops off together but the air sensors keep reporting", () => {
    const n = night([
      pt("x:bed_occupied", EVE + 3 * H, 1),
      cut(EVE + 5 * H),
      { ...pt("x:bed_target_temperature", EVE + 5 * H, null), detail: { s: "zh/sensor.bed_target" } },
      pt("x:room_co2", EVE + 5.2 * H, 650),
      pt("x:bed_occupied", EVE + 14 * H, 0),
    ]);
    expect(n?.sleep).toMatchObject({ start: EVE + 3 * H, end: EVE + 5 * H });
  });

  it("doesn't carry the night on when only the mattress dropped off and the room kept reporting", () => {
    const n = night([
      pt("x:bed_occupied", EVE + 3 * H, 1),
      cut(EVE + 5 * H),
      pt("x:room_co2", EVE + 5.2 * H, 650),
      pt("x:room_co2", EVE + 7 * H, 640),
      pt("x:bed_occupied", EVE + 14 * H, 0),
    ]);
    expect(n?.sleep).toMatchObject({ start: EVE + 3 * H, end: EVE + 5 * H, bedMs: 2 * H });
  });

  it("doesn't count the night through when the room stays silent for more than three hours", () => {
    const n = night([
      pt("x:bed_occupied", EVE + 3 * H, 1),
      cut(EVE + 6.5 * H),
      pt("x:room_co2", EVE + 10 * H, 650),
      pt("x:bed_occupied", EVE + 10.5 * H, 0),
    ]);
    expect(n?.window?.end).toBe(EVE + 6.5 * H);
  });
});

it("keeps a night marked early when the stay ends before Eight Sleep sends its result for the night", () => {
  const { h } = setup([
    ...air(EVE),
    ...air(EVE + 6 * H),
    ...inBed(EVE + 3 * H, EVE + 10 * H),
    pt("x:bed_time_slept", EVE + 8 * H, 4 * 3600),
  ]);
  const n = ask(h, { to: EVE + 10.2 * H, ended: true, heard: EVE + 10.2 * H }).nights[0];
  expect(n).toMatchObject({ basis: "bed", early: true });
  expect(n?.findings.some((f) => f.id === "short" || f.id === "restless")).toBe(false);
});

it("doesn't call a bed-only night restless, since the bed notices getting up late", () => {
  const { h } = setup([
    ...air(EVE),
    ...air(EVE + 6 * H),
    ...inBed(EVE + 3 * H, EVE + 10 * H),
    pt("x:bed_time_slept", EVE + 10.2 * H, 5.5 * 3600),
  ]);
  const n = ask(h, { heard: MORNING }).nights[0];
  expect(n?.sleep?.efficiency).toBeLessThan(85);
  expect(n?.findings.some((f) => f.id === "restless")).toBe(false);
  expect(n?.cut).toBe(false);
});

it("marks a night that had a mattress outage", () => {
  const { h } = setup([
    ...air(EVE),
    ...air(EVE + 6 * H),
    pt("x:bed_occupied", EVE + 3 * H, 1),
    { ...pt("x:bed_occupied", EVE + 5 * H, null), detail: { s: "zh/sensor.bed" } },
    pt("x:bed_occupied", EVE + 10 * H, 0),
    pt("x:bed_time_slept", EVE + 10.2 * H, 6 * 3600),
  ]);
  expect(ask(h, { heard: MORNING }).nights[0]).toMatchObject({ basis: "bed", cut: true, sleep: { efficiency: null } });
});

it("clears the early mark once the night has settled, even when Eight Sleep's last result came just before getting up", () => {
  const { h } = setup([
    ...air(EVE),
    ...air(EVE + 6 * H),
    ...inBed(EVE + 3 * H, EVE + 10 * H),
    pt("x:bed_time_slept", EVE + 8 * H, 4 * 3600),
    pt("x:bed_time_slept", EVE + 9.8 * H, 6 * 3600),
  ]);
  expect(ask(h, { heard: EVE + 30 * H }).nights[0]).toMatchObject({ basis: "bed", early: false });
  expect(ask(h, { to: EVE + 30 * H, ended: true, heard: EVE + 30 * H }).nights[0]).toMatchObject({ early: false });
  expect(ask(h, { to: EVE + 10.2 * H, ended: true, heard: EVE + 10.2 * H }).nights[0]).toMatchObject({ early: false });
});
