import { expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { cvdRecord } from "../src/client/lib/health/db/cvd.ts";
import { begin, finish, type ObsRow, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import {
  type Effort,
  effortsOf,
  type FitRide,
  type Point,
  peakOf,
  recentVo2,
  steadyNow,
  vo2Of,
  zoneOf,
} from "../src/client/lib/health/score/fitness/vo2max.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const T0 = Date.UTC(2026, 11, 7, 9);
const MIN = 60_000;
const DAY = 86_400_000;
const KG = 75;
const AGE = 40;
const REST = 60;
const HR_MAX = 208 - 0.7 * AGE;

const hrFor = (power: number, max: number) => {
  const vo2 = (10.8 * power) / KG + 7;
  return REST + ((vo2 - 3.5) / (max - 3.5)) * (HR_MAX - REST);
};
const ridden = (stages: [minutes: number, power: number][], max = 45): { power: Point[]; hr: Point[]; end: number } => {
  const power: Point[] = [];
  const hr: Point[] = [];
  let at = T0;
  let now = 80;
  for (const [minutes, watts] of stages)
    for (let s = 0; s < minutes * 60; s++, at += 1000) {
      now += (hrFor(watts, max) - now) / 40;
      power.push([at, watts + ((s * 7) % 11) - 5]);
      hr.push([at, Math.round(now)]);
    }
  return { power, hr, end: at };
};
const fit = (o: Partial<FitRide["fitness"]> = {}, start_ms = T0): FitRide => ({
  start_ms,
  fitness: { efforts: [], peak: null, hasHr: true, kg: { value: KG, at: T0 }, rest: REST, ...o },
});
const of = (r: FitRide, age: number | null = AGE, rides: FitRide[] = [r]) => vo2Of(r, rides, age);
const effort = (power: number, hr: number, late = false): Effort => ({ power, hr, late });

it("recovers the fitness a steady ride was made with, from heart rate reserve", () => {
  for (const max of [30, 40, 50]) {
    const r = ridden(
      [
        [4, 60],
        [12, max * 3.2],
      ],
      max,
    );
    const got = of(fit({ efforts: effortsOf(r.power, r.hr, T0, r.end) }));
    expect(got).toMatchObject({ ok: true, method: "reserve", rough: false, seen: false });
    expect(got.ok && Math.abs(got.value - max)).toBeLessThan(1.5);
  }
});

it("matches a case worked out by hand, and moves the right way with weight and maximum heart rate", () => {
  const one = { efforts: [effort(140, 138)] };
  const value = (r: FitRide, age = AGE) => {
    const v = of(r, age);
    return v.ok ? v.value : Number.NaN;
  };
  expect(value(fit(one))).toBeCloseTo(39.88, 1);
  expect(value(fit({ ...one, kg: { value: 90, at: T0 } }))).toBeLessThan(value(fit(one)));
  expect(value(fit(one), 50)).toBeLessThan(value(fit(one)));
});

it("works a ride out again when more of its power arrives later", () => {
  const db = freshDb();
  seedMetrics(db);
  const r = ridden([[12, 140]]);
  const row = (metric: string, at: number, v: number | null, end: number | null = null) => ({
    metric,
    start_ms: at,
    end_ms: end,
    tz_min: 0,
    value: v,
  });
  put(db, "lab", "kickr-01", [row("x:bike/session", T0, null, r.end), ...r.hr.map(([at, v]) => row("x:bike/hr_1s", at, v))]);
  const h = createHandlers(db, { now: () => T0 + DAY });
  expect(h.fitRides({ now: T0 + DAY })[0]?.fitness.efforts).toEqual([]);
  put(
    db,
    "lab",
    "kickr-01",
    r.power.map(([at, v]) => row("x:bike/power_1s", at, v)),
  );
  expect(h.fitRides({ now: T0 + DAY })[0]?.fitness.efforts.length).toBeGreaterThan(1);
});

it("without a resting heart rate it never needs a second level: each steady stage is worked out on its own", () => {
  const r = ridden([
    [4, 60],
    [8, 90],
    [8, 170],
  ]);
  const efforts = effortsOf(r.power, r.hr, T0, r.end);
  const got = of(fit({ rest: null, efforts }));
  expect(got).toMatchObject({ ok: true, method: "max", rough: true, rest: null });
  const first = efforts.find((e) => e.hr / HR_MAX >= 0.695);
  expect(first).toBeTruthy();
  expect(of(fit({ rest: null, efforts: first ? [first] : [] }))).toMatchObject({ ok: true, method: "max" });
});

it("without a resting heart rate one steady level is enough, from the share of maximum heart rate, marked rough", () => {
  const one = of(fit({ rest: null, efforts: [effort(140, 150)] }));
  expect(one.ok && one.value).toBeCloseTo(38.04, 1);
  expect(of(fit({ rest: null, efforts: [effort(140, 150)] }))).toMatchObject({ ok: true, method: "max", rough: true, rest: null });
  expect(of(fit({ rest: null, efforts: [effort(120, 140), effort(130, 144)] }))).toMatchObject({ ok: true, rough: true });
  expect(of(fit({ rest: null, efforts: [effort(60, 100)] }))).toEqual({ ok: false, why: "easy" });
  expect(of(fit({ rest: null, efforts: [effort(100, 115)] }))).toEqual({ ok: false, why: "easy" });
  expect(of(fit({ rest: null, efforts: [effort(250, 178)] }))).toEqual({ ok: false, why: "hard" });
});

it("a six-minute ride, one minute easy and five steady, gives an estimate with or without a resting heart rate", () => {
  const r = ridden([
    [1, 70],
    [5, 140],
  ]);
  const efforts = effortsOf(r.power, r.hr, T0, r.end);
  expect(efforts.length).toBeGreaterThan(0);
  expect(of(fit({ efforts }))).toMatchObject({ ok: true, method: "reserve" });
  expect(of(fit({ rest: null, efforts }))).toMatchObject({ ok: true, rough: true });
});

it("finds no steady stretch when power swings, seconds are missing, or nobody is pedalling", () => {
  const steady = ridden([[12, 140]]);
  expect(effortsOf(steady.power, steady.hr, T0, steady.end).length).toBeGreaterThan(1);
  const swing = steady.power.map(([at, v], i): Point => [at, v + (Math.floor(i / 30) % 2 ? 40 : -40)]);
  expect(effortsOf(swing, steady.hr, T0, steady.end)).toEqual([]);
  expect(
    effortsOf(
      steady.power,
      steady.hr.filter((_, i) => i % 5 !== 0),
      T0,
      steady.end,
    ),
  ).toEqual([]);
  expect(
    effortsOf(
      steady.power.map(([at]): Point => [at, 0]),
      steady.hr,
      T0,
      steady.end,
    ),
  ).toEqual([]);
  expect(effortsOf([], [], T0, T0)).toEqual([]);
});

it("keeps heart rate lined up with power across a gap, and marks what comes after 30 minutes", () => {
  const r = ridden([
    [6, 80],
    [34, 140],
  ]);
  const holed = r.hr.filter(([at]) => at < T0 + 10 * MIN || at >= T0 + 12 * MIN);
  const efforts = effortsOf(r.power, holed, T0, r.end);
  expect(efforts.filter((e) => e.power > 120).every((e) => Math.abs(e.hr - hrFor(140, 45)) < 3)).toBe(true);
  expect(efforts.some((e) => e.late) && efforts.some((e) => !e.late)).toBe(true);
  expect(of(fit({ efforts: [effort(140, 138, true)] }))).toMatchObject({ ok: true, rough: true });
  expect(of(fit({ efforts: [effort(230, 138)] }))).toMatchObject({ ok: true, rough: true });
});

it("takes a measured maximum only when it was held for 30 seconds, is believable, and was seen by that ride", () => {
  const hr = (high: number, seconds: number) =>
    Array.from({ length: 600 }, (_, i): Point => [T0 + i * 1000, i >= 300 && i < 300 + seconds ? high : 140]);
  expect(peakOf(hr(190, 8), T0, T0 + 10 * MIN)).toBe(140);
  expect(peakOf(hr(190, 30), T0, T0 + 10 * MIN)).toBe(190);
  const r = fit({ efforts: [effort(140, 138)] });
  const other = (peak: number, start: number) => fit({ peak }, start);
  expect(of(r, AGE, [r, other(190, T0 - 30 * DAY)])).toMatchObject({ hrMax: 190, seen: true });
  for (const x of [other(220, T0 - DAY), other(170, T0 - DAY), other(190, T0 + DAY), other(190, T0 - 400 * DAY)])
    expect(of(r, AGE, [r, x])).toMatchObject({ hrMax: HR_MAX, seen: false });
});

it("says what is missing", () => {
  const ok = { efforts: [effort(140, 138)] };
  expect(of(fit(ok), null)).toEqual({ ok: false, why: "birth" });
  expect(of(fit(ok), 17)).toEqual({ ok: false, why: "young" });
  expect(of(fit({ ...ok, kg: null }))).toEqual({ ok: false, why: "weight" });
  expect(of(fit({ hasHr: false }))).toEqual({ ok: false, why: "hr" });
  expect(of(fit())).toEqual({ ok: false, why: "steady" });
  expect(of(fit({ efforts: [effort(60, 90)] }))).toEqual({ ok: false, why: "easy" });
  expect(of(fit({ efforts: [effort(200, 175)] }))).toEqual({ ok: false, why: "hard" });
  expect(of(fit({ efforts: [effort(600, 125)] }))).toEqual({ ok: false, why: "odd" });
});

it("gives the middle of up to five recent rides, leaving rough ones out when there are better", () => {
  const at = (days: number, power: number, late = false) => fit({ efforts: [effort(power, 138, late)] }, T0 - days * DAY);
  const value = (power: number) => {
    const v = of(at(0, power));
    return v.ok ? v.value : 0;
  };
  const rides = [at(1, 140), at(2, 200, true), at(3, 120), at(4, 130), at(100, 180)];
  expect(recentVo2(rides, () => AGE, T0)).toEqual({ value: value(130), at: T0 - DAY, n: 3, rough: false });
  expect(recentVo2([at(2, 150, true)], () => AGE, T0)).toMatchObject({ n: 1, rough: true });
  expect(recentVo2([at(100, 180)], () => AGE, T0)).toBeNull();
  expect(recentVo2(rides, () => null, T0)).toBeNull();
});

const put = (db: NodeDb, connector: string, externalId: string, rows: ObsRow[]) => {
  const { importId } = begin(db, { connector, externalId }, "test");
  write(db, importId, rows);
  finish(db, importId);
};

it("reads the weight nearest the ride and the resting heart rate before it, and keeps the watch's own VO2 max apart", () => {
  const db = freshDb();
  seedMetrics(db);
  const r = ridden([
    [4, 60],
    [12, 140],
  ]);
  const one = (metric: string, start_ms: number, value: number | null, end_ms: number | null = null) => ({
    metric,
    start_ms,
    end_ms,
    tz_min: 0,
    value,
  });
  put(db, "lab", "kickr-01", [
    one("x:bike/session", T0, null, r.end),
    ...r.power.map(([at, v]) => one("x:bike/power_1s", at, v)),
    ...r.hr.map(([at, v]) => one("x:bike/hr_1s", at, v)),
  ]);
  put(db, "oura", "ring", [
    one("loinc:40443-4", T0 - 40 * DAY, 90),
    one("loinc:40443-4", T0 - 3 * DAY, 58),
    one("loinc:40443-4", T0 - 2 * DAY, 62),
    one("loinc:40443-4", T0 + DAY, 99),
    one("x:vo2_max", T0 - DAY, 41),
  ]);
  const h = createHandlers(db, { now: () => T0 + 2 * DAY });
  expect(h.bikeRides()[0]?.fitness).toMatchObject({ kg: null, rest: 60, hasHr: true });
  h.enterManual({ entries: [{ metric: "loinc:29463-7", value: 75, unit: "kg", at: { ms: T0 + DAY, tz_min: 0 } }] });
  put(db, "withings", "scale", [one("loinc:29463-7", T0 - 20 * DAY, 80)]);
  const ride = h.bikeRides()[0] as FitRide;
  expect(ride.fitness.kg).toEqual({ value: 75, at: T0 + DAY });
  const got = of(ride);
  expect(got.ok && Math.abs(got.value - 45)).toBeLessThan(1.5);
  const rec = cvdRecord(db, T0 + 2 * DAY);
  expect(rec.vo2max?.value).toBe(41);
  expect(h.fitRides({ now: T0 + 2 * DAY })).toEqual([{ start_ms: T0, fitness: ride.fitness }]);
});

it("counts how long power has held steady after the warm-up, and says when it is too low or the heart rate is gone", () => {
  const at = (s: number) => T0 + s * 1000;
  const flat = (from: number, to: number, watts: number, skip: (s: number) => boolean = () => false): Point[] => {
    const out: Point[] = [];
    for (let s = from; s < to; s++) if (!skip(s)) out.push([at(s), watts]);
    return out;
  };
  const hr = flat(0, 400, 130);
  expect(steadyNow(flat(0, 50, 140), hr, T0, at(50)).seconds).toBe(0);
  expect(steadyNow(flat(0, 150, 140), hr, T0, at(150))).toEqual({ seconds: 90, watts: 140, room: 17, low: false, hr: 130 });
  expect(steadyNow(flat(0, 300, 140), hr, T0, at(300)).seconds).toBe(180);
  expect(steadyNow([...flat(0, 120, 140), ...flat(120, 200, 200)], hr, T0, at(200)).seconds).toBeLessThan(100);
  expect(
    steadyNow(
      flat(0, 170, 140, (s) => s >= 150 && s < 154),
      hr,
      T0,
      at(170),
    ).seconds,
  ).toBeGreaterThanOrEqual(100);
  expect(steadyNow(flat(0, 200, 40), hr, T0, at(200))).toMatchObject({ seconds: 0, low: true });
  expect(steadyNow(flat(0, 200, 140), flat(0, 100, 130), T0, at(200)).hr).toBeNull();
});

it("a ride of four and a half minutes still gets its effort worked out when saved", () => {
  const db = freshDb();
  seedMetrics(db);
  const r = ridden([
    [1, 70],
    [3.5, 140],
  ]);
  const one = (metric: string, start_ms: number, value: number | null, end_ms: number | null = null) => ({
    metric,
    start_ms,
    end_ms,
    tz_min: 0,
    value,
  });
  put(db, "lab", "kickr-01", [
    one("x:bike/session", T0, null, r.end),
    ...r.power.map(([at, v]) => one("x:bike/power_1s", at, v)),
    ...r.hr.map(([at, v]) => one("x:bike/hr_1s", at, v)),
  ]);
  const h = createHandlers(db, { now: () => T0 + DAY });
  expect(h.bikeRides()[0]?.fitness.efforts.length).toBe(1);
});

it("names the heart rate an estimate needs, from the resting heart rate when there is one and from the maximum when not", () => {
  expect(zoneOf(fit(), [], AGE)).toEqual({ lo: 120, hi: 162 });
  expect(zoneOf(fit({ rest: null }), [], AGE)).toEqual({ lo: 125, hi: 166 });
  expect(zoneOf(fit(), [], null)).toBeNull();
});
