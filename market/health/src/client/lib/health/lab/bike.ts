import type { RideFitness } from "../score/fitness/vo2max.ts";

const NP_WINDOW = 30;

export function normalizedPower(power: readonly number[]): number | null {
  if (power.length < NP_WINDOW) return null;
  let sum = 0;
  for (let i = 0; i < NP_WINDOW; i++) sum += power[i] as number;
  let acc = (sum / NP_WINDOW) ** 4;
  let n = 1;
  for (let i = NP_WINDOW; i < power.length; i++) {
    sum += (power[i] as number) - (power[i - NP_WINDOW] as number);
    acc += (sum / NP_WINDOW) ** 4;
    n++;
  }
  return (acc / n) ** 0.25;
}

export interface BikeRide {
  uid: string;
  source_id: number;
  device: string;
  start_ms: number;
  end_ms: number;
  tz_min: number;
  values: Record<string, number | null>;
  np: number | null;
  fitness: RideFitness;
}

export interface BikeSeries {
  power: [number, number][];
  cadence: [number, number][];
  hr: [number, number][];
}
