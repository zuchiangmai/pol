// pol: the app's ForceDecks metrics (src/client/lib/health/metrics/fd.ts) against the backend's shared vectors in
// fixtures/fd/: every whitelisted code is in the catalog with the same unit string, and what the backend seals for
// each case goes into the database as it is, not into review (a code or unit the app doesn't know would send the
// whole result there).

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { groupOf } from "../src/client/export-groups.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { FD_BY_TEST, FD_METRICS } from "../src/client/lib/health/metrics/fd.ts";
import { categoryOf } from "../src/client/model.ts";
import { metricName } from "../src/client/names.ts";
import { freshDb } from "./sqlite.ts";

const here = join(import.meta.dirname, "fixtures", "fd");
const metrics = JSON.parse(readFileSync(join(here, "fd-metrics.json"), "utf8")) as { code: string; unit: string }[];
const cases = JSON.parse(readFileSync(join(here, "fd-result.json"), "utf8")).cases as {
  name: string;
  at: number;
  obs: { code: string; v: number; u: string; t?: number }[];
}[];
const root = mkdtempSync(join(tmpdir(), "pol-fd-catalog-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("ForceDecks metrics", () => {
  it("groups each test's rows under its lower-case name, which is the middle of every code", () => {
    for (const [test, rows] of Object.entries(FD_BY_TEST)) {
      expect(test).toMatch(/^[a-z]+$/);
      expect(rows.length).toBeGreaterThan(0);
      for (const [code] of rows) expect(code.startsWith(`x:fd/${test}/`), code).toBe(true);
    }
    expect(new Set(FD_METRICS.map(([code]) => code)).size).toBe(FD_METRICS.length);
  });

  it("has every code of the backend's whitelist, with the same unit byte for byte, and nothing else", () => {
    expect(metrics.length).toBeGreaterThan(0);
    const mine = new Map(FD_METRICS.map(([code, , unit]) => [code, unit]));
    for (const m of metrics) expect([m.code, mine.get(m.code)]).toEqual([m.code, m.unit]);
    expect([...mine.keys()].sort()).toEqual(metrics.map((m) => m.code).sort());
    for (const [code, , , agg] of FD_METRICS) {
      expect(code).toMatch(/^x:fd\/cmj\/[a-z0-9_]+$/);
      expect(agg).toBe("instant");
    }
  });

  it("takes each case the backend seals into the database as it is, negative depth included, not into review", () => {
    const db = freshDb(join(root, "h.db"));
    seedMetrics(db);
    const h = createHandlers(db);
    for (const [i, c] of cases.entries()) {
      const out = h.ingest({
        doc: {
          v: 1,
          id: `018f0000-0000-7000-8000-00000000000${i}`,
          uid: "c".repeat(64),
          src: "lab:forcedecks-01",
          at: c.at,
          tz: 480,
          obs: c.obs,
        },
      });
      expect(out.outcome, c.name).toBe("saved");
    }
    const depth = db.all<{ value: number }>(
      "SELECT o.value FROM v_observation o JOIN metric m ON m.id = o.metric_id WHERE m.code = 'x:fd/cmj/countermovement_depth'",
    );
    expect(depth.some((r) => r.value < 0)).toBe(true);
  });

  it("has its own card on the home page, goes with activity in exports, its body mass too, and never into 体重", () => {
    for (const [code, name, unit] of FD_METRICS) {
      expect(categoryOf({ code, name, unit })).toBe("force");
      expect(metricName(code, name), code).not.toBe(name);
      expect(groupOf({ code, name, unit })).toBe("activity");
    }
    expect(FD_METRICS.some(([code]) => code === "loinc:29463-7")).toBe(false);
  });
});
