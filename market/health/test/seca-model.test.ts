import { expect, test } from "vitest";
import { readingsOf } from "../src/client/devices/seca/seca-model.ts";

const scan = (start_ms: number, values: Record<string, number | string | null>) => ({
  start_ms,
  tz_min: 480,
  device: "seca-mbca-01",
  values,
});
const scans = [scan(3, { a: 5 }), scan(2, { a: 4.5 }), scan(1, { b: 1 }), scan(0, { a: 3 })];

test("the readings run up to the chosen measurement and skip the ones without a value", () => {
  expect(readingsOf(scans, 0, "a").map((p) => [p.at, p.v, p.tz])).toEqual([
    [3, 5, 480],
    [2, 4.5, 480],
    [0, 3, 480],
  ]);
  expect(readingsOf(scans, 1, "a").map((p) => p.v)).toEqual([4.5, 3]);
});
