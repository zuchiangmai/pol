export const REPS = 3;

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

export interface DynamoTake {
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
