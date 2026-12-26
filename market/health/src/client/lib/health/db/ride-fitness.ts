import { BLOCK_S, effortsOf, type FitRide, type Point, peakOf, type RideFitness, WARM_S } from "../score/fitness/vo2max.ts";
import { DAY_MS } from "../time.ts";
import type { Db } from "./engine.ts";

const SHORTEST_MS = (WARM_S + BLOCK_S) * 1000;
const LONGEST_MS = DAY_MS;

interface Ride {
  source_id: number;
  start_ms: number;
  end_ms: number;
}

const VALUES = `FROM v_observation o JOIN metric m ON m.id = o.metric_id
 WHERE m.code = ? AND typeof(o.value) IN ('integer', 'real')`;

const worked = new WeakMap<Db, Map<string, Pick<RideFitness, "efforts" | "peak" | "hasHr">>>();

function seconds(db: Db, r: Ride, code: string): Point[] {
  return db
    .all<{ at: number; v: number }>(
      `SELECT o.start_ms AS at, o.value AS v ${VALUES} AND o.source_id = ? AND o.start_ms >= ? AND o.start_ms < ? ORDER BY o.start_ms`,
      [code, r.source_id, r.start_ms, r.end_ms],
    )
    .map((x) => [Number(x.at), Number(x.v)]);
}

function work(db: Db, r: Ride): Pick<RideFitness, "efforts" | "peak" | "hasHr"> {
  if (r.end_ms - r.start_ms > LONGEST_MS) return { efforts: [], peak: null, hasHr: true };
  const hr = seconds(db, r, "x:bike/hr_1s");
  if (!hr.length) return { efforts: [], peak: null, hasHr: false };
  const peak = peakOf(hr, r.start_ms, r.end_ms);
  if (r.end_ms - r.start_ms < SHORTEST_MS) return { efforts: [], peak, hasHr: true };
  return { efforts: effortsOf(seconds(db, r, "x:bike/power_1s"), hr, r.start_ms, r.end_ms), peak, hasHr: true };
}

function weightNear(db: Db, at: number): RideFitness["kg"] {
  const r = db.all<{ v: number; at: number }>(
    `SELECT o.value AS v, o.start_ms AS at ${VALUES} AND o.start_ms BETWEEN ? AND ? AND o.value BETWEEN 20 AND 300
      ORDER BY abs(o.start_ms - ?), o.start_ms DESC LIMIT 1`,
    ["loinc:29463-7", at - 90 * DAY_MS, at + 90 * DAY_MS, at],
  )[0];
  return r ? { value: Number(r.v), at: Number(r.at) } : null;
}

function restBefore(db: Db, at: number): number | null {
  const r = db.all<{ v: number | null }>(`SELECT avg(o.value) AS v ${VALUES} AND o.start_ms BETWEEN ? AND ?`, [
    "loinc:40443-4",
    at - 30 * DAY_MS,
    at,
  ])[0];
  return r?.v === null || r?.v === undefined ? null : Number(r.v);
}

export function rideFitness(db: Db, r: Ride): RideFitness {
  const kept = worked.get(db) ?? new Map<string, Pick<RideFitness, "efforts" | "peak" | "hasHr">>();
  worked.set(db, kept);
  const count = (code: string) =>
    db.all<{ n: number }>(`SELECT count(*) AS n ${VALUES} AND o.source_id = ? AND o.start_ms >= ? AND o.start_ms < ?`, [
      code,
      r.source_id,
      r.start_ms,
      r.end_ms,
    ])[0]?.n ?? 0;
  const key = [r.source_id, r.start_ms, r.end_ms, count("x:bike/hr_1s"), count("x:bike/power_1s")].join("|");
  const base = kept.get(key) ?? work(db, r);
  kept.set(key, base);
  return { ...base, kg: weightNear(db, r.start_ms), rest: restBefore(db, r.start_ms) };
}

export function fitBase(db: Db, at: number): Pick<RideFitness, "kg" | "rest"> {
  return { kg: weightNear(db, at), rest: restBefore(db, at) };
}

export function fitRides(db: Db, now: number): FitRide[] {
  return db
    .all<{ source_id: number; start_ms: number; end_ms: number }>(
      `SELECT o.source_id, o.start_ms, o.end_ms FROM v_observation o
         JOIN metric m ON m.id = o.metric_id JOIN source s ON s.id = o.source_id
        WHERE s.connector = 'lab' AND m.code = 'x:bike/session' AND o.end_ms IS NOT NULL AND o.start_ms > ?
        ORDER BY o.start_ms DESC`,
      [now - 455 * DAY_MS],
    )
    .map((r) => {
      const ride = { source_id: Number(r.source_id), start_ms: Number(r.start_ms), end_ms: Number(r.end_ms) };
      return { start_ms: ride.start_ms, fitness: rideFitness(db, ride) };
    });
}
