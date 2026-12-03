import { dropCitingAnswers } from "./chat.ts";
import { rebuildDaily, type Scope } from "./daily.ts";
import type { Db } from "./engine.ts";
import { HealthDbError, parseMeta } from "./write.ts";

const SHA = /^[0-9a-f]{64}$/;

interface EraseResult {
  orphanBlobs: string[];
  deleted: number;
}

/**
 * 擦除一个导入。已经是 erased 的什么也不做。pol: `later` means the caller deletes the answers citing it itself once its
 * rows are in place (a merge does, in mergeChat), so a row another import brings in the same merge still saves them.
 */
export function erase(db: Db, importId: number, opts: { now?: number; later?: boolean } = {}): EraseResult {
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
    if (imp.blob) {
      const heir = db.all<{ id: number }>(
        `SELECT id FROM import WHERE status IN ('done', 'review') AND blob IS NULL AND (CASE WHEN json_valid(meta) THEN json_extract(meta, '$.file') END) = ?
          ORDER BY uid LIMIT 1`,
        [imp.blob],
      )[0];
      if (heir) db.exec("UPDATE import SET blob = ? WHERE id = ?", [imp.blob, heir.id]);
    }
    if (!opts.later) dropCitingAnswers(db);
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
