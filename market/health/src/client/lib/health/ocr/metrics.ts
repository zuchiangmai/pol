import { CATALOG, type CatalogRow } from "../metrics/catalog.data.ts";
import { LAB_METRICS } from "../metrics/lab.ts";

export const OCR_METRICS: readonly CatalogRow[] = [...CATALOG, ...LAB_METRICS];
