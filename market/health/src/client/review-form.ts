/* 待确认：逐行指定指标和单位，纯函数。结果文件里不认得的指标或单位整份先进待审（协议 2.3 第 4 步），
   用户在这里把每一行对上指标、选好单位，或者略过这一行，之后才写入、才可见。 */

import type { MetricHit } from "./db/handlers.ts";
import type { ResultCandidates, ResultLine } from "./lib/health/db/ingest.ts";
import { checkRow, type ObsRow } from "./lib/health/db/write.ts";
import { pickUnit } from "./lib/health/ocr/unit.ts";

export interface LineState {
  metric: MetricHit | null;
  unit: string | null;
  skip: boolean;
}

/** 初始状态：认得的代码直接对上；单位按印的预选（见 pickUnit：印的对不上就留空，让用户点选） */
export function initLines(c: ResultCandidates, known: ReadonlyMap<string, MetricHit>): LineState[] {
  return c.lines.map((l) => {
    const metric = known.get(l.code) ?? null;
    return { metric, unit: metric ? unitOf(metric, l.u) : null, skip: false };
  });
}

const isNumeric = (m: MetricHit) => m.agg !== "none" && m.agg !== "interval";

/** 选了指标之后预选的单位：数值型按 pickUnit；别的不用单位 */
export const unitOf = (m: MetricHit, printed: string | undefined): string | null => (isNumeric(m) ? pickUnit(m.units, printed) : null);

function rowOf(c: ResultCandidates, l: ResultLine, s: LineState, metric: MetricHit): ObsRow {
  return {
    metric: metric.code,
    start_ms: typeof l.t === "number" ? l.t : c.at,
    end_ms: typeof l.end === "number" ? l.end : null,
    tz_min: c.tz,
    value: l.v,
    ...(s.unit && isNumeric(metric) ? { unit: s.unit } : {}),
    detail: { printed: { code: l.code, ...(l.u ? { unit: l.u } : {}) }, ...(l.s ? { s: l.s } : {}) },
  };
}

/** 一行是否填好了：略过的算好；否则要有指标，数值型的要点定单位（无单位的指标是空串），
   而且这一行按库的规则写得进去（数值指标要数字、时段指标要 null 和结束时刻…），免得确认时被拒 */
export function lineReady(c: ResultCandidates, l: ResultLine, s: LineState): boolean {
  if (s.skip) return true;
  if (!s.metric) return false;
  if (isNumeric(s.metric) && s.metric.units.length > 0 && (s.unit === null || !s.metric.units.includes(s.unit))) return false;
  return !("reject" in checkRow({ id: 0, code: s.metric.code, unit: s.metric.unit, agg: s.metric.agg }, rowOf(c, l, s, s.metric)));
}

/** 两行（没略过的）对到同一个指标的同一时刻：后写的会盖掉先写的。同一指标不同时刻（时间序列）不算。返回这些行的印刷代码 */
export function duplicateLines(c: ResultCandidates, states: readonly LineState[]): string[] {
  const by = new Map<string, string[]>();
  c.lines.forEach((l, i) => {
    const s = states[i];
    if (!s || s.skip || !s.metric) return;
    const k = `${s.metric.code}@${typeof l.t === "number" ? l.t : c.at}`;
    by.set(k, [...(by.get(k) ?? []), s.metric.name || l.code]);
  });
  return [...by.values()].filter((names) => names.length > 1).flat();
}

/** 能确认：每行都填好、没有重复，且至少留一行 */
export const reviewReady = (c: ResultCandidates, states: readonly LineState[]): boolean =>
  c.lines.every((l, i) => lineReady(c, l, states[i] as LineState)) && states.some((s) => !s.skip) && duplicateLines(c, states).length === 0;

export function reviewRows(c: ResultCandidates, states: readonly LineState[]): ObsRow[] {
  const rows: ObsRow[] = [];
  c.lines.forEach((l, i) => {
    const s = states[i];
    if (!s || s.skip || !s.metric) return;
    rows.push(rowOf(c, l, s, s.metric));
  });
  return rows;
}
