export const LENGTHS: readonly number[] = [6, 7, 8, 9, 10, 10, 10];
export const TOTAL_S = LENGTHS.reduce((a, b) => a + b, 0);
const IN = 0.4;
const DIM = 0.45;

export interface Breath {
  phase: "in" | "out" | "done";
  index: number;
}

export function breathAt(sec: number): Breath {
  let from = 0;
  for (const [index, long] of LENGTHS.entries()) {
    if (sec < from + long) return { phase: sec - from < long * IN ? "in" : "out", index };
    from += long;
  }
  return { phase: "done", index: LENGTHS.length };
}

export const glowAt = (sec: number): number => 1 - DIM * (sec / TOTAL_S);
