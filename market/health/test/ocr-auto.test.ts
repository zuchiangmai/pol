import { describe, expect, it } from "vitest";
import type { MetricHit } from "../src/client/db/handlers.ts";
import type { OcrCandidates, OcrItem } from "../src/client/lib/health/db/ocr.ts";
import { allowedUnits } from "../src/client/lib/health/metrics/units.ts";
import { parseValue } from "../src/client/lib/health/ocr/rows.ts";
import { pickUnit } from "../src/client/lib/health/ocr/unit.ts";
import { autoSave, unitFor } from "../src/client/ocr/ocr-review-form.ts";

const hit = (code: string, unit: string): MetricHit => ({ code, name: code, unit, agg: "instant", units: allowedUnits({ code, unit }) });
const known = new Map([hit("loinc:14957-5", "ug/mL"), hit("loinc:2161-8", "mg/dL"), hit("loinc:14959-1", "mg/g")].map((m) => [m.code, m]));
const row = (name: string, v: number, unit: string, code: string, extra: Partial<OcrItem> = {}): OcrItem => ({
  name,
  v,
  unit,
  code,
  text: `${name} ${v} ${unit}`,
  ...extra,
});
const report = (items: OcrItem[], dated = true): OcrCandidates => ({
  kind: "ocr",
  at: Date.UTC(2026, 2, 23),
  dated,
  tz: 480,
  items,
  text: "",
});
const rows = [
  row("尿微量白蛋白", 10.45, "mg/L", "loinc:14957-5"),
  row("肌酐(CREA.)", 53.61, "mg/dL", "loinc:2161-8"),
  row("尿微量白蛋白/肌酐(ACR)", 19.49, "mg/g", "loinc:14959-1"),
];

describe("saving a report without the review page", () => {
  it("saves a dated report whose every row has a settled indicator and unit", () => {
    const got = autoSave(report(rows), known);
    expect(got?.rows.map((r) => [r.metric, r.value])).toEqual([
      ["loinc:14957-5", 10.45],
      ["loinc:2161-8", 53.61],
      ["loinc:14959-1", 19.49],
    ]);
    expect([got?.keep, got?.left]).toEqual([[0, 1, 2], 0]);
  });

  it("never assumes a unit the report didn't print", () => {
    const got = autoSave(report([rows[0] as OcrItem, row("Creatinine", 53.61, "", "loinc:2161-8")]), known);
    expect(got?.rows.map((r) => r.metric)).toEqual(["loinc:14957-5"]);
    const metric = known.get("loinc:2161-8") as MetricHit;
    expect(unitFor(metric, { v: 53.61, unit: "" })).toBeNull();
    expect(unitFor(metric, { v: 53.61, unit: "mg/dL" })).toBe("mg/dL");
  });

  it("does not file a percentage under a plain ratio", () => {
    expect(pickUnit(["{ratio}"], "%")).toBeNull();
    expect(pickUnit(["{ratio}"], "-")).toBe("{ratio}");
  });

  it("reads decimal commas and typographic minus signs, and keeps thousands separators", () => {
    expect(["5,6", "\u22123.2", "12,345", "1,234.5", "<0,05"].map((v) => parseValue(v)?.v)).toEqual([5.6, -3.2, 12345, 1234.5, 0.05]);
  });

  it("saves the settled rows and leaves only the lexicon's guess to the person", () => {
    const got = autoSave(report([...rows.slice(0, 2), { ...(rows[2] as OcrItem), guess: true }]), known);
    expect(got?.rows.map((r) => r.metric)).toEqual(["loinc:14957-5", "loinc:2161-8"]);
    expect([got?.keep, got?.left]).toEqual([[0, 1], 1]);
  });

  it("leaves a row to the person when its value was not found or another row names its indicator", () => {
    expect(autoSave(report([{ ...(rows[0] as OcrItem), unverified: true }, rows[2] as OcrItem]), known)?.keep).toEqual([1]);
    expect(autoSave(report([rows[1] as OcrItem, { ...(rows[1] as OcrItem), name: "尿肌酐" }, rows[0] as OcrItem]), known)?.keep).toEqual([
      2,
    ]);
  });

  it("leaves the whole report to the person when it printed no day or no row is settled", () => {
    expect(autoSave(report(rows, false), known)).toBeNull();
    expect(autoSave(report([{ ...(rows[0] as OcrItem), guess: true }]), known)).toBeNull();
  });
});
