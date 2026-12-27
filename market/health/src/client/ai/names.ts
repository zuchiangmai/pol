import { CATALOG } from "../lib/health/metrics/catalog.data.ts";
import { COMMON_CODES, LAB_METRICS } from "../lib/health/metrics/lab.ts";
import { codesNamed } from "../lib/health/ocr/codes.ts";
import { codesIn, type Index, indexOf, type Lexicon } from "../lib/health/ocr/loinc.ts";
import { inTime } from "../lib/limits.ts";
import { metricTerm, codesNamed as shownAs } from "../names.ts";

export type NameLookup = (words: readonly string[]) => Promise<string[]>;

export function createNameLookup(
  load: () => Promise<{ default: Parameters<typeof indexOf>[0] }> = () => inTime(import("../lib/health/ocr/loinc.json"), 60_000),
): NameLookup {
  let index: Promise<Index> | null = null;
  return async (words) => {
    index ??= load().then((m) =>
      indexOf(
        m.default,
        [...CATALOG, ...LAB_METRICS].map(([code, , unit, agg]) => ({
          code,
          unit,
          text: agg === "none",
          ...(COMMON_CODES.has(code) ? { extra: true } : {}),
        })),
      ),
    );
    const ix = await index.catch((e: unknown) => {
      index = null;
      throw e;
    });
    return [...new Set(words.flatMap((w) => [...codesNamed(w), ...shownAs(w), ...codesIn(ix, w)]))];
  };
}

export type TermLookup = (words: readonly string[]) => Promise<string[][]>;

const PAREN = /\s*[(\uff08][^)\uff09]*[)\uff09]\s*/gu;
const CODES_PER_WORD = 2;
const FORMS_PER_WORD = 8;
const ALSO = /^[A-Za-z][a-z-]+(?: [a-z-]+)+$/;
const NOISE = /\b(?:total|totl|calc|calculation|alpha|ratio)\b|^l-/i;

export function createTermLookup(
  names: NameLookup,
  load: () => Promise<{ default: Lexicon }> = () => inTime(import("../lib/health/ocr/loinc.json"), 60_000),
): TermLookup {
  let lex: Promise<Lexicon | null> | null = null;
  return async (words) => {
    lex ??= load().then(
      (m) => m.default,
      () => {
        lex = null;
        return null;
      },
    );
    const dict = await lex;
    const out: string[][] = [];
    for (const word of words) {
      const forms = [word];
      const codes = (await names([word]).catch(() => [])).filter((c) => metricTerm(c, "").abbr).slice(0, CODES_PER_WORD);
      for (const code of codes) {
        const m = metricTerm(code, "");
        const entry = dict?.codes[code.replace(/^loinc:/, "")];
        forms.push(
          m.abbr ?? "",
          m.en ?? "",
          m.local,
          ...(entry ? [entry.analyte, ...entry.head, ...entry.en.filter((e) => ALSO.test(e) && !NOISE.test(e))] : []),
        );
      }
      const clean = [
        ...new Set(
          [word.trim(), ...forms.slice(1).map((f) => f.replace(PAREN, " ").trim())].filter((f, i) => f && (!i || !/[./]/.test(f))),
        ),
      ];
      const low = clean.map((f) => f.toLowerCase());
      const kept = clean.filter((f, i) => !i || !low.some((o, j) => j !== i && o !== low[i] && o.includes(low[i] ?? "")));
      const seen = new Set<string>();
      out.push(kept.filter((f) => !seen.has(f.toLowerCase()) && !!seen.add(f.toLowerCase())).slice(0, FORMS_PER_WORD));
    }
    return out;
  };
}
