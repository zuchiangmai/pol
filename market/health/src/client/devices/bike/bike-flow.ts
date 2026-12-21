import type { Failure, Net } from "../../lib/health/proto/request.ts";
import {
  createLabSelf,
  type EventSourceLike,
  int,
  isObj,
  type LabCheck,
  type LabDeps,
  type LabFollow,
  type LabSession,
  type LiveOf,
  oneOf,
  openLabLive,
  reading,
  readLabSession,
} from "../lab-session-flow.ts";

export type { EventSourceLike };

export const BIKE_INFO = new TextEncoder().encode("zu-health-bike-1");
export const HR_WARN_MS = 15_000;

const STATES = ["available", "in_use", "unavailable"] as const;
const DETAILS = ["idle", "no_bike", "no_hr", "no_heartbeat", "releasing"] as const;
const REASONS = ["user", "idle", "offline", "max", "no_hr", "desk"] as const;

export interface BikeState {
  state: (typeof STATES)[number];
  detail: (typeof DETAILS)[number] | null;
  since: number | null;
  open: number;
}

export interface BikeSample {
  at: number;
  power: number | null;
  cadence: number | null;
  speed: number | null;
  distance: number | null;
  hr: number | null;
}

export interface BikeSession extends LabSession {
  reason: (typeof REASONS)[number] | null;
  moved?: boolean;
}

type Readiness = "ready" | "no_hr" | "no_bike" | "down" | "waiting" | "releasing";

export function readinessOf(state: BikeState | null, sample: BikeSample | null): Readiness {
  if (!state) return "waiting";
  if (state.detail === "no_heartbeat") return "down";
  if (state.detail === "releasing") return "releasing";
  if (state.detail === "no_bike") return "no_bike";
  if (state.state === "unavailable") return "down";
  if (state.detail === "no_hr" || (sample !== null && sample.hr === null)) return "no_hr";
  return "ready";
}

function readState(v: unknown): BikeState | null {
  if (!isObj(v)) return null;
  const state = oneOf(STATES, v.state);
  if (!state) return null;
  return { state, detail: oneOf(DETAILS, v.detail), since: int(v.since), open: Math.max(0, int(v.open) ?? 0) };
}

function readSample(v: unknown): BikeSample | null {
  if (!isObj(v)) return null;
  const at = int(v.at);
  if (at === null) return null;
  return {
    at,
    power: reading(v.power),
    cadence: reading(v.cadence),
    speed: reading(v.speed),
    distance: reading(v.distance),
    hr: reading(v.hr),
  };
}

export function readSession(v: unknown): BikeSession | null {
  const s = readLabSession(v);
  return s && isObj(v) ? { ...s, reason: oneOf(REASONS, v.reason), ...(v.holder === "other" ? { moved: true } : {}) } : null;
}

export type LiveHandlers = LiveOf<BikeState, BikeSample>;

export function openLive(net: Pick<Net, "base">, device: string, on: LiveHandlers, make?: (url: string) => EventSourceLike): () => void {
  return openLabLive("bike", { state: readState, sample: readSample }, net, device, on, make);
}

export type BikeCheck = LabCheck<BikeSession>;

export interface BikeSelf {
  saved(device: string): Promise<{ session: string; feed: string } | null>;
  start(device: string): Promise<{ ok: true; session: string } | Failure>;
  stop(device: string): Promise<{ ok: true } | Failure | { ok: false; code: "none" }>;
  check(device: string): Promise<BikeCheck>;
  following(s: BikeSession): boolean;
  follow(device: string, o: LabFollow<BikeSession>): () => void;
  catchUp(): Promise<{ taken: number; following: boolean }>;
  forget(): Promise<void>;
}

export function createBikeSelf(d: LabDeps): BikeSelf {
  const lab = createLabSelf({ key: "bike", info: BIKE_INFO, readSession }, d);
  return {
    ...lab,
    async start(device) {
      const r = await lab.start(device, {});
      return r.ok ? { ok: true, session: r.session } : r;
    },
  };
}
