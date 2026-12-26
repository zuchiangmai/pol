import { REPS } from "../visit/ring.ts";
export type DynamoMode = "force" | "rom";
export type DynamoSide = "left" | "right";

export interface DynamoSecond {
  at: number;
  v: readonly number[];
  peak: number;
  bad: boolean;
}

interface DynamoRep {
  from: number;
  to: number | null;
  peak: number;
}

interface DynamoTake {
  reps: DynamoRep[];
  best: number | null;
  bad: number;
}

const POINT_MS = 200;

const LIMITS: Record<DynamoMode, { up: number; down: number }> = {
  force: { up: 20, down: 10 },
  rom: { up: 10, down: 5 },
};

export function repsOf(mode: DynamoMode, seconds: readonly DynamoSecond[]): DynamoTake {
  const { up, down } = LIMITS[mode];
  const sorted = [...seconds].sort((a, b) => a.at - b.at);
  const reps: DynamoRep[] = [];
  let open: DynamoRep | null = null;
  for (const s of sorted) {
    let top = -Infinity;
    let atTop: DynamoRep | null = null;
    for (let i = 0; i < s.v.length; i++) {
      const x = s.v[i] as number;
      if (!open && x >= up) {
        open = { from: s.at + i * POINT_MS, to: null, peak: x };
        reps.push(open);
      } else if (open && x < down) {
        open.to = s.at + i * POINT_MS;
        open = null;
      }
      if (open) open.peak = Math.max(open.peak, x);
      if (x > top) {
        top = x;
        atTop = open;
      }
    }
    if (atTop) atTop.peak = Math.max(atTop.peak, s.peak);
  }
  const best = reps.length ? Math.max(...reps.map((r) => r.peak)) : null;
  return { reps, best, bad: sorted.filter((s) => s.bad).length };
}

export interface Tally {
  reps: number;
  lost: boolean;
}

export const NO_REPS: Tally = { reps: 0, lost: false };

export const tallyOf = (take: DynamoTake): Tally => ({ reps: take.reps.filter((r) => r.to !== null).length, lost: take.bad > 0 });

const full = (t: Tally): boolean => t.reps >= REPS && !t.lost;

export type Turn = "measure" | "rest" | "ending";

export function turnOf(take: DynamoTake, other: Tally): Turn {
  if (take.reps.some((r) => r.to === null) || !full(tallyOf(take))) return "measure";
  return full(other) ? "ending" : "rest";
}

export function asymmetry(left: number | null, right: number | null): number | null {
  if (left === null || right === null) return null;
  const hi = Math.max(left, right);
  const lo = Math.min(left, right);
  if (hi <= 0) return null;
  return Math.round(((hi - lo) / hi) * 100);
}

export interface DynamoTest {
  uid: string;
  source_id: number;
  device: string;
  start_ms: number;
  end_ms: number;
  tz_min: number;
  side: DynamoSide | null;
  movement: string | null;
  mode: DynamoMode | null;
  best: number | null;
  bad_s: number;
  reps: number;
}

export function secondsOf(from: number, points: readonly [number, number][]): DynamoSecond[] {
  const by = new Map<number, number[]>();
  for (const [t, v] of points) {
    const k = from + Math.floor((t - from) / 1000) * 1000;
    const g = by.get(k);
    if (g) g.push(v);
    else by.set(k, [v]);
  }
  return [...by].map(([at, v]) => ({ at, v, peak: Math.max(...v), bad: false }));
}

interface DynamoSideView {
  test: DynamoTest;
  delta: number | null;
}

interface DynamoCompare {
  left: DynamoSideView | null;
  right: DynamoSideView | null;
  asym: number | null;
  stronger: DynamoSide | "even" | null;
}

export function compareOf(tests: readonly DynamoTest[]): DynamoCompare {
  const view = (side: DynamoSide): DynamoSideView | null => {
    const mine = tests.filter((x) => x.side === side && x.best !== null).sort((a, b) => b.start_ms - a.start_ms);
    const [now, before] = mine;
    if (!now || now.best === null) return null;
    return { test: now, delta: before?.best === null || before?.best === undefined ? null : now.best - before.best };
  };
  const left = view("left");
  const right = view("right");
  const asym = asymmetry(left?.test.best ?? null, right?.test.best ?? null);
  const l = left?.test.best ?? null;
  const r = right?.test.best ?? null;
  const stronger = l === null || r === null || asym === null ? null : asym === 0 ? "even" : l > r ? "left" : "right";
  return { left, right, asym, stronger };
}

export function groupsOf(tests: readonly DynamoTest[]): { key: string; movement: string | null; mode: DynamoMode; tests: DynamoTest[] }[] {
  const out = new Map<string, { key: string; movement: string | null; mode: DynamoMode; tests: DynamoTest[] }>();
  for (const x of [...tests].sort((a, b) => b.start_ms - a.start_ms)) {
    if (!x.mode) continue;
    const key = `${x.movement ?? ""}:${x.mode}`;
    const g = out.get(key);
    if (g) g.tests.push(x);
    else out.set(key, { key, movement: x.movement, mode: x.mode, tests: [x] });
  }
  return [...out.values()];
}

type DynamoPhase = "idle" | "prep" | "measuring" | "sorting" | "unsaved" | "saved" | "unread" | "empty";

interface DynamoPageIn {
  gate: "ready" | "busy" | "no_device" | "low_battery" | "down" | "waiting";
  mine: {
    mode: DynamoMode;
    state: "open" | "closed";
    from: number;
    to: number | null;
    reason: string | null;
    result: "pending" | "ready" | "empty" | null;
  } | null;
  firstAt: number | null;
  battery: number | null;
  refused: "busy" | "not_ready" | null;
  unsaved: boolean;
  bad: boolean;
  now: number;
}

interface DynamoPage {
  phase: DynamoPhase;
  prep: "zeroing" | "still" | "still_again" | null;
  canStart: boolean;
  hint: DynamoPageIn["gate"] | "not_ready" | null;
  lowBattery: boolean;
  elapsed: number;
  reason: string | null;
}

const DYNAMO_SHOWN_MS = 30 * 60_000;

export function dynamoPage(p: DynamoPageIn, lowBattery: number, remindMs: number): DynamoPage {
  const m = p.mine;
  const ended = m && m.state === "closed" ? (m.to ?? m.from) : null;
  const shown = m && (m.state === "open" || (ended !== null && p.now - ended < DYNAMO_SHOWN_MS)) ? m : null;
  const phase: DynamoPhase =
    m?.state === "closed" && p.unsaved
      ? "unsaved"
      : !shown
        ? "idle"
        : shown.state === "open"
          ? p.firstAt === null
            ? "prep"
            : "measuring"
          : shown.result === "ready"
            ? p.bad
              ? "unread"
              : "saved"
            : shown.result === "empty"
              ? "empty"
              : "sorting";
  const testing = phase === "prep" || phase === "measuring";
  const prep =
    phase !== "prep" || !shown ? null : shown.mode === "force" ? "zeroing" : p.now - shown.from >= remindMs ? "still_again" : "still";
  const refusal = p.refused === "busy" ? "busy" : p.refused === "not_ready" ? "not_ready" : null;
  const hint = testing ? null : p.gate !== "ready" ? p.gate : refusal;
  return {
    phase,
    prep,
    canStart: !testing && phase !== "unsaved" && phase !== "sorting" && p.gate === "ready",
    hint,
    lowBattery: p.battery !== null && p.battery < lowBattery,
    elapsed: shown ? Math.max(0, (shown.state === "open" ? p.now : (shown.to ?? p.now)) - shown.from) : 0,
    reason: shown && shown.state === "closed" ? shown.reason : null,
  };
}
