/* daily 重建（库 5.1、5.2）：从 v_observation 算，所以已经套用更正、排除被删的点。
   日归属：instant / cumulative 按 start_ms + tz_min 的当地日；interval 按结束时刻的当地日（凌晨醒来的睡眠算醒来那天）；
   level 按时间切分，每天积分自己那一段，没有变化的日子延续前值。带 detail.comparator 的行（刪失值）一律跳过。
   instant / cumulative 只重算受影响的日（SQL 里聚合，不把行读进内存）；interval、level 是稀疏序列，整条序列重算。
   level 的最后一个值一直延续到 now（默认当前时刻）。一天内换了时区时，每一段按它自己那行的 tz_min 切日。 */
import type { Db } from "./engine.ts";

export interface Scope {
  metricId: number;
  sourceId: number;
  /** 变动行的 start_ms 范围（含）；interval、level 不看它 */
  from: number;
  to: number;
}

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** tz_min 的合法范围是 ±14 小时，所以一个当地日的行落在 [当日零点 − 14h, 次日零点 + 14h) 之内。 */
const TZ_PAD = 14 * HOUR;

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const localDay = (ms: number, tz: number): string => isoDay(ms + tz * MIN);
const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/** 不含刪失值：detail 里有 comparator 的行。 */
const NOT_CENSORED = "(detail IS NULL OR NOT json_valid(detail) OR json_extract(detail, '$.comparator') IS NULL)";

/** 一个导入写过的行所在的 (指标, 来源) 与范围，来自 import.meta.span。 */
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
  });
}

/** 全部 daily 重建（合并后用）。 */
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
  /* 前后各多算一天：重导入时 tz_min 变了，行可能从相邻的一天移过来 */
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
    /* 区间取并集，不相加：重叠的部分只算一次 */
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
  db.exec("DELETE FROM daily WHERE metric_id = ? AND source_id = ?", [s.metricId, s.sourceId]);
  const rows = db.all<{ start_ms: number; tz_min: number; value: number | null }>(
    `SELECT start_ms, tz_min, value FROM v_observation
      WHERE metric_id = ? AND source_id = ? AND (value IS NULL OR typeof(value) IN ('integer', 'real')) AND ${NOT_CENSORED} ORDER BY start_ms`,
    [s.metricId, s.sourceId],
  );
  const days = new Map<string, { sum: number; ms: number; n: number; min: number; max: number }>();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] as { start_ms: number; tz_min: number; value: number | null };
    if (r.value === null) continue; /* 从此刻起没有读数：中断前一个值的延续 */
    const t0 = Number(r.start_ms);
    const t1 = i + 1 < rows.length ? Number((rows[i + 1] as { start_ms: number }).start_ms) : now;
    const tz = Number(r.tz_min);
    const v = Number(r.value);
    let cur = t0;
    while (cur < t1) {
      /* 当地次日零点 */
      const next = (Math.floor((cur + tz * MIN) / DAY) + 1) * DAY - tz * MIN;
      const end = Math.min(t1, next);
      const day = localDay(cur, tz);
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
