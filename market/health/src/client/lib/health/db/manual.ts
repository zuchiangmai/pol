import { allowedUnits } from "../metrics/units.ts";
import { uuidv7 } from "../uuidv7.ts";
import { uuidTime } from "./batches.ts";
import { dropCitingAnswers } from "./chat.ts";
import type { Db } from "./engine.ts";
import { erase } from "./erase.ts";
import { begin, finish, HealthDbError, type ObsRow, parseMeta, type WriteResult, write } from "./write.ts";

export interface ManualEntry {
  metric: string;
  value: number | string;
  unit?: string;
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
    for (const id of before) if (id !== importId && !rowsOf(db, id).length) erase(db, id, opts);
    return { ...res, importId };
  });
}

export interface ManualKey {
  code: string;
  start_ms: number;
}

type KeptRow = Omit<ObsRow, "detail"> & { detail: string | null };

function rowsOf(db: Db, importId: number): KeptRow[] {
  const span = parseMeta(db.all<{ meta: string | null }>("SELECT meta FROM import WHERE id = ?", [importId])[0]?.meta).span ?? {};
  return Object.entries(span).flatMap(([id, [from, to]]) =>
    db
      .all<{ code: string; start_ms: number; end_ms: number | null; tz_min: number; value: number | string | null; detail: string | null }>(
        `SELECT m.code, o.start_ms, o.end_ms, o.tz_min, o.value, o.detail FROM observation o JOIN metric m ON m.id = o.metric_id
          WHERE o.metric_id = ? AND o.start_ms BETWEEN ? AND ? AND o.import_id = ?`,
        [Number(id), from, to, importId],
      )
      .map((r) => ({
        metric: r.code,
        start_ms: Number(r.start_ms),
        end_ms: r.end_ms === null ? null : Number(r.end_ms),
        tz_min: Number(r.tz_min),
        value: r.value,
        detail: r.detail,
      })),
  );
}

function ownerOf(db: Db, key: ManualKey): number {
  const row = db.all<{ import_id: number }>(
    `SELECT o.import_id FROM observation o
       JOIN metric m ON m.id = o.metric_id
       JOIN source s ON s.id = o.source_id
      WHERE m.code = ? AND o.start_ms = ? AND s.connector = ? AND s.external_id = ?`,
    [key.code, key.start_ms, MANUAL_SOURCE.connector, MANUAL_SOURCE.externalId],
  )[0];
  if (!row) throw new HealthDbError("no_row", `${key.code} ${key.start_ms}`);
  return Number(row.import_id);
}

function uidAfter(db: Db, importId: number): string {
  const old = db.all<{ uid: string }>("SELECT uid FROM import WHERE id = ?", [importId])[0]?.uid ?? "";
  const fresh = uuidv7();
  const ms = uuidTime(old);
  const seq = Number.parseInt(old.slice(15, 18), 16);
  if (ms === null || old.length !== 36 || seq >= 0xfff) return fresh;
  return `${old.slice(0, 15)}${(seq + 1).toString(16).padStart(3, "0")}${fresh.slice(18)}`;
}

export function removeManual(db: Db, key: ManualKey, opts: { now?: number } = {}): void {
  db.tx(() => {
    const importId = ownerOf(db, key);
    const others = rowsOf(db, importId).filter((r) => r.metric !== key.code || r.start_ms !== key.start_ms);
    const uid = uidAfter(db, importId);
    erase(db, importId, { ...opts, later: true });
    if (!others.length) return dropCitingAnswers(db);
    const kept = begin(db, MANUAL_SOURCE, "manual", null, { uid }).importId;
    const { rejected } = write(
      db,
      kept,
      others.map((r) => ({ ...r, detail: r.detail === null ? null : JSON.parse(r.detail) })),
    );
    if (Object.keys(rejected).length) throw new HealthDbError("rejected", JSON.stringify(rejected));
    finish(db, kept, opts);
    dropCitingAnswers(db);
  });
}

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
