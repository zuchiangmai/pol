export type EscRegion = "low" | "moderate" | "high" | "veryHigh";

interface Score2Input {
  sex: "male" | "female";
  age: number;
  smoker: boolean;
  sbp: number;
  tcMmol: number;
  hdlMmol: number;
}

const CORE = {
  male: {
    age: 0.3742,
    smoking: 0.6012,
    sbp: 0.2777,
    tc: 0.1458,
    hdl: -0.2698,
    ageSmk: -0.0755,
    ageSbp: -0.0255,
    ageTc: -0.0281,
    ageHdl: 0.0426,
    s0: 0.9605,
  },
  female: {
    age: 0.4648,
    smoking: 0.7744,
    sbp: 0.3131,
    tc: 0.1002,
    hdl: -0.2606,
    ageSmk: -0.1088,
    ageSbp: -0.0277,
    ageTc: -0.0226,
    ageHdl: 0.0613,
    s0: 0.9776,
  },
};

const OLD = {
  male: {
    age: 0.0634,
    smoking: 0.3524,
    sbp: 0.0094,
    tc: 0.085,
    hdl: -0.3564,
    ageSmk: -0.0247,
    ageSbp: -0.0005,
    ageTc: 0.0073,
    ageHdl: 0.0091,
    s0: 0.7576,
    mean: 0.0929,
  },
  female: {
    age: 0.0789,
    smoking: 0.4921,
    sbp: 0.0102,
    tc: 0.0605,
    hdl: -0.304,
    ageSmk: -0.0255,
    ageSbp: -0.0004,
    ageTc: -0.0009,
    ageHdl: 0.0154,
    s0: 0.8082,
    mean: 0.229,
  },
};

const SCALE: Record<"core" | "old", Record<"male" | "female", Record<EscRegion, [number, number]>>> = {
  core: {
    male: { low: [-0.5699, 0.7476], moderate: [-0.1565, 0.8009], high: [0.3207, 0.936], veryHigh: [0.5836, 0.8294] },
    female: { low: [-0.738, 0.7019], moderate: [-0.3143, 0.7701], high: [0.571, 0.9369], veryHigh: [0.9412, 0.8329] },
  },
  old: {
    male: { low: [-0.34, 1.19], moderate: [0.01, 1.25], high: [0.08, 1.15], veryHigh: [0.05, 0.7] },
    female: { low: [-0.52, 1.01], moderate: [-0.1, 1.1], high: [0.38, 1.09], veryHigh: [0.38, 0.69] },
  },
};

export const SCORE2_RANGE = { age: [40, 89], sbp: [80, 220], tcMmol: [2, 15], hdlMmol: [0.3, 4] } as const;

export const isOlder = (age: number): boolean => age >= 70;

export function score2(p: Score2Input, region: EscRegion): number {
  const smk = p.smoker ? 1 : 0;
  let lpRisk: number;
  if (isOlder(p.age)) {
    const c = OLD[p.sex];
    const a = p.age - 73;
    const s = p.sbp - 150;
    const tc = p.tcMmol - 6;
    const h = p.hdlMmol - 1.4;
    const lp =
      c.age * a + c.smoking * smk + c.sbp * s + c.tc * tc + c.hdl * h + a * (c.ageSmk * smk + c.ageSbp * s + c.ageTc * tc + c.ageHdl * h);
    lpRisk = lp - c.mean + Math.log(-Math.log(c.s0));
  } else {
    const c = CORE[p.sex];
    const a = (p.age - 60) / 5;
    const s = (p.sbp - 120) / 20;
    const tc = p.tcMmol - 6;
    const h = (p.hdlMmol - 1.3) / 0.5;
    const lp =
      c.age * a + c.smoking * smk + c.sbp * s + c.tc * tc + c.hdl * h + a * (c.ageSmk * smk + c.ageSbp * s + c.ageTc * tc + c.ageHdl * h);
    lpRisk = lp + Math.log(-Math.log(c.s0));
  }
  const [s1, s2] = SCALE[isOlder(p.age) ? "old" : "core"][p.sex][region];
  return 1 - Math.exp(-Math.exp(s1 + s2 * lpRisk));
}

export function score2Band(age: number, pct: number): "lowModerate" | "high" | "veryHigh" {
  const [hi, vhi] = age < 50 ? [2.5, 7.5] : age < 70 ? [5, 10] : [7.5, 15];
  const shown = Math.round(pct * 10) / 10;
  return shown >= vhi ? "veryHigh" : shown >= hi ? "high" : "lowModerate";
}
