import type { MetricHit, ReviewItem } from "./db/handlers.ts";
import type { ResultCandidates, ResultLine } from "./lib/health/db/ingest.ts";
import type { OcrCandidates } from "./lib/health/db/ocr.ts";
import { checkRow, type ObsRow } from "./lib/health/db/write.ts";
import { sameInEveryUnit } from "./lib/health/metrics/units.ts";
import { pickUnit } from "./lib/health/ocr/unit.ts";
import { lineCode, metricName, metricTerm } from "./names.ts";

export const isNumeric = (m: MetricHit) => m.agg !== "none" && m.agg !== "interval";

export const isOcr = (c: ReviewItem["candidates"] | undefined): c is OcrCandidates => c?.kind === "ocr";

export interface LineState {
  metric: MetricHit | null;
  unit: string | null;
  skip: boolean;
}

export function initLines(c: ResultCandidates, known: ReadonlyMap<string, MetricHit>): LineState[] {
  return c.lines.map((l) => {
    const metric = known.get(l.code) ?? null;
    return { metric, unit: metric ? unitOf(metric, l.u) : null, skip: false };
  });
}

export const unitOf = (m: MetricHit, printed: string | undefined): string | null =>
  isNumeric(m) ? (!printed?.trim() && sameInEveryUnit(m) ? m.unit : pickUnit(m.units, printed)) : null;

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

export function lineReady(c: ResultCandidates, l: ResultLine, s: LineState): boolean {
  if (s.skip) return true;
  if (!s.metric) return false;
  if (isNumeric(s.metric) && s.metric.units.length > 0 && (s.unit === null || !s.metric.units.includes(s.unit))) return false;
  return !("reject" in checkRow({ id: 0, code: s.metric.code, unit: s.metric.unit, agg: s.metric.agg }, rowOf(c, l, s, s.metric)));
}

export function duplicateLines(c: ResultCandidates, states: readonly LineState[]): string[] {
  const by = new Map<string, string[]>();
  c.lines.forEach((l, i) => {
    const s = states[i];
    if (!s || s.skip || !s.metric) return;
    const k = `${s.metric.code}@${typeof l.t === "number" ? l.t : c.at}`;
    by.set(k, [...(by.get(k) ?? []), metricName(s.metric.code, s.metric.name || l.code)]);
  });
  return [...by.values()].filter((names) => names.length > 1).flat();
}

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

export function lineName(code: string): string {
  return lineCode(code) ?? metricTerm(code, "").local;
}
