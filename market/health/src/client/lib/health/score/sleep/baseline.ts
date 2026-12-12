export const BASELINE_NIGHTS = 28;
const BASELINE_MIN = 14;
export const Z_FLAG = 2;
const MAD_SCALE = 1.4826;

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

export function robustZ(x: number, history: readonly number[]): { z: number; median: number } | null {
  if (history.length < BASELINE_MIN) return null;
  const med = median(history);
  const mad = median(history.map((h) => Math.abs(h - med)));
  if (mad === 0) return null;
  return { z: (x - med) / (MAD_SCALE * mad), median: med };
}

export interface Goal {
  min: number;
  max: number;
  custom: boolean;
}

export function goalFor(age: number | null, custom: { min: number | null; max: number | null }): Goal | null {
  if (custom.min !== null && custom.max !== null && custom.min > 0 && custom.max >= custom.min)
    return { min: custom.min, max: custom.max, custom: true };
  if (age === null || age < 18) return null;
  return age >= 65 ? { min: 420, max: 480, custom: false } : { min: 420, max: 540, custom: false };
}
