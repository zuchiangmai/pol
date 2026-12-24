import { describe, expect, it } from "vitest";
import { CHINA_PAR_RANGE, chinaPar, chinaParBand } from "../src/client/lib/health/score/cvd/china-par.ts";
import { ckdEpi2021 } from "../src/client/lib/health/score/cvd/egfr.ts";
import { preventAscvd } from "../src/client/lib/health/score/cvd/prevent.ts";
import { ESC_REGION } from "../src/client/lib/health/score/cvd/regions.ts";
import { type EscRegion, score2, score2Band } from "../src/client/lib/health/score/cvd/score2.ts";

const pct = (f: number) => f * 100;
const MMOL = 0.0259;

describe("SCORE2", () => {
  const worked: [EscRegion, "male" | "female", number][] = [
    ["low", "male", 6.31],
    ["low", "female", 4.33],
    ["moderate", "male", 8.11],
    ["moderate", "female", 5.23],
    ["high", "male", 8.81],
    ["high", "female", 7.13],
    ["veryHigh", "male", 15.06],
    ["veryHigh", "female", 14.13],
  ];
  it.each(worked)("matches the supplement worked example, %s %s", (region, sex, want) => {
    const got = pct(score2({ sex, age: 50, smoker: true, sbp: 140, tcMmol: 6.3, hdlMmol: 1.4 }, region));
    expect(Math.abs(got - want)).toBeLessThan(0.01);
  });

  const cases: [EscRegion, "male" | "female", number, boolean, number, number, number, number][] = [
    ["low", "male", 45, false, 110, 5, 2, 1.1],
    ["veryHigh", "female", 45, true, 140, 5, 2, 6.0],
    ["high", "male", 48, true, 160, 8, 2, 10.0],
    ["low", "male", 75, true, 140, 5.5, 1.3, 18.6],
    ["low", "female", 75, true, 140, 5.5, 1.3, 15.2],
    ["low", "male", 75, false, 140, 5.5, 1.3, 13.3],
    ["low", "female", 75, false, 110, 5, 2, 6.1],
    ["moderate", "male", 75, true, 140, 5.5, 1.3, 23.9],
    ["moderate", "female", 75, true, 140, 5.5, 1.3, 20.0],
    ["high", "male", 75, true, 140, 6, 1.3, 29.2],
    ["high", "female", 75, true, 110, 5, 2, 19.0],
    ["veryHigh", "male", 75, true, 140, 6, 1.3, 40.8],
    ["veryHigh", "female", 75, true, 140, 6, 1.3, 46.2],
  ];
  it.each(cases)("matches published %s %s age %d", (region, sex, age, smoker, sbp, tc, hdl, want) => {
    const got = pct(score2({ sex, age, smoker, sbp, tcMmol: tc, hdlMmol: hdl }, region));
    expect(Math.abs(got - want)).toBeLessThanOrEqual(0.1);
  });

  it("matches the reference script on extra vectors", () => {
    const run = (r: EscRegion, sex: "male" | "female", age: number, sbp: number, tc: number, hdl: number) =>
      pct(score2({ sex, age, smoker: false, sbp, tcMmol: tc, hdlMmol: hdl }, r));
    expect(run("moderate", "female", 60, 130, 5, 1.6)).toBeCloseTo(3.593, 2);
    expect(run("high", "male", 69, 150, 6, 1.1)).toBeCloseTo(17.364, 2);
    expect(run("low", "female", 40, 120, 5, 1.5)).toBeCloseTo(0.687, 2);
    expect(run("veryHigh", "male", 70, 150, 6, 1.4)).toBeCloseTo(29.644, 2);
    expect(run("moderate", "female", 85, 150, 6, 1.4)).toBeCloseTo(30.48, 2);
  });

  it("bands by age as in ESC 2021 Table 5", () => {
    expect(score2Band(45, 2.44)).toBe("lowModerate");
    expect(score2Band(45, 2.5)).toBe("high");
    expect(score2Band(49, 7.5)).toBe("veryHigh");
    expect(score2Band(50, 4.94)).toBe("lowModerate");
    expect(score2Band(50, 4.96)).toBe("high");
    expect(score2Band(69, 10)).toBe("veryHigh");
    expect(score2Band(70, 7.44)).toBe("lowModerate");
    expect(score2Band(70, 15)).toBe("veryHigh");
  });

  it("maps countries to the ESC 2021 regions", () => {
    expect(ESC_REGION.get("GB")).toBe("low");
    expect(ESC_REGION.get("DE")).toBe("moderate");
    expect(ESC_REGION.get("PL")).toBe("high");
    expect(ESC_REGION.get("RU")).toBe("veryHigh");
    expect(ESC_REGION.get("CN")).toBeUndefined();
    expect(ESC_REGION.size).toBe(56);
  });
});

describe("PREVENT ASCVD", () => {
  const base = { egfr: 90, statin: false };
  const cases: [string, Parameters<typeof preventAscvd>[0], number, number][] = [
    [
      "P1",
      { ...base, sex: "female", age: 50, tcMgdl: 240, hdlMgdl: 55, sbp: 160, bpTreated: true, diabetes: false, smoker: false },
      3.6376,
      3.6,
    ],
    [
      "P2",
      { ...base, sex: "female", age: 50, tcMgdl: 240, hdlMgdl: 55, sbp: 160, bpTreated: true, diabetes: false, smoker: true },
      5.9853,
      6.0,
    ],
    [
      "R1",
      { ...base, sex: "female", age: 50, tcMgdl: 200, hdlMgdl: 45, sbp: 160, bpTreated: true, diabetes: true, smoker: false },
      9.1951,
      9.2,
    ],
    [
      "R2",
      { ...base, sex: "male", age: 50, tcMgdl: 200, hdlMgdl: 45, sbp: 160, bpTreated: true, diabetes: true, smoker: false },
      10.1944,
      10.2,
    ],
    [
      "Y1",
      { sex: "female", age: 40, tcMgdl: 200, hdlMgdl: 50, sbp: 120, bpTreated: true, statin: true, diabetes: true, smoker: true, egfr: 70 },
      4.7237,
      4.7,
    ],
    [
      "Y5",
      { sex: "male", age: 68, tcMgdl: 300, hdlMgdl: 85, sbp: 150, bpTreated: false, statin: true, diabetes: false, smoker: true, egfr: 65 },
      12.8762,
      12.9,
    ],
    [
      "W1",
      {
        sex: "female",
        age: 33.94837059452007,
        tcMgdl: 130,
        hdlMgdl: 20,
        sbp: 199.99999999999997,
        bpTreated: false,
        statin: true,
        diabetes: false,
        smoker: true,
        egfr: 139,
      },
      7.6451,
      7.6,
    ],
    [
      "X1",
      {
        sex: "male",
        age: 45,
        tcMgdl: 180,
        hdlMgdl: 50,
        sbp: 105,
        bpTreated: false,
        statin: false,
        diabetes: false,
        smoker: false,
        egfr: 100,
      },
      1.0013,
      1.0,
    ],
    [
      "X2",
      { sex: "female", age: 70, tcMgdl: 250, hdlMgdl: 40, sbp: 150, bpTreated: true, statin: true, diabetes: true, smoker: true, egfr: 45 },
      28.0864,
      28.1,
    ],
    [
      "X3",
      { sex: "male", age: 60, tcMgdl: 220, hdlMgdl: 35, sbp: 135, bpTreated: false, statin: true, diabetes: false, smoker: true, egfr: 55 },
      10.0106,
      10.0,
    ],
  ];
  it.each(cases)("matches %s", (_, input, exact, published) => {
    const got = pct(preventAscvd(input));
    expect(Math.abs(got - exact)).toBeLessThan(0.001);
    expect(Math.abs(got - published)).toBeLessThanOrEqual(0.05);
  });
});

describe("China-PAR", () => {
  const P = {
    age: 60,
    north: true,
    urban: true,
    waistCm: 80,
    tcMgdl: 210,
    hdlMgdl: 55,
    sbp: 130,
    bpTreated: false,
    diabetes: true,
    smoker: false,
    family: false,
  };
  const mmol = (o: { tc: number; hdl: number }) => ({ tcMgdl: o.tc / MMOL, hdlMgdl: o.hdl / MMOL });
  const cases: [string, Parameters<typeof chinaPar>[0], number, number][] = [
    ["P1", { ...P, sex: "male" }, 10.819, 10.8],
    ["P2", { ...P, sex: "female" }, 10.21, 10.2],
    ["T40M", { ...P, sex: "male", age: 40 }, 2.17, 2.2],
    ["T50M", { ...P, sex: "male", age: 50 }, 5.3, 5.3],
    ["T70M", { ...P, sex: "male", age: 70 }, 19.3, 19.3],
    ["T40F", { ...P, sex: "female", age: 40 }, 2.42, 2.4],
    ["T50F", { ...P, sex: "female", age: 50 }, 5.38, 5.4],
    ["T70F", { ...P, sex: "female", age: 70 }, 17.23, 17.2],
    [
      "G1",
      {
        sex: "male",
        age: 40,
        north: true,
        urban: true,
        waistCm: 80,
        ...mmol({ tc: 5.2, hdl: 1.3 }),
        sbp: 145,
        bpTreated: false,
        diabetes: false,
        smoker: false,
        family: true,
      },
      4.717,
      4.7,
    ],
    [
      "E1",
      {
        sex: "male",
        age: 55,
        north: false,
        urban: false,
        waistCm: 92,
        ...mmol({ tc: 6, hdl: 1 }),
        sbp: 150,
        bpTreated: true,
        diabetes: false,
        smoker: true,
        family: false,
      },
      14.103,
      14.1,
    ],
    [
      "E3",
      {
        sex: "male",
        age: 70,
        north: true,
        urban: false,
        waistCm: 88,
        ...mmol({ tc: 5.5, hdl: 1.1 }),
        sbp: 160,
        bpTreated: true,
        diabetes: true,
        smoker: false,
        family: false,
      },
      36.845,
      36.8,
    ],
    [
      "E8",
      {
        sex: "male",
        age: 74,
        north: false,
        urban: true,
        waistCm: 95,
        ...mmol({ tc: 4.2, hdl: 0.9 }),
        sbp: 135,
        bpTreated: true,
        diabetes: false,
        smoker: true,
        family: true,
      },
      7.896,
      7.9,
    ],
    [
      "E9",
      {
        sex: "male",
        age: 35,
        north: true,
        urban: false,
        waistCm: 75,
        ...mmol({ tc: 4.6, hdl: 1.4 }),
        sbp: 120,
        bpTreated: false,
        diabetes: false,
        smoker: true,
        family: false,
      },
      1.165,
      1.2,
    ],
    [
      "E4",
      {
        sex: "female",
        age: 50,
        north: false,
        urban: true,
        waistCm: 78,
        ...mmol({ tc: 5, hdl: 1.5 }),
        sbp: 118,
        bpTreated: false,
        diabetes: false,
        smoker: false,
        family: false,
      },
      1.293,
      1.3,
    ],
    [
      "E5",
      {
        sex: "female",
        age: 65,
        north: true,
        urban: false,
        waistCm: 90,
        ...mmol({ tc: 6.2, hdl: 1.2 }),
        sbp: 150,
        bpTreated: true,
        diabetes: true,
        smoker: true,
        family: true,
      },
      35.095,
      35.1,
    ],
    [
      "E6",
      {
        sex: "female",
        age: 45,
        north: true,
        urban: true,
        waistCm: 82,
        ...mmol({ tc: 5.4, hdl: 1.3 }),
        sbp: 142,
        bpTreated: false,
        diabetes: false,
        smoker: false,
        family: true,
      },
      3.002,
      3.0,
    ],
    [
      "E7",
      {
        sex: "female",
        age: 35,
        north: false,
        urban: false,
        waistCm: 70,
        ...mmol({ tc: 4.5, hdl: 1.6 }),
        sbp: 110,
        bpTreated: false,
        diabetes: false,
        smoker: false,
        family: false,
      },
      0.186,
      0.2,
    ],
    [
      "H2",
      {
        sex: "female",
        age: 58,
        north: false,
        urban: true,
        waistCm: 88,
        ...mmol({ tc: 7.5, hdl: 2.6 }),
        sbp: 135,
        bpTreated: false,
        diabetes: false,
        smoker: false,
        family: false,
      },
      3.453,
      3.5,
    ],
  ];
  it.each(cases)("matches the official calculator, %s", (_, input, exact, shown) => {
    const got = pct(chinaPar(input));
    expect(Math.abs(got - exact)).toBeLessThan(0.01);
    expect(Math.abs(got - shown)).toBeLessThanOrEqual(0.1);
  });

  it("bands on the shown one-decimal value", () => {
    expect(chinaParBand(4.94)).toBe("low");
    expect(chinaParBand(4.96)).toBe("moderate");
    expect(chinaParBand(9.94)).toBe("moderate");
    expect(chinaParBand(9.96)).toBe("high");
  });

  it("keeps the derivation age range", () => {
    expect(CHINA_PAR_RANGE.age).toEqual([35, 74]);
  });
});

describe("CKD-EPI 2021", () => {
  it("matches published values", () => {
    expect(ckdEpi2021(1.0, 50, "male")).toBeCloseTo(91.7, 0);
    expect(ckdEpi2021(0.8, 50, "female")).toBeCloseTo(89.4, 0);
  });
});
