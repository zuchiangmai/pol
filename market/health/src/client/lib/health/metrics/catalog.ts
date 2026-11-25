/* 指标目录进库：把 catalog.data.ts 的种子、body.ts 的身体成分指标、lab.ts 的化验单常见项目和 fd.ts 的 VALD ForceDecks指标灌进 metric。按 code 去重，所以可以重复调用，新版本只会加新指标。 */
import type { Db } from "../db/engine.ts";
import { BODY_METRICS } from "./body.ts";
import { CATALOG } from "./catalog.data.ts";
import { FD_METRICS } from "./fd.ts";
import { LAB_METRICS } from "./lab.ts";

export type { Agg, CatalogRow } from "./catalog.data.ts";
export { CATALOG } from "./catalog.data.ts";

/** 返回新增的指标数。 */
export function seedMetrics(db: Db): number {
  return db.tx(() => {
    const before = Number((db.all<{ n: number }>("SELECT count(*) AS n FROM metric")[0] as { n: number }).n);
    for (const [code, name, unit, agg] of [...CATALOG, ...BODY_METRICS, ...LAB_METRICS, ...FD_METRICS])
      db.exec("INSERT OR IGNORE INTO metric (code, name, unit, agg) VALUES (?, ?, ?, ?)", [code, name, unit, agg]);
    return Number((db.all<{ n: number }>("SELECT count(*) AS n FROM metric")[0] as { n: number }).n) - before;
  });
}
