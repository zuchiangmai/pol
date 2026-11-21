/* 化验单拍照的待确认：逐项把印刷的名称对上指标、选单位，或略过，纯函数。
   别名表对上的预选（可以改）；对不上的用户自己选；定性的结果（阴性、+）只能放在文本型指标上；
   用户确认过的「名称 + 单位 → 指标」交给库记进别名表，下次同样的字样自动对上。 */

import type { MetricHit } from "./db/handlers.ts";
import { type NewMetric, newMetricOf, type OcrCandidates, type OcrItem } from "./lib/health/db/ocr.ts";
import type { ObsRow } from "./lib/health/db/write.ts";
import { pickUnit } from "./lib/health/ocr/unit.ts";

export interface OcrLineState {
  metric: MetricHit | null;
  unit: string | null;
  skip: boolean;
  /** 用户选了「新建指标」：目录里没有这一项，确认时按印刷的名称和单位建一个 */
  fresh: NewMetric | null;
}

const isNumeric = (m: MetricHit) => m.agg !== "none" && m.agg !== "interval";

/** 预选的单位：见 pickUnit。只有一个可选单位而印的对不上，也留空让用户点选（不换算直接存会差 1000 倍） */
export function unitFor(m: MetricHit, printed: string): string | null {
  return pickUnit(m.units, printed);
}

/** 数值配数值型指标，文字结果（阴性、+）配文本型指标 */
export const kindFits = (it: OcrItem, m: MetricHit): boolean =>
  isNumeric(m) ? typeof it.v === "number" : m.agg === "none" && typeof it.v === "string";

export function initOcr(c: OcrCandidates, known: ReadonlyMap<string, MetricHit>): OcrLineState[] {
  return c.items.map((it) => {
    /* 预选的指标类型对不上（空单位的「阴性」被预选到数值指标）就不要预选：留着只会让确认键灰着又说不清为什么 */
    const hit = (it.code ? known.get(it.code) : undefined) ?? null;
    const metric = hit && kindFits(it, hit) ? hit : null;
    return { metric, unit: metric ? unitFor(metric, it.unit) : null, skip: false, fresh: null };
  });
}

export function lineReady(it: OcrItem, s: OcrLineState): boolean {
  if (s.skip) return true;
  if (s.fresh) return true;
  if (!s.metric) return false;
  /* 无单位的数值指标，单位是空串：用 !== null 判断，不能用真假值 */
  if (isNumeric(s.metric))
    return typeof it.v === "number" && (s.metric.units.length === 0 || (s.unit !== null && s.metric.units.includes(s.unit)));
  return s.metric.agg === "none" && typeof it.v === "string";
}

const targetOf = (s: OcrLineState | undefined): string | null => (s && !s.skip ? (s.fresh?.code ?? s.metric?.code ?? null) : null);

/** 两行（没略过的）对到同一个指标：同一天同一个来源只有一个值，后写的会盖掉先写的，所以不让确认（审核 A2）。返回这些行的名字 */
export function duplicateTargets(c: OcrCandidates, states: readonly OcrLineState[]): string[] {
  const by = new Map<string, string[]>();
  c.items.forEach((it, i) => {
    const code = targetOf(states[i]);
    if (code) by.set(code, [...(by.get(code) ?? []), it.panel ? `${it.panel}/${it.name}` : it.name]);
  });
  return [...by.values()].filter((names) => names.length > 1).flat();
}

export const ocrReady = (c: OcrCandidates, states: readonly OcrLineState[]): boolean =>
  c.items.every((it, i) => lineReady(it, states[i] as OcrLineState)) &&
  states.some((s) => !s.skip) &&
  duplicateTargets(c, states).length === 0;

/** 保存时用的状态：没处理完的（没选指标、单位没选好）一律当略过，不写半截的行（2026-11-18 用户定：未处理的自动略过，照样保存）。
    count 是会保存几项，left 是没处理、不保存的几项；ok：至少保存一项，且保存的几项里没有两项对着同一个指标 */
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

/** YYYY-MM-DD（本地）→ 当天中午的毫秒；写错的返回 null */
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
        /* 带比较符的值（<0.5）：库设计放在 detail.comparator，看板和导出据此显示，不当成精确值 */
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

export function ocrAliases(
  c: OcrCandidates,
  states: readonly OcrLineState[],
): { name: string; unit: string; panel?: string; code: string }[] {
  return c.items.flatMap((it, i) => {
    const s = states[i];
    const code = s && !s.skip ? (s.fresh?.code ?? s.metric?.code) : undefined;
    return code ? [{ name: it.name, unit: it.unit, ...(it.panel ? { panel: it.panel } : {}), code }] : [];
  });
}

/** 用户选了「新建」的各项要建的指标（同一个代码只建一次） */
export function ocrNewMetrics(states: readonly OcrLineState[]): NewMetric[] {
  const by = new Map<string, NewMetric>();
  for (const s of states) if (!s.skip && s.fresh) by.set(s.fresh.code, s.fresh);
  return [...by.values()];
}

/** 这一项「新建」会建的指标 */
export const freshFor = (it: OcrItem): NewMetric => newMetricOf(it);
