import { afterEach, describe, expect, it, vi } from "vitest";
import { BIKE_METRICS } from "../src/client/lib/health/metrics/bike.ts";
import { BODY_METRICS } from "../src/client/lib/health/metrics/body.ts";
import { CATALOG, seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { CVD_METRICS } from "../src/client/lib/health/metrics/cvd.ts";
import { DIET_METRICS } from "../src/client/lib/health/metrics/diet.ts";
import { DYNAMO_METRICS } from "../src/client/lib/health/metrics/dynamo.ts";
import { FD_METRICS } from "../src/client/lib/health/metrics/fd.ts";
import { LAB_METRICS } from "../src/client/lib/health/metrics/lab.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const EXPECTED_COUNT = new Set(
  [...CATALOG, ...BODY_METRICS, ...LAB_METRICS, ...FD_METRICS, ...BIKE_METRICS, ...DYNAMO_METRICS, ...CVD_METRICS, ...DIET_METRICS].map(
    ([code]) => code,
  ),
).size;

let openDb: NodeDb | undefined;
afterEach(() => {
  openDb?.close();
  openDb = undefined;
});

describe("seedMetrics", () => {
  it("inserts all built-in metrics in batched INSERT OR IGNORE statements on a fresh DB", () => {
    const db = freshDb();
    openDb = db;
    const execSpy = vi.spyOn(db, "exec");
    const inserted = seedMetrics(db);
    expect(inserted).toBe(EXPECTED_COUNT);
    const total = Number(db.all<{ n: number }>("SELECT count(*) AS n FROM metric")[0]?.n ?? 0);
    expect(total).toBe(EXPECTED_COUNT);
    const insertCalls = execSpy.mock.calls.filter(([sql]) => sql.startsWith("INSERT OR IGNORE INTO metric"));
    expect(insertCalls.length).toBeGreaterThan(0);
    expect(insertCalls.length).toBeLessThan(EXPECTED_COUNT);
  });

  it("skips seeding without opening a transaction when the database is already seeded", () => {
    const db = freshDb();
    openDb = db;
    expect(seedMetrics(db)).toBe(EXPECTED_COUNT);
    const txSpy = vi.spyOn(db, "tx");
    const execSpy = vi.spyOn(db, "exec");
    expect(seedMetrics(db)).toBe(0);
    expect(txSpy).not.toHaveBeenCalled();
    expect(execSpy).not.toHaveBeenCalled();
  });

  it("still seeds missing built-in metrics when user-created OCR metrics push total row count past catalog size", () => {
    const db = freshDb();
    openDb = db;
    expect(seedMetrics(db)).toBe(EXPECTED_COUNT);
    const dropped = [CATALOG[0]?.[0], BODY_METRICS[0]?.[0], FD_METRICS[0]?.[0]].filter((c): c is string => typeof c === "string");
    expect(dropped).toHaveLength(3);
    for (const code of dropped) {
      db.exec("DELETE FROM metric WHERE code = ?", [code]);
    }
    for (let i = 0; i < 5; i++) {
      db.exec("INSERT INTO metric (code, name, unit, agg) VALUES (?, ?, ?, ?)", [`x:ocr/custom-${i}`, `Custom ${i}`, "mg/dL", "instant"]);
    }
    const beforeTotal = Number(db.all<{ n: number }>("SELECT count(*) AS n FROM metric")[0]?.n ?? 0);
    expect(beforeTotal).toBe(EXPECTED_COUNT + 2);
    expect(seedMetrics(db)).toBe(3);
    for (const code of dropped) {
      expect(db.all("SELECT 1 FROM metric WHERE code = ?", [code])).toHaveLength(1);
    }
  });
});
