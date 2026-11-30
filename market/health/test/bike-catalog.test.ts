import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { groupOf } from "../src/client/export-groups.ts";
import { BIKE_METRICS } from "../src/client/lib/health/metrics/bike.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { categoryOf } from "../src/client/model.ts";
import { metricName } from "../src/client/names.ts";
import { freshDb } from "./sqlite.ts";

interface Case {
  name: string;
  docs: string[];
  outcomes: string[];
  written: number;
  rows: Record<string, number>;
  values: { code: string; t: number; v: number | null; end: number | null }[];
  missing: { code: string; t: number }[];
}
const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "ingest", "bike-ride.json"), "utf8")) as {
  docs: Record<string, Record<string, unknown>>;
  cases: Case[];
};
const TABLE: [string, string, string][] = [
  ["x:bike/session", "", "interval"],
  ["x:bike/distance", "m", "cumulative"],
  ["x:bike/work", "kJ", "cumulative"],
  ["x:bike/power_avg", "W", "instant"],
  ["x:bike/power_max", "W", "instant"],
  ["x:bike/cadence_avg", "/min", "instant"],
  ["x:bike/hr_avg", "/min", "instant"],
  ["x:bike/hr_max", "/min", "instant"],
  ["x:bike/power_1s", "W", "instant"],
  ["x:bike/cadence_1s", "/min", "instant"],
  ["x:bike/hr_1s", "/min", "instant"],
];
const root = mkdtempSync(join(tmpdir(), "pol-bike-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("power bike metrics", () => {
  it("are code table v1, unit and aggregation byte for byte, and nothing else", () => {
    expect(BIKE_METRICS.map(([code, , unit, agg]) => [code, unit, agg])).toEqual(TABLE);
  });

  it("have their own card on the home page, a name of their own, and go with activity in exports", () => {
    for (const [code, name, unit] of BIKE_METRICS) {
      expect(categoryOf({ code, name, unit })).toBe("bike");
      expect(metricName(code, name), code).not.toBe(name);
      expect(groupOf({ code, name, unit })).toBe("activity");
    }
  });

  for (const [i, c] of fixture.cases.entries()) {
    it(`takes the synthetic ride as fixtures/ingest/bike-ride.json says: ${c.name}`, () => {
      const db = freshDb(join(root, `${i}.db`));
      seedMetrics(db);
      const h = createHandlers(db);
      const got = c.docs.map((k) => h.ingest({ doc: { ...(fixture.docs[k] as Record<string, unknown>), uid: "c".repeat(64) } }));
      expect(got.map((g) => g.outcome)).toEqual(c.outcomes);
      expect(got.reduce((n, g) => n + g.written, 0)).toBe(c.written);
      const rows = db.all<{ code: string; n: number }>(
        "SELECT m.code, count(*) AS n FROM observation o JOIN metric m ON m.id = o.metric_id GROUP BY m.code",
      );
      expect(Object.fromEntries(rows.map((r) => [r.code, r.n]))).toEqual(c.rows);
      const one = (code: string, t: number) =>
        db.all<{ v: number | null; end: number | null }>(
          "SELECT o.value AS v, o.end_ms AS end FROM observation o JOIN metric m ON m.id = o.metric_id WHERE m.code = ? AND o.start_ms = ?",
          [code, t],
        );
      for (const v of c.values) expect([v.code, one(v.code, v.t)]).toEqual([v.code, [{ v: v.v, end: v.end }]]);
      for (const m of c.missing) expect(one(m.code, m.t)).toEqual([]);
    });
  }
});
