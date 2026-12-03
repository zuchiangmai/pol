import { describe, expect, it } from "vitest";
import lex from "../src/client/lib/health/ocr/loinc.json" with { type: "json" };
import { indexOf, type Row, specimenOf } from "../src/client/lib/health/ocr/loinc.ts";
import { REPORT_METRICS } from "../src/client/lib/health/ocr/metrics.ts";
import { candidatesFor, resolverOf, settle } from "../src/client/lib/health/ocr/resolve.ts";
import { sameUnit } from "../src/client/lib/health/ocr/unit.ts";

const r = resolverOf(indexOf(lex, REPORT_METRICS));
const code = (...a: Parameters<typeof settle>) => settle(...a)?.code ?? null;
const urine = { specimen: "urine" as const };
const row = (name: string, analyte: string, v: number | string, unit = "", extra: Partial<Row> = {}): Row => ({
  name,
  analyte,
  v,
  unit,
  ...extra,
});

describe("candidates for the model to choose from", () => {
  it("finds the right test among a row's candidates by the words of its names, for tests no name table lists", () => {
    const cases: [Row, string][] = [
      [row("尿微量白蛋白(U-mAlb)", "Microalbumin (mAlb)", 10.45, "mg/L", urine), "loinc:14957-5"],
      [row("肌酐(CREA.)", "Creatinine (CREA)", 53.61, "mg/dL"), "loinc:2161-8"],
      [row("尿微量白蛋白/肌酐(ACR)", "Albumin/Creatinine (ACR)", 19.49, "mg/g", urine), "loinc:14959-1"],
      [row("游离甲状腺素(FT4)", "Thyroxine free (FT4)", 15, "pmol/L"), "loinc:3024-7"],
      [row("总甲状腺素(TT4)", "Thyroxine (T4)", 100, "nmol/L"), "loinc:3026-2"],
      [row("乙肝核心抗体(HBcAb)", "Hepatitis B virus core Ab (HBcAb)", "阳性"), "loinc:16933-4"],
      [row("梅毒螺旋体抗体(TPPA)", "Treponema pallidum Ab (TPPA)", "阴性"), "loinc:47236-5"],
      [row("中性粒细胞绝对值(NEUT#)", "Neutrophils (NEUT#)", 3.5, "10^9/L"), "loinc:751-8"],
    ];
    for (const [x, code] of cases) expect([x.name, candidatesFor(r, x)]).toEqual([x.name, expect.arrayContaining([code])]);
  });

  it("offers only codes of the row's kind of result", () => {
    for (const c of candidatesFor(r, row("乙肝核心抗体", "Hepatitis B virus core Ab", "阳性")))
      expect(r.index.terms.get(c)?.text).toBe(true);
    for (const c of candidatesFor(r, row("肌酐", "Creatinine", 88, "umol/L"))) expect(r.index.terms.get(c)?.text).toBe(false);
  });
});

describe("checking a proposed code on LOINC's axes", () => {
  it("keeps a code whose quantity the printed unit converts to", () => {
    expect(code(r, "loinc:3024-7", row("游离甲状腺素(FT4)", "Thyroxine free", 15, "pmol/L"))).toBe("loinc:3024-7");
    expect(code(r, "loinc:2161-8", row("肌酐(CREA.)", "Creatinine", 53.61, "mg/dL", urine))).toBe("loinc:2161-8");
  });

  it("moves to the sibling of the same component and specimen whose quantity the unit measures", () => {
    expect(code(r, "loinc:14959-1", row("ACR", "Albumin/Creatinine", 2.2, "mg/mmol", urine))).toBe("loinc:30000-4");
  });

  it("never moves across time aspects or kinds of quantity", () => {
    const day = code(r, "loinc:2162-6", row("24小时尿肌酐", "Creatinine", 90, "mg/dL", urine));
    expect(day === null || r.index.terms.get(day)?.time === r.index.terms.get("loinc:2162-6")?.time).toBe(true);
    expect(code(r, "loinc:2965-2", row("尿渗透压", "Osmolality", 600, "mOsm/kg", urine))).toBeNull();
  });

  it("reads a name that contains 尿 inside another word as no specimen", () => {
    expect(specimenOf({ name: "N末端B型钠尿肽前体(NT-proBNP)" })).toBeNull();
    expect(specimenOf({ name: "葡萄糖", panel: "糖尿病筛查" })).toBeNull();
    expect(specimenOf({ name: "尿酸" })).toBeNull();
    expect(specimenOf({ name: "24小时尿蛋白" })).toBe("urine");
    expect(specimenOf({ name: "随机尿微量白蛋白" })).toBe("urine");
    expect(specimenOf({ name: "白细胞", panel: "尿常规" })).toBe("urine");
    expect(specimenOf({ name: "白细胞", panel: "胸水常规" })).toBe("other");
  });

  it("refuses a code of another specimen than the row names, of the other kind of result, or with no fitting quantity", () => {
    expect(code(r, "loinc:2160-0", row("肌酐(CREA.)", "Creatinine", 53.61, "mg/dL", urine))).toBeNull();
    expect(settle(r, "loinc:2161-8", row("肌酐(CREA.)", "Creatinine", 53.61, "mg/dL"))).toEqual({ code: "loinc:2161-8", firm: false });
    expect(settle(r, "loinc:2161-8", row("肌酐(CREA.)", "Creatinine", 53.61, "mg/dL", urine))).toEqual({
      code: "loinc:2161-8",
      firm: true,
    });
    expect(code(r, "loinc:2345-7", row("葡萄糖", "Glucose", 3.1, "mmol/L", { panel: "脑脊液生化" }))).toBeNull();
    expect(code(r, "loinc:26464-8", row("白细胞", "Leukocytes", 5, "/uL", { panel: "胸水常规" }))).toBeNull();
    expect(code(r, "loinc:770-8", row("中性粒细胞比率", "Neutrophils/Leukocytes", 0.55))).toBeNull();
    expect(code(r, "loinc:2160-0", row("肌酐", "Creatinine", "阴性"))).toBeNull();
    expect(code(r, "loinc:2160-0", row("肌酐", "Creatinine", 88, "mm/h"))).toBeNull();
    expect(code(r, "loinc:not-a-code", row("肌酐", "Creatinine", 88, "umol/L"))).toBeNull();
  });
});

describe("mass and molar twins", () => {
  it("keeps one test on the listed code when the unit converts to it, and takes the molar twin only when it does not", () => {
    expect(code(r, "loinc:14682-9", row("肌酐(Cr)", "Creatinine", 78, "umol/L"))).toBe("loinc:2160-0");
    expect(code(r, "loinc:1968-7", row("直接胆红素(DBIL)", "Bilirubin direct", 3.8, "umol/L"))).toBe("loinc:14629-0");
    expect(code(r, "loinc:3091-6", row("尿素(Urea)", "Urea", 5.4, "mmol/L"))).toBe("loinc:22664-7");
  });

  it("lists the codes a row's unit fits first, without dropping the rest", () => {
    const got = candidatesFor(r, row("总蛋白(TP)", "Total protein", 72.4, "g/L"));
    expect(got).toContain("loinc:2885-2");
    expect(got.indexOf("loinc:2885-2")).toBeLessThan(got.indexOf("loinc:35706-1") === -1 ? 99 : got.indexOf("loinc:35706-1"));
  });
});

describe("tests LOINC tells apart by method, and arbitrary units", () => {
  it("keeps codes whose methods differ apart, and folds a code for one method into the listed code for any method", () => {
    expect(candidatesFor(r, row("凝血酶原时间(PT)", "Prothrombin time (PT)", 12.1, "s"))).toContain("loinc:5902-2");
    expect(code(r, "loinc:5902-2", row("凝血酶原时间(PT)", "Prothrombin time (PT)", 12.1, "s"))).toBe("loinc:5902-2");
    expect(code(r, "loinc:6690-2", row("白细胞计数(WBC)", "Leukocytes", 6.2, "10^9/L"))).toBe("loinc:26464-8");
    expect(code(r, "loinc:2708-6", row("动脉血氧饱和度(SaO2)", "Oxygen saturation", 97, "%"))).toBe("loinc:2708-6");
    expect(code(r, "loinc:26453-1", row("红细胞计数(RBC)", "Erythrocytes", 4.6, "10^12/L"))).toBe("loinc:789-8");
    expect(code(r, "loinc:30428-7", row("平均红细胞体积(MCV)", "MCV", 90, "fL"))).toBe("loinc:787-2");
    expect(code(r, "loinc:3016-3", row("促甲状腺激素(TSH)", "Thyrotropin", 2.1, "mIU/L"))).toBe("loinc:11579-0");
    expect(code(r, "loinc:22748-8", row("低密度脂蛋白胆固醇(LDL-C)", "LDL cholesterol", 2.8, "mmol/L"))).toBe("loinc:22748-8");
    expect(code(r, "loinc:2089-1", row("低密度脂蛋白胆固醇(LDL-C)", "LDL cholesterol", 2.8, "mmol/L"))).toBe("loinc:22748-8");
    expect(code(r, "loinc:76486-0", row("超敏C反应蛋白(hs-CRP)", "hs-CRP", 0.8, "mg/L"))).toBe("loinc:1988-5");
    expect(code(r, "loinc:62235-7", row("白蛋白(ALB)", "Albumin", 45, "g/L"))).toBe("loinc:1751-7");
    expect(code(r, "loinc:5821-4", row("白细胞", "Leukocytes", 2, "/HPF", { specimen: "urine" }))).toBeNull();
  });

  it("reads printed U/mL as arbitrary units and ignores a unit's annotation", () => {
    expect(sameUnit("U/mL", "[arb'U]/mL")).toBe(true);
    expect(sameUnit("U/mL", "[IU]/mL")).toBe(false);
    expect(sameUnit("mL/min/1.73m2", "mL/min/{1.73_m2}")).toBe(true);
    expect(sameUnit("mmHg", "mm[Hg]")).toBe(true);
    expect(code(r, "loinc:10334-1", row("糖类抗原125(CA125)", "Cancer antigen 125", 12, "U/mL"))).toBe("loinc:10334-1");
    expect(code(r, "loinc:62238-1", row("eGFR", "eGFR (CKD-EPI)", 95, "mL/min/1.73m2"))).toBe("loinc:62238-1");
    expect(code(r, "loinc:48065-7", row("D-二聚体(D-D)", "D-dimer", 0.21, "mg/LFEU"))).toBeNull();
  });
});
