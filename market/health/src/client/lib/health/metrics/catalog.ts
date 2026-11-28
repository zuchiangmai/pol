import type { Db } from "../db/engine.ts";
import { BODY_METRICS } from "./body.ts";
import { CATALOG } from "./catalog.data.ts";
import { FD_METRICS } from "./fd.ts";
import { LAB_METRICS } from "./lab.ts";

export type { Agg, CatalogRow } from "./catalog.data.ts";
export { CATALOG } from "./catalog.data.ts";

const ALL_METRICS = [...CATALOG, ...BODY_METRICS, ...LAB_METRICS, ...FD_METRICS];
const SEED_BATCH_SIZE = 50;

/** Seeds missing built-in metric definitions into `metric` and returns the number of inserted rows. */
export function seedMetrics(db: Db): number {
  const before = Number((db.all<{ n: number }>("SELECT count(*) AS n FROM metric")[0] as { n: number }).n);
  if (before >= ALL_METRICS.length) return 0;
  return db.tx(() => {
    for (let i = 0; i < ALL_METRICS.length; i += SEED_BATCH_SIZE) {
      const slice = ALL_METRICS.slice(i, i + SEED_BATCH_SIZE);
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
