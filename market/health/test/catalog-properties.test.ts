import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BIKE_METRICS } from "../src/client/lib/health/metrics/bike.ts";
import { BODY_METRICS } from "../src/client/lib/health/metrics/body.ts";
import { CATALOG, seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { CVD_METRICS } from "../src/client/lib/health/metrics/cvd.ts";
import { DIET_METRICS } from "../src/client/lib/health/metrics/diet.ts";
import { DYNAMO_METRICS } from "../src/client/lib/health/metrics/dynamo.ts";
import { FD_METRICS } from "../src/client/lib/health/metrics/fd.ts";
import { LAB_METRICS } from "../src/client/lib/health/metrics/lab.ts";
import { freshDb } from "./sqlite.ts";

const BUILT_IN = [
  ...new Set(
    [...CATALOG, ...BODY_METRICS, ...LAB_METRICS, ...FD_METRICS, ...BIKE_METRICS, ...DYNAMO_METRICS, ...CVD_METRICS, ...DIET_METRICS].map(
      ([code]) => code,
    ),
  ),
];

describe("seeding the built-in metrics, over generated databases", () => {
  it("puts back exactly the built-in metrics that are missing, however many metrics of the person's own the table holds (fix 507b0b179)", () => {
    const db = freshDb();
    try {
      expect(seedMetrics(db)).toBe(BUILT_IN.length);
      const codes = () => db.all<{ code: string }>("SELECT code FROM metric ORDER BY code").map((r) => r.code);
      fc.assert(
        fc.property(fc.subarray(BUILT_IN, { maxLength: 12 }), fc.integer({ min: 0, max: 16 }), (dropped, own) => {
          const custom = Array.from({ length: own }, (_, i) => `x:ocr/custom-${i}`);
          for (const code of dropped) db.exec("DELETE FROM metric WHERE code = ?", [code]);
          for (const code of custom)
            db.exec("INSERT INTO metric (code, name, unit, agg) VALUES (?, ?, ?, ?)", [code, code, "mg/dL", "instant"]);
          try {
            expect(seedMetrics(db)).toBe(dropped.length);
            expect(codes()).toEqual([...BUILT_IN, ...custom].sort());
            expect(seedMetrics(db)).toBe(0);
          } finally {
            db.exec("DELETE FROM metric WHERE code LIKE 'x:ocr/custom-%'");
            seedMetrics(db);
          }
        }),
        { numRuns: 60 },
      );
    } finally {
      db.close();
    }
  });
});
