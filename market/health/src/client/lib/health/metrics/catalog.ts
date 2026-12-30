import type { Db } from "../db/engine.ts";
import { BIKE_METRICS } from "./bike.ts";
import { BODY_METRICS } from "./body.ts";
import { CATALOG, type CatalogRow } from "./catalog.data.ts";
import { CVD_METRICS } from "./cvd.ts";
import { DIET_METRICS } from "./diet.ts";
import { DYNAMO_METRICS } from "./dynamo.ts";
import { FD_METRICS } from "./fd.ts";
import { LAB_METRICS } from "./lab.ts";

export type { Agg, CatalogRow } from "./catalog.data.ts";
export { CATALOG } from "./catalog.data.ts";

const ALL_METRICS: readonly CatalogRow[] = (() => {
  const seen = new Set<string>();
  const unique: CatalogRow[] = [];
  for (const row of [
    ...CATALOG,
    ...BODY_METRICS,
    ...LAB_METRICS,
    ...FD_METRICS,
    ...BIKE_METRICS,
    ...DYNAMO_METRICS,
    ...CVD_METRICS,
    ...DIET_METRICS,
  ]) {
    if (seen.has(row[0])) continue;
    seen.add(row[0]);
    unique.push(row);
  }
  return unique;
})();
const SEED_BATCH_SIZE = 50;

export function seedMetrics(db: Db): number {
  const existing = new Set(db.all<{ code: string }>("SELECT code FROM metric").map((row) => row.code));
  const missing = ALL_METRICS.filter(([code]) => !existing.has(code));
  if (missing.length === 0) return 0;
  return db.tx(() => {
    const before = existing.size;
    for (let i = 0; i < missing.length; i += SEED_BATCH_SIZE) {
      const slice = missing.slice(i, i + SEED_BATCH_SIZE);
      const placeholders = slice.map(() => "(?, ?, ?, ?)").join(", ");
      const params: (string | null)[] = [];
      for (const [code, name, unit, agg] of slice) {
        params.push(code, name, unit, agg);
      }
      db.exec(`INSERT OR IGNORE INTO metric (code, name, unit, agg) VALUES ${placeholders}`, params);
    }
    return Number((db.all<{ n: number }>("SELECT count(*) AS n FROM metric")[0] as { n: number }).n) - before;
  });
}
