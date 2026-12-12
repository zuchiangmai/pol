import type { Goal } from "./baseline.ts";
import { addDays, circDiff, circMean, localMinute } from "./clock.ts";
import type { Night } from "./night.ts";

const DURATION_MAX = 50;
const EFFICIENCY_MAX = 25;
const BEDTIME_MAX = 25;
const SHORT_ZERO = 180;
const LONG_ZERO = 240;
const EFF_FULL = 85;
const EFF_ZERO = 65;
const BED_FULL = 30;
const BED_ZERO = 120;
const BED_DAYS = 28;
const BED_MIN_NIGHTS = 5;

export interface ScorePart {
  points: number;
  max: number;
}

export interface NightScore {
  day: string;
  total: number;
  asleep: number;
  duration: ScorePart;
  efficiency: (ScorePart & { value: number }) | null;
  bedtime: (ScorePart & { shift: number }) | null;
}

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

export function durationPoints(asleep: number, goal: { min: number; max: number }): number {
  if (asleep < goal.min) return DURATION_MAX * clamp01(1 - (goal.min - asleep) / SHORT_ZERO);
  if (asleep > goal.max) return DURATION_MAX * clamp01(1 - (asleep - goal.max) / LONG_ZERO);
  return DURATION_MAX;
}

export const efficiencyPoints = (pct: number): number => EFFICIENCY_MAX * clamp01((pct - EFF_ZERO) / (EFF_FULL - EFF_ZERO));

export const bedtimePoints = (shift: number): number => BEDTIME_MAX * clamp01((BED_ZERO - Math.abs(shift)) / (BED_ZERO - BED_FULL));

export function scoreNight(nights: readonly Night[], goal: Pick<Goal, "min" | "max"> | null): NightScore | null {
  const last = nights.at(-1);
  if (!last || last.asleepMs === null || !goal) return null;
  const asleep = last.asleepMs / 60_000;
  const duration = { points: durationPoints(asleep, goal), max: DURATION_MAX };
  const pct = last.efficiency;
  const efficiency = pct === null ? null : { points: efficiencyPoints(pct), max: EFFICIENCY_MAX, value: pct };
  const prior = nights.filter((n) => n.day < last.day && n.day >= addDays(last.day, -BED_DAYS));
  const shift =
    prior.length >= BED_MIN_NIGHTS
      ? circDiff(localMinute(last.start, last.tz), circMean(prior.map((n) => localMinute(n.start, n.tz))))
      : null;
  const bedtime = shift === null ? null : { points: bedtimePoints(shift), max: BEDTIME_MAX, shift };
  const parts = [duration, efficiency, bedtime].filter((p): p is ScorePart => p !== null);
  const total = Math.round((parts.reduce((a, p) => a + p.points, 0) / parts.reduce((a, p) => a + p.max, 0)) * 100);
  return { day: last.day, total, asleep, duration, efficiency, bedtime };
}
