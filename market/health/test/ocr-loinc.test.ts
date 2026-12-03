import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { codeFor } from "../src/client/lib/health/ocr/codes.ts";
import lex from "../src/client/lib/health/ocr/loinc.json" with { type: "json" };
import { indexOf, isRatio, matchRow, type Row } from "../src/client/lib/health/ocr/loinc.ts";
import { REPORT_METRICS } from "../src/client/lib/health/ocr/metrics.ts";

const index = indexOf(lex, REPORT_METRICS);
const m = (row: Partial<Row> & { name: string }) => matchRow(index, { unit: "", v: 1, ...row });

describe("LOINC lexicon matching", () => {
  it("a ratio of two results is neither of them, while a Chinese name with its abbreviation is one result", () => {
    for (const name of ["A/G", "Albumin/Globulin", "BUN/Creatinine", "BUN/Creatinine Ratio", "LDL/HDL", "TC/HDL-C", "白蛋白/球蛋白"]) {
      const code = m({ name, v: 1.5 });
      expect([name, code === null || index.terms.get(code)?.unit === "{ratio}"]).toEqual([name, true]);
    }
    expect(m({ name: "白蛋白/球蛋白", v: 1.5 })).toBe("loinc:1759-0");
    expect([isRatio("葡萄糖/GLU"), isRatio("A/G"), isRatio("白球比值"), isRatio("Protein/24h")]).toEqual([false, true, true, false]);
    expect(m({ name: "葡萄糖/GLU", v: 5.4, unit: "mmol/L" })).toBe("loinc:2345-7");
    expect(m({ name: "肌酐/CREA", v: 88, unit: "umol/L" })).toBe("loinc:2160-0");
    for (const name of ["SGPT/ALT", "ALT/GPT", "谷丙转氨酶/丙氨酸氨基转移酶"])
      expect([name, m({ name, v: 30, unit: "U/L" })]).toEqual([name, "loinc:1742-6"]);
    for (const name of ["SGOT/AST", "AST/SGOT"]) expect([name, m({ name, v: 30, unit: "U/L" })]).toEqual([name, "loinc:1920-8"]);
  });

  it("comes from a LOINC release and covers every LOINC code of the catalog", () => {
    expect(lex.version).toMatch(/^\d+\.\d+$/);
    const loinc = REPORT_METRICS.filter((k) => k.code.startsWith("loinc:"));
    expect(loinc.filter((k) => !(k.code.slice(6) in lex.codes))).toEqual([]);
    const licenses = readFileSync(join(import.meta.dirname, "../src/client/licenses.tsx"), "utf8");
    expect(licenses).toContain(`LOINC ${lex.version} and its Chinese (zh-CN) linguistic variant`);
  });

  it("knows Chinese report names and English abbreviations from the LOINC synonyms", () => {
    expect(m({ name: "谷丙转氨酶", unit: "U/L", v: 30 })).toBe("loinc:1742-6");
    expect(m({ name: "SGPT", unit: "U/L", v: 30 })).toBe("loinc:1742-6");
    expect(m({ name: "糖化血红蛋白", unit: "%", v: 5.6 })).toBe("loinc:4548-4");
    expect(m({ name: "维生素B12", unit: "pg/mL", v: 400 })).toBe("loinc:2132-9");
  });

  it("uses the recognizer's English analyte when the printed name is unknown", () => {
    expect(m({ name: "Anti-HBs level", analyte: "Hepatitis B virus surface Ab", unit: "mIU/mL", v: 387.3 })).toBe("loinc:16935-9");
  });

  it("tells codes of one analyte apart by kind of result, specimen and unit", () => {
    expect(m({ name: "葡萄糖", unit: "mmol/L", v: 5.6 })).toBe("loinc:2345-7");
    expect(m({ name: "Glucose", panel: "Urinalysis", unit: "mg/dL", v: 100 })).toBe("loinc:2350-7");
    expect(m({ name: "Glucose", panel: "Urinalysis", unit: "", v: "Negative" })).toBe("loinc:25428-4");
    expect(m({ name: "谷丙转氨酶", unit: "cm", v: 30 })).toBeNull();
  });

  it("reads Chinese names with a count or percentage suffix, one-character elements, and 尿酸 as a blood test", () => {
    expect(m({ name: "白细胞计数", unit: "10^9/L", v: 6.2 })).toBe("loinc:26464-8");
    expect(m({ name: "钾", unit: "mmol/L", v: 4 })).toBe("loinc:2823-3");
    expect(m({ name: "尿酸", unit: "μmol/L", v: 350 })).toBe("loinc:3084-1");
    expect(m({ name: "尿素氮", unit: "mmol/L", v: 5 })).toBe("loinc:3094-0");
  });

  it("takes plain hemoglobin as the blood test, and an abbreviation in the analyte for the red-cell indices", () => {
    expect(m({ name: "血红蛋白", unit: "g/L", v: 135 })).toBe("loinc:718-7");
    expect(m({ name: "平均红细胞体积", analyte: "Mean corpuscular volume (MCV)", unit: "fL", v: 89 })).toBe("loinc:787-2");
  });

  it("matches a urine microalbumin report: albumin, urine creatinine and their ratio", () => {
    const u = { specimen: "urine" as const };
    expect(m({ name: "尿微量白蛋白", analyte: "Microalbumin", v: 10.45, unit: "mg/L", ...u })).toBe("loinc:14957-5");
    expect(m({ name: "肌酐(CREA.)", analyte: "Creatinine", v: 53.61, unit: "mg/dL", ...u })).toBe("loinc:2161-8");
    expect(m({ name: "尿微量白蛋白/肌酐(ACR)", analyte: "Microalbumin/Creatinine", v: 19.49, unit: "mg/g", ...u })).toBe("loinc:14959-1");
    expect(m({ name: "肌酐(CREA.)", analyte: "Creatinine", v: 88, unit: "umol/L" })).toBe("loinc:2160-0");
  });

  it("keeps the catalog's chosen codes ahead of LOINC's other common results, and reads only results", () => {
    expect(m({ name: "GLB", v: 27, unit: "g/L" })).toBe("loinc:10834-0");
    expect(m({ name: "LYMPH", v: 33, unit: "%" })).toBe("loinc:736-9");
    expect(m({ name: "NEUT", v: 55, unit: "%" })).toBe("loinc:770-8");
    expect(m({ name: "SaO2", v: 98, unit: "%" })).toBe("loinc:59408-5");
    expect(m({ name: "Wt", v: 70, unit: "kg" })).toBe("loinc:29463-7");
    expect(m({ name: "乳酸(Lac)", v: 1.2, unit: "mmol/L" })).toBe("loinc:32693-4");
    expect(m({ name: "Age", v: 45 })).toBeNull();
    expect(m({ name: "血红蛋白", v: "阴性" })).toBeNull();
    expect(m({ name: "降钙素原(PCT)", analyte: "Procalcitonin", v: 0.04, unit: "ng/mL" })).toBe("loinc:33959-8");
  });

  it("takes a name and its abbreviation as one result only when both name the same test", () => {
    expect(codeFor({ name: "SGPT/ALT", v: 30 })).toBe("loinc:1742-6");
    expect(codeFor({ name: "白蛋白/球蛋白", v: 1.5 })).toBeNull();
  });

  it("leaves a row it cannot name unmatched", () => {
    expect(m({ name: "报告说明" })).toBeNull();
  });
});
