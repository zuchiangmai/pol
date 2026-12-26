import { REPS } from "../../lib/health/lab/dynamo.ts";
import type { Kind } from "../device-names.ts";
import { SEGMENTS, type Segment } from "../seca/seca-model.ts";

export interface Arc {
  from: number;
  to: number;
  fill: number;
}

export const evenly = (fills: readonly number[], start = 0, share = 1): Arc[] =>
  fills.map((fill, i) => ({
    from: start + (i * share) / fills.length,
    to: start + ((i + 1) * share) / fills.length,
    fill: Math.min(1, Math.max(0, fill)),
  }));

export const PARTS: readonly Segment[] = ["torso", ...SEGMENTS.filter((s) => s !== "torso")];
const WARM_SHARE = 0.25;
const MOST_JUMPS = 6;

const upTo = (n: number): number[] => Array.from({ length: REPS }, (_, i) => (i < n ? 1 : 0));

export const jumpArcs = (n: number): Arc[] => evenly(Array.from({ length: Math.min(MOST_JUMPS, Math.max(1, n)) }, () => 1));

export const handArcs = (left: number, right: number): Arc[] => [...evenly(upTo(right), 0, 0.5), ...evenly(upTo(left), 0.5, 0.5)];

export const rideArcs = (warm: number, steady: number): Arc[] => [
  ...evenly([warm], 0, WARM_SHARE),
  ...evenly([steady], WARM_SHARE, 1 - WARM_SHARE),
];

export const STAMP_RING: Record<Kind, readonly Arc[]> = {
  seca: evenly(PARTS.map(() => 1)),
  dynamo: handArcs(REPS, REPS),
  fd: jumpArcs(3),
  bike: rideArcs(1, 1),
};
