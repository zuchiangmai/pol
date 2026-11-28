/* Whoop developer API v2 的回应 → 观测行（纯函数）。字段到指标的对应照 mirobody res/crosswalks/whoop.tsv。
   只取 score_state 为 SCORED 的分数。「这是哪一天」和 Whoop App 一致：一天从醒来算起（daily.ts 里 instant / cumulative 按 start_ms 归日），所以
     夜间睡眠的各项、恢复、日循环（cycle）都记在那次夜间睡眠醒来的时刻（日循环有几段取最早醒来的；进行中、还没有夜间睡眠的日循环先不写）；在床时长是区间 [入睡, 醒来]，按醒来那天归日；
     小睡只记一条小睡时长（不混进夜间睡眠的指标），记在开始时刻；
     运动记在开始时刻，end_ms 是结束时刻；
     身高、体重、档案里的最大心率没有时刻，记在同步当天当地 0 点（一天最多一点）。
   重拉同一段时间时锚点不变，(指标, start_ms, 来源) 相同就覆盖，不会多出行。detail 带 Whoop 记录 id。 */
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
    /* 小睡的时长只看起止，不用等计分 */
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

  /* 夜间睡眠醒来的时刻：按睡眠 id 找（恢复用），按日循环 id 找（日循环用） */
  const wakeBySleep = new Map<string, { at: number; tz: number }>();
  const wakeByCycle = new Map<string, { at: number; tz: number }>();
  for (const s of d.sleeps ?? []) {
    const end = ms(s?.end);
    const tz = tzMin(s?.timezone_offset);
    if (s?.nap || end === null || tz === null) continue;
    wakeBySleep.set(String(s.id), { at: end, tz });
    /* 一个日循环有几段夜间睡眠时取最早醒来的：后来多出来的一段不会挪动锚点 */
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
    /* 还在进行、又没有夜间睡眠的日循环先不写：等睡眠出来，锚点就是醒来时刻，不会前后各留一条 */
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

  /* 运动的平均心率不写：crosswalk 说明 8867-4 是单点心率，对不上一段运动的平均 */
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
