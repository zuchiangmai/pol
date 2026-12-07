import type { ObsRow } from "../db/write.ts";
import { offsetIn } from "../withings/decode.ts";

type Rec = Record<string, unknown>;

const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const amount = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
};

export function decode(workouts: Rec[], fallbackTz = 0): ObsRow[] {
  const out: ObsRow[] = [];
  for (const w of workouts) {
    const s = rec(w.workout_summary);
    const start = typeof w.starts === "string" ? Date.parse(w.starts) : Number.NaN;
    const secs = amount(s.duration_total_accum) ?? ((amount(w.minutes) ?? 0) * 60 || undefined);
    if (!Number.isFinite(start) || secs === undefined || secs <= 0 || s.deleted === true || w.deleted === true) continue;
    const end = start + Math.round(secs * 1000);
    const tz = offsetIn(s.time_zone, start) ?? fallbackTz;
    const detail = { wahoo: String(w.id), ...(typeof w.workout_type_id === "number" ? { type: w.workout_type_id } : {}) };
    const put = (metric: string, value: number | undefined, unit: string) => {
      if (value !== undefined) out.push({ metric, start_ms: start, end_ms: end, tz_min: tz, value, unit, detail });
    };
    put("loinc:41981-2", amount(s.calories_accum), "kcal");
    put("loinc:55412-1", amount(s.distance_accum), "m");
  }
  return out;
}
