import type { MetricHit } from "../db/handlers.ts";
import { type NewMetric, newMetricOf, type OcrCandidates, type OcrItem } from "../lib/health/db/ocr.ts";
import type { PrintedName } from "../lib/health/db/review.ts";
import type { ObsRow } from "../lib/health/db/write.ts";
import { dimensionless, unitless } from "../lib/health/ocr/loinc.ts";
import { pickUnit } from "../lib/health/ocr/unit.ts";

export interface OcrLineState {
  metric: MetricHit | null;
  unit: string | null;
  skip: boolean;
  fresh: NewMetric | null;
}

export const isNumeric = (m: MetricHit) => m.agg !== "none" && m.agg !== "interval";

export function unitFor(m: MetricHit, printed: string): string | null {
  return pickUnit(m.units, printed);
}

const kindFits = (it: OcrItem, m: MetricHit): boolean =>
  isNumeric(m) ? typeof it.v === "number" : m.agg === "none" && typeof it.v === "string";

export function initOcr(c: OcrCandidates, known: ReadonlyMap<string, MetricHit>): OcrLineState[] {
  return c.items.map((it) => {
    const hit = (it.code ? known.get(it.code) : undefined) ?? null;
    const metric = hit && kindFits(it, hit) ? hit : null;
    return { metric, unit: metric ? unitFor(metric, it.unit) : null, skip: false, fresh: null };
  });
}

export function lineReady(it: OcrItem, s: OcrLineState): boolean {
  if (s.skip) return true;
  if (s.fresh) return true;
  if (!s.metric) return false;
  if (isNumeric(s.metric))
    return typeof it.v === "number" && (s.metric.units.length === 0 || (s.unit !== null && s.metric.units.includes(s.unit)));
  return s.metric.agg === "none" && typeof it.v === "string";
}

const targetOf = (s: OcrLineState | undefined): string | null => (s && !s.skip ? (s.fresh?.code ?? s.metric?.code ?? null) : null);

export function duplicateTargets(c: OcrCandidates, states: readonly OcrLineState[]): string[] {
  const by = new Map<string, string[]>();
  c.items.forEach((it, i) => {
    const code = targetOf(states[i]);
    if (code) by.set(code, [...(by.get(code) ?? []), it.panel ? `${it.panel}/${it.name}` : it.name]);
  });
  return [...by.values()].filter((names) => names.length > 1).flat();
}

export function ocrSave(
  c: OcrCandidates,
  states: readonly OcrLineState[],
): { states: OcrLineState[]; count: number; left: number; ok: boolean } {
  let left = 0;
  const eff = c.items.map((it, i) => {
    const s = states[i] as OcrLineState;
    if (s.skip || lineReady(it, s)) return s;
    left++;
    return { ...s, skip: true };
  });
  const count = eff.filter((s) => !s.skip).length;
  return { states: eff, count, left, ok: count > 0 && duplicateTargets(c, eff).length === 0 };
}

export function dayToMs(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d.getTime() : null;
}

export const msToDay = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function ocrRows(c: OcrCandidates, states: readonly OcrLineState[], at: number): ObsRow[] {
  const tz = -new Date(at).getTimezoneOffset();
  const rows: ObsRow[] = [];
  c.items.forEach((it, i) => {
    const s = states[i];
    if (!s || s.skip || (!s.metric && !s.fresh)) return;
    rows.push({
      metric: (s.fresh ?? (s.metric as MetricHit)).code,
      start_ms: at,
      tz_min: tz,
      value: it.v,
      ...(s.fresh ? (s.fresh.unit ? { unit: s.fresh.unit } : {}) : s.unit && s.metric && isNumeric(s.metric) ? { unit: s.unit } : {}),
      detail: {
        ...(it.cmp ? { comparator: it.cmp } : {}),
        printed: {
          name: it.name,
          ...(it.panel ? { panel: it.panel } : {}),
          ...(it.unit ? { unit: it.unit } : {}),
          ...(it.cmp ? { cmp: it.cmp } : {}),
          ...(it.ref ? { ref: it.ref } : {}),
          ...(it.flag ? { flag: it.flag } : {}),
          text: it.text,
        },
      },
    });
  });
  return rows;
}

export function ocrAliases(c: OcrCandidates, states: readonly OcrLineState[]): (PrintedName & { code: string })[] {
  return c.items.flatMap((it, i) => {
    const s = states[i];
    const code = s && !s.skip ? (s.fresh?.code ?? s.metric?.code) : undefined;
    return code
      ? [
          {
            name: it.name,
            unit: it.unit,
            ...(it.panel ? { panel: it.panel } : {}),
            ...(it.specimen ? { specimen: it.specimen } : {}),
            code,
          },
        ]
      : [];
  });
}

export function ocrNewMetrics(states: readonly OcrLineState[]): NewMetric[] {
  const by = new Map<string, NewMetric>();
  for (const s of states) if (!s.skip && s.fresh) by.set(s.fresh.code, s.fresh);
  return [...by.values()];
}

export const freshFor = (it: OcrItem): NewMetric => newMetricOf(it);

export function autoSave(c: OcrCandidates, known: ReadonlyMap<string, MetricHit>): { rows: ObsRow[]; keep: number[]; left: number } | null {
  if (c.dated === false || !c.items.length) return null;
  const states = initOcr(c, known);
  const twice = new Set(duplicateTargets(c, states));
  const blank = (it: OcrItem, i: number) => typeof it.v === "number" && unitless(it.unit) && !dimensionless(states[i]?.metric?.unit ?? "");
  const keep = c.items.flatMap((it, i) => {
    const s = states[i] as OcrLineState;
    const shown = it.panel ? `${it.panel}/${it.name}` : it.name;
    return it.unverified || it.guess || !s.metric || !lineReady(it, s) || twice.has(shown) || blank(it, i) ? [] : [i];
  });
  if (!keep.length) return null;
  const only = states.map((s, i) => (keep.includes(i) ? s : { ...s, skip: true }));
  return { rows: ocrRows(c, only, c.at), keep, left: c.items.length - keep.length };
}
