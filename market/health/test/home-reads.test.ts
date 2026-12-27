import { expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import type { Db } from "../src/client/lib/health/db/engine.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { freshDb } from "./sqlite.ts";

function recorded(db: Db): string[] {
  const seen: string[] = [];
  const all = db.all.bind(db);
  const prepare = db.prepare.bind(db);
  db.all = ((sql: string, params?: Parameters<Db["all"]>[1]) => {
    seen.push(sql);
    return all(sql, params);
  }) as Db["all"];
  db.prepare = (sql: string) => {
    seen.push(sql);
    return prepare(sql);
  };
  return seen;
}

it("reads the home page without walking every reading", () => {
  const db = freshDb();
  seedMetrics(db);
  const h = createHandlers(db, { now: () => Date.now() });
  db.exec("INSERT INTO source (connector, external_id, name, priority) VALUES ('lab', 'seca-1', 'Scale', 1)");
  const source = Number(db.all<{ id: number }>("SELECT id FROM source WHERE external_id = 'seca-1'")[0]?.id);
  db.exec("INSERT INTO import (uid, source_id, parser, status) VALUES ('u1', ?, 'test', 'done')", [source]);
  const imp = Number(db.all<{ id: number }>("SELECT max(id) AS id FROM import")[0]?.id);
  const at = Date.UTC(2026, 10, 18, 4);
  db.exec(
    `INSERT INTO observation (metric_id, start_ms, source_id, end_ms, tz_min, value, import_id)
     SELECT id, ?, ?, CASE code WHEN 'x:bike/session' THEN ? END, 480, 1, ? FROM metric
      WHERE code LIKE 'x:seca/%' OR code LIKE 'x:fd/%' OR code LIKE 'x:bike/%' OR code = 'loinc:29463-7'`,
    [at, source, at + 60_000, imp],
  );
  const seen = recorded(db);

  expect(h.latest().length).toBeGreaterThan(0);
  expect(h.bodyScans()).toHaveLength(1);
  expect(h.fdTrials().length).toBeGreaterThan(0);
  expect(h.bikeRides()).toHaveLength(1);
  h.recentDays({ codes: ["loinc:40443-4", "loinc:55423-8"], from: "2026-11-01", to: "2026-12-01" });

  const walks = [...new Set(seen)].flatMap((sql) =>
    db
      .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
      .filter((p) => /^SCAN (o|o2|observation|d|daily)\b/.test(p.detail))
      .map((p) => `${p.detail} :: ${sql.replace(/\s+/g, " ").slice(0, 80)}`),
  );
  expect(walks).toEqual([]);
});
