import { joinScopes, type Scope } from "./daily.ts";
import type { Db } from "./engine.ts";
import { checkRow, type MetricRow, type ObsRow } from "./write.ts";

export const LINKS = {
  whoop: { name: "WHOOP", parser: "whoop-v2" },
  oura: { name: "Oura", parser: "oura-v2" },
  withings: { name: "Withings", parser: "withings-v2" },
  polar: { name: "Polar", parser: "polar-v3" },
  wahoo: { name: "Wahoo", parser: "wahoo-v1" },
} as const;
export type LinkConnector = keyof typeof LINKS;

const REACH_MS = 2 * 86_400_000;

export function dropMoved(db: Db, scopes: readonly Scope[]): Scope[] {
  const out: Scope[] = [];
  for (const s of joinScopes(scopes)) {
    const connector = db.all<{ connector: string }>("SELECT connector FROM source WHERE id = ?", [s.sourceId])[0]?.connector ?? "";
    if (!Object.hasOwn(LINKS, connector)) continue;
    const rows = db.all<{ start_ms: number; uid: string; record: string }>(
      `SELECT o.start_ms, i.uid, json_extract(o.detail, '$.${connector}') AS record
         FROM observation o JOIN import i ON i.id = o.import_id
        WHERE o.metric_id = ? AND o.source_id = ? AND o.start_ms BETWEEN ? AND ? AND json_valid(o.detail)
          AND json_type(o.detail, '$.${connector}') = 'text'
          AND json_extract(o.detail, '$.${connector}') NOT IN ('undefined', 'null')`,
      [s.metricId, s.sourceId, s.from - REACH_MS, s.to + REACH_MS],
    );
    const newest = new Map<string, string>();
    for (const r of rows) if (r.uid > (newest.get(r.record) ?? "")) newest.set(r.record, r.uid);
    for (const r of rows) {
      if (r.uid === newest.get(r.record)) continue;
      const at = Number(r.start_ms);
      db.exec("DELETE FROM observation WHERE metric_id = ? AND start_ms = ? AND source_id = ?", [s.metricId, at, s.sourceId]);
      out.push({ ...s, from: at, to: at });
    }
  }
  return out;
}

const parsed = (detail: string): unknown => {
  try {
    return JSON.parse(detail);
  } catch {
    return null;
  }
};

interface Stored {
  code: string;
  start_ms: number;
  end_ms: number | null;
  tz_min: number;
  value: number | string | null;
  detail: string | null;
}

export function newLinkRows(db: Db, connector: LinkConnector, userId: string, rows: readonly ObsRow[]): ObsRow[] {
  const source =
    db.all<{ id: number }>("SELECT id FROM source WHERE connector = ? AND external_id = ?", [connector, userId])[0]?.id ?? null;
  const metrics = new Map(db.all<MetricRow>("SELECT id, code, unit, agg FROM metric").map((m) => [m.code, m]));
  const keyOf = (r: { code: string; start_ms: number }) => `${r.code} ${Number(r.start_ms)}`;
  const recordOf = (detail: unknown): string | null => {
    const id = detail && typeof detail === "object" ? (detail as Record<string, unknown>)[connector] : null;
    return typeof id === "string" ? id : null;
  };
  const starts = rows.filter((r) => !r.undated && Number.isFinite(r.start_ms)).map((r) => r.start_ms);
  const kept = new Map<string, Stored>();
  const held = new Map<string, number>();
  if (source !== null && starts.length) {
    const from = starts.reduce((a, b) => Math.min(a, b));
    const to = starts.reduce((a, b) => Math.max(a, b));
    for (const o of db.all<Stored>(
      `SELECT m.code, o.start_ms, o.end_ms, o.tz_min, o.value, o.detail FROM observation o JOIN metric m ON m.id = o.metric_id
        WHERE o.source_id = ? AND o.start_ms BETWEEN ? AND ?`,
      [source, from - REACH_MS, to + REACH_MS],
    )) {
      kept.set(keyOf(o), o);
      const record = o.detail ? recordOf(parsed(o.detail)) : null;
      if (record !== null) held.set(record, (held.get(record) ?? 0) + 1);
    }
  }
  const same = (r: ObsRow): boolean => {
    const m = metrics.get(r.metric);
    const o = kept.get(keyOf({ code: r.metric, start_ms: r.start_ms }));
    if (!m || !o) return false;
    const c = checkRow(m, r);
    return (
      "value" in c &&
      c.value === o.value &&
      (r.end_ms ?? null) === (o.end_ms === null ? null : Number(o.end_ms)) &&
      r.tz_min === Number(o.tz_min) &&
      (r.detail ? JSON.stringify(r.detail) : null) === o.detail
    );
  };
  const known = (r: ObsRow): boolean => {
    const m = metrics.get(r.metric);
    if (!m) return false;
    const c = checkRow(m, r);
    if ("reject" in c) return false;
    const last =
      source === null
        ? undefined
        : db.all<{ value: unknown }>("SELECT value FROM observation WHERE metric_id = ? AND source_id = ? ORDER BY start_ms DESC LIMIT 1", [
            m.id,
            source,
          ])[0];
    if (last) return last.value === c.value;
    return db.all("SELECT 1 FROM observation WHERE metric_id = ? LIMIT 1", [m.id]).length > 0;
  };
  const byRecord = new Map<string, ObsRow[]>();
  const out: ObsRow[] = [];
  for (const r of rows) {
    const record = recordOf(r.detail);
    if (record !== null) byRecord.set(record, [...(byRecord.get(record) ?? []), r]);
    else if (r.undated ? !known(r) : !same(r)) out.push(r);
  }
  for (const [record, list] of byRecord)
    if (new Set(list.map((r) => keyOf({ code: r.metric, start_ms: r.start_ms }))).size !== held.get(record) || !list.every(same))
      out.push(...list);
  return out;
}
