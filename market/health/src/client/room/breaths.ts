export const LENGTHS: readonly number[] = [5, 6, 7, 8, 9, ...Array.from({ length: 14 }, () => 10)];
export const TOTAL_S = LENGTHS.reduce((a, b) => a + b, 0);
const IN = 0.4;
const SMALL = 0.62;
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

const glowAt = (sec: number): number => 1 - DIM * (sec / TOTAL_S);
const EASING = "cubic-bezier(.37, 0, .63, 1)";

export function lightFrames(still: boolean): Keyframe[] {
  const frames: Keyframe[] = [];
  let from = 0;
  const frame = (sec: number, full: boolean): Keyframe => ({
    offset: Math.min(1, sec / TOTAL_S),
    opacity: glowAt(sec) * (still ? 0.75 : full ? 1 : 0.55),
    transform: `scale(${still || full ? 1 : SMALL})`,
    easing: EASING,
  });
  for (const long of LENGTHS) {
    frames.push(frame(from, false), frame(from + long * IN, true));
    from += long;
  }
  return [...frames, frame(TOTAL_S, false)];
}
