/* 手动填写的校验：纯函数。多单位的指标不预选单位，没选不能保存（需求 5.1）。 */

import type { MetricHit } from "./db/handlers.ts";
import type { ManualEntry } from "./lib/health/db/manual.ts";

export interface ManualDraft {
  metric: MetricHit | null;
  value: string;
  unit: string | null;
  /** <input type="datetime-local"> 的值：本地时间 YYYY-MM-DDTHH:mm */
  when: string;
  /** 现在（毫秒）。给了就拒绝比现在晚一天以上的时刻：写错年份的值会一直占着「最新值」，又删不掉 */
  now?: number;
}

export const FUTURE_SLACK_MS = 24 * 3_600_000;

export type Why = "metric" | "value" | "unit" | "time" | "future";
export type Checked = { ok: true; entry: ManualEntry } | { ok: false; why: Why };

/** pol: every metric whose canonical unit is kg is a body mass (weight, fat-free mass, bone mass…). The database
    converts every mass unit (g, mg, ug, oz, st); typing one in offers only kg and lb, as a scale reads. The units
    table has no 斤, so it is not offered. */
const BODY_MASS = ["kg", "[lb_av]"];

/** The units offered when typing a value in: kg and lb for a body mass, every unit the database converts otherwise. */
export const unitsOf = (m: MetricHit): string[] => (m.units[0] === "kg" ? BODY_MASS.filter((u) => m.units.includes(u)) : m.units);

export const needsUnit = (m: MetricHit | null): boolean => !!m && unitsOf(m).length > 1;

const pad = (n: number) => String(n).padStart(2, "0");
/** 现在的本地时间，datetime-local 的写法 */
export const localInput = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** datetime-local 的值 → 毫秒和当地偏移（分钟，东为正）。不合法是 null */
export function parseLocal(s: string): { ms: number; tz_min: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return null;
  const ms = new Date(s).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return { ms, tz_min: -new Date(ms).getTimezoneOffset() };
}

/** 数字：逗号可以是千分位（1,234.5、10,000、1,000,000）或小数点（68,4）。
    「12,345」这种只有一个逗号、后面恰好三位、又没有小数点的，是千分位还是小数分不出来，拒收让用户重输：静默存成 12.345 会差一千倍 */
export function parseNumber(s: string): number | null {
  let t = s.trim();
  if (t.includes(",")) {
    if (/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) {
      const groups = t.split(",").length - 1;
      if (groups === 1 && !t.includes(".") && /,\d{3}$/.test(t)) return null;
      t = t.replace(/,/g, "");
    } else if (/^[-+]?\d*,\d+$/.test(t)) t = t.replace(",", ".");
    else return null;
  }
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function checkManual(d: ManualDraft): Checked {
  const m = d.metric;
  if (!m) return { ok: false, why: "metric" };
  const value = parseNumber(d.value);
  if (value === null) return { ok: false, why: "value" };
  const unit = needsUnit(m) ? d.unit : m.units[0];
  if (needsUnit(m) && (!d.unit || !unitsOf(m).includes(d.unit))) return { ok: false, why: "unit" };
  const at = parseLocal(d.when);
  if (!at) return { ok: false, why: "time" };
  if (d.now !== undefined && at.ms > d.now + FUTURE_SLACK_MS) return { ok: false, why: "future" };
  return { ok: true, entry: { metric: m.code, value, ...(unit ? { unit } : {}), at: { ms: at.ms, tz_min: at.tz_min } } };
}
