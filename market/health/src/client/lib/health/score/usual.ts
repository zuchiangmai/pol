import { addDays } from "./sleep/clock.ts";

export const USUAL_DAYS = 30;
export const USUAL_MIN = 7;
export const FRESH_DAYS = 7;

interface DayFigure {
  day: string;
  value: number;
}

export interface Usual {
  shown: DayFigure;
  range: { low: number; high: number } | null;
  missing: number;
}

export function quantile(sorted: readonly number[], share: number): number {
  const i = (sorted.length - 1) * share;
  const low = sorted[Math.floor(i)] as number;
  return low + ((sorted[Math.ceil(i)] as number) - low) * (i % 1);
}

export function usualOf(days: readonly DayFigure[], today: string, whole: boolean): Usual | null {
  const past = days.filter((d) => d.day <= today).sort((a, b) => (a.day < b.day ? -1 : 1));
  const shown = (whole ? past.findLast((d) => d.day < today) : undefined) ?? past.at(-1);
  if (!shown) return null;
  if (shown.day < addDays(today, -FRESH_DAYS) || (whole && shown.day === today)) return { shown, range: null, missing: 0 };
  const from = addDays(shown.day, -USUAL_DAYS);
  const before = past.filter((d) => d.day >= from && d.day < shown.day).map((d) => d.value);
  if (before.length < USUAL_MIN) return { shown, range: null, missing: USUAL_MIN - before.length };
  before.sort((a, b) => a - b);
  return { shown, range: { low: quantile(before, 0.1), high: quantile(before, 0.9) }, missing: 0 };
}
