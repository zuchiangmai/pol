import { SIDE_PRIORITY } from "../metrics/bed.ts";
import { localDay } from "../score/sleep/clock.ts";
import type { Db } from "./engine.ts";
import { latestBedHeart } from "./sleep-night.ts";
import { parseMeta } from "./write.ts";

export interface LatestRow {
  code: string;
  name: string;
  unit: string;
  agg: string;
  start_ms: number;
  end_ms: number | null;
  tz_min: number;
  value: number | string | null;
  corrected: boolean;
  connector: string;
  externalId: string;
  sourceName: string;
  by?: string;
  cmp?: "<" | ">" | "<=" | ">=";
  raw?: { value: number | string; unit?: string };
  summed?: true;
}

export const num = (v: unknown): number => Number(v);

function comparatorOf(detail: unknown): "<" | ">" | "<=" | ">=" | undefined {
  if (typeof detail !== "string") return undefined;
  try {
    const c = (JSON.parse(detail) as { comparator?: unknown }).comparator;
    return c === "<" || c === ">" || c === "<=" || c === ">=" ? c : undefined;
  } catch {
    return undefined;
  }
}

function rawOf(detail: unknown): LatestRow["raw"] {
  if (typeof detail !== "string") return undefined;
  try {
    const raw = (JSON.parse(detail) as { raw?: { value?: unknown; unit?: unknown } }).raw;
    if (!raw || (typeof raw.value !== "number" && typeof raw.value !== "string")) return undefined;
    return { value: raw.value, ...(typeof raw.unit === "string" ? { unit: raw.unit } : {}) };
  } catch {
    return undefined;
  }
}

interface ObsWithSource {
  code: string;
  name: string;
  unit: string;
  agg: string;
  start_ms: number;
  end_ms: number | null;
  tz_min: number;
  value: number | string | null;
  corrected: number;
  connector: string;
  external_id: string;
  source_name: string;
  import_meta: string | null;
  detail: string | null;
}

interface DayTotal {
  sum: number;
  connector: string;
  external_id: string;
  source_name: string;
}

function rowOf(r: ObsWithSource): LatestRow {
  const by = r.connector === "staff" ? (parseMeta(r.import_meta) as { by?: string }).by : undefined;
  const cmp = r.corrected ? undefined : comparatorOf(r.detail);
  const raw = r.connector === "manual" && !r.corrected ? rawOf(r.detail) : undefined;
  return {
    code: r.code,
    name: r.name,
    unit: r.unit,
    agg: r.agg,
    start_ms: num(r.start_ms),
    end_ms: r.end_ms === null ? null : num(r.end_ms),
    tz_min: num(r.tz_min),
    value: r.value,
    corrected: !!r.corrected,
    connector: r.connector,
    externalId: r.external_id,
    sourceName: r.source_name,
    ...(by ? { by } : {}),
    ...(cmp ? { cmp } : {}),
    ...(raw ? { raw } : {}),
  };
}

const bare = ({ cmp: _cmp, raw: _raw, ...r }: LatestRow): LatestRow => r;

export const HISTORY_MAX = 200;

export function latestRows(db: Db): LatestRow[] {
  const out: LatestRow[] = [];
  const shown = `(m.agg <> 'level' OR o.value IS NOT NULL OR o.detail IS NOT NULL) AND NOT (s.connector = 'room' AND instr(s.external_id, '/') > 0 AND s.priority >= ${SIDE_PRIORITY})`;
  const top = db.prepare(
    `SELECT o.start_ms AS ms FROM v_observation o JOIN source s ON s.id = o.source_id JOIN metric m ON m.id = o.metric_id WHERE o.metric_id = ? AND ${shown} ORDER BY o.start_ms DESC LIMIT 1`,
  );
  const pick = db.prepare(
    `SELECT m.code, m.name, m.unit, m.agg, o.start_ms, o.end_ms, o.tz_min, o.value, o.corrected,
            s.connector, s.external_id, s.name AS source_name, i.meta AS import_meta, o.detail
       FROM v_observation o
       JOIN metric m ON m.id = o.metric_id
       JOIN source s ON s.id = o.source_id
       JOIN import i ON i.id = o.import_id
      WHERE o.metric_id = ? AND o.start_ms = ? AND ${shown}
      ORDER BY s.priority, o.source_id LIMIT 1`,
  );
  const total = db.prepare(
    `SELECT d.sum, s.connector, s.external_id, s.name AS source_name
       FROM v_daily d JOIN source s ON s.id = d.source_id
      WHERE d.metric_id = ? AND d.day = ? AND d.sum IS NOT NULL`,
  );
  try {
    for (const id of db.all<{ id: number }>("SELECT id FROM metric").map((r) => num(r.id))) {
      const ms = top.all<{ ms: number | null }>([id])[0]?.ms;
      if (ms === null || ms === undefined) continue;
      const r = pick.all<ObsWithSource>([id, ms])[0];
      if (!r) continue;
      const day =
        r.agg === "cumulative" && r.connector !== "lab"
          ? total.all<DayTotal>([id, localDay(num(r.start_ms), num(r.tz_min))])[0]
          : undefined;
      const summed = day && num(day.sum) !== r.value ? day : null;
      out.push(
        summed
          ? {
              ...bare(rowOf(r)),
              value: num(summed.sum),
              corrected: false,
              connector: summed.connector,
              externalId: summed.external_id,
              sourceName: summed.source_name,
              summed: true as const,
            }
          : rowOf(r),
      );
    }
    const own = out.findIndex((r) => r.code === "loinc:8867-4");
    const bed = latestBedHeart(db, own < 0 ? null : num(out[own]?.start_ms));
    if (bed)
      out.splice(own < 0 ? out.length : own, own < 0 ? 0 : 1, {
        code: "loinc:8867-4",
        name: bed.name,
        unit: bed.unit,
        agg: bed.agg,
        start_ms: bed.start_ms,
        end_ms: null,
        tz_min: bed.tz_min,
        value: bed.value,
        corrected: false,
        connector: "room",
        externalId: bed.external_id,
        sourceName: bed.source_name,
      });
  } finally {
    top.finalize();
    pick.finalize();
    total.finalize();
  }
  return out;
}

export function historyRows(db: Db, a: { codes: string[] }): LatestRow[] {
  const read = db.prepare(
    `SELECT m.code, m.name, m.unit, m.agg, o.start_ms, o.end_ms, o.tz_min, o.value, o.corrected,
            s.connector, s.external_id, s.name AS source_name, i.meta AS import_meta, o.detail
       FROM v_observation o
       JOIN metric m ON m.id = o.metric_id
       JOIN source s ON s.id = o.source_id
       JOIN import i ON i.id = o.import_id
      WHERE o.metric_id = (SELECT id FROM metric WHERE code = ?) AND o.value IS NOT NULL
      ORDER BY o.start_ms DESC, s.priority, o.source_id`,
  );
  try {
    return a.codes.flatMap((code) => {
      const out: LatestRow[] = [];
      for (const r of read.all<ObsWithSource>([code])) {
        if (out.at(-1)?.start_ms === num(r.start_ms)) continue;
        if (out.length === HISTORY_MAX) break;
        out.push(rowOf(r));
      }
      return out;
    });
  } finally {
    read.finalize();
  }
}
