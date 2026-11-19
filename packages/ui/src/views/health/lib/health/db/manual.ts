/* 手动填写（需求 5.1、开发指导 M1 第 5 步）：来源 manual（external_id = ''），每次编辑一个批次，parser = 'manual'，无 blob。
   用户改自己的录入直接覆盖（新批次的 uid 更大，取得归属），不走 correction（库 4.6 末）。
   多单位的指标必须明确选单位：没选就整批不写，抛 unit_required。原始单位和数值写进 detail.raw。
   只有日期的写当地零点，并在 detail.precision = "day" 注明（库不变式 3）。 */
import { allowedUnits } from "../metrics/units.ts";
import type { Db } from "./engine.ts";
import { begin, finish, HealthDbError, type ObsRow, type WriteResult, write } from "./write.ts";

export interface ManualEntry {
  metric: string;
  value: number | string;
  /** 多单位的指标必填，必须是 allowedUnits 里的一个 */
  unit?: string;
  /** 精确时刻，或只有日期（YYYY-MM-DD，当地日）。tz_min 是当地的 UTC 偏移（分钟） */
  at: { ms: number; end_ms?: number; tz_min: number } | { date: string; tz_min: number };
}

export const MANUAL_SOURCE = { connector: "manual", externalId: "", name: "manual" } as const;

/** 当地日的零点（UTC 毫秒）。日期不合法返回 null。 */
export function localMidnight(date: string, tz_min: number): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== date) return null;
  return ms - tz_min * 60_000;
}

export function enterManual(db: Db, entries: readonly ManualEntry[], opts: { uid?: string; now?: number } = {}): WriteResult & { importId: number } {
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
    const { importId } = begin(db, MANUAL_SOURCE, "manual", null, opts.uid ? { uid: opts.uid } : {});
    const res = write(db, importId, rows);
    finish(db, importId, opts);
    return { ...res, importId };
  });
}
