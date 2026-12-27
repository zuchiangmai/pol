import { expect, test } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { enterManual } from "../src/client/lib/health/db/manual.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { addDays } from "../src/client/lib/health/score/sleep/clock.ts";
import { usualOf } from "../src/client/lib/health/score/usual.ts";
import { freshDb } from "./sqlite.ts";

const TODAY = "2026-12-27";
const run = (values: readonly number[], end = TODAY) => values.map((value, i) => ({ day: addDays(end, i - values.length + 1), value }));

test("a reading is set against the middle of the days before it, not against itself", () => {
  const got = usualOf(run([50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 99]), TODAY, false);
  expect(got?.shown).toEqual({ day: TODAY, value: 99 });
  expect(got?.range).toEqual({ low: 51, high: 59 });
});

test("under 7 days there is no range, only how many are missing", () => {
  expect(usualOf(run([50, 51, 52, 53, 54]), TODAY, false)).toMatchObject({ range: null, missing: 3 });
  expect(usualOf(run([50, 51, 52, 53, 54, 55, 56, 57]), TODAY, false)).toMatchObject({ range: { low: 50.6 }, missing: 0 });
  expect(usualOf([], TODAY, false)).toBeNull();
});

test("steps show the last day that is over, and today alone is not compared", () => {
  const days = run([8000, 8100, 8200, 8300, 8400, 8500, 8600, 9000, 1200]);
  expect(usualOf(days, TODAY, true)?.shown).toEqual({ day: "2026-12-26", value: 9000 });
  expect(usualOf([{ day: TODAY, value: 1200 }], TODAY, true)).toEqual({ shown: { day: TODAY, value: 1200 }, range: null, missing: 0 });
});

test("an old reading keeps its date and is not compared", () => {
  expect(usualOf(run([50, 51, 52, 53, 54, 55, 56, 57, 58], addDays(TODAY, -8)), TODAY, false)).toMatchObject({ range: null, missing: 0 });
});

test("a day's steps are added up and its heart rate is averaged", () => {
  const db = freshDb();
  seedMetrics(db);
  const at = (h: number) => ({ ms: Date.UTC(2026, 11, 26, h), tz_min: 0 });
  enterManual(db, [
    { metric: "loinc:55423-8", value: 3000, unit: "{#}", at: at(8) },
    { metric: "loinc:55423-8", value: 4000, unit: "{#}", at: at(12) },
    { metric: "loinc:40443-4", value: 58, unit: "/min", at: at(6) },
    { metric: "loinc:40443-4", value: 62, unit: "/min", at: at(7) },
  ]);
  const h = createHandlers(db, {});
  const got = h.recentDays({ codes: ["loinc:55423-8", "loinc:40443-4"], from: "2026-12-01", to: TODAY });
  expect(Object.fromEntries(got.map((d) => [d.code, [d.day, d.value]]))).toEqual({
    "loinc:55423-8": ["2026-12-26", 7000],
    "loinc:40443-4": ["2026-12-26", 60],
  });
  expect(h.recentDays({ codes: ["loinc:55423-8"], from: "2026-12-27", to: TODAY })).toEqual([]);
});
