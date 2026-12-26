import { DAY_MS } from "../../time.ts";
export type Point = readonly [at: number, value: number];

export interface Effort {
  power: number;
  hr: number;
  late: boolean;
}

export interface RideFitness {
  efforts: Effort[];
  peak: number | null;
  hasHr: boolean;
  kg: { value: number; at: number } | null;
  rest: number | null;
}

export interface FitRide {
  start_ms: number;
  fitness: RideFitness;
}

export type Vo2Why = "birth" | "young" | "hr" | "weight" | "steady" | "easy" | "hard" | "odd";

interface Vo2Estimate {
  value: number;
  method: "reserve" | "max";
  rough: boolean;
  hrMax: number;
  seen: boolean;
  kg: number;
  kgAt: number;
  rest: number | null;
}

export type Vo2Result = ({ ok: true } & Vo2Estimate) | { ok: false; why: Vo2Why };

export const BLOCK_S = 180;
const BIN_S = 30;
const SLIDE_S = 5;
export const WARM_S = 60;
const EARLY_S = 1800;
const PEAK_S = 30;
const FULL = 0.9;
const MIN_W = 50;
const MAX_W = 200;
const SETTLED_BPM = 5;
const ADULT = 18;

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

function grid(points: readonly Point[], start: number, seconds: number, least: number): (number | null)[] {
  const out = new Array<number | null>(seconds).fill(null);
  for (const [at, v] of points) {
    const i = Math.floor((at - start) / 1000);
    if (i >= 0 && i < seconds && v >= least) out[i] = v;
  }
  return out;
}

const held = (xs: readonly (number | null)[], from: number, to: number): number[] =>
  xs.slice(from, to).filter((v): v is number => v !== null);

const roomOf = (level: number): number => Math.max(15, level * 0.12);

function steadyPower(power: readonly (number | null)[], s: number, end: number): number | null {
  const watts = held(power, s, end);
  if (watts.length < (end - s) * FULL) return null;
  const level = mean(watts);
  if (level < MIN_W) return null;
  for (let b = s; b + BIN_S <= end; b += SLIDE_S) {
    const bin = held(power, b, b + BIN_S);
    if (!bin.length || Math.abs(mean(bin) - level) > roomOf(level)) return null;
  }
  return level;
}

export interface Steady {
  seconds: number;
  watts: number | null;
  room: number | null;
  low: boolean;
  hr: number | null;
}

const HR_GONE_S = 15;

export function steadyNow(power: readonly Point[], hr: readonly Point[], start: number, end: number): Steady {
  const seconds = Math.max(0, Math.ceil((end - start) / 1000));
  const p = grid(power, start, seconds, 0);
  const h = grid(hr, start, seconds, 30);
  const recent = held(p, Math.max(0, seconds - BIN_S), seconds);
  const hrNow = held(h, Math.max(0, seconds - HR_GONE_S), seconds);
  let best = 0;
  let level: number | null = recent.length ? mean(recent) : null;
  for (let k = BIN_S; k <= BLOCK_S && seconds - k >= WARM_S; k += SLIDE_S) {
    const w = steadyPower(p, seconds - k, seconds);
    if (w === null) continue;
    best = k;
    level = w;
  }
  return {
    seconds: best,
    watts: level === null ? null : Math.round(level),
    room: level === null ? null : Math.round(roomOf(level)),
    low: recent.length > 0 && mean(recent) < MIN_W,
    hr: hrNow.length ? Math.round(mean(hrNow)) : null,
  };
}

function blockAt(power: readonly (number | null)[], hr: readonly (number | null)[], s: number): Omit<Effort, "late"> | null {
  const end = s + BLOCK_S;
  if (held(hr, s, end).length < BLOCK_S * FULL) return null;
  const level = steadyPower(power, s, end);
  if (level === null) return null;
  const before = held(hr, end - 120, end - 60);
  const last = held(hr, end - 60, end);
  if (!before.length || !last.length || Math.abs(mean(last) - mean(before)) > SETTLED_BPM) return null;
  return { power: level, hr: mean(last) };
}

export function effortsOf(power: readonly Point[], hr: readonly Point[], start: number, end: number): Effort[] {
  const seconds = Math.max(0, Math.ceil((end - start) / 1000));
  const p = grid(power, start, seconds, 0);
  const h = grid(hr, start, seconds, 30);
  const out: Effort[] = [];
  for (let s = WARM_S; s + BLOCK_S <= seconds; ) {
    const e = blockAt(p, h, s);
    if (e) out.push({ ...e, late: s + BLOCK_S > EARLY_S });
    s += e ? BLOCK_S : SLIDE_S;
  }
  return out;
}

export function peakOf(hr: readonly Point[], start: number, end: number): number | null {
  const h = grid(hr, start, Math.max(0, Math.ceil((end - start) / 1000)), 30);
  let best: number | null = null;
  for (let s = 0; s + PEAK_S <= h.length; s++) {
    let low = Number.POSITIVE_INFINITY;
    for (let i = s; i < s + PEAK_S && low > (best ?? 0); i++) low = Math.min(low, h[i] ?? 0);
    if (low > (best ?? 0)) best = low;
  }
  return best;
}

const shareOf = (hr: number, hrMax: number, rest: number | null): number =>
  rest === null ? (hr / hrMax - 0.37182) / 0.6463 : (hr - rest) / (hrMax - rest);

const fits = (share: number): boolean => share >= 0.5 && share <= 0.85;

const oxygen = (power: number, kg: number): number => (10.8 * power) / kg + 7;

const usualMax = (age: number): number => 208 - 0.7 * age;

function maxHrOf(ride: FitRide, rides: readonly FitRide[], age: number): Top {
  const usual = usualMax(age);
  const peaks = rides
    .filter((r) => r.start_ms <= ride.start_ms && r.start_ms > ride.start_ms - 365 * DAY_MS)
    .map((r) => r.fitness.peak)
    .filter((p): p is number => p !== null && p > usual && p <= usual + 25);
  return peaks.length ? { hrMax: Math.max(...peaks), seen: true } : { hrMax: usual, seen: false };
}

type Found = { value: number; rough: boolean } | Vo2Why;

function byReserve(efforts: readonly Effort[], kg: number, rest: number, hrMax: number): Found {
  const shares = efforts.map((e) => ({ ...e, share: shareOf(e.hr, hrMax, rest) }));
  const fit = shares.filter((e) => fits(e.share));
  if (!fit.length) return shares.every((e) => e.share > 0.85) ? "hard" : "easy";
  const early = fit.filter((e) => !e.late);
  const used = early.length ? early : fit;
  return {
    value: median(used.map((e) => (oxygen(e.power, kg) - 3.5) / e.share + 3.5)),
    rough: !early.length || used.some((e) => e.power > MAX_W),
  };
}

function byMax(efforts: readonly Effort[], kg: number, hrMax: number): Found {
  const shares = efforts.map((e) => ({ ...e, share: shareOf(e.hr, hrMax, null) }));
  const fit = shares.filter((e) => fits(e.share));
  if (!fit.length) return shares.every((e) => e.share > 0.85) ? "hard" : "easy";
  const early = fit.filter((e) => !e.late);
  const used = early.length ? early : fit;
  return { value: median(used.map((e) => oxygen(e.power, kg) / e.share)), rough: true };
}

export interface HrZone {
  lo: number;
  hi: number;
}

const restOf = (rest: number | null, hrMax: number): number | null => (rest !== null && rest >= 30 && rest <= hrMax - 40 ? rest : null);

export function zoneOf(ride: FitRide, rides: readonly FitRide[], age: number | null): HrZone | null {
  if (age === null || age < ADULT) return null;
  const { hrMax } = maxHrOf(ride, rides, age);
  const rest = restOf(ride.fitness.rest, hrMax);
  const at = (share: number) => Math.round(rest === null ? hrMax * (0.37182 + 0.6463 * share) : rest + share * (hrMax - rest));
  return { lo: at(0.5), hi: at(0.85) };
}

interface Top {
  hrMax: number;
  seen: boolean;
}

function estimate(ride: FitRide, age: number | null, topAt: (age: number) => Top): Vo2Result {
  const no = (why: Vo2Why): Vo2Result => ({ ok: false, why });
  const { efforts, hasHr, kg, rest } = ride.fitness;
  if (age === null) return no("birth");
  if (age < ADULT) return no("young");
  if (!hasHr) return no("hr");
  if (!kg) return no("weight");
  if (!efforts.length) return no("steady");
  const { hrMax, seen } = topAt(age);
  const known = restOf(rest, hrMax);
  const found = known === null ? byMax(efforts, kg.value, hrMax) : byReserve(efforts, kg.value, known, hrMax);
  if (typeof found === "string") return no(found);
  if (!(found.value >= 10 && found.value <= 90)) return no("odd");
  return { ok: true, ...found, method: known === null ? "max" : "reserve", hrMax, seen, kg: kg.value, kgAt: kg.at, rest: known };
}

export const vo2Of = (ride: FitRide, rides: readonly FitRide[], age: number | null): Vo2Result =>
  estimate(ride, age, (years) => maxHrOf(ride, rides, years));

export function vo2Upto<R extends FitRide>(
  ride: R,
  rides: readonly R[],
  ageAt: (ms: number) => number | null,
): { ride: R; value: number }[] {
  const now = vo2Of(ride, rides, ageAt(ride.start_ms));
  if (!now.ok) return [];
  const topAt = (years: number): Top => ({ hrMax: now.seen ? now.hrMax : usualMax(years), seen: now.seen });
  return rides.flatMap((r) => {
    if (r.start_ms > ride.start_ms) return [];
    const v = estimate(r, ageAt(r.start_ms), topAt);
    return v.ok && v.method === now.method && (now.rough || !v.rough) ? [{ ride: r, value: v.value }] : [];
  });
}

export interface Vo2Recent {
  value: number;
  at: number;
  n: number;
  rough: boolean;
}

export function recentVo2(rides: readonly FitRide[], ageAt: (ms: number) => number | null, now: number): Vo2Recent | null {
  const all = rides
    .filter((r) => r.start_ms > now - 90 * DAY_MS && r.start_ms <= now + DAY_MS)
    .sort((a, b) => b.start_ms - a.start_ms)
    .flatMap((r) => {
      const v = vo2Of(r, rides, ageAt(r.start_ms));
      return v.ok ? [{ value: v.value, rough: v.rough, at: r.start_ms }] : [];
    });
  const good = all.filter((v) => !v.rough);
  const used = (good.length ? good : all).slice(0, 5);
  const last = used[0];
  return last ? { value: median(used.map((v) => v.value)), at: last.at, n: used.length, rough: !good.length } : null;
}
