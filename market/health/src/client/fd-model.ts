import type { FdTrial, LatestRow } from "./db/handlers.ts";

/** Two jumps this close (same device, same test) are one time on the plates: ForceDecks saves each jump on its own */
export const GAP_MS = 15 * 60_000;

/** The figure a test's best jump is picked by, per test (the code's middle part) */
export const KEY: Readonly<Record<string, string>> = { cmj: "x:fd/cmj/jump_height_imp_mom" };

export interface FdSession {
  device: string;
  test: string;
  /** Oldest first */
  trials: FdTrial[];
  /** Index into trials of the best jump */
  best: number;
}

const num = (t: FdTrial | undefined, code: string): number | null => {
  const v = t?.values[code];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};

/** The best jump's index: the highest key figure, the earlier one on a tie; the last jump when none has it */
export function bestOf(trials: readonly FdTrial[], test: string): number {
  const key = KEY[test];
  let best = -1;
  let top = Number.NEGATIVE_INFINITY;
  if (key)
    trials.forEach((tr, i) => {
      const v = num(tr, key);
      if (v !== null && v > top) {
        top = v;
        best = i;
      }
    });
  return best < 0 ? trials.length - 1 : best;
}

/** Jumps grouped into times on the plates, newest first */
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
const bestTrial = (s: FdSession): FdTrial => s.trials[s.best] as FdTrial;

function previousOf(sessions: readonly FdSession[], i: number): FdSession | undefined {
  const s = sessions[i];
  if (!s) return undefined;
  return sessions.slice(i + 1).find((p) => p.test === s.test && p.device === s.device);
}

/** This session's best against the one before's best, for one figure; null when either lacks it */
export function deltaOf(sessions: readonly FdSession[], i: number, code: string): number | null {
  const s = sessions[i];
  const p = previousOf(sessions, i);
  if (!s || !p) return null;
  const a = num(bestTrial(s), code);
  const b = num(bestTrial(p), code);
  return a === null || b === null ? null : a - b;
}

/** The best jumps' values of one figure, oldest first, up to and including session i (same test and device) */
export function trendOf(sessions: readonly FdSession[], i: number, code: string): { v: number; at: number }[] {
  const s = sessions[i];
  if (!s) return [];
  const out: { v: number; at: number }[] = [];
  for (let k = sessions.length - 1; k >= i; k--) {
    const p = sessions[k] as FdSession;
    if (p.test !== s.test || p.device !== s.device) continue;
    const v = num(bestTrial(p), code);
    if (v !== null) out.push({ v, at: startOf(p) });
  }
  return out;
}

export const figureOf = num;

/** The home page's rows with the latest time on the plates' best jump in place of the latest jump (same device; time too) */
export function withBestJump(rows: readonly LatestRow[], s: FdSession | undefined): LatestRow[] {
  if (!s) return [...rows];
  const best = bestTrial(s);
  return rows.map((r) =>
    r.connector === "lab" && r.externalId === s.device && Object.hasOwn(best.values, r.code)
      ? { ...r, value: best.values[r.code] ?? null, start_ms: best.start_ms, tz_min: best.tz_min }
      : r,
  );
}
