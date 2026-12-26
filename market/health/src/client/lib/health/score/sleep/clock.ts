export const MIN = 60_000;
export const DAY_MIN = 1440;
const DAY_MS = DAY_MIN * MIN;

export const localDay = (ms: number, tz: number): string => new Date(ms + tz * MIN).toISOString().slice(0, 10);

export const localMinute = (ms: number, tz: number): number => {
  const m = Math.floor((ms + tz * MIN) / MIN) % DAY_MIN;
  return m < 0 ? m + DAY_MIN : m;
};

export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

export const weekday = (day: string): number => (new Date(Date.parse(`${day}T00:00:00Z`)).getUTCDay() + 6) % 7;

export const localNoon = (day: string, tz: number): number => Date.parse(`${day}T12:00:00Z`) - tz * MIN;

const angle = (m: number): number => (2 * Math.PI * m) / DAY_MIN;

function resultant(mins: readonly number[]): { c: number; s: number } {
  let c = 0;
  let s = 0;
  for (const m of mins) {
    c += Math.cos(angle(m));
    s += Math.sin(angle(m));
  }
  return { c, s };
}

export function circMean(mins: readonly number[]): number {
  const { c, s } = resultant(mins);
  const a = Math.atan2(s, c);
  const m = (a * DAY_MIN) / (2 * Math.PI);
  return m < 0 ? m + DAY_MIN : m;
}

export function circSd(mins: readonly number[]): number {
  const { c, s } = resultant(mins);
  const r = Math.min(1, Math.hypot(c, s) / mins.length);
  return r <= 0 ? Number.POSITIVE_INFINITY : (Math.sqrt(-2 * Math.log(r)) * DAY_MIN) / (2 * Math.PI);
}

export function circDiff(a: number, b: number): number {
  const d = (((a - b) % DAY_MIN) + DAY_MIN) % DAY_MIN;
  return d > DAY_MIN / 2 ? d - DAY_MIN : d;
}

export const DEFAULT_WORKDAYS = 0b0011111;
