const NP_WINDOW = 30;

/** Normalized power (Coggan): the 30 s rolling mean of the per-second power, to the 4th power, averaged, 4th root; null under 30 s */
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

/** One ride as the database holds it: its session row and the summary rows at its start */
export interface BikeRide {
  source_id: number;
  device: string;
  start_ms: number;
  end_ms: number;
  tz_min: number;
  values: Record<string, number | null>;
  np: number | null;
}

/** A ride's seconds, oldest first: [t, value] */
export interface BikeSeries {
  power: [number, number][];
  cadence: [number, number][];
  hr: [number, number][];
}

/** The latest rows a power bike card lists: its summaries, not the session or the per-second rows */
export const cardRow = (code: string): boolean => !code.startsWith("x:bike/") || !(code === "x:bike/session" || code.endsWith("_1s"));

/** A test of this person's is shown as ended for this long after it ends; after that the page is ready for the next one */
export const ENDED_SHOWN_MS = 30 * 60_000;

type BikePhase = "idle" | "riding" | "sorting" | "unsaved" | "saved" | "empty";

interface BikePageIn {
  readiness: "ready" | "no_hr" | "no_bike" | "down" | "waiting";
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
  now: number;
}

interface BikePage {
  phase: BikePhase;
  canStart: boolean;
  hint: "no_hr" | "no_bike" | "down" | "waiting" | "not_ready" | null;
  hrWarn: boolean;
  elapsed: number;
  reason: string | null;
}

export function bikePage(p: BikePageIn, hrWarnMs: number): BikePage {
  const m = p.mine;
  const ended = m && m.state === "closed" ? (m.to ?? m.from) : null;
  const shown = m && (m.state === "open" || (ended !== null && p.now - ended < ENDED_SHOWN_MS)) ? m : null;
  const phase: BikePhase =
    m?.state === "closed" && p.unsaved
      ? "unsaved"
      : !shown
        ? "idle"
        : shown.state === "open"
          ? "riding"
          : shown.result === "ready"
            ? "saved"
            : shown.result === "empty"
              ? "empty"
              : "sorting";
  const before = phase !== "riding";
  const hint = before && p.readiness !== "ready" ? p.readiness : before && p.refused ? "not_ready" : null;
  return {
    phase,
    canStart: before && phase !== "unsaved" && p.readiness === "ready",
    hint,
    hrWarn: phase === "riding" && p.now - Math.max(p.lastHr ?? 0, shown?.from ?? 0) >= hrWarnMs,
    elapsed: shown ? Math.max(0, (shown.state === "open" ? p.now : (shown.to ?? p.now)) - shown.from) : 0,
    reason: shown && shown.state === "closed" ? shown.reason : null,
  };
}
