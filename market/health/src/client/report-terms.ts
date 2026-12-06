import { type Index, indexOf, type Lexicon, matchRow, type Row } from "./lib/health/ocr/loinc.ts";
import { REPORT_METRICS } from "./lib/health/ocr/metrics.ts";
import { type MetricTerm, metricTerm, withoutAbbr } from "./names.ts";

const plain = (s: string): string =>
  s
    .replace(/\s*[（(][^()（）]*[)）]\s*$/u, "")
    .trim()
    .toLowerCase();

/**
 * The international names of a report row, as printed under its own name: only when the lexicon's match for the row
 * is a chosen catalog metric whose analyte is the one the recognizer named, and the printed name alone matches the
 * same metric, so a doubtful match shows no name at all
 */
export function termOfRow(index: Index, row: Row): MetricTerm | null {
  if (!row.analyte) return null;
  const code = matchRow(index, row);
  const term = code ? index.terms.get(code) : undefined;
  if (!code || !term || term.extra) return null;
  const said = plain(row.analyte);
  if (said !== plain(term.component) && said !== plain(term.analyte)) return null;
  const { analyte: _, ...printed } = row;
  if (matchRow(index, printed) !== code) return null;
  const known = metricTerm(code, term.name);
  return { ...known, local: withoutAbbr(row.name, known.abbr, known.en ?? known.local) };
}

/** Names report rows, loading the LOINC lexicon the first time it is asked */
export type ReportTerms = (rows: readonly Row[]) => Promise<(MetricTerm | null)[]>;

/** A namer that keeps its lexicon index once built */
export function reportTerms(load: () => Promise<Lexicon> = async () => (await import("./lib/health/ocr/loinc.json")).default): ReportTerms {
  let index: Promise<Index> | null = null;
  return async (rows) => {
    index ??= load().then((lex) => indexOf(lex, REPORT_METRICS));
    const ix = await index.catch((e: unknown) => {
      index = null;
      throw e;
    });
    return rows.map((r) => termOfRow(ix, r));
  };
}
