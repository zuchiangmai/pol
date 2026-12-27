import { BASELINE_NIGHTS, type Goal, goalFor, robustZ, Z_FLAG } from "./baseline.ts";
import { addDays, localNoon } from "./clock.ts";
import { better, type Night, pickNights, type Span } from "./night.ts";
import { BEDTIME_MIN_NIGHTS, type Bedtime, bedtimeSd, SRI_MIN_DAYS, type Sri, sri } from "./regularity.ts";
import { type NightScore, scoreNight } from "./score.ts";
import { type Jetlag, shiftedDays, socialJetlag } from "./timing.ts";

const CARD_NIGHTS = 7;
const CARD_MIN_NIGHTS = 5;
const REGULARITY_DAYS = 14;
const JETLAG_DAYS = 28;
const TREND_NIGHTS = 30;
const TREND_MIN_NIGHTS = 10;
const UNKNOWN_AGE_GOAL = { min: 420, max: 540 };
const SCORE_FRESH_DAYS = 2;

interface SummaryInput {
  candidates: readonly Night[];
  spare?: ReadonlySet<number>;
  today: string;
  age: number | null;
  goal: { min: number | null; max: number | null };
  workdays: number;
  asleepOf: (sourceId: number) => readonly Span[];
}

type Regularity = ({ kind: "sri" } & Sri & { sourceId: number }) | ({ kind: "bedtime" } & Bedtime & { sourceId: number });

export interface Summary {
  duration: { asleep: number | null; bed: number; nap: number | null; n: number; bedOnly: boolean } | null;
  goal: Goal | null;
  deviation: { z: number; median: number; delta: number; flag: boolean } | null;
  regularity: Regularity | null;
  regularityNeeds: number;
  jetlag: Jetlag | null;
  trend: Array<{ day: string; asleep: number | null; bed: number; shifted: boolean; sourceId: number; efficiency: number | null }> | null;
  score: NightScore | null;
  recent: number;
}

const minutes = (ms: number): number => ms / 60_000;
const inRange = (n: Night, from: string, to: string): boolean => n.day >= from && n.day <= to;
const mean = (xs: readonly number[]): number => xs.reduce((t, x) => t + x, 0) / xs.length;
const measure = (n: Night, bedOnly: boolean): number | null =>
  bedOnly ? minutes(n.bedMs) : n.asleepMs === null ? null : minutes(n.asleepMs);

function regularityOf(input: SummaryInput): Pick<Summary, "regularity" | "regularityNeeds"> {
  const from = addDays(input.today, -(REGULARITY_DAYS - 1));
  const recent = input.candidates.filter((n) => inRange(n, from, input.today));
  if (!recent.length) return { regularity: null, regularityNeeds: BEDTIME_MIN_NIGHTS };
  const count = new Map<number, Night[]>();
  for (const n of recent) count.set(n.sourceId, [...(count.get(n.sourceId) ?? []), n]);
  const ranked = [...count.entries()].sort(([, a], [, b]) => b.length - a.length || better(a[0] as Night, b[0] as Night));
  const chosen = ranked[0]?.[1] as Night[];
  const sourceId = (chosen[0] as Night).sourceId;
  const days = new Set(chosen.map((n) => n.day));
  if (chosen.some((n) => n.kind === "staged")) {
    const tz = (chosen.at(-1) as Night).tz;
    const got = sri(input.asleepOf(sourceId), localNoon(addDays(input.today, -REGULARITY_DAYS), tz), REGULARITY_DAYS);
    if (got) return { regularity: { kind: "sri", ...got, sourceId }, regularityNeeds: 0 };
    const pairs = [...days].filter((d) => days.has(addDays(d, 1))).length;
    const going = days.has(input.today) || days.has(addDays(input.today, -1));
    return { regularity: null, regularityNeeds: Math.max(1, SRI_MIN_DAYS - pairs + (going ? 0 : 1)) };
  }
  const got = bedtimeSd(chosen.map((n) => ({ start: n.start, tz: n.tz })));
  return got
    ? { regularity: { kind: "bedtime", ...got, sourceId }, regularityNeeds: 0 }
    : { regularity: null, regularityNeeds: Math.max(1, BEDTIME_MIN_NIGHTS - chosen.length) };
}

const freshScore = (s: NightScore | null, today: string): NightScore | null => (s && s.day >= addDays(today, -SCORE_FRESH_DAYS) ? s : null);

export function summarize(input: SummaryInput): Summary {
  const nights = pickNights(input.candidates, input.spare);
  const week = nights.filter((n) => inRange(n, addDays(input.today, -(CARD_NIGHTS - 1)), input.today));
  const bedOnly = week.length > 0 && week.every((n) => n.asleepMs === null);
  const weekVals = week.map((n) => measure(n, bedOnly)).filter((v): v is number => v !== null);
  const duration =
    weekVals.length >= CARD_MIN_NIGHTS
      ? {
          asleep: bedOnly ? null : mean(weekVals),
          bed: mean(week.map((n) => minutes(n.bedMs))),
          nap: week.some((n) => n.napMs > 0) ? mean(week.map((n) => minutes(n.napMs))) : null,
          n: weekVals.length,
          bedOnly,
        }
      : null;
  const history = nights
    .filter((n) => inRange(n, addDays(input.today, -(CARD_NIGHTS + BASELINE_NIGHTS - 1)), addDays(input.today, -CARD_NIGHTS)))
    .map((n) => measure(n, bedOnly))
    .filter((v): v is number => v !== null);
  const avg = duration ? (duration.asleep ?? duration.bed) : null;
  const z = avg === null ? null : robustZ(avg, history);
  const shifted = shiftedDays(nights);
  const trendNights = nights.filter((n) => inRange(n, addDays(input.today, -(TREND_NIGHTS - 1)), input.today));
  const jetNights = nights
    .filter((n) => inRange(n, addDays(input.today, -(JETLAG_DAYS - 1)), input.today))
    .map((n) => ({ day: n.day, start: n.start, tz: n.tz, durMs: n.asleepMs ?? n.bedMs }));
  return {
    duration,
    goal: bedOnly ? null : goalFor(input.age, input.goal),
    deviation: z && avg !== null ? { z: z.z, median: z.median, delta: avg - z.median, flag: Math.abs(z.z) >= Z_FLAG } : null,
    ...regularityOf(input),
    jetlag: socialJetlag(jetNights, input.workdays),
    trend:
      trendNights.length >= TREND_MIN_NIGHTS
        ? trendNights.map((n) => ({
            day: n.day,
            asleep: n.asleepMs === null ? null : minutes(n.asleepMs),
            bed: minutes(n.bedMs),
            shifted: shifted.has(n.day),
            sourceId: n.sourceId,
            efficiency: n.efficiency,
          }))
        : null,
    score: freshScore(
      scoreNight(trendNights, goalFor(input.age, input.goal) ?? (input.age === null ? UNKNOWN_AGE_GOAL : null)),
      input.today,
    ),
    recent: week.length,
  };
}
