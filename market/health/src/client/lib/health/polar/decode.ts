import type { ObsRow } from "../db/write.ts";
import { tzMin } from "../whoop/decode.ts";

type Rec = Record<string, unknown>;
interface PolarData {
  sleeps?: Rec[];
  recharges?: Rec[];
  activities?: Rec[];
  exercises?: Rec[];
  tz?: number;
}

const DAY = 86_400_000;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const secs = (v: unknown): number | undefined => (num(v) ? v * 1000 : undefined);
const ms = (s: unknown): number | null => {
  if (typeof s !== "string") return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};
const offsetOf = (s: unknown): number | null => {
  const m = typeof s === "string" ? /(Z|[+-]\d{2}:\d{2})$/.exec(s) : null;
  return m ? tzMin(m[1]) : null;
};
const naive = (s: unknown): number | null =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s) ? ms(`${s}Z`) : null;

export function isoDuration(s: unknown): number | null {
  const m = typeof s === "string" ? /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(s) : null;
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return Math.round(((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 1000);
}

export function decode(d: PolarData, now?: number): ObsRow[] {
  const out: ObsRow[] = [];
  const wakeByDay = new Map<string, { at: number; tz: number }>();

  for (const s of d.sleeps ?? []) {
    const start = ms(s.sleep_start_time);
    const end = ms(s.sleep_end_time);
    const tz = offsetOf(s.sleep_end_time);
    if (start === null || end === null || tz === null || end <= start) continue;
    if (typeof s.date === "string") wakeByDay.set(s.date, { at: end, tz });
    const detail = { polar: typeof s.date === "string" ? s.date : String(end) };
    const at = (metric: string, value: unknown, unit?: string) => {
      if (num(value)) out.push({ metric, start_ms: end, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    at("x:daily_light_sleep", secs(s.light_sleep), "ms");
    at("x:daily_deep_sleep", secs(s.deep_sleep), "ms");
    at("x:daily_rem_sleep", secs(s.rem_sleep), "ms");
    at("x:daily_awake_time", secs(s.total_interruption_duration), "ms");
    at("x:daily_sleep_cycle_times", s.sleep_cycles);
    at("x:sleep_overall_score", s.sleep_score);
    out.push({ metric: "loinc:93832-4", start_ms: start, end_ms: end, tz_min: tz, value: null, detail });
  }

  for (const r of d.recharges ?? []) {
    const wake = typeof r.date === "string" ? wakeByDay.get(r.date) : undefined;
    if (!wake) continue;
    const detail = { polar: String(r.date) };
    const at = (metric: string, value: unknown, unit?: string) => {
      if (num(value)) out.push({ metric, start_ms: wake.at, tz_min: wake.tz, value, ...(unit ? { unit } : {}), detail });
    };
    at("x:daily_sleep_avg_heart_rate", r.heart_rate_avg);
    at("x:daily_sleep_avg_hrv", r.heart_rate_variability_avg, "ms");
    at("x:daily_sleep_respiratory_rate", r.breathing_rate_avg);
  }

  for (const a of d.activities ?? []) {
    const day = typeof a.end_time === "string" ? /^(\d{4})-(\d{2})-(\d{2})T/.exec(a.end_time) : null;
    if (!day) continue;
    const tz = d.tz ?? 0;
    const start = Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])) - tz * 60_000;
    const end = now !== undefined ? Math.min(start + DAY, Math.max(start, now)) : start + DAY;
    const detail = { polar: `${day[1]}-${day[2]}-${day[3]}` };
    const put = (metric: string, value: unknown, unit?: string) => {
      if (num(value))
        out.push({ metric, start_ms: start, end_ms: end > start ? end : null, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    put("x:daily_steps", a.steps);
    put("x:daily_distance", a.distance_from_steps, "m");
    put("x:daily_calories_active", a.active_calories, "kcal");
    put("x:daily_calories_total", a.calories, "kcal");
    put("x:daily_activity_score", a.daily_activity);
  }

  for (const e of d.exercises ?? []) {
    const local = naive(e.start_time);
    const tz = num(e.start_time_utc_offset) && Math.abs(e.start_time_utc_offset) <= 840 ? e.start_time_utc_offset : null;
    const span = isoDuration(e.duration);
    if (local === null || tz === null || span === null) continue;
    const start = local - tz * 60_000;
    const end = start + span;
    const detail = { polar: String(e.id), ...(typeof e.sport === "string" ? { sport: e.sport } : {}) };
    const put = (metric: string, value: unknown, unit?: string) => {
      if (num(value)) out.push({ metric, start_ms: start, end_ms: end, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    put("loinc:41981-2", e.calories, "kcal");
    put("loinc:55412-1", e.distance, "m");
    put("x:heart_rate_max", rec(e.heart_rate).maximum);
  }
  return out;
}
