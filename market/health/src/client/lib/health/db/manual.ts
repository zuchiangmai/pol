import { allowedUnits } from "../metrics/units.ts";
import type { Db } from "./engine.ts";
import { erase } from "./erase.ts";
import { begin, finish, HealthDbError, type ObsRow, parseMeta, type WriteResult, write } from "./write.ts";

export interface ManualEntry {
  metric: string;
  value: number | string;
  /** 多单位的指标必填，必须是 allowedUnits 里的一个 */
  unit?: string;
  /** 精确时刻，或只有日期（YYYY-MM-DD，当地日）。tz_min 是当地的 UTC 偏移（分钟） */
  at: { ms: number; end_ms?: number; tz_min: number } | { date: string; tz_min: number };
}

const MANUAL_SOURCE = { connector: "manual", externalId: "", name: "manual" } as const;

function localMidnight(date: string, tz_min: number): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== date) return null;
  return ms - tz_min * 60_000;
}

export function enterManual(
  db: Db,
  entries: readonly ManualEntry[],
  opts: { uid?: string; now?: number } = {},
): WriteResult & { importId: number } {
  return db.tx(() => {
    const rows: ObsRow[] = [];
    for (const e of entries) {
      const m = db.all<{ code: string; unit: string; agg: string }>("SELECT code, unit, agg FROM metric WHERE code = ?", [e.metric])[0];
      if (!m) throw new HealthDbError("no_metric", e.metric);
      const numeric = m.agg !== "none" && m.agg !== "interval";
      if (numeric && allowedUnits(m).length > 1 && !e.unit) throw new HealthDbError("unit_required", e.metric);
      if (e.unit && !allowedUnits(m).includes(e.unit)) throw new HealthDbError("unit_unknown", `${e.metric} ${e.unit}`);
      const detail: Record<string, unknown> = { raw: { value: e.value, ...(numeric ? { unit: e.unit ?? m.unit } : {}) } };
      let start_ms: number;
      let end_ms: number | undefined;
      if ("date" in e.at) {
        const ms = localMidnight(e.at.date, e.at.tz_min);
        if (ms === null) throw new HealthDbError("bad_date", e.at.date);
        start_ms = ms;
        detail.precision = "day";
      } else {
        start_ms = e.at.ms;
        end_ms = e.at.end_ms;
      }
      rows.push({ metric: e.metric, start_ms, end_ms, tz_min: e.at.tz_min, value: e.value, unit: e.unit, detail });
    }
    const before = new Set<number>();
    for (const r of rows)
      for (const o of db.all<{ import_id: number }>(
        `SELECT o.import_id FROM observation o JOIN metric m ON m.id = o.metric_id JOIN source s ON s.id = o.source_id
          WHERE m.code = ? AND o.start_ms = ? AND s.connector = ? AND s.external_id = ?`,
        [r.metric, r.start_ms, MANUAL_SOURCE.connector, MANUAL_SOURCE.externalId],
      ))
        before.add(Number(o.import_id));
    const { importId } = begin(db, MANUAL_SOURCE, "manual", null, opts.uid ? { uid: opts.uid } : {});
    const res = write(db, importId, rows);
    finish(db, importId, opts);
    for (const id of before) if (id !== importId && rowsOf(db, id) === 0) erase(db, id, opts);
    return { ...res, importId };
  });
}

/** pol: one entry the person made by hand, by its measure (metric.code) and its time. */
export interface ManualKey {
  code: string;
  start_ms: number;
}

function rowsOf(db: Db, importId: number): number {
  const span = parseMeta(db.all<{ meta: string | null }>("SELECT meta FROM import WHERE id = ?", [importId])[0]?.meta).span ?? {};
  let rows = 0;
  for (const [id, [from, to]] of Object.entries(span))
    rows += Number(
      (
        db.all<{ n: number }>("SELECT count(*) AS n FROM observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ? AND import_id = ?", [
          Number(id),
          from,
          to,
          importId,
        ])[0] as { n: number }
      ).n,
    );
  return rows;
}

function ownerOf(db: Db, key: ManualKey): { importId: number; rows: number } {
  const row = db.all<{ import_id: number }>(
    `SELECT o.import_id FROM observation o
       JOIN metric m ON m.id = o.metric_id
       JOIN source s ON s.id = o.source_id
      WHERE m.code = ? AND o.start_ms = ? AND s.connector = ? AND s.external_id = ?`,
    [key.code, key.start_ms, MANUAL_SOURCE.connector, MANUAL_SOURCE.externalId],
  )[0];
  if (!row) throw new HealthDbError("no_row", `${key.code} ${key.start_ms}`);
  const importId = Number(row.import_id);
  const rows = rowsOf(db, importId);
  return { importId, rows };
}

/**
 * pol: deletes an entry the person made by hand. Each manual save is an import of its own (enterManual), so the
 * entry goes by erasing that import: the import stays as a tombstone, and a backup merged later does not bring the
 * entry back (merge.ts). An import that holds other rows too is not erased (import_state), so nothing else goes.
 */
export function removeManual(db: Db, key: ManualKey, opts: { now?: number } = {}): void {
  db.tx(() => {
    const { importId, rows } = ownerOf(db, key);
    if (rows !== 1) throw new HealthDbError("import_state", `${rows} rows`);
    erase(db, importId, opts);
  });
}

/**
 * pol: replaces an entry the person made by hand with `entry`, in one transaction. At the same measure and time the
 * new import takes the row over (the larger uid wins); at another time the old entry is removed as removeManual does. A value
 * the database refuses changes nothing (rejected).
 */
export function editManual(db: Db, key: ManualKey, entry: ManualEntry, opts: { now?: number } = {}): WriteResult & { importId: number } {
  return db.tx(() => {
    ownerOf(db, key);
    const res = enterManual(db, [entry], opts);
    if (Object.keys(res.rejected).length) throw new HealthDbError("rejected", JSON.stringify(res.rejected));
    const at = "date" in entry.at ? localMidnight(entry.at.date, entry.at.tz_min) : entry.at.ms;
    if (entry.metric !== key.code || at !== key.start_ms) removeManual(db, key, opts);
    return res;
  });
}
