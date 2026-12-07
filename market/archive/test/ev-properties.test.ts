import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { openDay } from "../src/client/lib/ev.ts";

const dayArb = fc
  .record({ y: fc.integer({ min: 2024, max: 2028 }), m: fc.integer({ min: 1, max: 12 }), d: fc.integer({ min: 1, max: 28 }) })
  .map(({ y, m, d }) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);

describe("the day an event calendar opens on", () => {
  test("it is the latest event day on or before today, else the first still to come, whatever order the days come in (fix 659507d93, fix f3747485e)", () => {
    fc.assert(
      fc.property(fc.array(dayArb, { maxLength: 12 }), dayArb, (days, today) => {
        const past = days.filter((day) => day <= today).sort();
        const ahead = days.filter((day) => day > today).sort();
        const opened = openDay(days, today);
        expect(opened).toBe(past.at(-1) ?? ahead[0]);
        expect(openDay([...days].reverse(), today)).toBe(opened);
        expect(openDay(new Set(days), today)).toBe(opened);
      }),
      { numRuns: 200 },
    );
  });
});
