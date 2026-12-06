import { allowedUnits } from "../metrics/units.ts";
import { dimensionless, type Index, matchRow, type Row, specimenOf, unitless } from "./loinc.ts";
import { unitFits } from "./unit.ts";

export interface Resolver {
  index: Index;
  words: Map<string, Set<string>>;
  idf: Map<string, number>;
  family: Map<string, string[]>;
}

export interface Choice {
  code: string;
  name: string;
  zh: string;
  unit: string;
}

const BLOOD = /^(Bld|Ser|Plas|PPP|RBC)/;
const URINE = /^Ur(ine)?\b/;
const HAN = /[㐀-鿿]+/g;
const LATIN = /[a-z0-9]+/g;

function tokens(s: string): string[] {
  const t = s.normalize("NFKC").toLowerCase();
  const out: string[] = [];
  for (const m of t.matchAll(LATIN)) if (m[0].length >= 2 || /[a-z]/.test(m[0])) out.push(m[0]);
  for (const m of t.matchAll(HAN)) {
    const run = m[0];
    if (run.length === 1) out.push(run);
    for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
  }
  return out;
}

const specimen = (system: string): string => (/^(Ser|Plas)/.test(system) ? "Ser/Plas" : system);
const quantity = (property: string): string =>
  /^[MS]Cnc$/.test(property)
    ? "Cnc"
    : /Rto$|^Ratio$/.test(property)
      ? "Rto"
      : /^[MS]Rat$/.test(property)
        ? "Rat"
        : /^[MS]Fr$/.test(property)
          ? "Fr"
          : /^[MS]Cnt$/.test(property)
            ? "Cnt"
            : property;
const familyKey = (t: { component: string; system: string; time: string; property: string }): string =>
  `${t.component.toLowerCase()}|${specimen(t.system)}|${t.time}|${quantity(t.property)}`;

export function resolverOf(index: Index): Resolver {
  const words = new Map<string, Set<string>>();
  const family = new Map<string, string[]>();
  for (const [code, t] of index.terms) {
    for (const w of new Set([t.name, ...t.head, ...t.en, ...t.zh].flatMap(tokens))) {
      let set = words.get(w);
      if (!set) {
        set = new Set();
        words.set(w, set);
      }
      set.add(code);
    }
    const key = familyKey(t);
    family.set(key, [...(family.get(key) ?? []), code]);
  }
  const n = index.terms.size;
  const idf = new Map([...words].map(([w, codes]) => [w, Math.log((n + 1) / codes.size)]));
  return { index, words, idf, family };
}

export function candidatesFor(r: Resolver, row: Row, k = 12): string[] {
  const numeric = typeof row.v === "number";
  const score = new Map<string, number>();
  for (const w of new Set([row.name, row.analyte ?? "", row.panel ?? ""].flatMap(tokens)))
    for (const code of r.words.get(w) ?? []) score.set(code, (score.get(code) ?? 0) + (r.idf.get(w) ?? 0));
  const fits = new Map([...score.keys()].map((code) => [code, settle(r, code, row) ? 0 : 1]));
  const ranked = [...score]
    .filter(([code]) => r.index.terms.get(code)?.text === !numeric)
    .sort(
      (a, b) =>
        (fits.get(a[0]) ?? 1) - (fits.get(b[0]) ?? 1) ||
        b[1] - a[1] ||
        (r.index.terms.get(a[0])?.rank || 1e9) - (r.index.terms.get(b[0])?.rank || 1e9),
    )
    .map(([code]) => code);
  const first = matchRow(r.index, row);
  return [...new Set([...(first ? [first] : []), ...ranked])].slice(0, k);
}

export function choicesOf(r: Resolver, codes: readonly string[]): Choice[] {
  return codes.flatMap((code) => {
    const t = r.index.terms.get(code);
    return t ? [{ code, name: t.name, zh: t.zh[0] ?? "", unit: t.unit }] : [];
  });
}

interface Settled {
  code: string;
  firm: boolean;
}

export function settle(r: Resolver, code: string, row: Row): Settled | null {
  const t = r.index.terms.get(code);
  if (!t) return null;
  const numeric = typeof row.v === "number";
  const where = specimenOf(row);
  if (where === "urine" && !URINE.test(t.system)) return null;
  if (where === "other" && (BLOOD.test(t.system) || URINE.test(t.system))) return null;
  const firm = where !== null || BLOOD.test(t.system);
  const fits = (c: string): boolean => {
    const x = r.index.terms.get(c);
    if (!x || x.text === numeric) return false;
    if (x.text) return true;
    if (unitless(row.unit)) return x.unit === "{ratio}" || dimensionless(x.unit);
    return x.unit !== "{ratio}" && unitFits(row.unit, allowedUnits({ code: c, unit: x.unit }));
  };
  const kin = (r.family.get(familyKey(t)) ?? []).filter((c) => c !== code && fits(c));
  const order = (c: string) => {
    const x = r.index.terms.get(c);
    return [x?.extra ? 1 : 0, x?.method ? 1 : 0, x?.rank || 1e9] as const;
  };
  const first = (a: string, b: string) => {
    const [x, y] = [order(a), order(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  };
  kin.sort(first);
  const method = (c: string) => r.index.terms.get(c)?.method ?? "";
  const peers = (r.family.get(familyKey(t)) ?? []).filter((c) => c !== code && !r.index.terms.get(c)?.extra);
  const only = peers.length === 1 && r.index.terms.get(peers[0] ?? "")?.kind === t.kind ? peers[0] : undefined;
  const listed =
    kin.find((c) => !r.index.terms.get(c)?.extra && (method(c) === t.method || !method(c))) ??
    (!t.method && only && kin.includes(only) ? only : undefined);
  if (fits(code)) return { code: t.extra && listed ? listed : code, firm };
  const next = kin.find((c) => method(c) === t.method) ?? kin.find((c) => !method(c) || !t.method);
  return next ? { code: settle(r, next, row)?.code ?? next, firm } : null;
}
