import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { compareOf } from "../src/client/devices/dynamo/dynamo-model.ts";
import { groupOf } from "../src/client/export-groups.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { DYNAMO_METRICS } from "../src/client/lib/health/metrics/dynamo.ts";
import { categoryOf } from "../src/client/model.ts";
import { metricName } from "../src/client/names.ts";
import { freshDb } from "./sqlite.ts";

type Ob = { code: string; v: number | string | null; u: string; t: number; end?: number; s: string };
const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "ingest", "dynamo-result.json"), "utf8")) as {
  device: string;
  id: string;
  at: number;
  tz: number;
  obs: Ob[];
};
const docOf = (id: string, obs: Ob[]) => ({
  v: 1,
  id,
  src: `lab:${fixture.device}`,
  at: obs[0]?.t ?? fixture.at,
  tz: fixture.tz,
  obs,
  uid: "c".repeat(64),
});
const TABLE: [string, string, string][] = [
  ["x:dynamo/session", "", "interval"],
  ["x:dynamo/movement", "", "none"],
  ["x:dynamo/force_max", "N", "instant"],
  ["x:dynamo/rom_max", "deg", "instant"],
  ["x:dynamo/bad_s", "s", "instant"],
  ["x:dynamo/force_5hz", "N", "instant"],
  ["x:dynamo/rom_5hz", "deg", "instant"],
];
const root = mkdtempSync(join(tmpdir(), "pol-dynamo-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("handheld dynamometer metrics", () => {
  it("are code table v1, unit and aggregation byte for byte, and nothing else", () => {
    expect(DYNAMO_METRICS.map(([code, , unit, agg]) => [code, unit, agg])).toEqual(TABLE);
  });

  it("sit with strength tests on the home page, have names of their own, and go with activity in exports", () => {
    for (const [code, name, unit] of DYNAMO_METRICS) {
      expect(categoryOf({ code, name, unit })).toBe("force");
      expect(metricName(code, name), code).not.toBe(name);
      expect(groupOf({ code, name, unit })).toBe("activity");
    }
  });

  it("saves the synthetic sealed result whole, with no row sent to review", () => {
    const db = freshDb(join(root, "save.db"));
    seedMetrics(db);
    const h = createHandlers(db);
    const got = h.ingest({ doc: docOf(fixture.id, fixture.obs) });
    expect(got.outcome).toBe("saved");
    expect(got.written).toBe(fixture.obs.length);
    expect(got.rejected).toEqual({});
  });

  it("reads each test back with its side, movement, mode, best value, lost seconds and reps", () => {
    const db = freshDb(join(root, "read.db"));
    seedMetrics(db);
    const h = createHandlers(db);
    h.ingest({ doc: docOf(fixture.id, fixture.obs) });
    const later = 60_000;
    const right = fixture.obs.map((o) => ({
      ...o,
      s: "right",
      t: o.t + later,
      ...(o.end ? { end: o.end + later } : {}),
      ...(o.code === "x:dynamo/force_max" ? { v: 200 } : {}),
      ...(o.code === "x:dynamo/bad_s" ? { v: 0 } : {}),
    }));
    h.ingest({ doc: docOf("0198a000-0000-7000-8000-000000000002", right) });
    const tests = h.dynamoTests();
    expect(tests.map((x) => [x.side, x.movement, x.mode, x.best, x.bad_s, x.reps])).toEqual([
      ["right", "shoulder_flexion", "force", 200, 0, 1],
      ["left", "shoulder_flexion", "force", 244.1, 1, 1],
    ]);
    expect(tests[1]).toMatchObject({ device: "dynamo-01", start_ms: fixture.at, end_ms: fixture.at + 3000, tz_min: 480 });
    expect(compareOf(tests)).toMatchObject({ asym: 18, stronger: "left" });
    const left = tests[1];
    if (!left) throw new Error("no left test");
    const points = h.dynamoSeries({ ...left, mode: "force" });
    expect(points).toHaveLength(fixture.obs.filter((o) => o.code === "x:dynamo/force_5hz").length);
    expect(points[0]?.[0]).toBe(fixture.at);
  });
});
