import { type Row, specimenOf } from "../ocr/loinc.ts";
import type { Db } from "./engine.ts";
import { finish, HealthDbError, type ObsRow, parseMeta, type RejectReason, write } from "./write.ts";

const fold = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

export type PrintedName = Pick<Row, "name" | "unit" | "panel" | "specimen">;

function aliasesOf({ name, panel, specimen }: PrintedName): [string, ...string[]] {
  const bare = fold(name);
  if (specimenOf({ name })) return panel ? [`${fold(panel)}/${bare}`, bare] : [bare];
  if (!panel) return [specimen ? `${specimen}/${bare}` : bare];
  const full = `${fold(panel)}/${bare}`;
  if (specimenOf({ name, panel })) return [full];
  return specimen ? [`${specimen}/${full}`] : [full, bare];
}

export function addAlias(db: Db, row: PrintedName, metricCode: string): void {
  const m = db.all<{ id: number }>("SELECT id FROM metric WHERE code = ?", [metricCode])[0];
  if (!m) throw new HealthDbError("no_metric", metricCode);
  db.exec("INSERT OR REPLACE INTO metric_alias (alias, unit, metric_id) VALUES (?, ?, ?)", [aliasesOf(row)[0], fold(row.unit), m.id]);
}

export function lookupAlias(db: Db, row: PrintedName): string | null {
  const urine = specimenOf(row) === "urine";
  const { specimen: _, ...plain } = row;
  const own = aliasesOf(row);
  for (const alias of new Set([...own, ...(urine ? aliasesOf(plain) : [])])) {
    const r = db.all<{ code: string; name: string }>(
      "SELECT m.code, m.name FROM metric_alias a JOIN metric m ON m.id = a.metric_id WHERE a.alias = ? AND a.unit = ?",
      [alias, fold(row.unit)],
    )[0];
    if (r && (/\b(in|of) Urine\b/i.test(r.name) ? urine : own.includes(alias))) return r.code;
  }
  return null;
}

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
