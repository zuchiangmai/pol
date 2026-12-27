import { applyLanguages } from "@pol/locale/words";
import { beforeAll, expect, test } from "vitest";
import { tracksOf } from "../src/client/board/tracks.ts";
import type { Rider } from "../src/client/devices/bike/bike-vo2.tsx";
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
const said = (o: Partial<Parameters<typeof tracksOf>[0]>, rider: Rider | null = null) => {
  const h = tracksOf({ ...none, ...o }, rider);
  return Object.fromEntries(Object.entries(h).map(([k, f]) => [k, f && [f.label, f.value, f.unit].join(" ")]));
};

test("a station with no result has nothing to show", () => {
  expect(said({})).toEqual({ seca: null, dynamo: null, fd: null, bike: null });
  expect(tracksOf({ scans: null, fd: null, rides: null, dynamo: null }, null).seca).toBeNull();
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

test("a jump test done again within 15 minutes counts as one visit, as in its report", () => {
  const fd = sessionsOf([jump("a", AT, 32.1), jump("b", AT + 9 * MIN, 30.4), jump("old", AT - DAY, 29)]);
  const track = tracksOf({ ...none, fd }, null).fd;
  expect(track?.value).toBe("32.1");
  expect(track?.days.map((d) => d.v)).toEqual([29, 32.1]);
});

test("the figure on a card is the last point of its line", () => {
  const smm = (v: number) => ({ "x:body_skeletal_muscle_mass": v });
  const all = tracksOf(
    {
      scans: [scan(AT, smm(28)), scan(AT - 30 * DAY, smm(27)), scan(AT - 2 * MIN, smm(28.4))],
      fd: sessionsOf([jump("a", AT, 37.5), jump("b", AT - 20 * DAY, 35), jump("c", AT - 60 * MIN, 39)]),
      dynamo: [
        side("r1", AT, "right", 410),
        side("r2", AT - 5 * MIN, "right", 440),
        side("l", AT - MIN, "left", 401),
        side("o", AT - DAY, "right", 390),
      ],
      rides: [],
    },
    null,
  );
  expect([all.seca, all.fd, all.dynamo].map((x) => [x?.value, x?.days.map((d) => d.v)])).toEqual([
    ["28.0", [27, 28]],
    ["37.5", [35, 37.5]],
    ["410", [390, 410]],
  ]);
});

test("a movement without a line in its report has none on the card", () => {
  expect(tracksOf({ ...none, dynamo: [side("e", AT, "left", 120, { movement: "elbow_flexion" })] }, null).dynamo?.days).toEqual([]);
  expect(tracksOf({ ...none, dynamo: [side("e", AT, "left", 120, { side: null })] }, null).dynamo).toMatchObject({
    label: "Best",
    days: [],
  });
});

const rider: Rider = { birth: "1986-05", bpMed: false, pregnant: false, careful: false };
const steady = (uid: string, at: number, power: number, hr: number): BikeRide => ({
  ...ride(uid, at),
  fitness: { efforts: [{ power, hr, late: false }], peak: null, hasHr: true, kg: { value: 70, at }, rest: 60 },
});

test("the bike shows the newest ride that gave a VO2 max, and ends its line there", () => {
  const rides = [steady("a", AT - 14 * DAY, 120, 140), steady("b", AT - 7 * DAY, 150, 140), ride("c", AT)];
  const track = tracksOf({ ...none, rides }, rider).bike;
  expect(track?.label).toBe("mL/kg/min");
  expect(track?.days).toHaveLength(2);
  expect(track?.days.at(-1)?.at).toBe(AT - 7 * DAY);
  expect(track?.value).toBe(String(Math.round(track?.days.at(-1)?.v ?? 0)));
});

test("the bike shows power without a VO2 max, and waits until it knows who rode", () => {
  expect(said({ rides: [ride("a", AT)] }, rider).bike).toBe("Average power 118 W");
  expect(said({ rides: [ride("a", AT)] }).bike).toBe("Average power 118 W");
  expect(tracksOf({ ...none, rides: [ride("a", AT)] }, undefined).bike).toBeNull();
});
