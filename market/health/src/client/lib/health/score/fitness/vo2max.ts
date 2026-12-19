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

export type Vo2Why = "birth" | "young" | "hr" | "weight" | "steady" | "easy" | "hard" | "vary" | "odd";

interface Vo2Estimate {
  value: number;
  method: "reserve" | "levels";
  rough: boolean;
  hrMax: number;
  seen: boolean;
  kg: number;
  kgAt: number;
  rest: number | null;
}

export type Vo2Result = ({ ok: true } & Vo2Estimate) | { ok: false; why: Vo2Why };

const DAY = 86_400_000;
const BLOCK_S = 180;
const BIN_S = 30;
const SLIDE_S = 5;
const STEP_S = 15;
const WARM_S = 180;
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

function blockAt(power: readonly (number | null)[], hr: readonly (number | null)[], s: number): Omit<Effort, "late"> | null {
  const end = s + BLOCK_S;
  const watts = held(power, s, end);
  if (watts.length < BLOCK_S * FULL || held(hr, s, end).length < BLOCK_S * FULL) return null;
  const level = mean(watts);
  if (level < MIN_W) return null;
  const room = Math.max(10, level * 0.1);
  for (let b = s; b + BIN_S <= end; b += SLIDE_S) {
    const bin = held(power, b, b + BIN_S);
    if (!bin.length || Math.abs(mean(bin) - level) > room) return null;
  }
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
    s += e ? BLOCK_S : STEP_S;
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

const oxygen = (power: number, kg: number): number => (10.8 * power) / kg + 7;

function maxHrOf(ride: FitRide, rides: readonly FitRide[], age: number): { hrMax: number; seen: boolean } {
  const usual = 208 - 0.7 * age;
  const peaks = rides
    .filter((r) => r.start_ms <= ride.start_ms && r.start_ms > ride.start_ms - 365 * DAY)
    .map((r) => r.fitness.peak)
    .filter((p): p is number => p !== null && p > usual && p <= usual + 25);
  return peaks.length ? { hrMax: Math.max(...peaks), seen: true } : { hrMax: usual, seen: false };
}

type Found = { value: number; rough: boolean } | Vo2Why;

function byReserve(efforts: readonly Effort[], kg: number, rest: number, hrMax: number): Found {
  const shares = efforts.map((e) => ({ ...e, share: (e.hr - rest) / (hrMax - rest) }));
  const fit = shares.filter((e) => e.share >= 0.5 && e.share <= 0.85);
  if (!fit.length) return shares.every((e) => e.share > 0.85) ? "hard" : "easy";
  const early = fit.filter((e) => !e.late);
  const used = early.length ? early : fit;
  return {
    value: median(used.map((e) => (oxygen(e.power, kg) - 3.5) / e.share + 3.5)),
    rough: !early.length || used.some((e) => e.power > MAX_W),
  };
}

function byLevels(efforts: readonly Effort[], kg: number, hrMax: number): Found {
  const line = (used: readonly Effort[]): number | null => {
    const range = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
    const hrs = used.map((e) => e.hr);
    if (used.length < 2 || range(used.map((e) => e.power)) < 30 || range(hrs) < 25 || Math.max(...hrs) < 0.7 * hrMax) return null;
    const xs = used.map((e) => oxygen(e.power, kg));
    const mx = mean(xs);
    const my = mean(hrs);
    const slope = xs.reduce((a, x, i) => a + (x - mx) * ((hrs[i] as number) - my), 0) / xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    if (!(slope > 0)) return null;
    if (used.length > 2 && xs.some((x, i) => Math.abs((hrs[i] as number) - (my + slope * (x - mx))) > 5)) return null;
    return mx + (hrMax - my) / slope;
  };
  const value = line(efforts.filter((e) => !e.late)) ?? line(efforts);
  return value === null ? "vary" : { value, rough: true };
}

export function vo2Of(ride: FitRide, rides: readonly FitRide[], age: number | null): Vo2Result {
  const no = (why: Vo2Why): Vo2Result => ({ ok: false, why });
  const { efforts, hasHr, kg, rest } = ride.fitness;
  if (age === null) return no("birth");
  if (age < ADULT) return no("young");
  if (!hasHr) return no("hr");
  if (!kg) return no("weight");
  if (!efforts.length) return no("steady");
  const { hrMax, seen } = maxHrOf(ride, rides, age);
  const known = rest !== null && rest >= 30 && rest <= hrMax - 40 ? rest : null;
  const found = known === null ? byLevels(efforts, kg.value, hrMax) : byReserve(efforts, kg.value, known, hrMax);
  if (typeof found === "string") return no(found);
  if (!(found.value >= 10 && found.value <= 90)) return no("odd");
  return { ok: true, ...found, method: known === null ? "levels" : "reserve", hrMax, seen, kg: kg.value, kgAt: kg.at, rest: known };
}

export interface Vo2Recent {
  value: number;
  at: number;
  n: number;
  rough: boolean;
}

export function recentVo2(rides: readonly FitRide[], ageAt: (ms: number) => number | null, now: number): Vo2Recent | null {
  const all = rides
    .filter((r) => r.start_ms > now - 90 * DAY && r.start_ms <= now + DAY)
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
