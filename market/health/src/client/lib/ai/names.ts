import { codesNamed as shownAs } from "../../names.ts";
import { CATALOG } from "../health/metrics/catalog.data.ts";
import { COMMON_CODES, LAB_METRICS } from "../health/metrics/lab.ts";
import { codesNamed } from "../health/ocr/codes.ts";
import { codesIn, type Index, indexOf } from "../health/ocr/loinc.ts";

/** Finds the catalog codes a person's words name, in English or Chinese, from the report name table and the LOINC lexicon. */
export type NameLookup = (words: readonly string[]) => Promise<string[]>;

/** A lookup that loads the LOINC lexicon on first use and keeps it for the lookup's lifetime; a failed load is tried again next time. */
export function createNameLookup(
  load: () => Promise<{ default: Parameters<typeof indexOf>[0] }> = () => import("../health/ocr/loinc.json"),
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
