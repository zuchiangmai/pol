import type { NightWindow, RoomStage, StageSpan } from "../lib/health/score/room/report.ts";
import type { Mark } from "./circle.ts";

const DEPTH: Readonly<Record<RoomStage, number>> = { awake: 0, light: 0.4, rem: 0.6, deep: 1 };
const EVEN = 0.4;
const NEAR = 0.03;

export function nightMark(stages: readonly StageSpan[], w: Pick<NightWindow, "start" | "end">, key: string): Mark {
  const long = w.end - w.start;
  const depth = (x: number): number => {
    const from = w.start + (x - NEAR) * long;
    const to = w.start + (x + NEAR) * long;
    let sum = 0;
    let all = 0;
    for (const s of stages) {
      const ms = Math.min(to, s.end) - Math.max(from, s.start);
      if (ms <= 0) continue;
      sum += ms * DEPTH[s.stage];
      all += ms;
    }
    return all ? sum / all : EVEN;
  };
  return { key, turn: 0, to: 1, width: (x) => 0.55 + 0.9 * depth(x), ink: (x) => 0.55 + 0.45 * depth(x) };
}
