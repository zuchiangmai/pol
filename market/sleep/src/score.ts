// The sleep index as V0.2 worked it out, in the app's compartment: from the
// nights kept on this device to each night's index, its week and the few
// numbers a share carries (model.ts SleepDay), which the page draws. The
// rules are public and run here: length is half the index, regularity (how
// far the middle of sleep is from the nights before) three tenths, continuity
// (how little time awake) two tenths; a part that cannot be worked out is
// left out and the rest weighed up. Deep sleep and REM are measured
// differently by each watch and do not count.

import type { SleepDay, SleepNight, SleepScore, SleepShareBody, SleepSpan, SleepWeek } from "./model.ts";

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Days since 1970-01-01 for a civil date, and back (H. Hinnant's algorithms), so no Date is needed.
function daysOf(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

function civilOf(days: number): string {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  const pad = (n: number, w: number): string => String(n).padStart(w, "0");
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
}

/** Whether `day` is a date written YYYY-MM-DD. */
export const isDay = (day: string): boolean => DATE.test(day);

/** The date `n` days after `day` (before, when negative). */
export function shift(day: string, n: number): string {
  const [, y, m, d] = DATE.exec(day) ?? [];
  if (y === undefined || m === undefined || d === undefined) throw new Error(`not a date: ${day}`);
  return civilOf(daysOf(Number(y), Number(m), Number(d)) + n);
}

/** Length: full marks from 7 to 9 hours, down to 0 at 4 hours, 25 off for each hour past 9. */
export function durationScore(minutes: number): number {
  const h = minutes / 60;
  if (h >= 7 && h <= 9) return 100;
  return h < 7 ? Math.max(0, ((h - 4) / 3) * 100) : Math.max(0, 100 - (h - 9) * 25);
}

/** Regularity: within half an hour of the nights before (their median) is full marks; two and a half hours off is 0. */
export const regularScore = (diff: number): number => (diff <= 30 ? 100 : Math.max(0, 100 - (diff - 30) / 1.2));

/** Continuity: asleep 90% of the time or more is full marks; 70% is 0. */
export const continuityScore = (eff: number | null): number | null =>
  eff === null ? null : eff >= 0.9 ? 100 : Math.max(0, ((eff - 0.7) / 0.2) * 100);

const WEIGHTS = { duration: 0.5, regular: 0.3, continuity: 0.2 } as const;

function median(xs: readonly number[]): number {
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? (a[m] as number) : ((a[m - 1] as number) + (a[m] as number)) / 2;
}

/** A night's index, its regularity against the nights in the ten days before (not counted with fewer than three). */
export function scoreOf(n: SleepNight, all: ReadonlyMap<string, SleepNight>): SleepScore {
  const before: number[] = [];
  for (let i = 1; i <= 10 && before.length < 7; i++) {
    const p = all.get(shift(n.day, -i));
    if (p) before.push(p.mid);
  }
  const parts = {
    duration: durationScore(n.asleep),
    regular: before.length >= 3 ? regularScore(Math.abs(n.mid - median(before))) : null,
    continuity: continuityScore(n.eff),
  };
  let sum = 0;
  let w = 0;
  for (const k of ["duration", "regular", "continuity"] as const) {
    const v = parts[k];
    if (v === null) continue;
    sum += v * WEIGHTS[k];
    w += WEIGHTS[k];
  }
  const round = (v: number | null): number | null => (v === null ? null : Math.round(v));
  return {
    score: Math.round(sum / w),
    duration: Math.round(parts.duration),
    regular: round(parts.regular),
    continuity: round(parts.continuity),
  };
}

/** The seven days up to `end`; only with three nights or more. */
export function weekOf(all: ReadonlyMap<string, SleepNight>, end: string): SleepWeek | null {
  const ns: SleepNight[] = [];
  for (let i = 0; i < 7; i++) {
    const n = all.get(shift(end, -i));
    if (n) ns.push(n);
  }
  if (ns.length < 3) return null;
  const scores = ns.map((n) => scoreOf(n, all));
  const regs = scores.map((s) => s.regular).filter((v): v is number => v !== null);
  return {
    end,
    nights: ns.length,
    score: Math.round(scores.reduce((a, s) => a + s.score, 0) / ns.length),
    hours: Math.round(ns.reduce((a, n) => a + n.asleep, 0) / ns.length / 6) / 10,
    asleep: Math.round(ns.reduce((a, n) => a + n.asleep, 0) / ns.length),
    regular: regs.length ? Math.round(regs.reduce((a, v) => a + v, 0) / regs.length) : null,
  };
}

const half = (h: number): number => Math.round(h * 2) / 2;

/** A night as a share says it; hours to the half hour. */
const nightBody = (n: SleepNight, s: SleepScore): SleepShareBody => ({
  span: "night",
  day: n.day,
  score: s.score,
  hours: half(n.asleep / 60),
  ...(s.regular !== null ? { regular: s.regular } : {}),
});

/** The week up to `day` as a share says it; hours to the half hour. */
const weekBody = (day: string, w: SleepWeek): SleepShareBody => ({
  span: "week",
  day,
  score: w.score,
  hours: half(w.hours),
  nights: w.nights,
  ...(w.regular !== null ? { regular: w.regular } : {}),
});

/** A night or a week as a share says it. Null when there is not enough to say it. */
export function shareBody(span: SleepSpan, all: ReadonlyMap<string, SleepNight>, day: string): SleepShareBody | null {
  if (span === "night") {
    const n = all.get(day);
    return n ? nightBody(n, scoreOf(n, all)) : null;
  }
  const w = weekOf(all, day);
  return w ? weekBody(day, w) : null;
}

/** A night kept on this device with what is worked out of it: its index, its week, what a share of either says. */
export function dayOf(n: SleepNight, all: ReadonlyMap<string, SleepNight>): SleepDay {
  const score = scoreOf(n, all);
  const week = weekOf(all, n.day);
  return { night: n, score, week, share: { night: nightBody(n, score), week: week ? weekBody(n.day, week) : null } };
}
