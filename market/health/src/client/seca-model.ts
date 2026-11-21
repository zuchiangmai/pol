/* seca mBCA Pro 报告页的纯逻辑：取值、和上一次比、走势线、BIVA 点位、首页去重。界面在 seca.tsx。
   报告只有数值：seca 网页上的参考区间、评级和年龄百分位，导出的 CSV 里没有，这里不编。 */
import type { BodyScan, LatestRow } from "./db/handlers.ts";

/** 报告用到的指标码（和 src/lib/health/metrics/body.ts、catalog.data.ts 一致） */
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

/** BCC 的体重、肌肉档位，从低到高（seca 导出的原文） */
export const WEIGHT_LEVELS = ["LowWeight", "NormalWeight", "HighWeight", "VeryHighWeight"] as const;
export const MUSCLE_LEVELS = ["LowMuscle", "NormalMuscle", "HighMuscle", "VeryHighMuscle"] as const;

export const KCAL_TO_MJ = 0.004184;

export function numOf(s: BodyScan | undefined, code: string): number | null {
  const v = s?.values[code];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function textOf(s: BodyScan | undefined, code: string): string | null {
  const v = s?.values[code];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** 和上一次测量（列表里的下一项，列表最新在前）比；两次都有值才算 */
export function deltaOf(scans: readonly BodyScan[], i: number, code: string): number | null {
  const now = numOf(scans[i], code);
  const before = numOf(scans[i + 1], code);
  return now === null || before === null ? null : now - before;
}

/** 测到这么多次才画走势：两次只有一段直线，看不出走势，变化已经写在数值旁边 */
export const TREND_MIN = 3;

/** 走势：从最早到选中的这一次（不看选中之后的），带测量时刻 */
export function trendOf(scans: readonly BodyScan[], i: number, code: string): { v: number; at: number }[] {
  const out: { v: number; at: number }[] = [];
  for (let k = scans.length - 1; k >= i; k--) {
    const v = numOf(scans[k], code);
    if (v !== null) out.push({ v, at: (scans[k] as BodyScan).start_ms });
  }
  return out;
}

/** 走势的点，按百分比（0–100）放在宽高里，四边各留 pad %；全都一样时放在正中 */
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

/** z 分数在 [-range, range] 的标尺上的位置（0–1），超出的贴边 */
export function zPos(z: number, range = 3): number {
  return Math.min(1, Math.max(0, (z + range) / (2 * range)));
}

/** BIVA 图上的点：x = Z(R/H)，y = Z(Xc/H)（向上为正），画布 size×size，坐标 ±range */
export function bivaPoint(zr: number, zxc: number, size: number, range = 4): { x: number; y: number; clipped: boolean } {
  const clip = (z: number) => Math.min(range, Math.max(-range, z));
  const x = ((clip(zr) + range) / (2 * range)) * size;
  const y = (1 - (clip(zxc) + range) / (2 * range)) * size;
  return { x: round(x), y: round(y), clipped: Math.abs(zr) > range || Math.abs(zxc) > range };
}

/** 档位在 levels 里的位置；不认得的返回 -1（界面上原样显示） */
export function levelOf(levels: readonly string[], v: string | null): number {
  return v === null ? -1 : levels.indexOf(v);
}

/* 体重、身高、BMI：全身的基本数，最新的一次是 seca 测的也照样放在身体组成卡里（不然那张卡就没有体重了） */
const BASIC = new Set(["loinc:29463-7", "loinc:8302-2", "loinc:39156-5"]);

/** 首页的类别卡里去掉 seca 测量的那些值（它们在身体成分报告里），体重、身高、BMI 除外 */
export function withoutScans(rows: readonly LatestRow[], scans: readonly BodyScan[]): LatestRow[] {
  const keys = new Set(scans.map((s) => `${s.device}|${s.start_ms}`));
  return rows.filter((r) => BASIC.has(r.code) || !(r.connector === "lab" && keys.has(`${r.externalId}|${r.start_ms}`)));
}
