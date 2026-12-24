import { joinScopes, type Scope } from "./daily.ts";
import type { Db } from "./engine.ts";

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
