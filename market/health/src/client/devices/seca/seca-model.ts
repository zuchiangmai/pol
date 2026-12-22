import type { BodyScan, LatestRow } from "../../db/handlers.ts";
import { BIRTH } from "../../lib/health/profile-values.ts";

export const C = {
  weight: "loinc:29463-7",
  height: "loinc:8302-2",
  bmi: "loinc:39156-5",
  fmp: "loinc:41982-0",
  smm: "x:body_skeletal_muscle_mass",
  wc: "x:waist_circumference",
  r: "x:bia_resistance",
  xc: "x:bia_reactance",
  fm: "x:fat_mass",
  fmi: "x:fat_mass_index",
  ffm: "x:fat_free_mass",
  ffmp: "x:fat_free_mass_percentage",
  ffmi: "x:fat_free_mass_index",
  tbw: "x:total_body_water",
  tbwp: "x:total_body_water_percentage",
  ecw: "x:extracellular_water",
  ecwp: "x:extracellular_water_percentage",
  wr: "x:ecw_tbw_ratio",
  smmp: "x:skeletal_muscle_mass_percentage",
  smi: "x:skeletal_muscle_index",
  asmm: "x:appendicular_skeletal_muscle_mass",
  asmi: "x:appendicular_skeletal_muscle_index",
  asmp: "x:appendicular_skeletal_muscle_percentage",
  pha: "x:phase_angle",
  vat: "x:visceral_adipose_tissue",
  ree: "x:resting_energy_expenditure",
  tee: "x:total_energy_expenditure",
  smoa: "x:seca/smm_over_age",
  smoaBi: "x:seca/smm_over_age_bmi_independent",
  zsmi: "x:seca/zsmi",
  bivaR: "x:seca/biva_z_r_h",
  bivaXc: "x:seca/biva_z_xc_h",
  tbs: "x:seca/tbs",
  tbsMuscle: "x:seca/tbs_muscle",
  tbsFat: "x:seca/tbs_fat",
  bcc: "x:seca/bcc",
  bccWeight: "x:seca/bcc_weight",
  bccMuscle: "x:seca/bcc_muscle",
  vatFrom: "x:seca/vat_increased_from",
  vatHighFrom: "x:seca/vat_high_from",
  vatLevel: "x:seca/vat_level",
} as const;

export type Segment = "torso" | "rightArm" | "leftArm" | "rightLeg" | "leftLeg";
export const SEGMENTS: readonly Segment[] = ["rightArm", "leftArm", "torso", "rightLeg", "leftLeg"];
export const SSMM: Record<Segment, string> = {
  torso: "x:skeletal_muscle_mass_torso",
  rightArm: "x:skeletal_muscle_mass_right_arm",
  leftArm: "x:skeletal_muscle_mass_left_arm",
  rightLeg: "x:skeletal_muscle_mass_right_leg",
  leftLeg: "x:skeletal_muscle_mass_left_leg",
};
export const SSMM_BI: Record<Segment, string> = {
  torso: "x:seca/ssmm_torso_bmi_independent",
  rightArm: "x:seca/ssmm_right_arm_bmi_independent",
  leftArm: "x:seca/ssmm_left_arm_bmi_independent",
  rightLeg: "x:seca/ssmm_right_leg_bmi_independent",
  leftLeg: "x:seca/ssmm_left_leg_bmi_independent",
};

export const WEIGHT_LEVELS = ["LowWeight", "NormalWeight", "HighWeight", "VeryHighWeight"] as const;
export const MUSCLE_LEVELS = ["LowMuscle", "NormalMuscle", "HighMuscle", "VeryHighMuscle"] as const;

export const KCAL_TO_MJ = 0.004184;

const VAT_LEVELS = ["Normal", "Increased", "High"] as const;

interface VatBands {
  from: number;
  high: number;
}

export function vatBands(s: BodyScan | undefined): VatBands | null {
  const from = numOf(s, C.vatFrom);
  const high = numOf(s, C.vatHighFrom);
  return from !== null && high !== null && from > 0 && from < high ? { from, high } : null;
}

export function vatLevel(s: BodyScan | undefined, v: number, b: VatBands): number {
  const given = textOf(s, C.vatLevel);
  if (given !== null) return levelOf(VAT_LEVELS, given);
  return v < b.from ? 0 : v < b.high ? 1 : 2;
}

export function sideDigits(v: number, bounds: readonly number[], base = 1, most = 3): number {
  for (let d = base; d < most; d++) {
    const shown = Number(v.toFixed(d));
    if (bounds.every((b) => shown >= b === v >= b)) return d;
  }
  return most;
}

type Tone = "ok" | "warn" | "bad";

export interface Band {
  start: number;
  end: number;
  tone: Tone;
  label?: string;
}

export function bandAt(bands: readonly Band[], v: number): number {
  if (!bands.length) return -1;
  const last = bands.length - 1;
  for (let k = 0; k <= last; k++) {
    const b = bands[k] as Band;
    if (v >= b.start && (v < b.end || (k === last && v <= b.end))) return k;
  }
  return v < (bands[0] as Band).start ? 0 : last;
}

export const BMI_CUTS = [18.5, 25, 30] as const;
const ADULT_AGE = 18;

export function bmiScale(v: number): { min: number; max: number } {
  return { min: Math.min(15, Math.floor(v) - 1), max: Math.max(40, Math.ceil(v) + 1) };
}

export function adultAt(birth: string | null | undefined, at: number): boolean {
  if (!birth || !BIRTH.test(birth)) return false;
  const [y, m] = birth.split("-").map(Number);
  const d = new Date(at);
  return d.getFullYear() - (y as number) - (d.getMonth() + 1 < (m as number) ? 1 : 0) >= ADULT_AGE;
}

export const Z_RANGE = 3;

export function arcPoint(z: number, r: number, cx: number, cy: number): { x: number; y: number } {
  const a = Math.PI * (1 - zPos(z, Z_RANGE));
  return { x: round(cx + r * Math.cos(a)), y: round(cy - r * Math.sin(a)) };
}

export const WAIST_MIN = 30;
export const WAIST_MAX = 200;

export function waistOf(text: string): number | null | "bad" {
  const s = text.trim();
  if (s === "") return null;
  if (!/^\d{1,3}$/.test(s)) return "bad";
  const n = Number(s);
  return n >= WAIST_MIN && n <= WAIST_MAX ? n : "bad";
}

export const isWaist = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= WAIST_MIN && (n as number) <= WAIST_MAX;

export function numOf(s: BodyScan | undefined, code: string): number | null {
  const v = s?.values[code];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function textOf(s: BodyScan | undefined, code: string): string | null {
  const v = s?.values[code];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function deltaOf(scans: readonly BodyScan[], i: number, code: string): number | null {
  const now = numOf(scans[i], code);
  const before = numOf(scans[i + 1], code);
  return now === null || before === null ? null : now - before;
}

export const TREND_MIN = 3;

export function trendOf(scans: readonly BodyScan[], i: number, code: string): { v: number; at: number }[] {
  const out: { v: number; at: number }[] = [];
  for (let k = scans.length - 1; k >= i; k--) {
    const v = numOf(scans[k], code);
    if (v !== null) out.push({ v, at: (scans[k] as BodyScan).start_ms });
  }
  return out;
}

export function trendXY(vals: readonly number[], pad = 6): { x: number; y: number }[] {
  if (vals.length < 2) return [];
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  return vals.map((v, k) => ({
    x: round(pad + (k / (vals.length - 1)) * (100 - 2 * pad)),
    y: round(hi === lo ? 50 : pad + (1 - (v - lo) / (hi - lo)) * (100 - 2 * pad)),
  }));
}

const round = (n: number) => Math.round(n * 10) / 10;

function zPos(z: number, range = 3): number {
  return Math.min(1, Math.max(0, (z + range) / (2 * range)));
}

export function bivaPoint(zr: number, zxc: number, size: number, range = 4): { x: number; y: number; clipped: boolean } {
  const clip = (z: number) => Math.min(range, Math.max(-range, z));
  const x = ((clip(zr) + range) / (2 * range)) * size;
  const y = (1 - (clip(zxc) + range) / (2 * range)) * size;
  return { x: round(x), y: round(y), clipped: Math.abs(zr) > range || Math.abs(zxc) > range };
}

export function levelOf(levels: readonly string[], v: string | null): number {
  return v === null ? -1 : levels.indexOf(v);
}

const BASIC = new Set(["loinc:29463-7", "loinc:8302-2", "loinc:39156-5"]);

export function withoutScans(rows: readonly LatestRow[], scans: readonly BodyScan[]): LatestRow[] {
  const keys = new Set(scans.map((s) => `${s.device}|${s.start_ms}`));
  return rows.filter((r) => BASIC.has(r.code) || !(r.connector === "lab" && keys.has(`${r.externalId}|${r.start_ms}`)));
}
