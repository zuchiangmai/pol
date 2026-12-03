interface MetricUnitRef {
  code: string;
  unit: string;
}

const FAMILIES: Record<string, Record<string, number>> = {
  mass: { kg: 1, g: 1e-3, mg: 1e-6, ug: 1e-9, "[lb_av]": 0.45359237, "[oz_av]": 0.028349523125, "[stone_av]": 6.35029318 },
  length: { m: 1, mm: 1e-3, cm: 1e-2, km: 1e3, "[in_i]": 0.0254, "[ft_i]": 0.3048, "[yd_i]": 0.9144, "[mi_i]": 1609.344 },
  energy: { kcal: 1, cal: 1e-3, kJ: 1 / 4.184, J: 1 / 4184 },
  volume: { L: 1, mL: 1e-3, dL: 0.1, "[gal_us]": 3.785411784, "[foz_us]": 0.0295735295625 },
  pressure: { "mm[Hg]": 1, "cm[Hg]": 10, kPa: 760 / 101.325 },
  time: { s: 1, ms: 1e-3, min: 60, h: 3600 },
  speed: { "m/s": 1, "km/h": 1 / 3.6, "[mi_i]/h": 0.44704, "[ft_i]/s": 0.3048 },
  massconc: {
    "g/L": 1,
    "g/dL": 10,
    "g/mL": 1000,
    "mg/L": 1e-3,
    "mg/dL": 1e-2,
    "ug/mL": 1e-3,
    "ug/dL": 1e-5,
    "ug/L": 1e-6,
    "ng/mL": 1e-6,
    "ng/dL": 1e-8,
    "ng/L": 1e-9,
    "pg/mL": 1e-9,
    "pg/L": 1e-12,
  },
  molconc: { "mol/L": 1, "mmol/L": 1e-3, "umol/L": 1e-6, "nmol/L": 1e-9, "pmol/L": 1e-12 },
  massratio: { "g/g": 1, "mg/mg": 1, "mg/g": 1e-3, "ug/mg": 1e-3, "ug/g": 1e-6 },
  arbconc: { "[arb'U]/mL": 1, "[arb'U]/L": 1e-3, "k[arb'U]/L": 1 },
  iuconc: { "[IU]/L": 1, "k[IU]/L": 1e3, "m[IU]/L": 1e-3, "[IU]/mL": 1e3, "k[IU]/mL": 1e6, "m[IU]/mL": 1, "u[IU]/mL": 1e-3 },
  cellconc: {
    "10*3/uL": 1,
    "10*9/L": 1,
    "/nL": 1,
    "10*3/mm3": 1,
    "/uL": 1e-3,
    "/mm3": 1e-3,
    "10*6/uL": 1e3,
    "10*12/L": 1e3,
    "/pL": 1e3,
    "10*6/mm3": 1e3,
  },
};

const FAMILY_OF = new Map<string, string>();
for (const [fam, units] of Object.entries(FAMILIES)) for (const u of Object.keys(units)) FAMILY_OF.set(u, fam);
const fac = (fam: string, unit: string): number | undefined => (FAMILIES[fam] as Record<string, number>)[unit];

const ALIASES: Record<string, readonly string[]> = {
  "/min": ["bpm", "{beats}/min", "1/min"],
  "mm[Hg]": ["mmHg"],
  Cel: ["°C", "C"],
};

/** 绝对温度：可以有摄氏/华氏。温差（delta）不能加 32，所以不在这里。 */
export const ABSOLUTE_TEMPERATURE: ReadonlySet<string> = new Set([
  "loinc:8310-5",
  "x:skin_temperature",
  "x:wrist_temperature",
  "x:reproductive_basal_body_temperature",
  "x:daily_sleep_skin_temperature",
]);

type Linear = readonly [factor: number, offset: number];

/** 指标专用：unit -> 规范值 = 值 × factor + offset。 */
export const SPECIAL: Record<string, Record<string, Linear>> = {
  "loinc:17856-6": { "mmol/mol": [0.09148, 2.152] },
  "loinc:4548-4": { "mmol/mol": [0.09148, 2.152] },
  "loinc:6768-6": { "U/L": [1, 0] },
  "loinc:2324-2": { "U/L": [1, 0] },
  "loinc:14804-9": { "U/L": [1, 0] },
  "loinc:2951-2": { "meq/L": [1, 0] },
  "loinc:2823-3": { "meq/L": [1, 0] },
  "loinc:2075-0": { "meq/L": [1, 0] },
  "loinc:2028-9": { "meq/L": [1, 0] },
  "loinc:20448-7": { "pmol/L": [1 / 6.945, 0] },
};

/** 分子量（g/mol），质量浓度与摩尔浓度互换用。来源：PubChem / IUPAC 原子量。
    尿素氮（3094-0）按氮原子量 28.014（每个尿素分子 2 个 N），摩尔侧是尿素的 mmol/L。 */
export const MOLAR_MASS: Record<string, number> = {
  "loinc:2339-0": 180.156,
  "loinc:2345-7": 180.156,
  "loinc:1558-6": 180.156,
  "loinc:15074-8": 180.156,
  "loinc:2093-3": 386.654,
  "loinc:2085-9": 386.654,
  "loinc:18262-6": 386.654,
  "loinc:13457-7": 386.654,
  "loinc:2571-8": 885.7,
  "loinc:2160-0": 113.118,
  "loinc:2161-8": 113.118,
  "loinc:3094-0": 28.014,
  "loinc:3084-1": 168.11,
  "loinc:1975-2": 584.66,
  "loinc:17861-6": 40.078,
  "loinc:2777-1": 30.974,
  "loinc:2498-4": 55.845,
  "loinc:2500-7": 55.845,
  "loinc:2143-6": 362.46,
  "loinc:2986-8": 288.42,
  "loinc:1989-3": 400.64,
  "loinc:62292-8": 400.64,
  "loinc:3026-2": 776.87,
  "loinc:3024-7": 776.87,
  "loinc:3053-6": 650.98,
  "loinc:3051-0": 650.98,
  "loinc:2132-9": 1355.37,
  "loinc:2284-8": 441.4,
};

const CELSIUS_OTHER: Record<string, Linear> = { "[degF]": [5 / 9, -160 / 9], K: [1, -273.15] };

function linear(m: MetricUnitRef, unit: string): Linear | null {
  if (unit === m.unit || ALIASES[m.unit]?.includes(unit)) return [1, 0];
  const special = SPECIAL[m.code]?.[unit];
  if (special) return special;
  if (m.unit === "Cel" && ABSOLUTE_TEMPERATURE.has(m.code) && CELSIUS_OTHER[unit]) return CELSIUS_OTHER[unit];
  const fam = FAMILY_OF.get(m.unit);
  if (!fam) return null;
  const ufam = FAMILY_OF.get(unit);
  if (ufam === fam) return [(fac(fam, unit) as number) / (fac(fam, m.unit) as number), 0];
  const mw = MOLAR_MASS[m.code];
  if (mw && fam === "massconc" && ufam === "molconc")
    return [((fac("molconc", unit) as number) * mw) / (fac("massconc", m.unit) as number), 0];
  if (mw && fam === "molconc" && ufam === "massconc")
    return [(fac("massconc", unit) as number) / mw / (fac("molconc", m.unit) as number), 0];
  return null;
}

/** 该指标可选的单位，规范单位在最前。只有一个就是单单位指标。 */
export function allowedUnits(m: MetricUnitRef): string[] {
  const out = [m.unit];
  const add = (u: string) => {
    if (!out.includes(u) && linear(m, u)) out.push(u);
  };
  const fam = FAMILY_OF.get(m.unit);
  if (fam) for (const u of Object.keys(FAMILIES[fam] as Record<string, number>)) add(u);
  const mw = MOLAR_MASS[m.code];
  if (mw && fam === "massconc") for (const u of Object.keys(FAMILIES.molconc as Record<string, number>)) add(u);
  if (mw && fam === "molconc") for (const u of Object.keys(FAMILIES.massconc as Record<string, number>)) add(u);
  for (const u of Object.keys(SPECIAL[m.code] ?? {})) add(u);
  if (m.unit === "Cel") for (const u of Object.keys(CELSIUS_OTHER)) add(u);
  return out;
}

export const isMultiUnit = (m: MetricUnitRef): boolean => allowedUnits(m).length > 1;

/** 换算到规范单位。未知单位返回 null；规范单位（及同值写法）原样返回。 */
export function toCanonical(m: MetricUnitRef, value: number, unit: string): number | null {
  const l = linear(m, unit);
  if (!l) return null;
  return l[0] === 1 && l[1] === 0 ? value : value * l[0] + l[1];
}

/** 规范值换回某个单位（界面显示、往返测试用）。 */
export function fromCanonical(m: MetricUnitRef, value: number, unit: string): number | null {
  const l = linear(m, unit);
  if (!l) return null;
  return l[0] === 1 && l[1] === 0 ? value : (value - l[1]) / l[0];
}
