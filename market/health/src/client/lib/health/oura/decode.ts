import type { ObsRow } from "../db/write.ts";
import { tzMin } from "../whoop/decode.ts";

type Rec = Record<string, unknown>;
interface OuraData {
  sleeps?: Rec[];
  dailySleeps?: Rec[];
  spo2?: Rec[];
  activities?: Rec[];
  workouts?: Rec[];
  personal?: Rec | null;
  tz?: number;
}

const DAY = 86_400_000;
const ACTIVITY_DAY_STARTS_H = 4;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const ms = (s: unknown): number | null => {
  if (typeof s !== "string") return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};
const offsetOf = (s: unknown): number | null => {
  const m = typeof s === "string" ? /(Z|[+-]\d{2}:\d{2})$/.exec(s) : null;
  return m ? tzMin(m[1]) : null;
};
const dayStart = (day: unknown, tz: number): number | null => {
  const m = typeof day === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null;
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? t - tz * 60_000 : null;
};
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const secs = (v: unknown): number | undefined => (num(v) ? v * 1000 : undefined);

export function decode(d: OuraData, now?: number): ObsRow[] {
  const out: ObsRow[] = [];
  const wakeByDay = new Map<string, { at: number; tz: number }>();

  for (const s of d.sleeps ?? []) {
    const start = ms(s?.bedtime_start);
    const end = ms(s?.bedtime_end);
    const tz = offsetOf(s?.bedtime_end);
    if (start === null || end === null || tz === null || end <= start) continue;
    const detail = { oura: String(s.id) };
    if (s.type === "sleep" || s.type === "late_nap") {
      out.push({ metric: "x:sleep_nap", start_ms: start, end_ms: end, tz_min: tz, value: end - start, unit: "ms", detail });
      continue;
    }
    if (s.type !== "long_sleep") continue;
    if (typeof s.day === "string" && !((wakeByDay.get(s.day)?.at ?? Number.NEGATIVE_INFINITY) >= end))
      wakeByDay.set(s.day, { at: end, tz });
    const at = (metric: string, value: unknown, unit?: string) => {
      if (num(value)) out.push({ metric, start_ms: end, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    at("x:daily_light_sleep", secs(s.light_sleep_duration), "ms");
    at("x:daily_deep_sleep", secs(s.deep_sleep_duration), "ms");
    at("x:daily_rem_sleep", secs(s.rem_sleep_duration), "ms");
    at("x:daily_awake_time", secs(s.awake_time), "ms");
    at("x:daily_total_sleep_time", secs(s.total_sleep_duration), "ms");
    at("x:daily_sleep_latency", secs(s.latency), "ms");
    at("x:sleep_efficiency", s.efficiency);
    at("x:daily_sleep_avg_heart_rate", s.average_heart_rate);
    at("x:daily_sleep_lowest_heart_rate", s.lowest_heart_rate);
    at("x:daily_sleep_avg_hrv", s.average_hrv, "ms");
    at("x:daily_sleep_respiratory_rate", s.average_breath);
    at("x:daily_sleep_temperature_delta", rec(s.readiness).temperature_deviation, "Cel");
    out.push({ metric: "loinc:103213-5", start_ms: start, end_ms: end, tz_min: tz, value: null, detail });
  }

  const onWake = (rows: Rec[] | undefined, put: (r: Rec, at: number, tz: number) => void) => {
    for (const r of rows ?? []) {
      const wake = typeof r?.day === "string" ? wakeByDay.get(r.day) : undefined;
      if (wake) put(r, wake.at, wake.tz);
    }
  };
  onWake(d.dailySleeps, (r, at, tz) => {
    if (num(r.score))
      out.push({ metric: "x:sleep_overall_score", start_ms: at, tz_min: tz, value: r.score, detail: { oura: String(r.id) } });
  });
  onWake(d.spo2, (r, at, tz) => {
    const v = rec(r.spo2_percentage).average;
    if (num(v)) out.push({ metric: "loinc:59408-5", start_ms: at, tz_min: tz, value: v, detail: { oura: String(r.id) } });
  });

  for (const a of d.activities ?? []) {
    const tz = offsetOf(a?.timestamp) ?? d.tz ?? 0;
    const midnight = dayStart(a?.day, tz);
    if (midnight === null) continue;
    const start = midnight + ACTIVITY_DAY_STARTS_H * 3_600_000;
    const end = now !== undefined ? Math.min(start + DAY, Math.max(start, now)) : start + DAY;
    const detail = { oura: String(a.id) };
    const put = (metric: string, value: unknown, unit?: string) => {
      if (num(value))
        out.push({ metric, start_ms: start, end_ms: end > start ? end : null, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    put("x:daily_steps", a.steps);
    put("x:daily_calories_active", a.active_calories, "kcal");
    put("x:daily_calories_total", a.total_calories, "kcal");
    put("x:daily_activity_score", a.score);
  }

  for (const w of d.workouts ?? []) {
    const start = ms(w?.start_datetime);
    const end = ms(w?.end_datetime);
    const tz = offsetOf(w?.start_datetime);
    if (start === null || end === null || tz === null || end < start) continue;
    const detail = { oura: String(w.id), ...(typeof w.activity === "string" ? { sport: w.activity } : {}) };
    const put = (metric: string, value: unknown, unit?: string) => {
      if (num(value)) out.push({ metric, start_ms: start, end_ms: end, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    put("loinc:41981-2", w.calories, "kcal");
    put("loinc:55412-1", w.distance, "m");
  }

  if (d.personal && now !== undefined) {
    const tz = d.tz ?? 0;
    const day = Math.floor((now + tz * 60_000) / DAY) * DAY - tz * 60_000;
    const put = (metric: string, value: unknown, unit: string) => {
      if (num(value) && value > 0) out.push({ metric, start_ms: day, tz_min: tz, value, unit, undated: true });
    };
    if (num(d.personal.height) && d.personal.height < 3) put("loinc:8302-2", d.personal.height, "m");
    put("loinc:29463-7", d.personal.weight, "kg");
  }
  return out;
}
