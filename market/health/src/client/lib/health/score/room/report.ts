import type { RoomBucket } from "../../db/room.ts";
import type { Night } from "../sleep/night.ts";
import { AIR_BANDS } from "./bands.ts";

export type RoomStage = "awake" | "light" | "deep" | "rem";

export interface StageSpan {
  start: number;
  end: number;
  stage: RoomStage;
}

export interface NightWindow {
  start: number;
  end: number;
  tz: number;
}

export interface AirNight {
  code: string;
  avg: number;
  min: number;
  max: number;
  ms: number;
  enough: boolean;
  share: number;
  over: number;
  under: number;
  worst: { from: number; to: number; way: "over" | "under"; awake: number | null } | null;
}

export type VitalKey = "hr" | "low" | "hrv" | "breath";

export interface Vital {
  key: VitalKey;
  value: number;
  usual: number | null;
  nights: number;
  delta: number | null;
  off: "up" | "down" | null;
  worse: boolean;
  run: number;
}

export type Finding =
  | { id: "vitals"; items: { key: VitalKey; way: "up" | "down"; delta: number }[]; run: number; early: boolean }
  | { id: `air:${string}`; code: string; way: "over" | "under"; avg: number; from: number; to: number; awake: number | null }
  | { id: "short"; asleep: number }
  | { id: "restless"; efficiency: number }
  | { id: "calm" }
  | { id: "steady" };

type ReportKind = "night" | "nap" | "stay";

export interface RoomNight {
  day: string;
  kind: ReportKind;
  brief: boolean;
  window: NightWindow;
  basis: "bed" | "own" | "clock";
  source: string | null;
  early: boolean;
  cut: boolean;
  sleep: Night | null;
  bedAsleepMs: number | null;
  stages: StageSpan[];
  wakes: number | null;
  awake: number | null;
  air: AirNight[];
  vitals: Vital[];
  findings: Finding[];
}

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;
const ENOUGH_AIR_MS = 2 * HOUR_MS;
const FLAG_SHARE = 0.25;
const CALM_SHARE = 0.75;
const AWAKE_GAP = 0.1;
const SHORT_MS = 6 * HOUR_MS;
const RESTLESS = 85;
const WAKE_MS = 2 * MIN_MS;
const BASE_DAYS = 28;
const BASE_NIGHTS = 7;
const SETTLED_NIGHTS = 14;
const LASTING = 3;
const SPREAD = 2 * 1.4826;
export const NIGHT_MS = 3 * HOUR_MS;

const VITALS: Readonly<Record<VitalKey, { code: string; worse: "up" | "down"; floor: (usual: number) => number }>> = {
  hr: { code: "loinc:8867-4", worse: "up", floor: () => 4 },
  low: { code: "x:daily_sleep_lowest_heart_rate", worse: "up", floor: () => 4 },
  hrv: { code: "x:daily_sleep_avg_hrv", worse: "down", floor: (usual) => usual * 0.2 },
  breath: { code: "x:daily_sleep_respiratory_rate", worse: "up", floor: () => 1.5 },
};
const KEYS: readonly VitalKey[] = ["hr", "low", "hrv", "breath"];

function awakeShare(stages: readonly StageSpan[], from: number, to: number): number | null {
  let all = 0;
  let awake = 0;
  for (const s of stages) {
    const ms = Math.max(0, Math.min(s.end, to) - Math.max(s.start, from));
    all += ms;
    if (s.stage === "awake") awake += ms;
  }
  return all ? awake / all : null;
}

interface Run {
  from: number;
  to: number;
  way: "over" | "under";
}

export function airNight(
  code: string,
  buckets: readonly RoomBucket[],
  window: NightWindow,
  stages: readonly StageSpan[],
  size: number,
): AirNight | null {
  const band = AIR_BANDS[code];
  const held = buckets.filter((b) => b.ms > 0);
  const ms = held.reduce((s, b) => s + b.ms, 0);
  if (!band || !ms) return null;
  const part = (pick: (b: RoomBucket) => boolean) => held.reduce((s, b) => s + (pick(b) ? b.ms : 0), 0) / ms;
  const wayOf = (b: RoomBucket): "over" | "under" | null => (b.avg > band.flag[1] ? "over" : b.avg < band.flag[0] ? "under" : null);
  let worst: Run | null = null;
  let run: Run | null = null;
  for (const b of held) {
    const way = wayOf(b);
    if (!way) {
      run = null;
      continue;
    }
    const from: number = run && run.way === way && b.at <= run.to ? run.from : b.at;
    run = { from, to: b.at + size, way };
    if (!worst || run.to - run.from > worst.to - worst.from) worst = run;
  }
  const whole = awakeShare(stages, window.start, window.end);
  const clip = worst && { way: worst.way, from: Math.max(worst.from, window.start), to: Math.min(worst.to, window.end) };
  const inside = clip && awakeShare(stages, clip.from, clip.to);
  return {
    code,
    avg: held.reduce((s, b) => s + b.avg * b.ms, 0) / ms,
    min: Math.min(...held.map((b) => b.min)),
    max: Math.max(...held.map((b) => b.max)),
    ms,
    enough: ms >= ENOUGH_AIR_MS && ms >= (window.end - window.start) / 2,
    share: part((b) => b.avg >= band.ok[0] && b.avg <= band.ok[1]),
    over: part((b) => wayOf(b) === "over"),
    under: part((b) => wayOf(b) === "under"),
    worst: clip && { ...clip, awake: inside !== null && whole !== null && inside - whole >= AWAKE_GAP ? inside : null },
  };
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? Number(s[m]) : (Number(s[m - 1]) + Number(s[m])) / 2;
};

export interface DailyValue {
  code: string;
  day: string;
  value: number;
}

const dayNo = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const dayOf = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);

function judge(key: VitalKey, day: string, daily: readonly DailyValue[]): Omit<Vital, "run"> | null {
  const rule = VITALS[key];
  const mine = daily.filter((d) => d.code === rule.code);
  const value = mine.find((d) => d.day === day)?.value;
  if (value === undefined) return null;
  const before = mine.filter((d) => d.day < day && dayNo(day) - dayNo(d.day) <= BASE_DAYS).map((d) => d.value);
  if (before.length < BASE_NIGHTS) return { key, value, usual: null, nights: before.length, delta: null, off: null, worse: false };
  const usual = median(before);
  const spread = SPREAD * median(before.map((v) => Math.abs(v - usual)));
  const delta = value - usual;
  const off = Math.abs(delta) >= Math.max(rule.floor(usual), spread) ? (delta > 0 ? "up" : "down") : null;
  return { key, value, usual, nights: before.length, delta, off, worse: off === rule.worse };
}

export function vitalsOf(day: string, daily: readonly DailyValue[]): Vital[] {
  return KEYS.flatMap((key) => {
    const v = judge(key, day, daily);
    if (!v) return [];
    let run = v.off ? 1 : 0;
    while (run > 0 && run < BASE_DAYS && judge(key, dayOf(dayNo(day) - run), daily)?.off === v.off) run++;
    return [{ ...v, run }];
  });
}

export function napVitals(day: string, daily: readonly DailyValue[]): Vital[] {
  return vitalsOf(
    day,
    daily.filter((d) => d.day === day && (d.code === VITALS.hr.code || d.code === VITALS.low.code)),
  );
}

function vitalsFinding(vitals: readonly Vital[]): Finding | null {
  const worse = (key: VitalKey) => vitals.find((v) => v.key === key && v.worse);
  const off = [worse("hr") ?? worse("low"), worse("hrv"), worse("breath")].filter((v): v is Vital => !!v);
  const lasting = off.filter((v) => v.run >= LASTING);
  const told = lasting.length ? lasting : off.length > 1 ? off : [];
  if (!told.length) return null;
  return {
    id: "vitals",
    items: told.flatMap((v) => (v.off && v.delta !== null ? [{ key: v.key, way: v.off, delta: v.delta }] : [])),
    run: Math.min(...told.map((v) => v.run)),
    early: told.some((v) => v.nights < SETTLED_NIGHTS),
  };
}

function airFinding(a: AirNight): Finding | null {
  const band = AIR_BANDS[a.code];
  if (!band || !a.enough || !a.worst) return null;
  const high = band.flagAvg !== undefined && (band.both ? a.avg > band.flagAvg : a.avg >= band.flagAvg);
  const often = a.over + a.under >= FLAG_SHARE;
  if (band.both ? !(high && often) : !(high || often)) return null;
  const { from, to, way, awake } = a.worst;
  return { id: `air:${a.code}`, code: a.code, way, avg: a.avg, from, to, awake };
}

export function findingsOf(n: Pick<RoomNight, "sleep" | "early" | "brief" | "air" | "vitals" | "stages">): Finding[] {
  const air = new Map(
    n.air.flatMap((a): [string, Finding][] => {
      const f = airFinding(a);
      return f ? [[a.code, f]] : [];
    }),
  );
  const unrated = n.early || n.brief;
  const asleep = unrated ? null : (n.sleep?.asleepMs ?? null);
  const efficiency = unrated ? null : (n.sleep?.efficiency ?? null);
  const measured = n.air.filter((a) => a.enough);
  const list: (Finding | null | undefined)[] = [
    vitalsFinding(n.vitals),
    air.get("x:room_pm25"),
    air.get("x:room_co2"),
    air.get("x:room_temperature"),
    asleep !== null && asleep < SHORT_MS ? { id: "short", asleep } : null,
    efficiency !== null && efficiency < RESTLESS && n.stages.length ? { id: "restless", efficiency } : null,
    air.get("x:room_humidity"),
    measured.length && measured.every((a) => a.share >= CALM_SHARE) && !air.size ? { id: "calm" } : null,
    n.vitals.some((v) => v.usual !== null) && n.vitals.every((v) => v.off === null) ? { id: "steady" } : null,
  ];
  return list.filter((f): f is Finding => !!f);
}

export const isGood = (f: Finding): boolean => f.id === "calm" || f.id === "steady";

export function wakesOf(stages: readonly StageSpan[]): number | null {
  if (!stages.length) return null;
  const first = stages.findIndex((s) => s.stage !== "awake");
  const last = stages.findLastIndex((s) => s.stage !== "awake");
  return stages.filter((s, i) => i > first && i < last && s.stage === "awake" && s.end - s.start >= WAKE_MS).length;
}

export const awakeOf = (stages: readonly StageSpan[], w: NightWindow): number | null => awakeShare(stages, w.start, w.end);

const CLOCK_FROM_H = 22;
const CLOCK_TO_H = 7;

export function clockNights(
  a: { from: number; to: number; ended: boolean },
  offset: (at: number) => number,
  least = NIGHT_MS,
): { day: string; window: NightWindow }[] {
  const out: { day: string; window: NightWindow }[] = [];
  const at = (n: number, hour: number): number => {
    const guess = n * DAY_MS + hour * HOUR_MS;
    const first = guess - offset(guess) * MIN_MS;
    return guess - offset(first) * MIN_MS;
  };
  const first = Math.floor((a.from + offset(a.from) * MIN_MS) / DAY_MS);
  const last = Math.floor((a.to + offset(a.to) * MIN_MS) / DAY_MS) + 1;
  for (let n = first; n <= last; n++) {
    const close = at(n, CLOCK_TO_H);
    if (!a.ended && close > a.to) break;
    const start = Math.max(a.from, at(n - 1, CLOCK_FROM_H));
    const end = Math.min(a.to, close);
    if (end > start && end - start >= least) out.push({ day: dayOf(n), window: { start, end, tz: offset(end) } });
  }
  return out;
}
