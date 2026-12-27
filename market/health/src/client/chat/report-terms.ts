import { type Index, indexOf, type Lexicon, matchRow, type Row } from "../lib/health/ocr/loinc.ts";
import { REPORT_METRICS } from "../lib/health/ocr/metrics.ts";
import { inTime } from "../lib/limits.ts";
import { type MetricTerm, metricTerm, withoutAbbr } from "../names.ts";

const plain = (s: string): string =>
  s
    .replace(/\s*[（(][^()（）]*[)）]\s*$/u, "")
    .trim()
    .toLowerCase();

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
  return { ...known, local: withoutAbbr(row.name, known.abbr, known.local) };
}

export type ReportTerms = (rows: readonly Row[]) => Promise<(MetricTerm | null)[]>;

export function reportTerms(
  load: () => Promise<Lexicon> = async () => (await inTime(import("../lib/health/ocr/loinc.json"), 60_000)).default,
): ReportTerms {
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
