/** How a bike's speed is shown */
export type SpeedUnit = "kmh" | "mph";

const MPH_REGIONS = new Set([
  "US",
  "GB",
  "LR",
  "MM",
  "PR",
  "VI",
  "GU",
  "AS",
  "MP",
  "BS",
  "BZ",
  "KY",
  "VG",
  "AG",
  "DM",
  "GD",
  "KN",
  "LC",
  "VC",
  "FK",
  "IM",
  "JE",
  "GG",
  "GI",
]);

const regionOf = (lang: string): string | undefined => {
  try {
    return new Intl.Locale(lang).maximize().region;
  } catch {
    return undefined;
  }
};

/** The unit asked for (`kmh` or `mph`, e.g. from the address), else the one the device's region uses: miles per hour where roads are signed in them */
export function speedUnitOf(langs: readonly string[], asked: string | null = null): SpeedUnit {
  if (asked === "kmh" || asked === "mph") return asked;
  for (const lang of langs) {
    const region = regionOf(lang);
    if (region) return MPH_REGIONS.has(region) ? "mph" : "kmh";
  }
  return "kmh";
}

/** Metres per second in the unit */
export const speedIn = (mps: number, unit: SpeedUnit): number => (unit === "mph" ? mps * 2.2369362920544 : mps * 3.6);

/** The unit's symbol, the same in every language */
export const speedLabel = (unit: SpeedUnit): string => (unit === "mph" ? "mph" : "km/h");
