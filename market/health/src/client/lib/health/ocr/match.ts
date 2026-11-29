import { codeFor } from "./codes.ts";
import { cosine } from "./embed.ts";
import { englishFor } from "./lexicon.ts";
import { unitFits } from "./unit.ts";

export interface MetricRef {
  code: string;
  name: string;
  /** 这个指标可选的单位（UCUM 写法，含规范单位） */
  units: readonly string[];
  /** 文字型指标（agg none：阴性、Yellow、0-1）；不知道就不填，不按类型筛 */
  text?: boolean;
}

/** 拿去匹配的一项：印刷的名称、单位、套组、标本、结果（看是数字还是文字） */
export interface MatchItem {
  name: string;
  unit: string;
  panel?: string;
  specimen?: "urine";
  v?: number | string;
}

export interface Suggestion {
  code: string;
  score: number;
}

export interface Index {
  refs: readonly MetricRef[];
  /** 与 refs 一一对应的单位向量 */
  vecs: readonly Float32Array[];
}

const PRESELECT_MIN = 0.89;
const PRESELECT_GAP = 0.01;
const SUGGEST_MIN = 0.875;
const SUGGEST_MAX = 3;

/** 拿去向量化的查询文字：词典译成英文的，加上英文的印刷名本身（取两者里更像的那个分数；中文原文向量模型认不准，不放进去） */
export function queriesOf(name: string): string[] {
  const en = englishFor(name);
  const out = [en];
  if (en !== name && !/[\u3400-\u9fff]/.test(name)) out.push(name);
  return out;
}

const isRatio = (units: readonly string[]): boolean => units.length === 1 && units[0] === "{ratio}";

function rank(index: Index, qvecs: Float32Array | readonly Float32Array[], printedUnit: string, v?: number | string): Suggestion[] {
  const qs = qvecs instanceof Float32Array ? [qvecs] : qvecs;
  const text = v === undefined ? undefined : typeof v === "string";
  const out: Suggestion[] = [];
  for (let i = 0; i < index.refs.length; i++) {
    const r = index.refs[i] as MetricRef;
    if (text !== undefined && r.text !== undefined && r.text !== text) continue;
    if (!(text && r.text) && !unitFits(printedUnit, r.units)) continue;
    const score = Math.max(...qs.map((q) => cosine(q, index.vecs[i] as Float32Array)));
    if (score >= SUGGEST_MIN) out.push({ code: r.code, score: Math.round(score * 1000) / 1000 });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, SUGGEST_MAX);
}

function direct(index: Index, it: MatchItem): Suggestion | null {
  if (it.v === undefined) return null;
  const code = codeFor({
    name: it.name,
    v: it.v,
    ...(it.panel ? { panel: it.panel } : {}),
    ...(it.specimen ? { specimen: it.specimen } : {}),
  });
  const r = code ? index.refs.find((x) => x.code === code) : undefined;
  if (!r) return null;
  if (typeof it.v === "number" && !isRatio(r.units) && !unitFits(it.unit, r.units)) return null;
  return { code: r.code, score: 1 };
}

/** 一项的全部候选：直接对上的排第一，后面接向量排的 */
export function suggest(index: Index, qvecs: Float32Array | readonly Float32Array[], it: MatchItem): Suggestion[] {
  const ranked = rank(index, qvecs, it.unit, it.v);
  const d = direct(index, it);
  return d ? [d, ...ranked.filter((s) => s.code !== d.code)].slice(0, SUGGEST_MAX) : ranked;
}

/** 第一名够不够预选 */
export function preselected(s: readonly Suggestion[]): Suggestion | null {
  const [a, b] = s;
  if (!a || a.score < PRESELECT_MIN) return null;
  return !b || a.score - b.score >= PRESELECT_GAP ? a : null;
}

export function unpackVectors(bytes: Uint8Array, dim: number): Float32Array[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = Math.floor(bytes.byteLength / (4 + dim));
  return Array.from({ length: n }, (_, i) => {
    const base = i * (4 + dim);
    const scale = view.getFloat32(base, true);
    const v = new Float32Array(dim);
    let norm = 0;
    for (let d = 0; d < dim; d++) {
      v[d] = view.getInt8(base + 4 + d) * scale;
      norm += (v[d] as number) ** 2;
    }
    norm = Math.sqrt(norm) || 1;
    for (let d = 0; d < dim; d++) v[d] = (v[d] as number) / norm;
    return v;
  });
}
