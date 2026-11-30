import type { CatalogRow } from "./catalog.data.ts";

/** A ride on a power bike (code table v1): one session row, the ride's summary rows at its start, and one row a second */
export const BIKE_METRICS: readonly CatalogRow[] = [
  ["x:bike/session", "Ride", "", "interval"],
  ["x:bike/distance", "Ride Distance", "m", "cumulative"],
  ["x:bike/work", "Ride Work", "kJ", "cumulative"],
  ["x:bike/power_avg", "Ride Average Power", "W", "instant"],
  ["x:bike/power_max", "Ride Max Power", "W", "instant"],
  ["x:bike/cadence_avg", "Ride Average Cadence", "/min", "instant"],
  ["x:bike/hr_avg", "Ride Average Heart Rate", "/min", "instant"],
  ["x:bike/hr_max", "Ride Max Heart Rate", "/min", "instant"],
  ["x:bike/power_1s", "Ride Power", "W", "instant"],
  ["x:bike/cadence_1s", "Ride Cadence", "/min", "instant"],
  ["x:bike/hr_1s", "Ride Heart Rate", "/min", "instant"],
];
