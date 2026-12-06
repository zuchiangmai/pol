import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { formatDuration } from "../src/client/lib/ev.ts";

const MINUTE = 60_000;

describe("how long an event runs", () => {
  test("every length is said once through the person's language, in whole days, hours and minutes that add up to it (fix a56a540fc)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4_000_000_000_000 }), fc.integer({ min: 1, max: 30 * 24 * 60 }), (start, minutes) => {
        const said: { readonly src: string; readonly values: Readonly<Record<string, unknown>> }[] = [];
        const t = (src: string, values: Readonly<Record<string, unknown>> = {}): string => {
          said.push({ src, values });
          return `said ${said.length}`;
        };
        expect(formatDuration(t, start, start + minutes * MINUTE)).toBe("said 1");
        const [only] = said;
        expect(said).toHaveLength(1);
        const { n = 0, h = 0, m = 0 } = only?.values ?? {};
        expect([n, h, m].every((part) => Number.isInteger(part) && Number(part) >= 0)).toBe(true);
        expect(Number(n) * 24 * 60 + Number(h) * 60 + Number(m)).toBe(minutes);
        expect(Number(m)).toBeLessThan(60);
      }),
      { numRuns: 200 },
    );
  });
});
