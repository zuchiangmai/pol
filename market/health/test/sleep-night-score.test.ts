import { expect, test } from "vitest";
import { addDays } from "../src/client/lib/health/score/sleep/clock.ts";
import type { Night } from "../src/client/lib/health/score/sleep/night.ts";
import { bedtimePoints, durationPoints, efficiencyPoints, scoreNight } from "../src/client/lib/health/score/sleep/score.ts";

const HOUR = 3_600_000;
const night = (day: string, bedHour: number, asleepH: number | null, efficiency: number | null = 90): Night => {
  const start = Date.parse(`${addDays(day, -1)}T00:00:00Z`) + bedHour * HOUR;
  return {
    day,
    sourceId: 1,
    kind: "staged",
    start,
    end: start + 8 * HOUR,
    tz: 0,
    asleepMs: asleepH === null ? null : asleepH * HOUR,
    bedMs: 8 * HOUR,
    naps: [],
    napMs: 0,
    stages: null,
    efficiency,
  };
};
const goal = { min: 420, max: 540, custom: false };

test("duration earns full points inside the goal and none 3 hours short or 4 hours long", () => {
  expect(durationPoints(480, goal)).toBe(50);
  expect(durationPoints(330, goal)).toBe(25);
  expect(durationPoints(240, goal)).toBe(0);
  expect(durationPoints(780, goal)).toBe(0);
});

test("efficiency is full at 85% and zero at 65%; bedtime is full within 30 min and zero at 2 hours", () => {
  expect(efficiencyPoints(92)).toBe(25);
  expect(efficiencyPoints(75)).toBe(12.5);
  expect(efficiencyPoints(60)).toBe(0);
  expect(bedtimePoints(-20)).toBe(25);
  expect(bedtimePoints(75)).toBe(12.5);
  expect(bedtimePoints(-150)).toBe(0);
});

test("scores the latest night against the usual bedtime of earlier nights", () => {
  const days = Array.from({ length: 8 }, (_, i) => addDays("2026-03-31", i - 7));
  const nights = days.map((d, i) => night(d, i === 7 ? 24.25 + 1 : 23.25, 7.5, i === 7 ? 75 : 90));
  const s = scoreNight(nights, goal);
  expect(s?.day).toBe("2026-03-31");
  expect(s?.duration.points).toBe(50);
  expect(s?.efficiency?.points).toBe(12.5);
  expect(Math.round(s?.bedtime?.shift ?? 0)).toBe(120);
  expect(s?.bedtime?.points).toBe(0);
  expect(s?.total).toBe(63);
});

test("leaves out parts without data, never derives efficiency itself, and gives no score without a goal or time asleep", () => {
  const few = [night("2026-03-30", 23, 8, null), night("2026-03-31", 23, 8, null)];
  const s = scoreNight(few, goal);
  expect(s?.efficiency).toBeNull();
  expect(s?.bedtime).toBeNull();
  expect(s?.total).toBe(100);
  expect(scoreNight([night("2026-03-31", 23, null)], goal)).toBeNull();
  expect(scoreNight(few, null)).toBeNull();
});
