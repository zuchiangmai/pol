import { AIR_BANDS } from "../score/room/bands.ts";
import {
  airNight,
  awakeOf,
  clockNights,
  findingsOf,
  NIGHT_MS,
  type NightWindow,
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
const SETTLE_MS = 60 * 60_000;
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
  const { picks, beds, daily, sideOf, names, clash } = roomSleep(db, { room: a.room, from: addDays(first, -BASE_DAYS * 2), to });
  const stay = { start: a.from, end: a.to };
  const days = new Map<string, Pick<RoomNight, "day" | "window" | "basis" | "source" | "early" | "sleep">>();
  for (const c of clockNights({ from: a.from, to: a.to, ended: a.ended }, offset))
    days.set(c.day, { ...c, basis: "clock", source: null, early: false, sleep: null });
  for (const pick of picks) {
    const bed = beds.find((b) => b.day === pick.day);
    const here = shared(pick, stay) >= NIGHT_MS && (!bed || shared(pick, bed) > 0);
    const n = here ? pick : bed;
    if (!n || shared(n, stay) < NIGHT_MS) continue;
    const own = bed?.sourceId !== n.sourceId;
    const window = { start: Math.max(n.start, a.from), end: Math.min(n.end, a.to), tz: n.tz };
    days.set(n.day, {
      day: n.day,
      window,
      basis: own ? "own" : "bed",
      source: names.get(n.sourceId) ?? null,
      early: !own && !a.ended && heard < n.end + SETTLE_MS,
      sleep: n,
    });
  }
  const nights: RoomNight[] = [];
  let more = false;
  for (const d of [...days.values()].sort((x, y) => (x.day < y.day ? 1 : -1))) {
    if (a.before !== undefined && d.day >= a.before) continue;
    if (nights.length === limit) {
      more = true;
      break;
    }
    const stages = d.sleep ? stagesOf(db, d.sleep, d.window) : [];
    const series = roomSeries(db, {
      room: a.room,
      from: d.window.start,
      to: d.window.end,
      size: SIZE_MS,
      heard: { [a.room]: heard },
      codes: Object.keys(AIR_BANDS),
    });
    const air = series.flatMap((s) => (s.side === null ? (airNight(s.code, s.buckets, d.window, stages, SIZE_MS) ?? []) : []));
    if (!air.length && !d.sleep) continue;
    const vitals = vitalsOf(
      d.day,
      daily.filter((v) => v.day < d.day || (v.room === a.room && v.at >= a.from && v.at <= a.to)),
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
      findings: findingsOf({ sleep: d.sleep, early: d.early, air, vitals }),
    });
  }
  const chosen = roomFirst(db, a.room).length === 1;
  const unsure = !chosen && clash(a.from, a.to);
  const lastBed = beds.findLast((b) => shared(b, stay) > 0);
  return { nights: nights.reverse(), more, side: unsure || !lastBed ? null : sideOf(lastBed.sourceId), unsure };
}
