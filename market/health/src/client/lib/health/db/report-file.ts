import { sha256 } from "@noble/hashes/sha2.js";
import { isPdf, MAX_PDF } from "../pdf.ts";
import type { Db } from "./engine.ts";

export interface ScanAt {
  device: string;
  at: number;
}

const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export const hasReportFile = (db: Db, schema = "main"): boolean =>
  db.all(`SELECT 1 FROM ${schema}.sqlite_schema WHERE type = 'table' AND name = 'report_file'`).length > 0;

const OF_SCAN = `SELECT i.uid FROM import i JOIN source s ON s.id = i.source_id
  WHERE s.connector = 'lab' AND s.external_id = ? AND i.status = 'done' AND i.id IN (
    SELECT o.import_id FROM metric m CROSS JOIN observation o ON o.metric_id = m.id AND o.start_ms = ? AND o.source_id = s.id
     WHERE m.code LIKE 'x:seca/%')`;

export function keepReportFile(db: Db, a: ScanAt & { uid?: string | undefined; bytes: Uint8Array }): boolean {
  if (!isPdf(a.bytes)) return false;
  return db.tx(() => {
    const uid = a.uid
      ? db.all<{ uid: string }>("SELECT uid FROM import WHERE uid = ? AND status IN ('done', 'review')", [a.uid])[0]?.uid
      : db.all<{ uid: string }>(`${OF_SCAN} ORDER BY i.uid DESC LIMIT 1`, [a.device, a.at])[0]?.uid;
    if (!uid) return false;
    db.exec("INSERT INTO report_file (import_uid, sha, bytes) VALUES (?, ?, ?) ON CONFLICT (import_uid) DO NOTHING", [
      uid,
      hexOf(sha256(a.bytes)),
      a.bytes,
    ]);
    return true;
  });
}

export function readReportFile(db: Db, a: ScanAt): Uint8Array | null {
  return (
    db.all<{ bytes: Uint8Array }>(`SELECT bytes FROM report_file WHERE import_uid IN (${OF_SCAN}) ORDER BY import_uid DESC LIMIT 1`, [
      a.device,
      a.at,
    ])[0]?.bytes ?? null
  );
}

export const dropReportFile = (db: Db, uid: string): void => {
  if (hasReportFile(db)) db.exec("DELETE FROM report_file WHERE import_uid = ?", [uid]);
};

export function mergeReportFile(db: Db, schema: string): void {
  if (!hasReportFile(db, schema)) return;
  for (const r of db.all<{ uid: string; sha: string }>(
    `SELECT f.import_uid AS uid, f.sha FROM ${schema}.report_file f JOIN main.import i ON i.uid = f.import_uid
      WHERE i.status IN ('done', 'review') AND length(f.bytes) <= ${MAX_PDF}
        AND NOT EXISTS (SELECT 1 FROM main.report_file l WHERE l.import_uid = f.import_uid AND l.sha >= f.sha)`,
  )) {
    const bytes = db.all<{ bytes: Uint8Array }>(`SELECT bytes FROM ${schema}.report_file WHERE import_uid = ?`, [r.uid])[0]?.bytes;
    if (!bytes || !isPdf(bytes) || hexOf(sha256(bytes)) !== r.sha) continue;
    db.exec(
      `INSERT INTO report_file (import_uid, sha, bytes) VALUES (?, ?, ?)
       ON CONFLICT (import_uid) DO UPDATE SET sha = excluded.sha, bytes = excluded.bytes`,
      [r.uid, r.sha, bytes],
    );
  }
}
