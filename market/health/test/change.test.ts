import { describe, expect, it } from "vitest";
import { changeOf, dailyOf } from "../src/client/lib/health/score/change.ts";
import { type FitRide, vo2Of, vo2Upto } from "../src/client/lib/health/score/fitness/vo2max.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 1, 3);
const days = (...v: number[]) => v.map((x, i) => ({ at: T0 + i * 7 * DAY, tz: 0, v: x }));
const say = (...v: number[]) => {
  const c = changeOf(days(...v), { fixed: 1 });
  return c && [c.way, Math.round(c.by * 10) / 10];
};

describe("how a value has changed", () => {
  it("needs two days, and then more than the noise of two tests", () => {
    expect(say(30)).toBeNull();
    expect([say(30, 32.7), say(30, 32.8), say(30, 27.2)]).toEqual([
      ["same", 2.7],
      ["up", 2.8],
      ["down", 2.8],
    ]);
  });
  it("on the third day compares with the nearer of the two before, so one poor test proves nothing", () => {
    expect([say(20, 30, 30.5), say(40, 30, 30.5), say(20, 30, 33)]).toEqual([
      ["same", 0.5],
      ["same", 0],
      ["up", 3],
    ]);
    expect(say(30, 40, 27)).toEqual(["down", 3]);
  });
  it("from the fourth day compares middles, so neither a poor first test nor a lucky last one decides", () => {
    expect(say(20, 30, 30, 30, 30, 30)).toEqual(["same", 0]);
    expect(say(30, 30, 30, 30, 30, 40)).toEqual(["same", 0]);
    expect(say(20, 30, 31, 33, 34, 35)).toEqual(["up", 4]);
    expect(changeOf(days(30, 30, 30, 34), { fixed: 1 })).toMatchObject({ way: "up", days: 4, start: 30, now: 34, recent: 1 });
  });
  it("scales noise given as a share", () => {
    expect(changeOf(days(300, 340), { share: 0.059 })?.way).toBe("same");
    expect(changeOf(days(300, 355), { share: 0.059 })?.way).toBe("up");
  });
});

describe("one value a day", () => {
  const at = (h: number, v: number, tz = 0) => ({ at: T0 + h * 3_600_000, tz, v });
  it("keeps the best or the last of an earlier day, but always the one being viewed", () => {
    const list = [at(0, 5), at(1, 9), at(2, 7), at(24, 8), at(25, 6)];
    expect(dailyOf(list, "best").map((r) => r.v)).toEqual([9, 6]);
    expect(dailyOf([...list].reverse(), "last").map((r) => r.v)).toEqual([7, 6]);
    expect(dailyOf([], "last")).toEqual([]);
  });
  it("splits days where the person was", () => {
    expect(dailyOf([at(12, 1), at(14, 2)], "last")).toHaveLength(1);
    expect(dailyOf([at(12, 1, 480), at(14, 2, 480)], "last")).toHaveLength(2);
  });
});

describe("rides compared on one footing", () => {
  const ride = (week: number, o: Partial<FitRide["fitness"]> = {}): FitRide => ({
    start_ms: T0 + week * 7 * DAY,
    fitness: { efforts: [{ power: 140, hr: 138, late: false }], peak: null, hasHr: true, kg: { value: 75, at: T0 }, rest: 60, ...o },
  });
  const age = () => 40;
  it("does not read a newly seen max heart rate as better fitness", () => {
    const rides = [ride(0), ride(1, { peak: 200 })];
    const last = rides[1] as FitRide;
    const own = rides.map((r) => vo2Of(r, rides, 40)).map((v) => (v.ok ? v.value : 0));
    expect((own[1] ?? 0) - (own[0] ?? 0)).toBeGreaterThan(5);
    const line = vo2Upto(last, rides, age).map((x) => x.value);
    expect(line).toEqual([own[1], own[1]]);
  });
  it("leaves out later rides, other methods and rougher ones", () => {
    const rides = [ride(0), ride(1, { rest: null }), ride(2, { efforts: [{ power: 140, hr: 138, late: true }] }), ride(3), ride(4)];
    expect(vo2Upto(rides[3] as FitRide, rides, age).map((x) => x.ride)).toEqual([rides[0], rides[3]]);
    expect(vo2Upto(ride(5, { hasHr: false }), rides, age)).toEqual([]);
  });
});
