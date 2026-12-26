import { type BikeRide, type BikeSeries, normalizedPower } from "../lab/bike.ts";
import { type DynamoMode, type DynamoSide, type DynamoTest, repsOf, secondsOf } from "../lab/dynamo.ts";
import type { Db } from "./engine.ts";
import { num } from "./latest.ts";
import { rideFitness } from "./ride-fitness.ts";

export interface BodyScan {
  start_ms: number;
  tz_min: number;
  device: string;
  values: Record<string, number | string | null>;
}

export interface FdTrial {
  uid: string;
  start_ms: number;
  tz_min: number;
  device: string;
  test: string;
  values: Record<string, number | string | null>;
}

function sideOf(detail: unknown): DynamoSide | null {
  if (typeof detail !== "string") return null;
  try {
    const side = (JSON.parse(detail) as { s?: unknown }).s;
    return side === "left" || side === "right" ? side : null;
  } catch {
    return null;
  }
}

const seriesOf = (db: Db, r: { source_id: number; start_ms: number; end_ms: number }, code: string): [number, number][] =>
  db
    .all<{ t: number; v: unknown }>(
      `SELECT o.start_ms AS t, o.value AS v FROM v_observation o JOIN metric m ON m.id = o.metric_id
        WHERE m.code = ? AND o.source_id = ? AND o.start_ms >= ? AND o.start_ms < ? ORDER BY o.start_ms`,
      [code, r.source_id, r.start_ms, r.end_ms],
    )
    .filter((x) => x.v !== null)
    .map((x) => [num(x.t), num(x.v)]);

export function bodyScans(db: Db): BodyScan[] {
  const rows = db.all<{
    source_id: number;
    start_ms: number;
    tz_min: number;
    device: string;
    code: string;
    value: number | string | null;
  }>(
    `WITH k AS (
       SELECT DISTINCT o2.source_id, o2.start_ms
         FROM metric m2 CROSS JOIN v_observation o2 ON o2.metric_id = m2.id
        WHERE m2.code LIKE 'x:seca/%')
     SELECT o.source_id, o.start_ms, o.tz_min, s.external_id AS device, m.code, o.value
       FROM k
      CROSS JOIN metric m
      CROSS JOIN v_observation o ON o.metric_id = m.id AND o.start_ms = k.start_ms AND o.source_id = k.source_id
       JOIN source s ON s.id = o.source_id
      WHERE s.connector = 'lab'
      ORDER BY o.start_ms DESC, o.source_id`,
  );
  const out: BodyScan[] = [];
  const at = new Map<string, BodyScan>();
  for (const r of rows) {
    const key = `${r.source_id}|${r.start_ms}`;
    let scan = at.get(key);
    if (!scan) {
      scan = { start_ms: num(r.start_ms), tz_min: num(r.tz_min), device: r.device, values: {} };
      at.set(key, scan);
      out.push(scan);
    }
    const v: unknown = r.value;
    scan.values[r.code] = typeof v === "bigint" ? Number(v) : (v as number | string | null);
  }
  return out;
}
export function fdTrials(db: Db): FdTrial[] {
  const rows = db.all<{
    uid: string;
    source_id: number;
    start_ms: number;
    tz_min: number;
    device: string;
    code: string;
    value: number | string | null;
  }>(
    `SELECT i.uid, o.source_id, o.start_ms, o.tz_min, s.external_id AS device, m.code, o.value
       FROM metric m
      CROSS JOIN v_observation o ON o.metric_id = m.id
       JOIN source s ON s.id = o.source_id
       JOIN import i ON i.id = o.import_id
      WHERE s.connector = 'lab' AND m.code LIKE 'x:fd/%'
      ORDER BY o.start_ms DESC, o.source_id`,
  );
  const out: FdTrial[] = [];
  const at = new Map<string, FdTrial>();
  for (const r of rows) {
    const test = r.code.split("/")[1] ?? "";
    const key = `${r.source_id}|${r.start_ms}|${test}`;
    let tr = at.get(key);
    if (!tr) {
      tr = { uid: r.uid, start_ms: num(r.start_ms), tz_min: num(r.tz_min), device: r.device, test, values: {} };
      at.set(key, tr);
      out.push(tr);
    }
    const v: unknown = r.value;
    tr.values[r.code] = typeof v === "bigint" ? Number(v) : (v as number | string | null);
  }
  return out;
}
export function bikeRides(db: Db): BikeRide[] {
  const rides = db.all<{ uid: string; source_id: number; device: string; start_ms: number; end_ms: number; tz_min: number }>(
    `SELECT i.uid, o.source_id, s.external_id AS device, o.start_ms, o.end_ms, o.tz_min
       FROM v_observation o
       JOIN metric m ON m.id = o.metric_id
       JOIN source s ON s.id = o.source_id
       JOIN import i ON i.id = o.import_id
      WHERE s.connector = 'lab' AND m.code = 'x:bike/session' AND o.end_ms IS NOT NULL
      ORDER BY o.start_ms DESC, o.source_id`,
  );
  return rides.map((r) => {
    const ride = { source_id: num(r.source_id), start_ms: num(r.start_ms), end_ms: num(r.end_ms) };
    const values: Record<string, number | null> = {};
    for (const v of db.all<{ code: string; value: unknown }>(
      `SELECT m.code, o.value FROM metric m CROSS JOIN v_observation o ON o.metric_id = m.id
        WHERE o.source_id = ? AND o.start_ms = ? AND m.code LIKE 'x:bike/%' AND m.code NOT LIKE '%\\_1s' ESCAPE '\\'`,
      [ride.source_id, ride.start_ms],
    ))
      values[v.code] = v.value === null ? null : num(v.value);
    const power = seriesOf(db, ride, "x:bike/power_1s").map(([, v]) => v);
    return {
      ...ride,
      uid: r.uid,
      device: r.device,
      tz_min: num(r.tz_min),
      values,
      np: normalizedPower(power),
      fitness: rideFitness(db, ride),
    };
  });
}
export function dynamoTests(db: Db): DynamoTest[] {
  const tests = db.all<{
    uid: string;
    source_id: number;
    device: string;
    start_ms: number;
    end_ms: number;
    tz_min: number;
    detail: unknown;
  }>(
    `SELECT i.uid, o.source_id, s.external_id AS device, o.start_ms, o.end_ms, o.tz_min, o.detail
       FROM v_observation o
       JOIN metric m ON m.id = o.metric_id
       JOIN source s ON s.id = o.source_id
       JOIN import i ON i.id = o.import_id
      WHERE s.connector = 'lab' AND m.code = 'x:dynamo/session' AND o.end_ms IS NOT NULL
      ORDER BY o.start_ms DESC, o.source_id`,
  );
  return tests.map((r) => {
    const test = { source_id: num(r.source_id), start_ms: num(r.start_ms), end_ms: num(r.end_ms) };
    const one = new Map<string, unknown>();
    for (const v of db.all<{ code: string; value: unknown }>(
      `SELECT m.code, o.value FROM metric m CROSS JOIN v_observation o ON o.metric_id = m.id
        WHERE o.source_id = ? AND o.start_ms = ? AND m.code IN ('x:dynamo/movement', 'x:dynamo/force_max', 'x:dynamo/rom_max', 'x:dynamo/bad_s')`,
      [test.source_id, test.start_ms],
    ))
      one.set(v.code, v.value);
    const mode: DynamoMode | null = one.has("x:dynamo/force_max") ? "force" : one.has("x:dynamo/rom_max") ? "rom" : null;
    const best = mode ? one.get(`x:dynamo/${mode}_max`) : null;
    const movement = one.get("x:dynamo/movement");
    const points = mode ? seriesOf(db, test, `x:dynamo/${mode}_5hz`) : [];
    return {
      ...test,
      uid: r.uid,
      device: r.device,
      tz_min: num(r.tz_min),
      side: sideOf(r.detail),
      movement: typeof movement === "string" ? movement : null,
      mode,
      best: best === null || best === undefined ? null : num(best),
      bad_s: one.has("x:dynamo/bad_s") ? num(one.get("x:dynamo/bad_s")) : 0,
      reps: mode ? repsOf(mode, secondsOf(test.start_ms, points)).reps.length : 0,
    };
  });
}
export function dynamoSeries(db: Db, a: { source_id: number; start_ms: number; end_ms: number; mode: DynamoMode }): [number, number][] {
  return seriesOf(db, a, `x:dynamo/${a.mode}_5hz`);
}
export function bikeSeries(db: Db, a: { source_id: number; start_ms: number }): BikeSeries | null {
  const end = db.all<{ end_ms: number }>(
    `SELECT o.end_ms FROM v_observation o JOIN metric m ON m.id = o.metric_id
      WHERE m.code = 'x:bike/session' AND o.source_id = ? AND o.start_ms = ? AND o.end_ms IS NOT NULL`,
    [a.source_id, a.start_ms],
  )[0];
  if (!end) return null;
  const ride = { source_id: a.source_id, start_ms: a.start_ms, end_ms: num(end.end_ms) };
  return {
    power: seriesOf(db, ride, "x:bike/power_1s"),
    cadence: seriesOf(db, ride, "x:bike/cadence_1s"),
    hr: seriesOf(db, ride, "x:bike/hr_1s"),
  };
}
