import { dropCitingAnswers } from "./chat.ts";
import { rebuildDaily, type Scope } from "./daily.ts";
import type { Db } from "./engine.ts";
import { dropMeals, ownsMeals } from "./meals.ts";
import { HealthDbError, parseMeta } from "./write.ts";

const SHA = /^[0-9a-f]{64}$/;

interface EraseResult {
  orphanBlobs: string[];
  deleted: number;
}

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
    deleted += dropMeals(db, importId);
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

export function eraseReplaced(db: Db, by: number, opts: { now?: number } = {}): void {
  const others = db.all<{ id: number; meta: string | null }>(
    "SELECT id, meta FROM import WHERE status = 'done' AND id <> ? AND source_id = (SELECT source_id FROM import WHERE id = ?)",
    [by, by],
  );
  for (const o of others) {
    const held =
      ownsMeals(db, Number(o.id)) ||
      Object.entries(parseMeta(o.meta).span ?? {}).some(
        ([id, [from, to]]) =>
          db.all("SELECT 1 FROM observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ? AND import_id = ? LIMIT 1", [
            Number(id),
            from,
            to,
            o.id,
          ]).length > 0,
      );
    if (!held) erase(db, Number(o.id), { ...opts, later: true });
  }
}

export function withoutKeyChecks<T>(db: Db, fn: () => T): T {
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    return fn();
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

export function referenced(db: Db, sha: string): boolean {
  if (db.all("SELECT 1 FROM import WHERE blob = ?", [sha]).length) return true;
  return (
    db.all("SELECT 1 FROM observation WHERE metric_id IN (SELECT id FROM metric WHERE agg = 'none') AND value = ? LIMIT 1", [sha]).length >
    0
  );
}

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
