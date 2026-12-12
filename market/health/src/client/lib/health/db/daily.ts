import type { Db } from "./engine.ts";
import { rebuildSleepScopes } from "./sleep-night.ts";

export interface Scope {
  metricId: number;
  sourceId: number;
  from: number;
  to: number;
}

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const TZ_PAD = 14 * HOUR;

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const localDay = (ms: number, tz: number): string => isoDay(ms + tz * MIN);
const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`);

const NOT_CENSORED = "(detail IS NULL OR NOT json_valid(detail) OR json_extract(detail, '$.comparator') IS NULL)";

export function scopesOfImport(db: Db, importId: number): Scope[] {
  const imp = db.all<{ source_id: number; meta: string | null }>("SELECT source_id, meta FROM import WHERE id = ?", [importId])[0];
  const span = imp?.meta ? (JSON.parse(imp.meta).span as Record<string, [number, number]> | undefined) : undefined;
  if (!imp || !span) return [];
  return Object.entries(span).map(([id, [from, to]]) => ({ metricId: Number(id), sourceId: Number(imp.source_id), from, to }));
}

export function rebuildDaily(db: Db, scopes: readonly Scope[], opts: { now?: number } = {}): void {
  if (!scopes.length) return;
  const merged = new Map<string, Scope>();
  for (const s of scopes) {
    const key = `${s.metricId}:${s.sourceId}`;
    const cur = merged.get(key);
    merged.set(key, cur ? { ...cur, from: Math.min(cur.from, s.from), to: Math.max(cur.to, s.to) } : { ...s });
  }
  db.tx(() => {
    for (const s of merged.values()) {
      const agg = db.all<{ agg: string }>("SELECT agg FROM metric WHERE id = ?", [s.metricId])[0]?.agg;
      if (agg === "instant" || agg === "cumulative") rebuildWindow(db, s);
      else if (agg === "interval") rebuildIntervals(db, s);
      else if (agg === "level") rebuildLevel(db, s, opts.now ?? Date.now());
    }
    rebuildSleepScopes(db, [...merged.values()]);
  });
}

export function rebuildAllDaily(db: Db, opts: { now?: number } = {}): void {
  db.exec("DELETE FROM daily");
  const pairs = db.all<{ metric_id: number; source_id: number; lo: number; hi: number }>(
    "SELECT metric_id, source_id, min(start_ms) AS lo, max(start_ms) AS hi FROM observation GROUP BY metric_id, source_id",
  );
  rebuildDaily(
    db,
    pairs.map((p) => ({ metricId: Number(p.metric_id), sourceId: Number(p.source_id), from: Number(p.lo), to: Number(p.hi) })),
    opts,
  );
}

function rebuildWindow(db: Db, s: Scope): void {
  const lo = isoDay(s.from - TZ_PAD - DAY);
  const hi = isoDay(s.to + TZ_PAD + DAY);
  const a = dayStart(lo) - TZ_PAD;
  const b = dayStart(hi) + DAY + TZ_PAD;
  db.exec("DELETE FROM daily WHERE metric_id = ? AND source_id = ? AND day BETWEEN ? AND ?", [s.metricId, s.sourceId, lo, hi]);
  db.exec(
    `INSERT INTO daily (metric_id, day, source_id, n, sum, min, max, seconds)
     SELECT metric_id, day, source_id, count(*), sum(value), min(value), max(value), NULL
       FROM (SELECT metric_id, source_id, value, strftime('%Y-%m-%d', (start_ms + tz_min * 60000) / 1000, 'unixepoch') AS day
               FROM v_observation
              WHERE metric_id = ? AND source_id = ? AND start_ms >= ? AND start_ms < ?
                AND typeof(value) IN ('integer', 'real') AND ${NOT_CENSORED})
      WHERE day BETWEEN ? AND ?
      GROUP BY metric_id, source_id, day`,
    [s.metricId, s.sourceId, a, b, lo, hi],
  );
}

function rebuildIntervals(db: Db, s: Scope): void {
  db.exec("DELETE FROM daily WHERE metric_id = ? AND source_id = ?", [s.metricId, s.sourceId]);
  const rows = db.all<{ start_ms: number; end_ms: number; tz_min: number }>(
    `SELECT start_ms, end_ms, tz_min FROM v_observation
      WHERE metric_id = ? AND source_id = ? AND end_ms IS NOT NULL AND ${NOT_CENSORED} ORDER BY start_ms`,
    [s.metricId, s.sourceId],
  );
  const days = new Map<string, Array<[number, number]>>();
  for (const r of rows) {
    const d = localDay(Number(r.end_ms), Number(r.tz_min));
    const list = days.get(d) ?? [];
    list.push([Number(r.start_ms), Number(r.end_ms)]);
    days.set(d, list);
  }
  for (const [day, list] of days) {
    let total = 0;
    let curStart = -1;
    let curEnd = -1;
    for (const [a, b] of list) {
      if (curEnd < 0 || a > curEnd) {
        if (curEnd >= 0) total += curEnd - curStart;
        curStart = a;
        curEnd = b;
      } else if (b > curEnd) curEnd = b;
    }
    total += curEnd - curStart;
    insert(db, s, day, list.length, null, null, null, Math.round(total / 1000));
  }
}

function rebuildLevel(db: Db, s: Scope, now: number): void {
  const where = `metric_id = ? AND source_id = ? AND (value IS NULL OR typeof(value) IN ('integer', 'real')) AND ${NOT_CENSORED}`;
  const before = (t: number): number | null => {
    const r = db.all<{ start_ms: number }>(
      `SELECT start_ms FROM v_observation WHERE ${where} AND start_ms < ? ORDER BY start_ms DESC LIMIT 1`,
      [s.metricId, s.sourceId, t],
    )[0];
    return r ? Number(r.start_ms) : null;
  };
  const lo = isoDay((before(s.from) ?? s.from) - TZ_PAD - DAY);
  const base = before(dayStart(lo) - TZ_PAD + 1) ?? Number.MIN_SAFE_INTEGER;
  db.exec("DELETE FROM daily WHERE metric_id = ? AND source_id = ? AND day >= ?", [s.metricId, s.sourceId, lo]);
  const rows = db.all<{ start_ms: number; tz_min: number; value: number | null }>(
    `SELECT start_ms, tz_min, value FROM v_observation WHERE ${where} AND start_ms >= ? ORDER BY start_ms`,
    [s.metricId, s.sourceId, base],
  );
  const days = new Map<string, { sum: number; ms: number; n: number; min: number; max: number }>();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] as { start_ms: number; tz_min: number; value: number | null };
    if (r.value === null) continue;
    const t0 = Number(r.start_ms);
    const t1 = i + 1 < rows.length ? Number((rows[i + 1] as { start_ms: number }).start_ms) : now;
    const tz = Number(r.tz_min);
    const v = Number(r.value);
    let cur = t0;
    while (cur < t1) {
      const next = (Math.floor((cur + tz * MIN) / DAY) + 1) * DAY - tz * MIN;
      const end = Math.min(t1, next);
      const day = localDay(cur, tz);
      if (day < lo) {
        cur = end;
        continue;
      }
      const d = days.get(day) ?? { sum: 0, ms: 0, n: 0, min: v, max: v };
      d.sum += (v * (end - cur)) / 1000;
      d.ms += end - cur;
      d.n += 1;
      d.min = Math.min(d.min, v);
      d.max = Math.max(d.max, v);
      days.set(day, d);
      cur = end;
    }
  }
  for (const [day, d] of days) insert(db, s, day, d.n, d.sum, d.min, d.max, Math.round(d.ms / 1000));
}

function insert(
  db: Db,
  s: Scope,
  day: string,
  n: number,
  sum: number | null,
  min: number | null,
  max: number | null,
  seconds: number,
): void {
  db.exec("INSERT INTO daily (metric_id, day, source_id, n, sum, min, max, seconds) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
    s.metricId,
    day,
    s.sourceId,
    n,
    sum,
    min,
    max,
    seconds,
  ]);
}
