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

export function speedUnitOf(langs: readonly string[], chosen: string | null = null): SpeedUnit {
  if (chosen === "kmh" || chosen === "mph") return chosen;
  for (const lang of langs) {
    const region = regionOf(lang);
    if (region) return MPH_REGIONS.has(region) ? "mph" : "kmh";
  }
  return "kmh";
}

export const speedIn = (mps: number, unit: SpeedUnit): number => (unit === "mph" ? mps * 2.2369362920544 : mps * 3.6);

export const speedLabel = (unit: SpeedUnit): string => (unit === "mph" ? "mph" : "km/h");

export const otherSpeed = (unit: SpeedUnit): SpeedUnit => (unit === "mph" ? "kmh" : "mph");

const KEY = "health:room-speed";

export function savedSpeed(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveSpeed(unit: SpeedUnit): void {
  try {
    localStorage.setItem(KEY, unit);
  } catch {}
}
