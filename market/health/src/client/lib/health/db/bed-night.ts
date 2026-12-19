import { SIDE_PRIORITY } from "../metrics/bed.ts";
import type { Night } from "../score/sleep/night.ts";
import type { Db } from "./engine.ts";

export type BedSide = "left" | "right";

export interface BedResult {
  code: string;
  day: string;
  value: number;
  at: number;
  sourceId: number;
  externalId: string;
}

const HEART = "loinc:8867-4";
const LOWEST = "x:daily_sleep_lowest_heart_rate";
const NIGHTLY = [
  "x:daily_sleep_avg_hrv",
  "x:daily_sleep_respiratory_rate",
  "x:bed_sleep_fitness_score",
  "x:bed_sleep_quality_score",
  "x:bed_sleep_routine_score",
] as const;
const ENOUGH_BEATS = 10;
const DAY_MS = 86_400_000;
const TZ_PAD_MS = 14 * 3_600_000;

const roomOf = (externalId: string): string => externalId.split("/")[0] ?? externalId;
export const bedSideOf = (externalId: string): BedSide | null => {
  const end = externalId.split("/")[1]?.replace(/^bed-/, "");
  return end === "left" || end === "right" ? end : null;
};

export function bedSources(db: Db): Map<number, string> {
  return new Map(
    db
      .all<{ id: number; external_id: string }>("SELECT id, external_id FROM source WHERE connector = 'room'")
      .map((r) => [Number(r.id), r.external_id]),
  );
}

function heartOf(db: Db, sourceIds: readonly number[], n: Pick<Night, "start" | "end">): { avg: number; min: number } | null {
  if (!sourceIds.length) return null;
  const r = db.all<{ n: number; avg: number | null; min: number | null }>(
    `SELECT count(*) AS n, avg(o.value) AS avg, min(o.value) AS min FROM v_observation o JOIN metric m ON m.id = o.metric_id
      WHERE m.code = ? AND o.source_id IN (${sourceIds.map(() => "?").join(", ")}) AND o.start_ms BETWEEN ? AND ?
        AND typeof(o.value) IN ('integer', 'real')`,
    [HEART, ...sourceIds, n.start, n.end],
  )[0];
  return r && Number(r.n) >= ENOUGH_BEATS && r.avg !== null && r.min !== null ? { avg: Number(r.avg), min: Number(r.min) } : null;
}

export function bedResults(db: Db, nights: readonly Night[], from: string, to: string): BedResult[] {
  const sources = bedSources(db);
  if (!sources.size) return [];
  const latest = new Map<string, BedResult>();
  for (const r of db.all<{ code: string; source_id: number; start_ms: number; tz_min: number; value: number }>(
    `SELECT m.code, o.source_id, o.start_ms, o.tz_min, o.value FROM v_observation o JOIN metric m ON m.id = o.metric_id
      WHERE m.code IN (${NIGHTLY.map(() => "?").join(", ")}) AND o.source_id IN (${[...sources.keys()].map(() => "?").join(", ")})
        AND o.start_ms BETWEEN ? AND ? AND typeof(o.value) IN ('integer', 'real') ORDER BY o.start_ms`,
    [...NIGHTLY, ...sources.keys(), Date.parse(`${from}T00:00:00Z`) - TZ_PAD_MS, Date.parse(`${to}T00:00:00Z`) + DAY_MS + TZ_PAD_MS],
  )) {
    const at = Number(r.start_ms);
    const day = new Date(at + Number(r.tz_min) * 60_000).toISOString().slice(0, 10);
    const sourceId = Number(r.source_id);
    if (day < from || day > to) continue;
    latest.set(`${r.code} ${sourceId} ${day}`, {
      code: r.code,
      day,
      value: Number(r.value),
      at,
      sourceId,
      externalId: sources.get(sourceId) ?? "",
    });
  }
  const out = [...latest.values()];
  for (const n of nights) {
    const externalId = sources.get(n.sourceId);
    if (externalId === undefined || n.day < from || n.day > to) continue;
    const side = bedSideOf(externalId);
    const vitals = `${roomOf(externalId)}/bed${side ? `-${side}` : ""}`;
    const heart = heartOf(
      db,
      [...sources].filter(([, e]) => e === vitals).map(([id]) => id),
      n,
    );
    if (!heart) continue;
    const base = { day: n.day, at: n.end, sourceId: n.sourceId, externalId };
    out.push({ ...base, code: HEART, value: heart.avg }, { ...base, code: LOWEST, value: heart.min });
  }
  return out.sort((a, b) => a.at - b.at);
}

export function bedOwner(
  db: Db,
  nights: readonly Night[],
  results: readonly Pick<BedResult, "externalId" | "day">[],
): (externalId: string, day: string) => boolean {
  const sources = bedSources(db);
  const first = new Map<string, Set<BedSide>>();
  for (const r of db.all<{ external_id: string }>(
    "SELECT external_id FROM source WHERE connector = 'room' AND priority < ? AND instr(external_id, '/') > 0",
    [SIDE_PRIORITY],
  )) {
    const side = bedSideOf(r.external_id);
    if (side) first.set(roomOf(r.external_id), (first.get(roomOf(r.external_id)) ?? new Set()).add(side));
  }
  const seen = (list: readonly { externalId: string; day: string }[]) => {
    const by = new Map<string, Set<BedSide>>();
    for (const { externalId, day } of list) {
      const side = bedSideOf(externalId);
      const key = `${roomOf(externalId)} ${day}`;
      if (side) by.set(key, (by.get(key) ?? new Set()).add(side));
    }
    return by;
  };
  const slept = seen(nights.flatMap((n) => [{ externalId: sources.get(n.sourceId) ?? "", day: n.day }]));
  const measured = seen(results);
  return (externalId, day) => {
    const side = bedSideOf(externalId);
    if (!side) return true;
    const room = roomOf(externalId);
    const chosen = first.get(room);
    if (chosen?.size === 1) return chosen.has(side);
    const sides = slept.get(`${room} ${day}`) ?? measured.get(`${room} ${day}`);
    return sides?.size === 1 && sides.has(side);
  };
}
