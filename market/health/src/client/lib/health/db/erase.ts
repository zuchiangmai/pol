/* 按文件删除（库 5.4）：
     1. 按 import.meta.span 对每个指标做主键范围扫描，删 import_id 等于该导入的观测；基因型、全文按 import_id 删
     2. 导入行改为 erased，清空 blob 和 meta，改取 max(id)+1，作同步墓碑保留
     3. 返回不再被引用的 blob 的 sha256，由调用方删文件（本模块不碰文件）
     4. 行的归属是「最近一次交付它的文件」：被更新的导入夺走的行不受影响
     5. pol (R6b): 它持有的文件交给下一个带来过同一个文件的导入，没有了才算孤儿
   改号时若还有行引用，外键会拒绝，所以先删行再改号。 */
import { rebuildDaily, type Scope } from "./daily.ts";
import type { Db } from "./engine.ts";
import { HealthDbError, parseMeta } from "./write.ts";

const SHA = /^[0-9a-f]{64}$/;

export interface EraseResult {
  /** 已经没有任何导入或波形指针引用的文件，可以删了 */
  orphanBlobs: string[];
  /** 删掉的观测行数 */
  deleted: number;
}

/** 擦除一个导入。已经是 erased 的什么也不做。 */
export function erase(db: Db, importId: number, opts: { now?: number } = {}): EraseResult {
  return db.tx(() => {
    const imp = db.all<{ source_id: number; blob: string | null; status: string; meta: string | null }>(
      "SELECT source_id, blob, status, meta FROM import WHERE id = ?",
      [importId],
    )[0];
    if (!imp) throw new HealthDbError("no_import", String(importId));
    if (imp.status === "erased") return { orphanBlobs: [], deleted: 0 };
    const span = parseMeta(imp.meta).span ?? {};
    const candidates = new Set<string>();
    if (imp.blob) candidates.add(imp.blob);
    const scopes: Scope[] = [];
    let deleted = 0;
    for (const [id, [from, to]] of Object.entries(span)) {
      const metricId = Number(id);
      const agg = db.all<{ agg: string }>("SELECT agg FROM metric WHERE id = ?", [metricId])[0]?.agg;
      if (agg === "none") {
        for (const r of db.all<{ value: string }>(
          "SELECT value FROM observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ? AND import_id = ?",
          [metricId, from, to, importId],
        ))
          if (typeof r.value === "string" && SHA.test(r.value)) candidates.add(r.value);
      }
      const n = Number(
        (
          db.all<{ n: number }>(
            "SELECT count(*) AS n FROM observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ? AND import_id = ?",
            [metricId, from, to, importId],
          )[0] as { n: number }
        ).n,
      );
      db.exec("DELETE FROM observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ? AND import_id = ?", [metricId, from, to, importId]);
      deleted += n;
      scopes.push({ metricId, sourceId: Number(imp.source_id), from, to });
    }
    db.exec("DELETE FROM genotype WHERE import_id = ?", [importId]);
    db.exec("DELETE FROM report_text WHERE rowid = ?", [importId]);
    db.exec("UPDATE import SET status = 'erased', blob = NULL, meta = NULL, id = (SELECT max(id) + 1 FROM import) WHERE id = ?", [
      importId,
    ]);
    /* pol (R6b): the file passes to the next import that brought it (the smallest uid among done and review ones),
       so a pending review keeps its photo; it goes only when none is left */
    if (imp.blob) {
      const heir = db.all<{ id: number }>(
        `SELECT id FROM import WHERE status IN ('done', 'review') AND blob IS NULL AND (CASE WHEN json_valid(meta) THEN json_extract(meta, '$.file') END) = ?
          ORDER BY uid LIMIT 1`,
        [imp.blob],
      )[0];
      if (heir) db.exec("UPDATE import SET blob = ? WHERE id = ?", [imp.blob, heir.id]);
    }
    rebuildDaily(db, scopes, opts);
    const orphanBlobs = [...candidates].filter((sha) => !referenced(db, sha));
    return { orphanBlobs, deleted };
  });
}

/** 文件是否还被引用：任何导入的 blob，或 agg = none 指标的观测值（波形块指针）。 */
export function referenced(db: Db, sha: string): boolean {
  if (db.all("SELECT 1 FROM import WHERE blob = ?", [sha]).length) return true;
  return (
    db.all("SELECT 1 FROM observation WHERE metric_id IN (SELECT id FROM metric WHERE agg = 'none') AND value = ? LIMIT 1", [sha]).length >
    0
  );
}

/** 开库后清理崩溃残留：running 的导入标成 failed，再擦除，不留残行。返回要删的文件。 */
export function recoverCrashed(db: Db, opts: { now?: number } = {}): string[] {
  return db.tx(() => {
    const out: string[] = [];
    for (const r of db.all<{ id: number }>("SELECT id FROM import WHERE status = 'running' ORDER BY id")) {
      db.exec("UPDATE import SET status = 'failed' WHERE id = ?", [r.id]);
      out.push(...erase(db, Number(r.id), opts).orphanBlobs);
    }
    return out;
  });
}
