import { domain } from "@pol/locale/words";
import type { LatestRow } from "./lib/health/db/latest.ts";
import { sourceKind, when } from "./model.ts";

const t = domain("health");

export const srcKey = (r: LatestRow) => {
  const kind = sourceKind(r);
  return kind === "lab" || kind === "room"
    ? `${kind}|${r.externalId}`
    : kind === "staff"
      ? `staff|${r.by ?? ""}`
      : kind === "manual" || r.connector === "ocr"
        ? r.connector
        : `dev|${r.sourceName}`;
};
export const sources = (rows: LatestRow[]): LatestRow[] => {
  const newest = new Map<string, LatestRow>();
  for (const r of rows) {
    const k = srcKey(r);
    const had = newest.get(k);
    const corrected = r.corrected || !!had?.corrected;
    newest.set(k, { ...(!had || when(r) > when(had) ? r : had), corrected });
  }
  return [...newest.values()];
};

export const isBed = (r: { externalId?: string }): boolean => !!r.externalId?.includes("/bed");

export function srcName(r: Pick<LatestRow, "connector" | "sourceName"> & { externalId?: string }): string {
  const kind = sourceKind(r);
  if (kind === "room" && isBed(r)) return "Eight Sleep";
  if (r.connector === "survey") return t("Self-reported");
  if (kind === "lab") return t("Testing room");
  if (kind === "staff") return t("Manual entry");
  if (kind === "manual") return t("Manual");
  if (kind === "room") return t("Sleep Room");
  return r.connector === "ocr" ? t("Lab report photo") : r.sourceName;
}
