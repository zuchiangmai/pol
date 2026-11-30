import type { LatestRow } from "./db/handlers.ts";
import { LAB_CODES } from "./lib/health/metrics/lab.ts";

export type Category = "body" | "cardio" | "sleep" | "activity" | "force" | "bike" | "lab" | "other";
const CATEGORY_ORDER: readonly Category[] = ["body", "cardio", "sleep", "activity", "force", "bike", "lab", "other"];

const RULES: [Category, RegExp][] = [
  ["sleep", /sleep|apnea|\brem\b|bedtime/],
  ["cardio", /blood pressure|heart rate|heart rhythm|\bhrv\b|pulse|spo2|oxygen sat|respirat|vo2|cardio|endotheli|\becg\b/],
  ["body", /weight|body fat|body mass|\bbmi\b|height|muscle|\bbone\b|\blean\b|fat free|waist|\bhip\b|body water|skeletal|body temperature/],
  ["activity", /\bstep|distance|active|exercise|stand|flights|workout|calori|energy|activity|walking|running|cycling|swimming/],
];
const CONC = /(^|\/)(l|dl|ml|ul)$|mol\/|\[iu\]|g\/d?l/i;
const LAB_UNIT = /(^|\/)(l|dl|ml|ul)$|mol\/|\[iu\]|g\/d?l|\bU\/m?L\b/i;
export const looksLab = (m: { code: string; name: string; unit: string }): boolean =>
  m.code.startsWith("loinc:") && (LAB_UNIT.test(m.unit) || /Enzymatic activity/i.test(m.name));

const BY_CODE: Record<string, Category> = {
  "x:recovery_score": "cardio",
  "x:strain": "activity",
  "x:skin_temperature": "body",
  "loinc:59408-5": "cardio",
  "x:daily_awake_time": "sleep",
  "loinc:20570-8": "lab",
  "loinc:100304-5": "activity",
  "loinc:112431-2": "activity",
  "loinc:112430-4": "activity",
  "loinc:61006-3": "cardio",
  "x:recovery_time": "cardio",
  "x:wrist_temperature": "body",
};

const FIRST: readonly string[] = [
  "loinc:103213-5",
  "x:sleep_performance",
  "x:daily_deep_sleep",
  "x:daily_rem_sleep",
  "x:daily_light_sleep",
  "x:recovery_score",
  "loinc:40443-4",
  "x:hrv_rmssd",
  "loinc:8480-6",
  "loinc:8462-4",
  "loinc:29463-7",
  "loinc:39156-5",
  "loinc:8302-2",
  "x:strain",
  "loinc:55423-8",
  "x:daily_calories_total",
  "x:fd/cmj/jump_height_imp_mom",
  "x:fd/cmj/rsi_modified",
  "x:fd/cmj/peak_power_bm",
  "x:fd/cmj/jump_height_flight_time",
  "x:fd/cmj/peak_power",
  "x:bike/power_avg",
  "x:bike/hr_avg",
  "x:bike/cadence_avg",
];
const rank = (code: string): number => {
  const i = FIRST.indexOf(code);
  return i < 0 ? FIRST.length : i;
};

export function categoryOf(m: { code: string; name: string; unit: string }): Category {
  if (Object.hasOwn(BY_CODE, m.code)) return BY_CODE[m.code] as Category;
  if (m.code.startsWith("x:fd/")) return "force";
  if (m.code.startsWith("x:bike/")) return "bike";
  if (LAB_CODES.has(m.code) || looksLab(m)) return "lab";
  const name = m.name.toLowerCase();
  for (const [c, re] of RULES) if (re.test(name)) return c;
  if (m.code.startsWith("loinc:") && CONC.test(m.unit)) return "lab";
  return "other";
}

interface Group {
  category: Category;
  rows: LatestRow[];
}

export function groupLatest(rows: readonly LatestRow[]): Group[] {
  const by = new Map<Category, LatestRow[]>();
  for (const r of rows) {
    const c = categoryOf(r);
    by.set(c, [...(by.get(c) ?? []), r]);
  }
  return CATEGORY_ORDER.filter((c) => by.has(c)).map((category) => ({
    category,
    rows: (by.get(category) as LatestRow[]).sort(
      (a, b) => rank(a.code) - rank(b.code) || b.start_ms - a.start_ms || a.name.localeCompare(b.name),
    ),
  }));
}

const UNITS: Record<string, string> = {
  "mm[Hg]": "mmHg",
  Cel: "°C",
  "[lb_av]": "lb",
  "[oz_av]": "oz",
  "[stone_av]": "st",
  "[in_i]": "in",
  "[ft_i]": "ft",
  "[yd_i]": "yd",
  "[mi_i]": "mi",
  "[degF]": "°F",
  "[IU]/L": "IU/L",
  "[IU]/mL": "IU/mL",
  "m[IU]/L": "mIU/L",
  "m[IU]/mL": "mIU/mL",
  "k[IU]/L": "kIU/L",
  "u[IU]/mL": "uIU/mL",
  "[mi_i]/h": "mph",
  "[ft_i]/s": "ft/s",
  "[gal_us]": "gal",
  "[foz_us]": "fl oz",
  "meq/L": "mEq/L",
  "1": "",
  "/uL": "/µL",
  "mL/min/{1.73_m2}": "mL/min/1.73m²",
  "N.s": "N·s",
};
const SUP: Record<string, string> = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };
export function unitLabel(unit: string): string {
  if (unit in UNITS) return UNITS[unit] as string;
  return unit
    .replace(/\{[^}]*\}/g, "")
    .replace(/[[\]]/g, "")
    .replace(/10\*(\d+)/g, (_, n: string) => `10${[...n].map((d) => SUP[d]).join("")}`)
    .replace(/(^|\/)u(L|l)$/, "$1µ$2");
}

export type Shown =
  | { kind: "num"; value: number; unit: string; cmp?: string }
  | { kind: "duration"; ms: number }
  | { kind: "text"; text: string }
  | { kind: "none" };

const DURATION: Record<string, number> = { ms: 1, s: 1000, min: 60_000, h: 3_600_000 };

/** 一行最近值怎么显示：数值带单位；时段（在床时长）和长的时长显示成几小时几分；文本原样；level 的「没有读数」不显示 */
export function shownOf(r: Pick<LatestRow, "agg" | "value" | "unit" | "start_ms" | "end_ms"> & { cmp?: string }): Shown {
  if (r.agg === "interval") return r.end_ms === null ? { kind: "none" } : { kind: "duration", ms: r.end_ms - r.start_ms };
  if (r.value === null) return { kind: "none" };
  if (typeof r.value === "string") return { kind: "text", text: r.value };
  const per = Object.hasOwn(DURATION, r.unit) ? DURATION[r.unit] : 0;
  if (per && !r.cmp && Math.abs(r.value * per) >= 60_000) return { kind: "duration", ms: r.value * per };
  return { kind: "num", value: r.value, unit: unitLabel(r.unit), ...(r.cmp ? { cmp: r.cmp } : {}) };
}

/** 数值保留几位：100 以上取整（916.219 kcal → 916），10 以上一位小数（98.367 % → 98.4），10 以下三位（1.025、0.001 照旧）。
    化验的值照印的位数，不取舍：尿比重 1.025 和 1.03 是两个结果 */
export const digits = (v: number, lab = false): Intl.NumberFormatOptions =>
  lab
    ? { maximumFractionDigits: 6 }
    : Math.abs(v) >= 100
      ? { maximumFractionDigits: 0 }
      : Math.abs(v) >= 10
        ? { maximumFractionDigits: 1 }
        : { maximumFractionDigits: 3 };

type SourceKind = "lab" | "staff" | "manual" | "room" | "other";
export const sourceKind = (r: Pick<LatestRow, "connector">): SourceKind =>
  r.connector === "lab" || r.connector === "staff" || r.connector === "manual" || r.connector === "room" ? r.connector : "other";

/** 对话框和横幅用的开库状态 */
/** away：库让给了另一个标签页（db/handoff.ts） */
export type DbView = "opening" | "ready" | "busy" | "away" | "nostore" | "broken" | "damaged";
/** 库开不了时要整页说明的那几种 */
export type DbShut = Exclude<DbView, "opening" | "ready">;
export function dbView(s: { state: string; code?: string }): DbView {
  if (s.state === "ready") return "ready";
  if (s.state === "away") return "away";
  if (s.state === "fail")
    return s.code === "busy" ? "busy" : s.code === "nostore" ? "nostore" : s.code === "damaged" ? "damaged" : "broken";
  return "opening";
}
