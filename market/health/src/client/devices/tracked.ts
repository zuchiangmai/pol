import type { Noise } from "../lib/health/score/change.ts";
import type { Kind } from "./registry.tsx";

export interface Tracked {
  noise: Noise;
  pick: "last" | "best";
  unit: string;
  digits: number;
}

export const TRACKED: Record<Kind, Tracked> = {
  seca: { noise: { share: 0.02 }, pick: "last", unit: "kg", digits: 1 },
  dynamo: { noise: { share: 0.059 }, pick: "best", unit: "N", digits: 0 },
  fd: { noise: { share: 0.07 }, pick: "best", unit: "cm", digits: 1 },
  bike: { noise: { fixed: 2.5 }, pick: "last", unit: "mL/kg/min", digits: 0 },
};
