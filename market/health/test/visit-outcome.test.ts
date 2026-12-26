import { applyLanguages } from "@pol/locale/words";
import { beforeAll, describe, expect, test } from "vitest";
import { sessionsOf } from "../src/client/devices/forcedecks/fd-model.ts";
import { outcomeOf } from "../src/client/devices/visit/outcome.ts";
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
const figures = (o: ReturnType<typeof outcomeOf>) => o?.figures.map((f) => [f.label, f.value, f.unit]);

describe("SECA", () => {
  const values = {
    "x:body_skeletal_muscle_mass": 30.04,
    "loinc:41982-0": 17.4,
    "x:visceral_adipose_tissue": 1.2,
    "x:skeletal_muscle_mass_torso": 12,
    "x:skeletal_muscle_mass_left_arm": 1.8,
  };
  const test1 = { kind: "seca", device: "seca-01", at: AT } as const;

  test("the scan the ticket named is this test, and only measured parts are inked", () => {
    const o = outcomeOf({ ...none, scans: [scan(AT, values), scan(AT - 9 * MIN, { "x:body_skeletal_muscle_mass": 1 })] }, test1);
    expect(figures(o)).toEqual([
      ["Skeletal muscle mass", "30.0", "kg"],
      ["Body fat", "17.4", "%"],
      ["Visceral fat", "1.2", "L"],
    ]);
    expect(o?.arcs.map((a) => a.fill)).toEqual([1, 0, 1, 0, 0]);
    expect(o?.at).toBe(AT);
  });

  test("a scan from another time or device is not this test", () => {
    expect(outcomeOf({ ...none, scans: [scan(AT - MIN, values)] }, test1)).toBeNull();
    expect(outcomeOf({ ...none, scans: null }, test1)).toBeNull();
  });
});

describe("ForceDecks", () => {
  const fd = (...t: FdTrial[]) => ({ ...none, fd: sessionsOf(t) });

  test("the results received here are this test whatever the clocks say", () => {
    const lists = fd(jump("old", AT - 5 * MIN, 41), jump("a", AT, 36.3), jump("a", AT + 9000, 36.9), jump("a", AT + 18_000, 37.5));
    const o = outcomeOf(lists, { kind: "fd", device: "fd-01", ids: ["a"], since: AT + 60 * MIN });
    expect(figures(o)).toEqual([
      ["Best jump", "37.5", "cm"],
      ["Jump 1", "36.3", "cm"],
      ["Jump 2", "36.9", "cm"],
    ]);
    expect(o?.arcs).toHaveLength(3);
  });

  test("without ids the server's start time decides, two minutes of clock difference allowed", () => {
    const lists = fd(jump("a", AT, 36));
    const at = (since: number | null) => outcomeOf(lists, { kind: "fd", device: "fd-01", ids: [], since });
    expect(at(AT + 2 * MIN)).not.toBeNull();
    expect(at(AT + 2 * MIN + 1)).toBeNull();
    expect(at(null)).toBeNull();
  });

  test("more than three jumps say how many, and the ring stops at six", () => {
    const o = outcomeOf(fd(...[0, 1, 2, 3, 4, 5, 6].map((n) => jump("a", AT + n * 9000, 30 + n))), {
      kind: "fd",
      device: "fd-01",
      ids: ["a"],
      since: null,
    });
    expect(figures(o)).toEqual([
      ["Best jump", "36.0", "cm"],
      ["Jumps", "7", ""],
    ]);
    expect(o?.arcs).toHaveLength(6);
  });

  test("another kind of test shows its name and count, never a jump height", () => {
    const o = outcomeOf(fd(jump("a", AT, null, "squat"), jump("a", AT + 9000, null, "squat")), {
      kind: "fd",
      device: "fd-01",
      ids: ["a"],
      since: null,
    });
    expect(figures(o)).toEqual([["SQUAT", "2", "reps"]]);
  });
});

describe("DynaMo", () => {
  const now = { kind: "dynamo", device: "dynamo-01", uid: "r", movement: "grip", mode: "force", at: AT } as const;

  test("both sides of the same day make one ticket", () => {
    const o = outcomeOf({ ...none, dynamo: [side("r", AT, "right", 429), side("l", AT - 3 * MIN, "left", 401)] }, now);
    expect(figures(o)).toEqual([
      ["Right, best", "429", "N"],
      ["Left, best", "401", "N"],
      ["Difference", "7", "%"],
    ]);
    expect(o?.arcs.map((a) => a.fill)).toEqual([1, 1, 1, 1, 1, 1]);
  });

  test("yesterday's other side is left out", () => {
    const o = outcomeOf({ ...none, dynamo: [side("r", AT, "right", 429), side("l", AT - 24 * 60 * MIN, "left", 401)] }, now);
    expect(figures(o)).toEqual([["Right, best", "429", "N"]]);
    expect(o?.arcs.map((a) => a.fill)).toEqual([1, 1, 1, 0, 0, 0]);
  });

  test("an empty second side still gives the first side its ticket, but not one from this morning", () => {
    const right = side("r", AT, "right", null);
    expect(figures(outcomeOf({ ...none, dynamo: [right, side("l", AT - 3 * MIN, "left", 401)] }, now))).toEqual([
      ["Left, best", "401", "N"],
    ]);
    expect(outcomeOf({ ...none, dynamo: [right, side("l", AT - 90 * MIN, "left", 401)] }, now)).toBeNull();
  });
});

describe("bike", () => {
  const rider = { birth: "1990-05", bpMed: false, pregnant: false, careful: false };

  test("waits for the rider before saying there is no VO2 max", () => {
    const lists = { ...none, rides: [ride("b", AT)] };
    expect(outcomeOf(lists, { kind: "bike", uid: "b", rider: undefined })).toBeNull();
    expect(outcomeOf(lists, { kind: "bike", uid: "b", rider: null })?.note).toBeUndefined();
    const o = outcomeOf(lists, { kind: "bike", uid: "b", rider });
    expect(figures(o)).toEqual([
      ["Average power", "118", "W"],
      ["Time", "05:00", ""],
    ]);
    expect(o?.note).toBe("There’s no weight from within 90 days of this ride, so there is no result.");
  });
});
