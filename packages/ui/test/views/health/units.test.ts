import { describe, expect, it } from "vitest";
import { CATALOG } from "../../../src/views/health/lib/health/metrics/catalog.data.ts";
import { LAB_METRICS } from "../../../src/views/health/lib/health/metrics/lab.ts";
import {
  ABSOLUTE_TEMPERATURE,
  allowedUnits,
  fromCanonical,
  isMultiUnit,
  MOLAR_MASS,
  SPECIAL,
  toCanonical,
} from "../../../src/views/health/lib/health/metrics/units.ts";

const metrics = [...CATALOG, ...LAB_METRICS].map(([code, name, unit]) => ({ code, name, unit }));
const by = (code: string) => {
  const m = metrics.find((x) => x.code === code);
  if (!m) throw new Error(`no ${code}`);
  return m;
};

describe("unit conversion", () => {
  it("leaves the canonical unit exactly as given", () => {
    const glucose = by("loinc:2339-0");
    expect(glucose.unit).toBe("mg/dL");
    for (const v of [0, 5.3, 99.123456789, 1e-9, 123456789.123]) expect(toCanonical(glucose, v, "mg/dL")).toBe(v);
  });

  it("converts known anchor values", () => {
    expect(toCanonical(by("loinc:2339-0"), 5.5, "mmol/L")).toBeCloseTo(99.09, 1);
    expect(toCanonical(by("loinc:2093-3"), 5, "mmol/L")).toBeCloseTo(193.3, 1);
    expect(toCanonical(by("loinc:2160-0"), 88.4, "umol/L")).toBeCloseTo(1.0, 2);
    expect(toCanonical(by("loinc:8310-5"), 98.6, "[degF]")).toBeCloseTo(37, 6);
    expect(toCanonical(by("loinc:29463-7"), 150, "[lb_av]")).toBeCloseTo(68.0389, 3);
    expect(toCanonical(by("loinc:8302-2"), 175, "cm")).toBeCloseTo(1.75, 9);
    expect(toCanonical(by("loinc:17856-6"), 53, "mmol/mol")).toBeCloseTo(7.0, 1);
    expect(toCanonical(by("loinc:2951-2"), 140, "meq/L")).toBe(140);
  });

  it("rejects an unknown unit", () => {
    expect(toCanonical(by("loinc:2339-0"), 5, "furlongs")).toBeNull();
    expect(toCanonical(by("loinc:2339-0"), 5, "kg")).toBeNull();
    expect(toCanonical(by("loinc:2339-0"), 5, "")).toBeNull();
    expect(fromCanonical(by("loinc:2339-0"), 5, "kg")).toBeNull();
  });

  it("round-trips every unit of every multi-unit metric", () => {
    const multi = metrics.filter(isMultiUnit);
    expect(multi.length).toBeGreaterThan(300);
    for (const m of multi) {
      const units = allowedUnits(m);
      expect(units[0], m.code).toBe(m.unit);
      expect(new Set(units).size, m.code).toBe(units.length);
      for (const u of units)
        for (const v of [0.001, 1, 5.3, 98.6, 12345.678]) {
          const c = toCanonical(m, v, u);
          expect(c, `${m.code} ${u}`).not.toBeNull();
          const back = fromCanonical(m, c as number, u) as number;
          expect(Math.abs(back - v), `${m.code} ${u} ${v}`).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(v)));
        }
    }
  });

  it("lists the canonical unit first and reports single-unit metrics as such", () => {
    expect(allowedUnits(by("loinc:2339-0"))[0]).toBe("mg/dL");
    expect(allowedUnits(by("loinc:2339-0"))).toContain("mmol/L");
    expect(isMultiUnit(by("loinc:8867-4"))).toBe(false); /* 心率只有 /min，bpm 只是同一个单位的写法 */
    expect(toCanonical(by("loinc:8867-4"), 60, "bpm")).toBe(60);
    expect(isMultiUnit(by("x:bia_resistance"))).toBe(false);
  });

  it("does not offer Fahrenheit for a temperature difference", () => {
    const delta = by("x:temperature_delta");
    expect(delta.unit).toBe("Cel");
    expect(allowedUnits(delta)).toEqual(["Cel"]);
    expect(toCanonical(delta, 1, "[degF]")).toBeNull();
  });

  it("classifies every Celsius metric as absolute or a difference", () => {
    for (const m of metrics.filter((x) => x.unit === "Cel")) {
      const delta = /delta/i.test(m.code);
      expect(ABSOLUTE_TEMPERATURE.has(m.code) !== delta, m.code).toBe(true);
    }
  });

  it("converts cell counts printed per microlitre to the catalog's thousands per microlitre", () => {
    const wbc = by("loinc:26464-8");
    expect(allowedUnits(wbc)).toContain("/uL");
    expect(toCanonical(wbc, 4260, "/uL")).toBeCloseTo(4.26, 6);
    expect(toCanonical(by("loinc:26515-7"), 245000, "/uL")).toBeCloseTo(245, 6);
    expect(toCanonical(by("loinc:789-8"), 5.27, "10*6/uL")).toBe(5.27);
    expect(toCanonical(by("loinc:26464-8"), 4.26, "10*9/L")).toBe(4.26);
  });

  it("accepts U/L for alkaline phosphatase and the IFCC unit for HbA1c", () => {
    expect(toCanonical(by("loinc:6768-6"), 66, "U/L")).toBe(66);
    expect(toCanonical(by("loinc:4548-4"), 48, "mmol/mol")).toBeCloseTo(6.54, 2);
    expect(toCanonical(by("loinc:1558-6"), 5.4, "mmol/L")).toBeCloseTo(97.3, 1);
  });

  it("keeps the special and molar-mass tables in step with the catalog", () => {
    for (const code of [...Object.keys(MOLAR_MASS), ...Object.keys(SPECIAL), ...ABSOLUTE_TEMPERATURE]) expect(by(code), code).toBeTruthy();
    for (const code of Object.keys(MOLAR_MASS)) expect(allowedUnits(by(code)).length, code).toBeGreaterThan(5);
  });
});
