import type { ObsRow } from "../db/write.ts";

type Rec = Record<string, any>;
export interface WhoopData {
  cycles?: Rec[];
  sleeps?: Rec[];
  recoveries?: Rec[];
  workouts?: Rec[];
  body?: Rec | null;
  /** 身体数据记在同步当天当地 0 点用的时区（分钟）；调用方取设备当前的 UTC 偏移 */
  tz?: number;
}

/** "+07:00" / "-05:30" / "Z" → 分钟；认不出返回 null */
export function tzMin(s: unknown): number | null {
  if (s === "Z") return 0;
  const m = typeof s === "string" ? /^([+-])(\d{2}):(\d{2})$/.exec(s) : null;
  if (!m) return null;
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (h > 14 || min >= 60 || h * 60 + min > 840) return null;
  return (m[1] === "-" ? -1 : 1) * (h * 60 + min);
}

const ms = (s: unknown): number | null => {
  if (typeof s !== "string") return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const scored = (r: Rec): boolean => r?.score_state === "SCORED" && !!r.score && typeof r.score === "object";

export function decode(d: WhoopData, now?: number): ObsRow[] {
  const out: ObsRow[] = [];
  for (const s of d.sleeps ?? []) {
    const start = ms(s?.start);
    const end = ms(s?.end);
    const tz = tzMin(s?.timezone_offset);
    if (start === null || end === null || tz === null || end <= start) continue;
    const detail = { whoop: String(s.id) };
    if (s.nap) {
      out.push({ metric: "x:sleep_nap", start_ms: start, end_ms: end, tz_min: tz, value: end - start, unit: "ms", detail });
      continue;
    }
    if (!scored(s)) continue;
    const at = (metric: string, value: unknown, unit?: string) => {
      if (num(value)) out.push({ metric, start_ms: end, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    const st = s.score.stage_summary ?? {};
    at("x:daily_light_sleep", st.total_light_sleep_time_milli, "ms");
    at("x:daily_deep_sleep", st.total_slow_wave_sleep_time_milli, "ms");
    at("x:daily_rem_sleep", st.total_rem_sleep_time_milli, "ms");
    at("x:daily_awake_time", st.total_awake_time_milli, "ms");
    at("x:daily_sleep_cycle_times", st.sleep_cycle_count);
    at("loinc:103211-9", st.disturbance_count);
    at("x:daily_sleep_respiratory_rate", s.score.respiratory_rate);
    at("x:sleep_efficiency", s.score.sleep_efficiency_percentage);
    at("x:sleep_performance", s.score.sleep_performance_percentage);
    at("x:sleep_consistency", s.score.sleep_consistency_percentage);
    out.push({ metric: "loinc:103213-5", start_ms: start, end_ms: end, tz_min: tz, value: null, detail });
  }

  const wakeBySleep = new Map<string, { at: number; tz: number }>();
  const wakeByCycle = new Map<string, { at: number; tz: number }>();
  for (const s of d.sleeps ?? []) {
    const end = ms(s?.end);
    const tz = tzMin(s?.timezone_offset);
    if (s?.nap || end === null || tz === null) continue;
    wakeBySleep.set(String(s.id), { at: end, tz });
    const k = String(s.cycle_id);
    if (s.cycle_id != null && !((wakeByCycle.get(k)?.at ?? Number.POSITIVE_INFINITY) <= end)) wakeByCycle.set(k, { at: end, tz });
  }
  const cycleTz = new Map<string, number>();
  for (const c of d.cycles ?? []) {
    const tz = tzMin(c?.timezone_offset);
    if (tz !== null && c?.id != null) cycleTz.set(String(c.id), tz);
  }

  for (const r of d.recoveries ?? []) {
    if (!scored(r)) continue;
    const wake = wakeBySleep.get(String(r.sleep_id));
    const at = wake?.at ?? ms(r.created_at);
    if (at === null) continue;
    const tz = wake?.tz ?? cycleTz.get(String(r.cycle_id)) ?? 0;
    const sc = r.score;
    const detail = { whoop: String(r.cycle_id), ...(sc.user_calibrating === true ? { calibrating: true } : {}) };
    const put = (metric: string, value: unknown, unit?: string) => {
      if (num(value)) out.push({ metric, start_ms: at, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    put("x:recovery_score", sc.recovery_score);
    put("loinc:40443-4", sc.resting_heart_rate);
    put("x:hrv_rmssd", sc.hrv_rmssd_milli, "ms");
    put("loinc:59408-5", sc.spo2_percentage);
    put("x:skin_temperature", sc.skin_temp_celsius, "Cel");
  }

  for (const c of d.cycles ?? []) {
    if (!scored(c)) continue;
    const start = ms(c.start);
    const tz = tzMin(c.timezone_offset);
    if (start === null || tz === null) continue;
    const wake = wakeByCycle.get(String(c.id));
    const end = ms(c.end);
    if (!wake && end === null) continue;
    const at = wake?.at ?? start;
    const detail = { whoop: String(c.id) };
    const put = (metric: string, value: unknown, unit?: string) => {
      if (num(value))
        out.push({
          metric,
          start_ms: at,
          end_ms: end !== null && end >= at ? end : null,
          tz_min: tz,
          value,
          ...(unit ? { unit } : {}),
          detail,
        });
    };
    put("x:strain", c.score.strain);
    put("x:daily_calories_total", c.score.kilojoule, "kJ");
    put("x:daily_heart_rate_avg", c.score.average_heart_rate);
    put("x:daily_heart_rate_max", c.score.max_heart_rate);
  }

  for (const w of d.workouts ?? []) {
    if (!scored(w)) continue;
    const start = ms(w.start);
    const end = ms(w.end);
    const tz = tzMin(w.timezone_offset);
    if (start === null || end === null || tz === null || end < start) continue;
    const detail = { whoop: String(w.id), ...(typeof w.sport_name === "string" ? { sport: w.sport_name } : {}) };
    const put = (metric: string, value: unknown, unit?: string) => {
      if (num(value)) out.push({ metric, start_ms: start, end_ms: end, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    put("x:workout_strain", w.score.strain);
    put("x:heart_rate_max", w.score.max_heart_rate);
    put("loinc:55412-1", w.score.distance_meter, "m");
  }

  if (d.body && now !== undefined) {
    const tz = d.tz ?? 0;
    const day = Math.floor((now + tz * 60_000) / 86_400_000) * 86_400_000 - tz * 60_000;
    const put = (metric: string, value: unknown, unit?: string) => {
      if (num(value)) out.push({ metric, start_ms: day, tz_min: tz, value, ...(unit ? { unit } : {}) });
    };
    put("loinc:8302-2", d.body.height_meter, "m");
    put("loinc:29463-7", d.body.weight_kilogram, "kg");
    put("x:max_heart_rate_profile", d.body.max_heart_rate);
  }
  return out;
}
