import { applyLanguages } from "@pol/locale/words";
import { beforeAll, expect, test } from "vitest";
import { headlinesOf } from "../src/client/board/headline.ts";
import { sessionsOf } from "../src/client/devices/forcedecks/fd-model.ts";
import type { BodyScan, FdTrial } from "../src/client/lib/health/db/lab-results.ts";
import type { BikeRide } from "../src/client/lib/health/lab/bike.ts";
import type { DynamoTest } from "../src/client/lib/health/lab/dynamo.ts";

beforeAll(() => applyLanguages(["en"]));

const AT = new Date(2026, 11, 26, 10, 0).getTime();
const MIN = 60_000;
const none = { scans: [], fd: [], rides: [], dynamo: [] };

const scan = (at: number, values: BodyScan["values"]): BodyScan => ({ start_ms: at, tz_min: 0, device: "seca-01", values });
const jump = (uid: string, at: number, h: number | null, test = "cmj"): FdTrial => ({
  uid,
  start_ms: at,
  tz_min: 0,
  device: "fd-01",
  test,
  values: h === null ? { [`x:fd/${test}/body_mass`]: 70 } : { "x:fd/cmj/jump_height_imp_mom": h },
});
const side = (uid: string, at: number, which: "left" | "right", best: number | null, more: Partial<DynamoTest> = {}): DynamoTest => ({
  uid,
  source_id: 1,
  device: "dynamo-01",
  start_ms: at,
  end_ms: at + MIN,
  tz_min: 0,
  side: which,
  movement: "grip",
  mode: best === null ? null : "force",
  best,
  bad_s: 0,
  reps: 3,
  ...more,
});
const ride = (uid: string, at: number): BikeRide => ({
  uid,
  source_id: 1,
  device: "bike-01",
  start_ms: at,
  end_ms: at + 5 * MIN,
  tz_min: 0,
  values: { "x:bike/power_avg": 118.4, "x:bike/hr_avg": 129.2 },
  np: null,
  fitness: { efforts: [], peak: null, hasHr: true, kg: null, rest: null },
});
const DAY = 24 * 60 * MIN;
const said = (o: Partial<Parameters<typeof headlinesOf>[0]>, vo2: number | null = null) => {
  const h = headlinesOf({ ...none, ...o }, vo2);
  return Object.fromEntries(Object.entries(h).map(([k, f]) => [k, f && [f.label, f.value, f.unit].join(" ")]));
};

test("a station with no result has no headline", () => {
  expect(said({})).toEqual({ seca: null, dynamo: null, fd: null, bike: null });
  expect(headlinesOf({ scans: null, fd: null, rides: null, dynamo: null }, null).seca).toBeNull();
});

test("body composition shows the newest scan that measured muscle", () => {
  const smm = (v: number) => ({ "x:body_skeletal_muscle_mass": v });
  expect(said({ scans: [scan(AT - DAY, smm(28)), scan(AT, {}), scan(AT - 9 * DAY, smm(27))] }).seca).toBe("Skeletal muscle mass 28.0 kg");
});

test("jumping shows the best jump of the newest visit, not an older record or another kind of test", () => {
  const fd = sessionsOf([jump("old", AT - DAY, 41), jump("a", AT, 36.3), jump("a", AT + 9000, 37.5), jump("s", AT + DAY, null, "slsb")]);
  expect(said({ fd }).fd).toBe("Best jump 37.5 cm");
});

test("grip shows the stronger hand of the newest day, and strength before range of motion", () => {
  const pair = [side("l", AT - MIN, "left", 401), side("r", AT, "right", 429), side("old", AT - DAY, "left", 500)];
  expect(said({ dynamo: pair }).dynamo).toBe("Right, best 429 N");
  expect(said({ dynamo: [...pair, side("rom", AT + DAY, "left", 80, { mode: "rom" })] }).dynamo).toBe("Right, best 429 N");
  const elbow = side("elbow", AT + DAY, "left", 120, { movement: "elbow_flexion" });
  expect(said({ dynamo: [...pair, elbow] }).dynamo).toBe("Right, best 429 N");
  expect(said({ dynamo: [elbow] }).dynamo).toBe("Elbow flexion 120 N");
  expect(said({ dynamo: [side("x", AT, "right", null)] }).dynamo).toBeNull();
});

test("the bike shows the recent VO2 max, or the newest ride's power without one", () => {
  expect(said({ rides: [ride("a", AT)] }, 38.4).bike).toBe("Recent VO2 max, estimated 38 mL/kg/min");
  expect(said({ rides: [ride("a", AT)] }).bike).toBe("Average power 118 W");
});
