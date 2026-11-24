/* 用户更正层（库 4.6）：覆盖层，从不改写 observation。每个点只留一条，谁留下由确定性裁决定（CORRECTION_WINS），
   结果与到达顺序无关：at 大者胜；at 相同时比值，值大者胜，NULL（删除）比任何值都小，所以同 at 时有值的更正胜过删除。
   值的次序用 SQLite 自己的全序：NULL < 数字（按数值，精确）< 文本（BINARY，即 UTF-8 字节序），在 SQL 里比，不经 JS 的数字，
   与本机、区域设置无关，也不像「JSON 文本再比」那样丢 15 位有效数字之外的差别。同一个指标的值类型固定，所以实际只比数字或只比文本。
   value 为 NULL 表示删除该观测。at 是 bigint，读出时用 CAST(… AS TEXT) 再转，避免精度丢失。 */
import { rebuildDaily } from "./daily.ts";
import type { Db } from "./engine.ts";
import { atFromJson, Hlc } from "./hlc.ts";
import { HealthDbError } from "./write.ts";

export interface CorrectionKey {
  metricId: number;
  sourceId: number;
  start_ms: number;
}

export interface Correction extends CorrectionKey {
  at: bigint;
  value: number | string | null;
}

/** 重启后从库里最大的 at 接着走，所以回拨时钟也不会发出比已有更小的 at。 */
export function hlcFromDb(db: Db, now?: () => number): Hlc {
  const row = db.all<{ at: string | null }>("SELECT CAST(max(at) AS TEXT) AS at FROM correction")[0];
  return new Hlc({ ...(now === undefined ? {} : { now }), last: row?.at ? atFromJson(row.at) : 0n });
}

/** UPSERT 的 WHERE：新来的（excluded）胜过现有的（correction）。putCorrection 和跨库合并（merge.ts）共用这一条。
    pol (R12): at and value equal (5 IS 5.0), the larger typeof wins, so 5 and 5.0 don't stay apart on two devices. */
export const CORRECTION_WINS = `(excluded.at > correction.at
  OR (excluded.at = correction.at AND excluded.value IS NOT NULL AND (correction.value IS NULL OR excluded.value > correction.value))
  OR (excluded.at = correction.at AND excluded.value IS correction.value AND typeof(excluded.value) > typeof(correction.value)))`;

const UPSERT = `INSERT INTO correction (metric_id, source_id, start_ms, at, value) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (metric_id, source_id, start_ms) DO UPDATE SET at = excluded.at, value = excluded.value WHERE ${CORRECTION_WINS}`;

/** 写入一条更正（本地发出的或别的设备来的）。返回是否生效（输了裁决、或与现有的完全相同就不生效）。 */
export function putCorrection(db: Db, c: Correction, opts: { now?: number } = {}): boolean {
  return db.tx(() => {
    const m = db.all<{ agg: string }>("SELECT agg FROM metric WHERE id = ?", [c.metricId])[0];
    if (!m) throw new HealthDbError("no_metric", String(c.metricId));
    const v = c.value;
    const ok =
      v === null ||
      (m.agg === "none"
        ? typeof v === "string"
        : m.agg !== "interval" && typeof v === "number" && Number.isFinite(v) && !(Number.isInteger(v) && !Number.isSafeInteger(v)));
    if (!ok) throw new HealthDbError("bad_value");
    const read = () =>
      db.all<{ at: string; value: number | string | null }>(
        "SELECT CAST(at AS TEXT) AS at, value FROM correction WHERE metric_id = ? AND source_id = ? AND start_ms = ?",
        [c.metricId, c.sourceId, c.start_ms],
      )[0];
    const before = read();
    db.exec(UPSERT, [c.metricId, c.sourceId, c.start_ms, c.at, v]);
    const after = read() as { at: string; value: number | string | null };
    const applied = after.at === c.at.toString() && after.value === v && (before?.at !== after.at || before.value !== after.value);
    if (applied) rebuildDaily(db, [{ metricId: c.metricId, sourceId: c.sourceId, from: c.start_ms, to: c.start_ms }], opts);
    return applied;
  });
}

/** 用户改（或删，value = null）一个点。at 由本机的 HLC 给出。 */
export function correct(db: Db, hlc: Hlc, key: CorrectionKey, value: number | string | null, opts: { now?: number } = {}): bigint {
  const at = hlc.next();
  putCorrection(db, { ...key, at, value }, opts);
  return at;
}

export function readCorrections(db: Db): Correction[] {
  return db
    .all<{ metric_id: number; source_id: number; start_ms: number; at: string; value: number | string | null }>(
      "SELECT metric_id, source_id, start_ms, CAST(at AS TEXT) AS at, value FROM correction ORDER BY metric_id, source_id, start_ms",
    )
    .map((r) => ({
      metricId: Number(r.metric_id),
      sourceId: Number(r.source_id),
      start_ms: Number(r.start_ms),
      at: atFromJson(r.at),
      value: r.value,
    }));
}
