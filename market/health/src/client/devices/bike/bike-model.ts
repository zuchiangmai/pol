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
