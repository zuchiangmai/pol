import { circDiff, circMean, localMinute, weekday } from "./clock.ts";

const SJL_MIN_WORK = 3;
const SJL_MIN_FREE = 2;

interface TimedNight {
  day: string;
  start: number;
  tz: number;
  durMs: number;
}

export interface Jetlag {
  sjl: number;
  sjlSc: number;
  msw: number;
  msf: number;
  msfSc: number;
  work: number;
  free: number;
}

const isWorkday = (day: string, mask: number): boolean => ((mask >> weekday(day)) & 1) === 1;

const popcount = (mask: number): number => {
  let n = 0;
  for (let i = 0; i < 7; i++) n += (mask >> i) & 1;
  return n;
};

function midpoint(n: TimedNight): number {
  return localMinute(n.start + n.durMs / 2, n.tz);
}

export function socialJetlag(nights: readonly TimedNight[], mask: number): Jetlag | null {
  const work = nights.filter((n) => isWorkday(n.day, mask));
  const free = nights.filter((n) => !isWorkday(n.day, mask));
  if (work.length < SJL_MIN_WORK || free.length < SJL_MIN_FREE) return null;
  const wd = popcount(mask);
  const fd = 7 - wd;
  const mean = (xs: readonly TimedNight[]) => xs.reduce((t, n) => t + n.durMs, 0) / xs.length / 60_000;
  const msw = circMean(work.map(midpoint));
  const msf = circMean(free.map(midpoint));
  const sdw = mean(work);
  const sdf = mean(free);
  const sdweek = (sdw * wd + sdf * fd) / 7;
  const msfSc = sdf > sdw ? (msf - (sdf - sdweek) / 2 + 1440) % 1440 : msf;
  return { sjl: circDiff(msf, msw), sjlSc: circDiff(msfSc, msw), msw, msf, msfSc, work: work.length, free: free.length };
}

const SHIFT_MIN = 180;
const SHIFT_NIGHTS = 28;

export function shiftedDays(nights: ReadonlyArray<{ day: string; start: number; tz: number }>): Set<string> {
  const sorted = [...nights].sort((a, b) => (a.day < b.day ? -1 : 1));
  const out = new Set<string>();
  sorted.forEach((n, i) => {
    const prior = sorted.slice(Math.max(0, i - SHIFT_NIGHTS), i).map((p) => localMinute(p.start, p.tz));
    if (prior.length >= 5 && Math.abs(circDiff(localMinute(n.start, n.tz), circMean(prior))) > SHIFT_MIN) out.add(n.day);
  });
  return out;
}
