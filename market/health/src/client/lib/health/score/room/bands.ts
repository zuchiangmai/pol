export type AirLevel = "low" | "ok" | "high" | "poor";

interface AirBand {
  scale: [number, number];
  ok: [number, number];
  poor?: number;
  flag: [number, number];
  flagAvg?: number;
  both?: boolean;
  slack: number;
}

export const AIR_BANDS: Readonly<Record<string, AirBand>> = {
  "x:room_pm25": { scale: [0, 50], ok: [0, 15], poor: 35, flag: [0, 15], flagAvg: 15, both: true, slack: 2 },
  "x:room_co2": { scale: [400, 2000], ok: [0, 800], poor: 1200, flag: [0, 1000], flagAvg: 1000, slack: 50 },
  "x:room_temperature": { scale: [12, 32], ok: [18, 25], flag: [18, 25], slack: 0.5 },
  "x:room_humidity": { scale: [0, 100], ok: [30, 60], flag: [30, 70], slack: 2 },
};

const levelIn = (b: AirBand, v: number): AirLevel =>
  b.poor !== undefined && v > b.poor ? "poor" : v > b.ok[1] ? "high" : v < b.ok[0] ? "low" : "ok";

export function airLevel(code: string, v: number, was?: AirLevel | undefined): AirLevel | null {
  const b = AIR_BANDS[code];
  if (!b) return null;
  return was !== undefined && (levelIn(b, v - b.slack) === was || levelIn(b, v + b.slack) === was) ? was : levelIn(b, v);
}
