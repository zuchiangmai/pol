import type { RideFitness } from "../../lib/health/score/fitness/vo2max.ts";

const NP_WINDOW = 30;

export function normalizedPower(power: readonly number[]): number | null {
  if (power.length < NP_WINDOW) return null;
  let sum = 0;
  for (let i = 0; i < NP_WINDOW; i++) sum += power[i] as number;
  let acc = (sum / NP_WINDOW) ** 4;
  let n = 1;
  for (let i = NP_WINDOW; i < power.length; i++) {
    sum += (power[i] as number) - (power[i - NP_WINDOW] as number);
    acc += (sum / NP_WINDOW) ** 4;
    n++;
  }
  return (acc / n) ** 0.25;
}

export interface BikeRide {
  uid: string;
  source_id: number;
  device: string;
  start_ms: number;
  end_ms: number;
  tz_min: number;
  values: Record<string, number | null>;
  np: number | null;
  fitness: RideFitness;
}

export interface BikeSeries {
  power: [number, number][];
  cadence: [number, number][];
  hr: [number, number][];
}

export const cardRow = (code: string): boolean => !code.startsWith("x:bike/") || !(code === "x:bike/session" || code.endsWith("_1s"));

export const ENDED_SHOWN_MS = 30 * 60_000;

type BikePhase = "idle" | "riding" | "sorting" | "unsaved" | "saved" | "unread" | "empty";

interface BikePageIn {
  readiness: "ready" | "no_hr" | "no_bike" | "down" | "waiting" | "releasing" | "in_use";
  mine: {
    state: "open" | "closed";
    from: number;
    to: number | null;
    reason: string | null;
    result: "pending" | "ready" | "empty" | null;
  } | null;
  lastHr: number | null;
  refused: boolean;
  unsaved: boolean;
  bad: boolean;
  connected: boolean;
  now: number;
}

interface BikePage {
  phase: BikePhase;
  canStart: boolean;
  hint: "no_hr" | "no_bike" | "down" | "waiting" | "not_ready" | "releasing" | "in_use" | null;
  hrWarn: boolean;
  elapsed: number;
  reason: string | null;
}

export const recentRide = (m: { state: "open" | "closed"; from: number; to: number | null }, now: number): boolean =>
  m.state === "open" || now - (m.to ?? m.from) < ENDED_SHOWN_MS;

export function bikePage(p: BikePageIn, hrWarnMs: number): BikePage {
  const m = p.mine;
  const shown = m && recentRide(m, p.now) ? m : null;
  const phase: BikePhase =
    m?.state === "closed" && p.unsaved
      ? "unsaved"
      : !shown
        ? "idle"
        : shown.state === "open"
          ? "riding"
          : shown.result === "ready"
            ? p.bad
              ? "unread"
              : "saved"
            : shown.result === "empty"
              ? "empty"
              : "sorting";
  const before = phase !== "riding";
  const shownHint = p.readiness === "in_use" && phase !== "idle" ? null : p.readiness;
  const hint = before && shownHint !== "ready" ? shownHint : before && p.refused ? "not_ready" : null;
  return {
    phase,
    canStart: before && phase !== "unsaved" && p.readiness === "ready",
    hint,
    hrWarn: phase === "riding" && p.connected && p.now - Math.max(p.lastHr ?? 0, shown?.from ?? 0) >= hrWarnMs,
    elapsed: shown ? Math.max(0, (shown.state === "open" ? p.now : (shown.to ?? p.now)) - shown.from) : 0,
    reason: shown && shown.state === "closed" ? shown.reason : null,
  };
}
