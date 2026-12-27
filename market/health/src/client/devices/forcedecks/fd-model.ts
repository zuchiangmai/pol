import type { FdTrial } from "../../lib/health/db/lab-results.ts";
import type { LatestRow } from "../../lib/health/db/latest.ts";
import type { Reading } from "../../lib/health/score/change.ts";

export const GAP_MS = 15 * 60_000;

export const KEY: Readonly<Record<string, string>> = { cmj: "x:fd/cmj/jump_height_imp_mom" };

export interface FdSession {
  device: string;
  test: string;
  trials: FdTrial[];
  best: number;
}

const num = (t: FdTrial | undefined, code: string): number | null => {
  const v = t?.values[code];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

const FLIGHT: Readonly<Record<string, string>> = { cmj: "x:fd/cmj/jump_height_flight_time" };
const APART = 2;

export function isSound(t: FdTrial, test: string): boolean {
  const a = num(t, KEY[test] ?? "");
  const b = num(t, FLIGHT[test] ?? "");
  return a === null || b === null || (a <= b * APART && b <= a * APART);
}

export function bestOf(trials: readonly FdTrial[], test: string): number {
  const key = KEY[test];
  let best = -1;
  let top = Number.NEGATIVE_INFINITY;
  const sound = trials.some((tr) => num(tr, key ?? "") !== null && isSound(tr, test));
  if (key)
    trials.forEach((tr, i) => {
      const v = num(tr, key);
      if (v !== null && v > top && (!sound || isSound(tr, test))) {
        top = v;
        best = i;
      }
    });
  return best < 0 ? trials.length - 1 : best;
}

export function sessionsOf(trials: readonly FdTrial[], gap = GAP_MS): FdSession[] {
  const byKind = new Map<string, FdTrial[]>();
  for (const tr of trials) {
    const k = `${tr.device}|${tr.test}`;
    byKind.set(k, [...(byKind.get(k) ?? []), tr]);
  }
  const out: FdSession[] = [];
  for (const list of byKind.values()) {
    const sorted = [...list].sort((a, b) => a.start_ms - b.start_ms);
    let cur: FdTrial[] = [];
    const close = () => {
      const first = cur[0];
      if (first) out.push({ device: first.device, test: first.test, trials: cur, best: bestOf(cur, first.test) });
      cur = [];
    };
    for (const tr of sorted) {
      const last = cur.at(-1);
      if (last && tr.start_ms - last.start_ms > gap) close();
      cur.push(tr);
    }
    close();
  }
  return out.sort((a, b) => startOf(b) - startOf(a));
}

export const startOf = (s: FdSession): number => (s.trials[0] as FdTrial).start_ms;
export const zoneOf = (s: FdSession): number => (s.trials[0] as FdTrial).tz_min;
const bestTrial = (s: FdSession): FdTrial => s.trials[s.best] as FdTrial;
export const soundBest = (s: FdSession): boolean => isSound(bestTrial(s), s.test);

function previousOf(sessions: readonly FdSession[], i: number): FdSession | undefined {
  const s = sessions[i];
  if (!s) return undefined;
  return sessions.slice(i + 1).find((p) => p.test === s.test && p.device === s.device && soundBest(p));
}

export function deltaOf(sessions: readonly FdSession[], i: number, code: string): number | null {
  const s = sessions[i];
  const p = previousOf(sessions, i);
  if (!s || !p || !soundBest(s)) return null;
  const a = num(bestTrial(s), code);
  const b = num(bestTrial(p), code);
  return a === null || b === null ? null : a - b;
}

export function readingsOf(sessions: readonly FdSession[], i: number, code: string): Reading[] {
  const s = sessions[i];
  if (!s || !soundBest(s) || num(bestTrial(s), code) === null) return [];
  const out: Reading[] = [];
  for (let k = sessions.length - 1; k >= i; k--) {
    const p = sessions[k] as FdSession;
    if (p.test !== s.test || p.device !== s.device || !soundBest(p)) continue;
    const v = num(bestTrial(p), code);
    if (v !== null) out.push({ v, at: startOf(p), tz: bestTrial(p).tz_min });
  }
  return out;
}

export const figureOf = num;

export function withBestJump(rows: readonly LatestRow[], s: FdSession | undefined): LatestRow[] {
  if (!s) return [...rows];
  const best = bestTrial(s);
  return rows.map((r) =>
    r.connector === "lab" && r.externalId === s.device && Object.hasOwn(best.values, r.code)
      ? { ...r, value: best.values[r.code] ?? null, start_ms: best.start_ms, tz_min: best.tz_min }
      : r,
  );
}
