import { circSd, DAY_MIN, localMinute, MIN } from "./clock.ts";
import type { Span } from "./night.ts";

export const SRI_MIN_DAYS = 5;
export const BEDTIME_MIN_NIGHTS = 5;
const TZ_JUMP_MIN = 120;

export interface Sri {
  value: number;
  days: number;
}

export function sri(asleep: readonly Span[], from: number, days: number): Sri | null {
  const n = days * DAY_MIN;
  const state = new Uint8Array(n);
  const tzOf = new Array<number | null>(days).fill(null);
  const seen = new Uint8Array(days);
  for (const s of asleep) {
    const a = Math.max(0, Math.ceil((s.start - from) / MIN));
    const b = Math.min(n, Math.ceil((s.end - from) / MIN));
    for (let i = a; i < b; i++) {
      state[i] = 1;
      const d = Math.floor(i / DAY_MIN);
      seen[d] = 1;
      if (tzOf[d] === null) tzOf[d] = s.tz;
    }
  }
  let pairs = 0;
  let same = 0;
  for (let d = 0; d + 1 < days; d++) {
    if (!seen[d] || !seen[d + 1]) continue;
    const ta = tzOf[d] ?? 0;
    const tb = tzOf[d + 1] ?? 0;
    if (Math.abs(ta - tb) > TZ_JUMP_MIN) continue;
    for (let i = d * DAY_MIN; i < (d + 1) * DAY_MIN; i++) {
      pairs++;
      if (state[i] === state[i + DAY_MIN]) same++;
    }
  }
  if (pairs < SRI_MIN_DAYS * DAY_MIN) return null;
  return { value: -100 + (200 * same) / pairs, days: pairs / DAY_MIN };
}

type Band = 1 | 2 | 3 | 4;

export interface Bedtime {
  sd: number;
  n: number;
  band: Band;
}

export const bandOf = (sd: number): Band => (sd <= 30 ? 1 : sd <= 60 ? 2 : sd <= 90 ? 3 : 4);

export function bedtimeSd(starts: ReadonlyArray<{ start: number; tz: number }>): Bedtime | null {
  if (starts.length < BEDTIME_MIN_NIGHTS) return null;
  const sd = circSd(starts.map((s) => localMinute(s.start, s.tz)));
  return { sd, n: starts.length, band: bandOf(sd) };
}
