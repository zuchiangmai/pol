import type { Db } from "./engine.ts";

export interface DayValue {
  code: string;
  day: string;
  value: number;
}

export function recentDays(db: Db, a: { codes: readonly string[]; from: string; to: string }): DayValue[] {
  return a.codes.flatMap((code) => {
    const metric = db.all<{ id: number; agg: string }>("SELECT id, agg FROM metric WHERE code = ?", [code])[0];
    if (!metric) return [];
    return db
      .all<{ day: string; sum: number; n: number }>(
        "SELECT day, sum, n FROM v_daily WHERE metric_id = ? AND day BETWEEN ? AND ? AND sum IS NOT NULL AND n > 0 ORDER BY day",
        [Number(metric.id), a.from, a.to],
      )
      .map((r) => ({ code, day: r.day, value: metric.agg === "cumulative" ? Number(r.sum) : Number(r.sum) / Number(r.n) }));
  });
}
