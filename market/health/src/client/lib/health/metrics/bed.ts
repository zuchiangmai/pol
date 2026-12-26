import { HOUR_MS } from "../time.ts";
export const BED_LIVE = [
  "x:bed_occupied",
  "x:bed_sleep_stage",
  "loinc:8867-4",
  "x:bed_target_temperature",
  "x:bed_level",
  "x:bed_level_temperature",
  "x:bed_mode",
] as const;

export const BED_NIGHT = [
  "x:bed_time_slept",
  "x:bed_sleep_fitness_score",
  "x:bed_sleep_quality_score",
  "x:bed_sleep_routine_score",
  "x:daily_sleep_avg_hrv",
  "x:daily_sleep_respiratory_rate",
] as const;

export const BED_CODES: ReadonlySet<string> = new Set(["x:bed_temperature", ...BED_LIVE, ...BED_NIGHT]);

export const BED_VITALS: ReadonlySet<string> = new Set(["loinc:8867-4", "x:daily_sleep_avg_hrv", "x:daily_sleep_respiratory_rate"]);

export const SIDE_PRIORITY = 150;

const NIGHT: ReadonlySet<string> = new Set(BED_NIGHT);
const SLOW: ReadonlySet<string> = new Set([
  "x:bed_occupied",
  "x:bed_sleep_stage",
  "x:bed_target_temperature",
  "x:bed_level_temperature",
  "x:bed_level",
  "x:bed_mode",
]);

const AIR: ReadonlySet<string> = new Set(["x:room_temperature", "x:room_humidity", "x:room_co2", "x:room_pm25"]);

export const isNightly = (code: string): boolean => NIGHT.has(code);

const SETTLED_MS = HOUR_MS;
const CLOCK_SLACK_MS = 2 * 60_000;
const FIRST_NIGHT_MS = 3 * HOUR_MS;

export const holdOf = (code: string): number =>
  SLOW.has(code) ? 16 * HOUR_MS : AIR.has(code) ? 6.5 * HOUR_MS : code === "loinc:8867-4" ? HOUR_MS / 2 : 2 * HOUR_MS;

export const showsInBed = (code: string, value: unknown, at: number, checkedIn: number): boolean =>
  code === "x:bed_occupied" && value === 1
    ? guestsOwn(code, at, checkedIn, null)
    : ((code === "x:bed_occupied" && value === 0) || (code === "loinc:8867-4" && typeof value === "number")) &&
      at >= checkedIn + SETTLED_MS;

export function guestsOwn(code: string, at: number, checkedIn: number, firstInBed: number | null): boolean {
  if (at < checkedIn + (BED_CODES.has(code) ? CLOCK_SLACK_MS : 0)) return false;
  return !NIGHT.has(code) || (at >= checkedIn + FIRST_NIGHT_MS && firstInBed !== null && firstInBed < at);
}
