import { AIR_BANDS } from "../score/room/bands.ts";
import {
  type AirNight,
  airNight,
  awakeOf,
  clockNights,
  findingsOf,
  NIGHT_MS,
  type NightWindow,
  napVitals,
  type RoomNight,
  type RoomStage,
  type StageSpan,
  vitalsOf,
  wakesOf,
} from "../score/room/report.ts";
import { addDays, localDay } from "../score/sleep/clock.ts";
import type { Night } from "../score/sleep/night.ts";
import { offsetIn } from "../withings/decode.ts";
import type { BedSide } from "./bed-night.ts";
import type { Db } from "./engine.ts";
import { roomFirst, roomSeries } from "./room.ts";
import { roomSleep, sleepSpans } from "./sleep-night.ts";
import { HealthDbError } from "./write.ts";

export interface RoomReport {
  nights: RoomNight[];
  more: boolean;
  side: BedSide | null;
  unsure: boolean;
}

export interface RoomReportArgs {
  room: string;
  from: number;
  to: number;
  ended: boolean;
  tz: string | number;
  heard?: number | undefined;
  before?: string | undefined;
  limit?: number | undefined;
}

const SIZE_MS = 5 * 60_000;
const NAP_MS = 60 * 60_000;
const INSIDE = 0.8;
const LONGEST_MS = 24 * 60 * 60_000;
const SETTLE_MS = 60 * 60_000;
const RESULT_WITHIN_MS = 12 * 60 * 60_000;
const FINAL_EARLY_MS = 45 * 60_000;
const BASE_DAYS = 28;
const MOST = 30;
const STAGE_OF: Readonly<Record<string, RoomStage>> = {
  "x:sleep_awake": "awake",
  "x:sleep_asleep_core": "light",
  "x:sleep_asleep_deep": "deep",
  "x:sleep_asleep_rem": "rem",
};

function stagesOf(db: Db, n: Night, w: NightWindow): StageSpan[] {
  const out: StageSpan[] = [];
  for (const s of sleepSpans(db, { sourceId: n.sourceId, start: w.start, end: w.end })) {
    const stage = STAGE_OF[s.metric];
    if (!stage) continue;
    const last = out.at(-1);
    if (last && last.stage === stage && last.end === s.start) last.end = s.end;
    else out.push({ start: s.start, end: s.end, stage });
  }
  return out;
}

const shared = (a: { start: number; end: number }, b: { start: number; end: number }): number =>
  Math.min(a.end, b.end) - Math.max(a.start, b.start);

export function roomReport(db: Db, a: RoomReportArgs): RoomReport {
  if (!Number.isSafeInteger(a.from) || !Number.isSafeInteger(a.to)) throw new HealthDbError("bad_args", "range");
  if (a.to <= a.from) return { nights: [], more: false, side: null, unsure: false };
  const zone = a.tz;
  const offset = (at: number): number => (typeof zone === "number" ? zone : (offsetIn(zone, at) ?? 0));
  const limit = Math.max(1, Math.min(a.limit ?? MOST, MOST));
  const heard = Math.min(a.heard ?? a.to, a.to);
  const from = localDay(a.from, offset(a.from));
  const to = addDays(localDay(a.to, offset(a.to)), 1);
  const last = a.before === undefined || a.before > to ? to : a.before;
  const first = addDays(last, -(MOST + BASE_DAYS * 2)) > from ? addDays(last, -(MOST + BASE_DAYS * 2)) : from;
  const { picks, beds, daily, sideOf, names, clash, slept } = roomSleep(db, { room: a.room, from: addDays(first, -BASE_DAYS * 2), to });
  const stay = { start: a.from, end: a.to };
  const days = new Map<string, Pick<RoomNight, "day" | "kind" | "brief" | "window" | "basis" | "source" | "early" | "cut" | "sleep">>();
  const none = { basis: "clock", source: null, early: false, cut: false, sleep: null, brief: false } as const;
  const sleptSince = (n: { sourceId: number; start: number; end: number }): boolean =>
    db.all(
      `SELECT 1 FROM v_observation o WHERE o.metric_id = (SELECT id FROM metric WHERE code = 'x:bed_time_slept') AND o.source_id = ?
        AND o.start_ms >= ? AND o.start_ms < ? AND o.value IS NOT NULL LIMIT 1`,
      [n.sourceId, n.end - FINAL_EARLY_MS, n.end + RESULT_WITHIN_MS],
    ).length > 0;
  const cutIn = (n: { sourceId: number; start: number; end: number }): boolean =>
    db.all(
      `SELECT 1 FROM observation o WHERE o.metric_id = (SELECT id FROM metric WHERE code = 'x:bed_occupied') AND o.source_id = ?
        AND o.start_ms >= ? AND o.start_ms <= ? AND o.value IS NULL AND o.detail IS NOT NULL LIMIT 1`,
      [n.sourceId, n.start, n.end],
    ).length > 0;
  for (const c of clockNights({ from: a.from, to: a.to, ended: a.ended }, offset)) days.set(c.day, { ...c, ...none, kind: "night" });
  const overnight = new Map(clockNights({ from: a.from, to: a.to, ended: true }, offset, 0).map((c) => [c.day, c.window]));
  for (const pick of picks) {
    const bed = beds.find((b) => b.day === pick.day);
    const usable = [pick, ...(bed && bed !== pick ? [bed] : [])].filter((n) => !bed || n === bed || shared(n, bed) > 0);
    const n =
      usable.find((x) => shared(x, stay) >= NIGHT_MS) ??
      usable.find((x) => shared(x, stay) >= NAP_MS && shared(x, stay) >= (x.end - x.start) * INSIDE);
    if (!n) continue;
    const own = bed?.sourceId !== n.sourceId;
    const brief = shared(n, stay) < NIGHT_MS;
    const clock = days.get(n.day);
    const dark = overnight.get(n.day);
    const nightly = !!dark && shared(n, dark) > 0;
    if (brief && (clock ? !nightly : nightly && !a.ended && dark.end >= a.to)) continue;
    days.set(n.day, {
      day: n.day,
      kind: brief && !clock ? "nap" : "night",
      brief,
      window: brief && clock ? clock.window : { start: Math.max(n.start, a.from), end: Math.min(n.end, a.to), tz: n.tz },
      basis: own ? "own" : "bed",
      source: names.get(n.sourceId) ?? null,
      early: !own && (a.ended ? n.kind !== "staged" && a.to < n.end + SETTLE_MS && !sleptSince(n) : heard < n.end + SETTLE_MS),
      cut: !own && cutIn(n),
      sleep: n,
    });
  }
  const airOf = (w: NightWindow, stages: readonly StageSpan[]): AirNight[] =>
    roomSeries(db, {
      room: a.room,
      from: w.start,
      to: w.end,
      size: SIZE_MS,
      heard: { [a.room]: heard },
      codes: Object.keys(AIR_BANDS),
    }).flatMap((s) => (s.side === null ? (airNight(s.code, s.buckets, w, stages, SIZE_MS) ?? []) : []));
  const here = daily.filter((v) => v.room === a.room && v.at >= a.from && v.at <= a.to);
  const rated = daily.filter((v) => slept(v.room, v.day, NIGHT_MS));
  const nights: RoomNight[] = [];
  let more = false;
  for (const d of [...days.values()].sort((x, y) => (x.day < y.day ? 1 : -1))) {
    if (a.before !== undefined && d.day >= a.before) continue;
    if (nights.length === limit) {
      more = true;
      break;
    }
    const stages = d.sleep ? stagesOf(db, d.sleep, d.window) : [];
    const air = airOf(d.window, stages);
    if (!air.length && !d.sleep) continue;
    const vitals = d.brief
      ? napVitals(d.day, here)
      : vitalsOf(
          d.day,
          rated.filter((v) => v.day < d.day || here.includes(v)),
        );
    const bed = beds.find((b) => b.day === d.day);
    nights.push({
      ...d,
      bedAsleepMs: d.basis === "own" ? (bed?.asleepMs ?? null) : null,
      stages,
      wakes: wakesOf(stages),
      awake: awakeOf(stages, d.window),
      air,
      vitals,
      findings: findingsOf({ sleep: d.sleep, early: d.early, brief: d.brief, air, vitals, stages }),
    });
  }
  if (!nights.length && a.before === undefined) {
    const end = heard;
    const start = Math.max(a.from, end - LONGEST_MS);
    const window = { start, end, tz: offset(end) };
    const air = end > start ? airOf(window, []) : [];
    if (air.length)
      nights.push({
        ...none,
        day: localDay(end, window.tz),
        kind: "stay",
        window,
        bedAsleepMs: null,
        stages: [],
        wakes: null,
        awake: null,
        air,
        vitals: [],
        findings: findingsOf({ sleep: null, early: false, brief: false, air, vitals: [], stages: [] }),
      });
  }
  const chosen = roomFirst(db, a.room).length === 1;
  const unsure = !chosen && clash(a.from, a.to);
  const lastBed = beds.findLast((b) => shared(b, stay) > 0);
  return { nights: nights.reverse(), more, side: unsure || !lastBed ? null : sideOf(lastBed.sourceId), unsure };
}
