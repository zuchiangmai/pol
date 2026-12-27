import { localDay } from "./sleep/clock.ts";

export interface Reading {
  at: number;
  tz: number;
  v: number;
}

export type Noise = { share: number } | { fixed: number };

export interface Change {
  way: "up" | "down" | "same";
  by: number;
  days: number;
  start: number | null;
  now: number | null;
  recent: number;
}

const SURE = 1.96;
const FIRST = 3;
const SPREAD = [0, 1, 0.5, 0.449];

function middle(vals: readonly number[]): number {
  const s = [...vals].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

const errorOf = (noise: Noise, level: number): number => ("fixed" in noise ? noise.fixed : Math.abs(level) * noise.share);

export function heightsOf(vals: readonly number[], noise: Noise): (v: number) => number {
  const low = Math.min(...vals);
  const high = Math.max(...vals);
  const span = Math.max(high - low, 4 * errorOf(noise, (low + high) / 2)) * 1.2 || 1;
  const floor = (low + high) / 2 - span / 2;
  return (v) => 100 - ((v - floor) / span) * 100;
}

export function dailyOf(readings: readonly Reading[], pick: "last" | "best"): Reading[] {
  const sorted = [...readings].sort((a, b) => a.at - b.at);
  const shown = sorted.at(-1);
  if (!shown) return [];
  const today = localDay(shown.at, shown.tz);
  const byDay = new Map<string, Reading>();
  for (const r of sorted) {
    const day = localDay(r.at, r.tz);
    const kept = byDay.get(day);
    if (!kept || day === today || pick === "last" || r.v > kept.v) byDay.set(day, r);
  }
  return [...byDay.values()];
}

export function changeOf(days: readonly Reading[], noise: Noise): Change | null {
  const v = days.map((d) => d.v);
  const last = v.at(-1);
  if (last === undefined || v.length < 2) return null;
  const judge = (from: number, to: number, spread: number) => {
    const by = to - from;
    const real = Math.abs(by) > SURE * Math.sqrt(spread) * errorOf(noise, from);
    return { way: !real ? ("same" as const) : by > 0 ? ("up" as const) : ("down" as const), by: Math.abs(by), days: v.length };
  };
  if (v.length <= FIRST) {
    const before = v.slice(0, -1);
    const near = last > Math.max(...before) ? Math.max(...before) : last < Math.min(...before) ? Math.min(...before) : last;
    return { ...judge(near, last, 2), start: null, now: null, recent: 0 };
  }
  const recent = Math.min(FIRST, v.length - FIRST);
  const start = middle(v.slice(0, FIRST));
  const now = middle(v.slice(-recent));
  return { ...judge(start, now, (SPREAD[FIRST] as number) + (SPREAD[recent] as number)), start, now, recent };
}

export function isHighest(days: readonly Reading[], digits: number): boolean {
  const shown = days.map((d) => Number(d.v.toFixed(digits)));
  const last = shown.at(-1);
  return last !== undefined && shown.length >= FIRST && shown.slice(0, -1).every((v) => v < last);
}
