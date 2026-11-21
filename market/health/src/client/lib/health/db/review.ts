/* OCR 待审与确认（库 3 阶段 5、4.4 的改号、5.2 的别名）：
   待审的导入 status = review，候选放 import.meta.candidates，不进 observation，所以对所有查询不可见（不变式 6）。
   确认时改取 max(id)+1（此时没有行引用它），再写入观测和全文。只返回代码，不放界面文字。 */
import type { Db } from "./engine.ts";
import { finish, HealthDbError, type ObsRow, parseMeta, type RejectReason, write } from "./write.ts";

/** 别名的折叠写法：全半形（NFKC）、大小写、空白统一。 */
export const fold = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

export function addAlias(db: Db, name: string, unit: string, metricCode: string, panel?: string): void {
  const m = db.all<{ id: number }>("SELECT id FROM metric WHERE code = ?", [metricCode])[0];
  if (!m) throw new HealthDbError("no_metric", metricCode);
  const alias = panel ? `${fold(panel)}/${fold(name)}` : fold(name);
  db.exec("INSERT OR REPLACE INTO metric_alias (alias, unit, metric_id) VALUES (?, ?, ?)", [alias, fold(unit), m.id]);
}

/** 先试带套组前缀的，再试不带的；名称和单位都对上才算，否则返回 null 留给用户指定。 */
export function lookupAlias(db: Db, name: string, unit: string, panel?: string): string | null {
  const tries = panel ? [`${fold(panel)}/${fold(name)}`, fold(name)] : [fold(name)];
  for (const alias of tries) {
    const r = db.all<{ code: string }>(
      "SELECT m.code FROM metric_alias a JOIN metric m ON m.id = a.metric_id WHERE a.alias = ? AND a.unit = ?",
      [alias, fold(unit)],
    )[0];
    if (r) return r.code;
  }
  return null;
}

/** 确认待审的导入：改号、写入观测（已换算）、写入全文、标为 done。返回新的导入 id。 */
export function confirmReview(
  db: Db,
  importId: number,
  rows: readonly ObsRow[],
  fullText?: string,
  opts: { now?: number } = {},
): { importId: number; written: number; rejected: Partial<Record<RejectReason, number>> } {
  return db.tx(() => {
    const imp = db.all<{ status: string; meta: string | null }>("SELECT status, meta FROM import WHERE id = ?", [importId])[0];
    if (!imp) throw new HealthDbError("no_import", String(importId));
    if (imp.status !== "review") throw new HealthDbError("import_state", imp.status);
    const meta = parseMeta(imp.meta);
    meta.candidates = undefined;
    db.exec("UPDATE import SET status = 'running', meta = ?, id = (SELECT max(id) + 1 FROM import) WHERE id = ?", [
      JSON.stringify(meta),
      importId,
    ]);
    const id = Number((db.all<{ id: number }>("SELECT max(id) AS id FROM import")[0] as { id: number }).id);
    const res = write(db, id, rows);
    if (fullText) db.exec("INSERT INTO report_text (rowid, text) VALUES (?, ?)", [id, fullText]);
    finish(db, id, opts);
    return { importId: id, written: res.written, rejected: res.rejected };
  });
}
