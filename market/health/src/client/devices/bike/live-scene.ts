import type { Vo2Why } from "../../lib/health/score/fitness/vo2max.ts";
import { type Arc, rideArcs } from "../visit/ring.ts";
import { type LiveVo2, STEADY_S, WARM_MS } from "./live-vo2.ts";

export type Scene = "blocked" | "done" | "nohr" | "warm" | "wait" | "low" | "rise" | "ease" | "settle" | "back" | "hold";

const BLOCKS: readonly Vo2Why[] = ["birth", "young", "weight"];

export function sceneOf(live: LiveVo2 | null, left: number, hrWarn: boolean): Scene {
  const r = live?.result;
  if (r && !r.ok && BLOCKS.includes(r.why)) return "blocked";
  if (r?.ok) return "done";
  if (hrWarn) return "nohr";
  if (left > 0) return "warm";
  if (!live || !r) return "wait";
  const { steady, zone } = live;
  if (steady.low) return "low";
  if (steady.hr === null || r.why === "hr") return "nohr";
  if (zone && steady.hr < zone.lo) return "rise";
  if (zone && steady.hr > zone.hi) return "ease";
  if (steady.seconds >= STEADY_S) return "settle";
  return live.slipped ? "back" : "hold";
}

const WASHED: readonly Scene[] = ["nohr", "rise", "ease"];
export const washed = (scene: Scene): boolean => WASHED.includes(scene);

const PULSING: readonly Scene[] = ["warm", "low", "rise", "settle", "back", "hold"];
export const pulsing = (scene: Scene, hrWarn: boolean): boolean => PULSING.includes(scene) || (scene === "done" && !hrWarn);

export function progressOf(scene: Scene, live: LiveVo2 | null, left: number): number {
  if (scene === "warm") return Math.max(0, 1 - left / WARM_MS);
  if (scene === "done" || scene === "settle") return 1;
  return scene === "low" || scene === "wait" ? 0 : Math.min(1, (live?.steady.seconds ?? 0) / STEADY_S);
}

export const arcsOf = (scene: Scene, live: LiveVo2 | null, left: number): Arc[] =>
  scene === "warm" ? rideArcs(progressOf(scene, live, left), 0) : rideArcs(1, progressOf(scene, live, left));

const CALLS_S = [30, 60, 120];

export const callOf = (scene: Scene, remaining: number): string =>
  scene === "hold" ? `hold ${CALLS_S.find((s) => remaining <= s) ?? ""}` : scene;
