import { CATALOG } from "../metrics/catalog.data.ts";
import { COMMON_CODES, LAB_METRICS } from "../metrics/lab.ts";
import type { Known } from "./loinc.ts";

/** The catalog metrics a report row can be: point readings and text results, not sums or spans such as steps or sleep. */
export const REPORT_METRICS: readonly Known[] = [...CATALOG, ...LAB_METRICS]
  .filter((r) => r[3] === "instant" || r[3] === "none")
  .map(([code, , unit, agg]) => ({ code, unit, text: agg === "none", ...(COMMON_CODES.has(code) ? { extra: true } : {}) }));
