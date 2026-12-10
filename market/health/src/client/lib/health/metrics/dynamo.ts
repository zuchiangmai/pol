import type { CatalogRow } from "./catalog.data.ts";

export const DYNAMO_METRICS: readonly CatalogRow[] = [
  ["x:dynamo/session", "Handheld Dynamometer Test", "", "interval"],
  ["x:dynamo/movement", "Handheld Dynamometer Movement", "", "none"],
  ["x:dynamo/force_max", "Handheld Dynamometer Peak Force", "N", "instant"],
  ["x:dynamo/rom_max", "Handheld Dynamometer Max Angle", "deg", "instant"],
  ["x:dynamo/bad_s", "Handheld Dynamometer Lost Seconds", "s", "instant"],
  ["x:dynamo/force_5hz", "Handheld Dynamometer Force", "N", "instant"],
  ["x:dynamo/rom_5hz", "Handheld Dynamometer Angle", "deg", "instant"],
];
