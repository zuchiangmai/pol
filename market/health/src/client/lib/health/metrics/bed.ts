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

const NIGHT: ReadonlySet<string> = new Set(BED_NIGHT);
const PERSONAL_STATE: ReadonlySet<string> = new Set(["x:bed_occupied", "x:bed_sleep_stage"]);
const SLOW: ReadonlySet<string> = new Set([
  "x:bed_occupied",
  "x:bed_sleep_stage",
  "x:bed_target_temperature",
  "x:bed_level_temperature",
  "x:bed_level",
  "x:bed_mode",
]);

const HOUR = 3_600_000;
const FIRST_NIGHT_MS = 3 * HOUR;

export const holdOf = (code: string): number => (SLOW.has(code) ? 7 * HOUR : code === "loinc:8867-4" ? HOUR / 2 : 2 * HOUR);

export const fromEarlierGuest = (code: string, at: number, checkedIn: number): boolean =>
  (PERSONAL_STATE.has(code) && at < checkedIn) || (NIGHT.has(code) && at < checkedIn + FIRST_NIGHT_MS);
