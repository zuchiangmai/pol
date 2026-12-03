import { allowedUnits } from "../metrics/units.ts";
import { OTHER_SPECIMEN } from "./codes.ts";
import { unitFits } from "./unit.ts";

interface LoincTerm {
  name: string;
  analyte: string;
  component: string;
  property: string;
  scale: string;
  method: string;
  kind: string;
  time: string;
  system: string;
  rank: number;
  head: string[];
  en: string[];
  zh: string[];
}

/** The lexicon file: the release it came from and the catalog's LOINC terms. */
export interface Lexicon {
  version: string;
  codes: Record<string, LoincTerm>;
}

/** A recognized report row, as the matcher reads it. */
export interface Row {
  name: string;
  panel?: string;
  unit: string;
  v: number | string;
  specimen?: "urine";
  /** The analyte's standard English name, as the recognizer gave it */
  analyte?: string;
}

/** The catalog metric a LOINC code is recorded as: its code, unit, and whether its results are text. */
export interface Known {
  code: string;
  unit: string;
  text: boolean;
  /** Generated from LOINC's common results rather than chosen for the catalog: taken only when no chosen code fits. */
  extra?: true;
}

/** The term index `indexOf` builds. */
export interface Index {
  keys: Map<string, Map<string, number>>;
  terms: Map<string, LoincTerm & Known>;
}

const MARKER = /^(?:[o•·◦▪●○*\-–—]|\d{1,2}[.)、])\s+/;

const keep = (k: string): boolean => k.length >= 2 || /^[\u3400-\u9fff]$/.test(k);

const fold = (s: string): string => {
  const k = s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s()（）[\]【】*#·•\-_.,，、:：;；/'’"%]+/g, "");
  return /^[a-z0-9]{4,}s$/.test(k) ? k.slice(0, -1) : k;
};

const LATIN = /^[A-Za-z0-9 .+-]+$/;
const HAN = /^[\u3400-\u9fff ]+$/;

/**
 * Whether a printed name is a ratio of two results (A/G, BUN/Creatinine, 白蛋白/球蛋白, 比值): a slash between two names
 * of the same script. A Chinese name and its Latin abbreviation (葡萄糖/GLU) are one result named twice.
 */
export function isRatio(name: string): boolean {
  const t = name
    .normalize("NFKC")
    .replace(/[（(][^()（）]*[)）]/g, " ")
    .trim();
  if (/ratio|比值|比率|比例/i.test(t)) return true;
  const parts = t.split("/").map((p) => p.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1] || /^\d/.test(parts[1])) return false;
  return (LATIN.test(parts[0]) && LATIN.test(parts[1])) || (HAN.test(parts[0]) && HAN.test(parts[1]));
}

function variants(s: string, split = !isRatio(s)): string[] {
  const t = s.normalize("NFKC").trim().replace(MARKER, "");
  const out = [t, t.replace(/[（(][^()（）]*[)）]/g, " ")];
  for (const m of t.matchAll(/[（(]([^()（）]+)[)）]/g)) out.push(m[1] as string);
  if (split) for (const part of t.split(/\s+[-–—/]\s+|\s*\/\s*(?=[^\d])/)) out.push(part);
  for (const x of [...out]) {
    const bare = x.replace(/(计数|数目|百分比|百分数|绝对值|测定|含量)$/, "").replace(/^总(?=..)/, "");
    if (bare !== x) out.push(bare);
  }
  return [...new Set(out.map(fold).filter(keep))];
}

/** Builds the term index for the catalog's LOINC codes: each folded name keyed to the codes it names, weighted by how specific it is. */
export function indexOf(lex: Lexicon, known: readonly Known[]): Index {
  const terms = new Map<string, LoincTerm & Known>();
  for (const k of known) {
    const t = k.code.startsWith("loinc:") ? lex.codes[k.code.slice(6)] : undefined;
    if (t) terms.set(k.code, { ...t, ...k });
  }
  const analytes = new Map<string, Set<string>>();
  const codesOf = new Map<string, Set<string>>();
  for (const [code, t] of terms)
    for (const raw of [...t.en, ...t.zh]) {
      const key = fold(raw);
      if (!keep(key)) continue;
      let a = analytes.get(key);
      if (!a) {
        a = new Set();
        analytes.set(key, a);
      }
      a.add(t.analyte);
      let c = codesOf.get(key);
      if (!c) {
        c = new Set();
        codesOf.set(key, c);
      }
      c.add(code);
    }
  const keys = new Map<string, Map<string, number>>();
  for (const [key, codes] of codesOf) {
    const w = 1 / (analytes.get(key)?.size ?? 1);
    keys.set(key, new Map([...codes].map((c) => [c, w])));
  }
  const owners = new Map<string, Set<string>>();
  for (const t of terms.values())
    for (const raw of t.head) {
      const key = fold(raw);
      let o = owners.get(key);
      if (!o) {
        o = new Set();
        owners.set(key, o);
      }
      o.add(t.analyte);
    }
  for (const [code, t] of terms)
    for (const raw of t.head) {
      const key = fold(raw);
      if (key.length < 2 || (owners.get(key)?.size ?? 0) > 1) continue;
      let m = keys.get(key);
      if (!m) {
        m = new Map();
        keys.set(key, m);
      }
      m.set(code, (m.get(code) ?? 0) + 1);
    }
  return { keys, terms };
}

const URINE_NAME = /^(\d+\s*(h|hr|小时)|随机|晨|中段)?\s*尿(?![酸素])|尿液|尿常规|尿沉渣|尿检|尿样|urin/i;

/** The specimen a row names: urine by its mark or a name or panel that names urine, another body fluid by name, else none. */
export function specimenOf(row: Pick<Row, "name" | "panel" | "specimen">): "urine" | "other" | null {
  if (row.specimen === "urine" || URINE_NAME.test(row.name.trim()) || URINE_NAME.test((row.panel ?? "").trim())) return "urine";
  return OTHER_SPECIMEN.test(`${row.name} ${row.panel ?? ""}`) ? "other" : null;
}

/** Whether a printed unit is no unit at all: blank, a dash, 1 or a word for ratio. */
export const unitless = (u: string): boolean => /^(-|1|ratio|比值)?$/i.test(u.trim());

/** Whether a catalog unit is one a row printed without a unit can have: none, a count or ratio annotation, or pH. */
export const dimensionless = (u: string): boolean => /^(\{[^}]*\}|1|\[pH\])?$/.test(u);

const MASS_RATIO = /^[mu]?g\/[mu]?g$|^[mu]?g\/mmol$/;
const SLASH = /^[^[]*\/(?=\s*[A-Za-z])/;
const COMMON_SYSTEM = /^(Bld|Ser|Plas|PPP|RBC|Ur)/;
const PRIMARY = /^(Bld|Ser|Plas|Ser\/Plas|PPP|Urine)$/;

const before = (a: { s: number; primary: boolean; rank: number }, b: { s: number; primary: boolean; rank: number }): boolean =>
  Math.abs(a.s - b.s) > 1e-9 ? a.s > b.s : a.primary !== b.primary ? a.primary : a.rank < b.rank;

const scores = (index: Index, part: string): Map<string, number> => {
  const score = new Map<string, number>();
  for (const key of variants(part, false)) for (const [code, w] of index.keys.get(key) ?? []) score.set(code, (score.get(code) ?? 0) + w);
  return score;
};

const best = (score: Map<string, number>): string | null => {
  let top: [string, number] | null = null;
  for (const [code, w] of score) if (!top || w > top[1]) top = [code, w];
  return top?.[0] ?? null;
};

const oneResult = (index: Index, name: string): boolean => {
  const [a = "", b = ""] = name
    .normalize("NFKC")
    .replace(/[（(][^()（）]*[)）]/g, " ")
    .split("/");
  const x = scores(index, a);
  const y = scores(index, b);
  const bx = best(x);
  const by = best(y);
  return bx !== null && by !== null && y.has(bx) && x.has(by);
};

/** The catalog code a row most likely is: named by its printed or English name, of the right kind and unit and specimen; null when nothing fits. */
export function matchRow(index: Index, row: Row): string | null {
  const score = new Map<string, number>();
  const ratio = isRatio(row.name) && !oneResult(index, row.name);
  const named = /\//.test(row.analyte ?? "") || /比值|比率|ratio/i.test(row.name);
  const keys = new Set([...variants(row.name, !ratio), ...(row.analyte ? variants(row.analyte) : [])]);
  for (const key of keys) for (const [code, w] of index.keys.get(key) ?? []) score.set(code, (score.get(code) ?? 0) + w);
  const numeric = typeof row.v === "number";
  const where = `${row.name} ${row.panel ?? ""}`;
  const urine = specimenOf(row) === "urine";
  const bare = unitless(row.unit);
  type Pick = { code: string; s: number; primary: boolean; rank: number };
  let chosen: Pick | null = null;
  let extra: Pick | null = null;
  for (const [code, s] of score) {
    const t = index.terms.get(code);
    if (!t) continue;
    if (numeric === t.text) continue;
    if (urine !== /^Ur(ine)?\b/.test(t.system)) continue;
    if (t.extra && !COMMON_SYSTEM.test(t.system) && !OTHER_SPECIMEN.test(where)) continue;
    const quotient = t.unit === "{ratio}" || (MASS_RATIO.test(t.unit) && SLASH.test(t.name));
    if (ratio && !quotient) continue;
    if (!ratio && !named && quotient && t.unit !== "{ratio}") continue;
    if (t.unit === "{ratio}" && !bare) continue;
    if (numeric && t.unit !== "{ratio}" && !unitFits(row.unit, allowedUnits({ code, unit: t.unit }))) continue;
    const c = { code, s, primary: PRIMARY.test(t.system), rank: t.rank || Number.MAX_SAFE_INTEGER };
    if (t.extra) {
      if (!extra || before(c, extra)) extra = c;
    } else if (!chosen || before(c, chosen)) chosen = c;
  }
  return (chosen ?? extra)?.code ?? null;
}

/** The codes a person's word names in the index, keeping only names shared by at most two analytes of the catalog. */
export function codesIn(index: Index, word: string, min = 0.5): string[] {
  const out = new Set<string>();
  for (const key of variants(word)) for (const [code, w] of index.keys.get(key) ?? []) if (w >= min) out.add(code);
  return [...out];
}
