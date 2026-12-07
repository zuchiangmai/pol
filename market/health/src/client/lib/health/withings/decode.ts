import type { ObsRow } from "../db/write.ts";

type Rec = Record<string, unknown>;
interface WithingsData {
  groups?: Rec[];
  groupsZone?: string | null;
  sleeps?: Rec[];
  activities?: Rec[];
  tz?: number;
}

const DAY = 86_400_000;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});

const MEASURES: Record<number, readonly [code: string, unit: string]> = {
  1: ["loinc:29463-7", "kg"],
  4: ["loinc:8302-2", "m"],
  5: ["loinc:91557-9", "kg"],
  6: ["loinc:41982-0", "%"],
  8: ["loinc:73708-0", "kg"],
  9: ["loinc:8462-4", "mm[Hg]"],
  10: ["loinc:8480-6", "mm[Hg]"],
  11: ["loinc:8867-4", "/min"],
  12: ["loinc:8310-5", "Cel"],
  54: ["loinc:59408-5", "%"],
  71: ["loinc:8310-5", "Cel"],
  73: ["x:skin_temperature", "Cel"],
  76: ["loinc:73964-9", "kg"],
  77: ["loinc:101683-1", "kg"],
  88: ["loinc:101685-6", "kg"],
  123: ["x:vo2_max", "mL/min/kg"],
};

export const MEAS_TYPES = Object.keys(MEASURES).join(",");

export function offsetIn(zone: unknown, at: number): number | null {
  if (typeof zone !== "string" || !zone) return null;
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName")?.value;
    if (part === "GMT") return 0;
    const m = part ? /^GMT([+-])(\d{2}):(\d{2})$/.exec(part) : null;
    if (!m) return null;
    const v = (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
    return Math.abs(v) <= 840 ? v : null;
  } catch {
    return null;
  }
}

const dayStart = (day: unknown, tz: number): number | null => {
  const m = typeof day === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null;
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - tz * 60_000 : null;
};

export function decode(d: WithingsData, now?: number): ObsRow[] {
  const out: ObsRow[] = [];
  const fallback = d.tz ?? 0;

  for (const g of d.groups ?? []) {
    if (!num(g.date) || g.category !== 1 || g.attrib === 1) continue;
    const at = g.date * 1000;
    const tz = offsetIn(d.groupsZone, at) ?? fallback;
    const detail = { withings: String(g.grpid) };
    for (const m of Array.isArray(g.measures) ? g.measures : []) {
      const r = rec(m);
      const kind = typeof r.type === "number" ? MEASURES[r.type] : undefined;
      if (!kind || !num(r.value) || !num(r.unit)) continue;
      const value = Number((r.value * 10 ** r.unit).toPrecision(12));
      out.push({ metric: kind[0], start_ms: at, tz_min: tz, value, unit: kind[1], detail });
    }
  }

  for (const s of d.sleeps ?? []) {
    if (!num(s.startdate) || !num(s.enddate) || s.enddate <= s.startdate) continue;
    const start = s.startdate * 1000;
    const end = s.enddate * 1000;
    const tz = offsetIn(s.timezone, end) ?? fallback;
    const x = rec(s.data);
    const detail = { withings: String(s.id ?? s.startdate) };
    const at = (metric: string, value: unknown, unit?: string) => {
      if (num(value)) out.push({ metric, start_ms: end, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    const secs = (v: unknown) => (num(v) ? v * 1000 : undefined);
    at("x:daily_light_sleep", secs(x.lightsleepduration), "ms");
    at("x:daily_deep_sleep", secs(x.deepsleepduration), "ms");
    at("x:daily_rem_sleep", secs(x.remsleepduration), "ms");
    at("x:daily_awake_time", secs(x.wakeupduration), "ms");
    at("x:daily_total_sleep_time", secs(x.total_sleep_time), "ms");
    at("x:daily_sleep_latency", secs(x.sleep_latency), "ms");
    at("x:sleep_efficiency", num(x.sleep_efficiency) && x.sleep_efficiency <= 1 ? x.sleep_efficiency * 100 : undefined);
    at("loinc:103211-9", x.wakeupcount);
    at("x:daily_sleep_avg_heart_rate", x.hr_average);
    at("x:daily_sleep_lowest_heart_rate", x.hr_min);
    at("x:daily_sleep_respiratory_rate", x.rr_average);
    at("x:apnea_hypopnea_index", x.apnea_hypopnea_index);
    at("x:sleep_overall_score", x.sleep_score);
    out.push({ metric: "loinc:103213-5", start_ms: start, end_ms: end, tz_min: tz, value: null, detail });
  }

  for (const a of d.activities ?? []) {
    if (a.is_tracker === false) continue;
    const midnight0 = dayStart(a.date, 0);
    if (midnight0 === null) continue;
    const tz = offsetIn(a.timezone, midnight0) ?? fallback;
    const start = midnight0 - tz * 60_000;
    const end = now !== undefined ? Math.min(start + DAY, Math.max(start, now)) : start + DAY;
    const detail = { withings: String(a.date) };
    const put = (metric: string, value: unknown, unit?: string) => {
      if (num(value))
        out.push({ metric, start_ms: start, end_ms: end > start ? end : null, tz_min: tz, value, ...(unit ? { unit } : {}), detail });
    };
    put("x:daily_steps", a.steps);
    put("x:daily_distance", a.distance, "m");
    put("x:daily_floors_climbed", a.elevation);
    put("x:daily_calories_active", a.calories, "kcal");
    put("x:daily_calories_total", a.totalcalories, "kcal");
  }
  return out;
}
