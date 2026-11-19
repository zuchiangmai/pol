// The body composition report's trend: drawn only from the third measurement
// on (two are one straight segment), oldest first up to the chosen one, with
// points placed as percentages so the dots stay round when the line stretches.

import { expect, test } from "vitest";
import { TREND_MIN, trendOf, trendXY } from "../../../src/views/health/seca-model.ts";

const scan = (start_ms: number, values: Record<string, number | string | null>) => ({ start_ms, tz_min: 480, device: "seca-mbca-01", values });
const scans = [scan(3, { a: 5 }), scan(2, { a: 4.5 }), scan(1, { b: 1 }), scan(0, { a: 3 })];

test("the trend runs from the oldest measurement up to the chosen one and needs three", () => {
  expect(TREND_MIN).toBe(3);
  expect(trendOf(scans, 0, "a")).toEqual([
    { v: 3, at: 0 },
    { v: 4.5, at: 2 },
    { v: 5, at: 3 },
  ]);
  expect(trendOf(scans, 1, "a").map((p) => p.v)).toEqual([3, 4.5]);
});

test("points sit inside the padding, and a flat series sits in the middle", () => {
  expect(trendXY([3])).toEqual([]);
  expect(trendXY([1, 3, 2], 10)).toEqual([
    { x: 10, y: 90 },
    { x: 50, y: 10 },
    { x: 90, y: 50 },
  ]);
  expect(trendXY([2, 2, 2]).map((p) => p.y)).toEqual([50, 50, 50]);
});
