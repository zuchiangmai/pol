import {
  BLOCK_S,
  blockOf,
  effortsOf,
  type FitRide,
  type HrZone,
  type Point,
  peakOf,
  type RideFitness,
  type Steady,
  steadyNow,
  type Vo2Result,
  vo2Of,
  WARM_S,
  zoneOf,
} from "../../lib/health/score/fitness/vo2max.ts";
import type { BikeSample } from "./bike-flow.ts";

export const WARM_MS = WARM_S * 1000;
export const STEADY_S = BLOCK_S;
const LATE_MS = 30_000;
const BEFORE_MS = 30_000;
const SLIP_S = 10;
const SLIP_SHOWN_MS = 20_000;

export interface Span {
  from: number;
  to: number;
}

export interface Trace {
  id: string;
  from: number;
  first: number | null;
  last: number | null;
  power: Map<number, number>;
  hr: Map<number, number>;
  held: number;
  slipped: number | null;
  block: Span | null;
}

let trace: Trace | null = null;

export function traceFor(id: string, from: number): Trace {
  if (trace?.id !== id) {
    trace = { id, from, first: null, last: null, power: new Map(), hr: new Map(), held: 0, slipped: null, block: null };
  }
  trace.from = from;
  return trace;
}

export function record(t: Trace, s: BikeSample): void {
  if (s.at < t.from - BEFORE_MS) return;
  const at = Math.floor(s.at / 1000) * 1000;
  t.first = Math.min(t.first ?? at, at);
  t.last = Math.max(t.last ?? at, at);
  if (s.power !== null) t.power.set(at, s.power);
  if (s.hr !== null) t.hr.set(at, s.hr);
}

export interface LiveVo2 {
  result: Vo2Result;
  partial: boolean;
  steady: Steady;
  zone: HrZone | null;
  rest: boolean;
  power: Point[];
  hr: Point[];
  start: number;
  block: Span | null;
  recent: Span;
  slipped: boolean;
}

const points = (m: ReadonlyMap<number, number>): Point[] => [...m].sort((a, b) => a[0] - b[0]);

export function liveVo2(t: Trace, base: Pick<RideFitness, "kg" | "rest">, rides: readonly FitRide[], age: number | null): LiveVo2 {
  const power = points(t.power);
  const hr = points(t.hr);
  const end = (t.last ?? t.from) + 1000;
  const fitness: RideFitness = {
    efforts: effortsOf(power, hr, t.from, end),
    peak: peakOf(hr, t.from, end),
    hasHr: hr.length > 0,
    ...base,
  };
  const me = { start_ms: t.from, fitness };
  const result = vo2Of(me, [...rides, me], age);
  const steady = steadyNow(power, hr, t.from, end);
  if (t.held - steady.seconds >= SLIP_S) t.slipped = end;
  t.held = steady.seconds;
  t.block ??= blockOf(power, hr, t.from, end, result);
  return {
    result,
    partial: (t.first ?? t.from) - t.from > LATE_MS,
    steady,
    zone: zoneOf(me, [...rides, me], age),
    rest: base.rest !== null,
    power,
    hr,
    start: t.from,
    block: t.block,
    recent: { from: end - steady.seconds * 1000, to: end },
    slipped: t.slipped !== null && end - t.slipped < SLIP_SHOWN_MS,
  };
}
