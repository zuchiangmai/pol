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
  str,
} from "../lab-session-flow.ts";
import type { DynamoMode, DynamoSecond, DynamoSide } from "./dynamo-model.ts";

export const DYNAMO_INFO = new TextEncoder().encode("zu-health-dynamo-1");
export const LOW_BATTERY = 20;
export const STILL_REMIND_MS = 20_000;

const STATES = ["available", "in_use", "unavailable"] as const;
const DETAILS = ["idle", "streaming", "no_device", "low_battery", "no_heartbeat"] as const;
const REASONS = ["user", "switch", "idle", "offline", "max"] as const;
const MODES = ["force", "rom"] as const;
const SIDES = ["left", "right"] as const;
const MOVEMENT = /^[a-z][a-z0-9_]{1,39}$/;

export interface DynamoState {
  state: (typeof STATES)[number];
  detail: (typeof DETAILS)[number] | null;
  since: number | null;
  open: number;
}

export interface DynamoSample extends DynamoSecond {
  mode: DynamoMode;
  battery: number | null;
}

export interface DynamoSession extends LabSession {
  mode: DynamoMode;
  side: DynamoSide;
  movement: string;
  reason: (typeof REASONS)[number] | null;
}

interface DynamoPick {
  mode: DynamoMode;
  side: DynamoSide;
  movement: string;
}

function readState(v: unknown): DynamoState | null {
  if (!isObj(v)) return null;
  const state = oneOf(STATES, v.state);
  if (!state) return null;
  return { state, detail: oneOf(DETAILS, v.detail), since: int(v.since), open: Math.max(0, int(v.open) ?? 0) };
}

function readSample(v: unknown): DynamoSample | null {
  if (!isObj(v)) return null;
  const at = int(v.at);
  const mode = oneOf(MODES, v.mode);
  const peak = reading(v.peak);
  if (at === null || !mode || peak === null || !Array.isArray(v.v)) return null;
  const pts = v.v.map(reading);
  if (!pts.length || pts.length > 5 || pts.some((x) => x === null)) return null;
  const battery = int(v.battery);
  return {
    at,
    mode,
    v: pts as number[],
    peak,
    battery: battery !== null && battery >= 0 && battery <= 100 ? battery : null,
    bad: v.bad === true,
  };
}

export function readDynamoSession(v: unknown): DynamoSession | null {
  const s = readLabSession(v);
  if (!s || !isObj(v)) return null;
  const mode = oneOf(MODES, v.mode);
  const side = oneOf(SIDES, v.side);
  const movement = str(v.movement);
  if (!mode || !side || !movement || !MOVEMENT.test(movement)) return null;
  return { ...s, mode, side, movement, reason: oneOf(REASONS, v.reason) };
}

export type DynamoLive = LiveOf<DynamoState, DynamoSample>;

export function openDynamoLive(
  net: Pick<Net, "base">,
  device: string,
  on: DynamoLive,
  make?: (url: string) => EventSourceLike,
): () => void {
  return openLabLive("dynamo", { state: readState, sample: readSample }, net, device, on, make);
}

export type DynamoCheck = LabCheck<DynamoSession>;

export interface DynamoSelf {
  saved(device: string): Promise<{ session: string; feed: string } | null>;
  start(device: string, pick: DynamoPick): Promise<{ ok: true; session: string; closed: string | null } | Failure>;
  stop(device: string): Promise<{ ok: true } | Failure | { ok: false; code: "none" }>;
  check(device: string): Promise<DynamoCheck>;
  following(s: DynamoSession): boolean;
  follow(device: string, o: LabFollow<DynamoSession>): () => void;
  catchUp(): Promise<{ taken: number; following: boolean }>;
  forget(): Promise<void>;
}

export function createDynamoSelf(d: LabDeps): DynamoSelf {
  const lab = createLabSelf({ key: "dynamo", info: DYNAMO_INFO, readSession: readDynamoSession }, d);
  return {
    ...lab,
    async start(device, pick) {
      if (!MOVEMENT.test(pick.movement)) return { ok: false, code: "bad" };
      const r = await lab.start(device, { mode: pick.mode, side: pick.side, movement: pick.movement });
      return r.ok ? { ok: true, session: r.session, closed: str(r.body.closed) } : r;
    },
  };
}

type Gate = "ready" | "busy" | "no_device" | "low_battery" | "down" | "waiting";

export function gateOf(state: DynamoState | null, mine: boolean): Gate {
  if (!state) return "waiting";
  if (state.detail === "no_heartbeat") return "down";
  if (state.detail === "no_device") return "no_device";
  if (state.detail === "low_battery") return "low_battery";
  if (state.state === "unavailable") return "down";
  if (state.state === "in_use" && !mine) return "busy";
  return "ready";
}
