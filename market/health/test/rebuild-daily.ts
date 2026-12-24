import { rebuildDaily } from "../src/client/lib/health/db/daily.ts";
import type { Db } from "../src/client/lib/health/db/engine.ts";

export function rebuildAllDaily(db: Db, opts: { now?: number } = {}): void {
  db.exec("DELETE FROM daily");
  const pairs = db.all<{ metric_id: number; source_id: number; lo: number; hi: number }>(
    "SELECT metric_id, source_id, min(start_ms) AS lo, max(start_ms) AS hi FROM observation GROUP BY metric_id, source_id",
  );
  rebuildDaily(
    db,
    pairs.map((p) => ({ metricId: Number(p.metric_id), sourceId: Number(p.source_id), from: Number(p.lo), to: Number(p.hi) })),
    opts,
  );
}
