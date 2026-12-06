import type { MetricHit } from "./db/handlers.ts";
import type { ManualEntry } from "./lib/health/db/manual.ts";

interface ManualDraft {
  metric: MetricHit | null;
  value: string;
  unit: string | null;
  when: string;
  now?: number;
}

const FUTURE_SLACK_MS = 24 * 3_600_000;

type Why = "metric" | "value" | "unit" | "time" | "future";
type Checked = { ok: true; entry: ManualEntry } | { ok: false; why: Why };

const BODY_MASS = ["kg", "[lb_av]"];

export const unitsOf = (m: MetricHit): string[] => (m.units[0] === "kg" ? BODY_MASS.filter((u) => m.units.includes(u)) : m.units);

export const needsUnit = (m: MetricHit | null): boolean => !!m && unitsOf(m).length > 1;

const pad = (n: number) => String(n).padStart(2, "0");
export const localInput = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function parseLocal(s: string): { ms: number; tz_min: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return null;
  const ms = new Date(s).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return { ms, tz_min: -new Date(ms).getTimezoneOffset() };
}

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
