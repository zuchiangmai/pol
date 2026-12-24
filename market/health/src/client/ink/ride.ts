import { BLOCK_S, type Point, roomOf, WARM_S } from "../lib/health/score/fitness/vo2max.ts";
import { clamp, type Mark, SWEEP } from "./circle.ts";

const LOOK_S = 15;
const LEVEL_S = 30;
const RISE_BPM = 20;

const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

const within = (points: readonly Point[], from: number, to: number): number[] =>
  points.filter(([at]) => at >= from && at < to).map(([, v]) => v);

export function rideMark(
  power: readonly Point[],
  hr: readonly Point[],
  start: number,
  span: { from: number; to: number },
  key: string,
): Mark {
  const { from, to } = span;
  const watts = power.filter(([at]) => at >= from && at < to);
  const beats = hr.filter(([at]) => at >= from && at < to);
  const level = mean(within(watts, from, from + LEVEL_S * 1000)) ?? 0;
  const rest = mean(within(beats, from, from + LOOK_S * 1000)) ?? 0;
  const near = (points: readonly Point[], usual: number) => {
    const seen = Array.from({ length: BLOCK_S }, (_, s) => {
      const end = from + (s + 1) * 1000;
      return mean(within(points, end - LOOK_S * 1000, end)) ?? usual;
    });
    return (x: number) => seen[clamp(Math.floor(x * BLOCK_S), 0, BLOCK_S - 1)] ?? usual;
  };
  const push = near(watts, level);
  const beat = near(beats, rest);
  return {
    key,
    turn: (SWEEP * ((from - start) / 1000 - WARM_S)) / BLOCK_S,
    to: clamp((to - from) / (BLOCK_S * 1000), 0, 1),
    width: (x) => 1 + 0.35 * clamp((push(x) - level) / roomOf(level), -1, 1),
    ink: (x) => 0.62 + 0.38 * clamp((beat(x) - rest) / RISE_BPM, 0, 1),
  };
}
