import { BED_CODES } from "../metrics/bed.ts";
import { NIGHT_MS } from "../score/room/report.ts";
import { BED_SLEEP_METRICS, bedSleepRows } from "../score/sleep/bed.ts";
import { addDays, DEFAULT_WORKDAYS, localDay } from "../score/sleep/clock.ts";
import {
  asleepSpans,
  buildNights,
  joinRooms,
  type Night,
  pickNights,
  SLEEP_METRICS,
  type SleepRow,
  type Span,
} from "../score/sleep/night.ts";
import { type Summary, summarize } from "../score/sleep/summary.ts";
import { DAY_MS } from "../time.ts";
import { type BedResult, type BedSide, bedOwner, bedResults, bedSideOf, bedSources } from "./bed-night.ts";
import type { Db } from "./engine.ts";
import { getSettings, type SettingValue } from "./setting.ts";

const SLEEP_VERSION = 4;
const PAD_MS = 2 * DAY_MS;
const TZ_PAD_MS = 14 * 3_600_000;

const INPUTS: readonly string[] = [...SLEEP_METRICS, ...BED_SLEEP_METRICS];
const NIGHT_INPUTS = INPUTS.filter((code) => code !== "x:sleep_nap");
const BED_INPUT = new Set(BED_SLEEP_METRICS);

const metricIds = (db: Db, codes: readonly string[] = INPUTS): number[] =>
  db.all<{ id: number }>(`SELECT id FROM metric WHERE code IN (${codes.map(() => "?").join(", ")})`, [...codes]).map((r) => Number(r.id));

const hasSleepNight = (db: Db): boolean => db.all("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sleep_night'").length > 0;

export function rebuildSleepScopes(db: Db, scopes: ReadonlyArray<{ metricId: number; from: number; to: number }>): void {
  if (!hasSleepNight(db)) return;
  const ids = new Set(metricIds(db));
  const hit = scopes.filter((s) => ids.has(s.metricId));
  if (!hit.length) return;
  rebuildSleepSpan(db, Math.min(...hit.map((s) => s.from)), Math.max(...hit.map((s) => s.to)));
}

const WIDE_MS = 10 * 60_000;
const HEARD_WITHIN_MS = 3 * 3_600_000;

export function rebuildSleepRange(db: Db, from: number, to: number): void {
  if (hasSleepNight(db)) rebuildSleepSpan(db, from, to);
}

function loadSleepRows(db: Db, from: number, to: number, sourceId?: number): SleepRow[] {
  const ids = metricIds(db);
  if (!ids.length) return [];
  const bySource = sourceId === undefined ? "" : " AND o.source_id = ?";
  const rows = db
    .all<{
      code: string;
      source_id: number;
      start_ms: number;
      end_ms: number | null;
      tz_min: number;
      value: number | string | null;
      cut: number;
    }>(
      `SELECT m.code, o.source_id, o.start_ms, o.end_ms, o.tz_min, o.value, o.value IS NULL AND o.detail IS NOT NULL AS cut
         FROM v_observation o JOIN metric m ON m.id = o.metric_id
        WHERE o.metric_id IN (${ids.map(() => "?").join(", ")})
          AND o.start_ms < ? AND coalesce(o.end_ms, o.start_ms) >= ?${bySource}`,
      [...ids, to, from, ...(sourceId === undefined ? [] : [sourceId])],
    )
    .map(
      (r): SleepRow => ({
        metric: r.code,
        sourceId: Number(r.source_id),
        start: Number(r.start_ms),
        end: r.end_ms === null ? null : Number(r.end_ms),
        tz: Number(r.tz_min),
        value: r.value,
        cut: Number(r.cut) === 1,
      }),
    );
  const rooms = new Map(
    db
      .all<{ id: number; external_id: string }>("SELECT id, external_id FROM source WHERE connector = 'room'")
      .map((r) => [Number(r.id), r.external_id.split("/")[0] ?? r.external_id]),
  );
  const heard = new Map<string, number | null>();
  const bedCodes = [...BED_CODES, ...BED_SLEEP_METRICS];
  const roomWhere = `o.metric_id IN (SELECT id FROM metric WHERE code NOT IN (${bedCodes.map(() => "?").join(", ")}))
    AND o.source_id IN (SELECT id FROM source WHERE connector = 'room' AND (external_id = ? OR external_id LIKE ?))`;
  const backOf = (room: string, cut: SleepRow): number | null => {
    const key = `${room} ${cut.start}`;
    const known = heard.get(key);
    if (known !== undefined) return known;
    const wide = db.all(
      `SELECT 1 FROM observation o WHERE ${roomWhere} AND o.start_ms BETWEEN ? AND ? AND o.value IS NULL AND o.detail IS NOT NULL LIMIT 1`,
      [...bedCodes, room, `${room}/%`, cut.start - WIDE_MS, cut.start + WIDE_MS],
    ).length;
    const at = wide
      ? db.all<{ at: number | null }>(
          `SELECT min(o.start_ms) AS at FROM observation o WHERE ${roomWhere} AND o.start_ms > ? AND o.start_ms <= ? AND o.value IS NOT NULL`,
          [...bedCodes, room, `${room}/%`, cut.start, cut.start + HEARD_WITHIN_MS],
        )[0]?.at
      : null;
    const out = at === null || at === undefined ? null : Number(at);
    heard.set(key, out);
    return out;
  };
  for (const r of rows) {
    const room = r.cut && BED_INPUT.has(r.metric) ? rooms.get(r.sourceId) : undefined;
    if (room === undefined) continue;
    const at = backOf(room, r);
    if (at !== null) r.back = at;
  }
  return [...rows.filter((r) => !BED_INPUT.has(r.metric)), ...bedSleepRows(rows.filter((r) => BED_INPUT.has(r.metric)))];
}

interface Mine {
  nights: Night[];
  whole: Night[];
  bed: BedResult[];
  spare: ReadonlySet<number>;
}

function mine(db: Db, from: string, to: string): Mine {
  const all = readNights(db, from, to);
  const sources = bedSources(db);
  if (!sources.size) return { nights: all, whole: all, bed: [], spare: new Set() };
  const results = bedResults(db, all, from, to);
  const owns = bedOwner(db, all, results);
  const nights = all.filter((n) => owns(sources.get(n.sourceId) ?? "", n.day));
  return {
    nights,
    whole: joinRooms(nights, (id) => sources.get(id)?.split("/")[0] ?? null),
    bed: results.filter((r) => owns(r.externalId, r.day)),
    spare: new Set(sources.keys()),
  };
}

const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

function writeNights(db: Db, nights: readonly Night[]): void {
  for (const n of nights)
    db.exec(
      `INSERT INTO sleep_night (day, source_id, kind, start_ms, end_ms, tz_min, asleep_ms, bed_ms, nap_ms, naps, stages, efficiency, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        n.day,
        n.sourceId,
        n.kind,
        n.start,
        n.end,
        n.tz,
        n.asleepMs === null ? null : Math.round(n.asleepMs),
        Math.round(n.bedMs),
        Math.round(n.napMs),
        n.naps.length ? JSON.stringify(n.naps.map((s) => [s.start, s.end, s.tz])) : null,
        n.stages ? JSON.stringify(n.stages) : null,
        n.efficiency,
        SLEEP_VERSION,
      ],
    );
}

function rebuildSleepDays(db: Db, fromDay: string, toDay: string): void {
  const from = dayMs(fromDay) - TZ_PAD_MS - PAD_MS;
  const to = dayMs(toDay) + DAY_MS + TZ_PAD_MS + PAD_MS;
  const nights = buildNights(loadSleepRows(db, from, to)).filter((n) => n.day >= fromDay && n.day <= toDay);
  db.exec("DELETE FROM sleep_night WHERE day BETWEEN ? AND ?", [fromDay, toDay]);
  writeNights(db, nights);
}

function rebuildSleepSpan(db: Db, from: number, to: number): void {
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  rebuildSleepDays(db, addDays(iso(from - TZ_PAD_MS), -1), addDays(iso(to + TZ_PAD_MS), 1));
}

export function rebuildAllSleep(db: Db): void {
  db.exec("DELETE FROM sleep_night");
  writeNights(db, buildNights(loadSleepRows(db, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)));
}

export function sleepStale(db: Db): boolean {
  if (db.all("SELECT 1 FROM sleep_night LIMIT 1").length)
    return db.all("SELECT 1 FROM sleep_night WHERE version <> ? LIMIT 1", [SLEEP_VERSION]).length > 0;
  return metricIds(db, NIGHT_INPUTS).some((id) => db.all("SELECT 1 FROM observation WHERE metric_id = ? LIMIT 1", [id]).length > 0);
}

const parseJson = (s: string | null): unknown => {
  if (s === null) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

export function readNights(db: Db, fromDay: string, toDay: string): Night[] {
  return db
    .all<{
      day: string;
      source_id: number;
      kind: Night["kind"];
      start_ms: number;
      end_ms: number;
      tz_min: number;
      asleep_ms: number | null;
      bed_ms: number;
      nap_ms: number;
      naps: string | null;
      stages: string | null;
      efficiency: number | null;
    }>(
      `SELECT day, source_id, kind, start_ms, end_ms, tz_min, asleep_ms, bed_ms, nap_ms, naps, stages, efficiency
         FROM sleep_night WHERE day BETWEEN ? AND ? ORDER BY day, source_id`,
      [fromDay, toDay],
    )
    .map((r) => {
      const naps = parseJson(r.naps);
      const stages = parseJson(r.stages);
      return {
        day: r.day,
        sourceId: Number(r.source_id),
        kind: r.kind,
        start: Number(r.start_ms),
        end: Number(r.end_ms),
        tz: Number(r.tz_min),
        asleepMs: r.asleep_ms === null ? null : Number(r.asleep_ms),
        bedMs: Number(r.bed_ms),
        napMs: Number(r.nap_ms),
        naps: Array.isArray(naps)
          ? naps
              .filter((x): x is [number, number, number] => Array.isArray(x) && x.length === 3 && x.every(Number.isFinite))
              .map(([start, end, tz]): Span => ({ start, end, tz }))
          : [],
        stages: stages && typeof stages === "object" ? (stages as Night["stages"]) : null,
        efficiency: r.efficiency === null ? null : Number(r.efficiency),
      };
    });
}

const SUMMARY_DAYS = 42;
const SRI_PAD_DAYS = 16;

const intOr = (v: SettingValue, d: number | null): number | null => (typeof v === "number" && Number.isInteger(v) ? v : d);

export function sleepSummary(db: Db, today: string, age: number | null): Summary {
  const s = getSettings(db, ["sleep.workdays", "sleep.goal.min", "sleep.goal.max"]);
  const end = dayMs(addDays(today, 1)) + TZ_PAD_MS;
  const own = mine(db, addDays(today, -SUMMARY_DAYS), today);
  const sriFrom = dayMs(addDays(today, -SRI_PAD_DAYS)) - TZ_PAD_MS;
  return summarize({
    candidates: own.whole,
    spare: own.spare,
    today,
    age,
    goal: { min: intOr(s["sleep.goal.min"] ?? null, null), max: intOr(s["sleep.goal.max"] ?? null, null) },
    workdays: intOr(s["sleep.workdays"] ?? null, DEFAULT_WORKDAYS) ?? DEFAULT_WORKDAYS,
    asleepOf: (id) => asleepSpans(loadSleepRows(db, sriFrom, end, id), id),
  });
}

export interface SleepSource {
  id: number;
  connector: string;
  externalId: string;
  name: string;
  last: string;
}

export function sleepSources(db: Db): SleepSource[] {
  return db
    .all<{ id: number; connector: string; external_id: string; name: string; last: string }>(
      "SELECT s.id, s.connector, s.external_id, s.name, MAX(n.day) AS last FROM source s JOIN sleep_night n ON n.source_id = s.id GROUP BY s.id ORDER BY last DESC, s.id",
    )
    .map((r) => ({
      id: Number(r.id),
      connector: r.connector,
      externalId: r.external_id,
      name: r.name,
      last: r.last,
    }));
}

const NIGHT_CODES = [
  "x:daily_sleep_avg_hrv",
  "x:hrv_rmssd",
  "loinc:112429-6",
  "x:daily_sleep_lowest_heart_rate",
  "x:daily_sleep_respiratory_rate",
  "x:sleep_performance",
  "x:sleep_overall_score",
  "x:sleep_consistency",
  "x:sleep_quality",
] as const;

const SAME: Record<string, readonly string[]> = { "x:daily_sleep_avg_hrv": ["x:daily_sleep_avg_hrv", "x:hrv_rmssd"] };

interface Daily {
  code: string;
  day: string;
  value: number;
}

function dailyOf(db: Db, from: string, to: string, bed: readonly BedResult[]): Daily[] {
  const own = db
    .all<{ code: string; day: string; sum: number | null; n: number }>(
      `SELECT m.code, d.day, d.sum, d.n FROM v_daily d JOIN metric m ON m.id = d.metric_id JOIN source s ON s.id = d.source_id
        WHERE s.connector <> 'room' AND m.code IN (${NIGHT_CODES.map(() => "?").join(", ")}) AND d.day BETWEEN ? AND ? ORDER BY d.day`,
      [...NIGHT_CODES, from, to],
    )
    .filter((r) => r.sum !== null && Number(r.n) > 0)
    .map((r) => ({ code: r.code, day: r.day, value: Number(r.sum) / Number(r.n) }));
  const had = new Set(own.map((r) => `${r.code} ${r.day}`));
  const added = new Map<string, Daily>();
  for (const r of bed)
    if (!(SAME[r.code] ?? [r.code]).some((code) => had.has(`${code} ${r.day}`)))
      added.set(`${r.code} ${r.day}`, { code: r.code, day: r.day, value: r.value });
  return [...own, ...added.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

const VITALS = new Set([
  "x:daily_sleep_avg_hrv",
  "x:hrv_rmssd",
  "x:daily_sleep_respiratory_rate",
  "x:daily_sleep_lowest_heart_rate",
  "loinc:8867-4",
]);

export function nightVitals(db: Db, today: string): Daily[] {
  const own = mine(db, addDays(today, -2), today);
  const day = pickNights(own.whole, own.spare).at(-1)?.day;
  return day
    ? dailyOf(
        db,
        day,
        day,
        own.bed.filter((r) => r.day === day),
      ).filter((r) => VITALS.has(r.code))
    : [];
}

const NEWER_MS = 12 * 3_600_000;

interface BedHeart {
  start_ms: number;
  tz_min: number;
  value: number;
  external_id: string;
  source_name: string;
  name: string;
  unit: string;
  agg: string;
}

export function latestBedHeart(db: Db, ownAt: number | null): BedHeart | null {
  const rows = [...bedSources(db)].flatMap(([id, externalId]) =>
    /\/bed(-left|-right)?$/.test(externalId)
      ? db
          .all<BedHeart>(
            `SELECT o.start_ms, o.tz_min, o.value, s.external_id, s.name AS source_name, m.name, m.unit, m.agg
               FROM v_observation o JOIN metric m ON m.id = o.metric_id JOIN source s ON s.id = o.source_id
              WHERE m.code = 'loinc:8867-4' AND o.source_id = ? AND typeof(o.value) IN ('integer', 'real') ORDER BY o.start_ms DESC LIMIT 1`,
            [id],
          )
          .map((r) => ({ ...r, start_ms: Number(r.start_ms), tz_min: Number(r.tz_min), value: Number(r.value) }))
      : [],
  );
  if (!rows.length) return null;
  const seen = rows.map((r) => ({ row: r, externalId: r.external_id, day: localDay(r.start_ms, r.tz_min) }));
  const days = seen.map((x) => x.day).sort();
  const owns = bedOwner(db, readNights(db, days[0] ?? "", days.at(-1) ?? ""), seen);
  const best = seen.filter((x) => owns(x.externalId, x.day)).sort((a, b) => b.row.start_ms - a.row.start_ms)[0]?.row;
  return best && (ownAt === null || best.start_ms - ownAt > NEWER_MS) ? best : null;
}

export function sleepSpans(db: Db, n: Pick<Night, "sourceId" | "start" | "end">): (Span & { metric: string })[] {
  return loadSleepRows(db, n.start - PAD_MS, n.end + PAD_MS, n.sourceId)
    .flatMap((r) =>
      r.end !== null && r.end > n.start && r.start < n.end
        ? [{ metric: r.metric, start: Math.max(r.start, n.start), end: Math.min(r.end, n.end), tz: r.tz }]
        : [],
    )
    .sort((a, b) => a.start - b.start);
}

interface RoomSleep {
  picks: Night[];
  beds: Night[];
  daily: (Daily & { room: string; at: number })[];
  sideOf(sourceId: number): BedSide | null;
  names: Map<number, string>;
  clash(from: number, to: number): boolean;
  slept(room: string, day: string, least: number): boolean;
}

export function roomSleep(db: Db, a: { room: string; from: string; to: string }): RoomSleep {
  const own = mine(db, a.from, a.to);
  const sources = bedSources(db);
  const roomOf = (externalId: string | undefined) => externalId?.split("/")[0] ?? "";
  const here = (n: Night) => roomOf(sources.get(n.sourceId)) === a.room;
  const beds = own.nights.filter(here);
  const owned = new Set(beds.map((n) => n.day));
  return {
    picks: pickNights(
      own.nights.filter((n) => !sources.has(n.sourceId) || here(n)),
      own.spare,
    ),
    beds,
    daily: own.bed.map(({ code, day, value, externalId, at }) => ({ code, day, value, room: roomOf(externalId), at })),
    sideOf: (sourceId) => bedSideOf(sources.get(sourceId) ?? ""),
    names: new Map(db.all<{ id: number; name: string }>("SELECT id, name FROM source").map((r) => [Number(r.id), r.name])),
    slept: (room, day, least) =>
      own.nights.some((n) => n.day === day && roomOf(sources.get(n.sourceId)) === room && n.end - n.start >= least),
    clash: (from, to) => readNights(db, a.from, a.to).some((n) => here(n) && !owned.has(n.day) && n.start >= from && n.end <= to),
  };
}

export interface BedNights {
  side: BedSide | null;
  nights: Night[];
  daily: Daily[];
}

export function roomNights(db: Db, a: { room: string; from: number; to: number }): BedNights[] {
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const from = iso(a.from - TZ_PAD_MS);
  const to = iso(a.to + TZ_PAD_MS);
  const sources = bedSources(db);
  const here = (sourceId: number) => sources.get(sourceId)?.split("/")[0] === a.room;
  const nights = readNights(db, from, to).filter(
    (n) => here(n.sourceId) && n.start >= a.from && n.end <= a.to && n.end - n.start >= NIGHT_MS,
  );
  const results = bedResults(db, nights, from, to).filter((r) => here(r.sourceId) && r.at >= a.from && r.at <= a.to);
  return ([null, "left", "right"] as const)
    .map((side) => ({
      side,
      nights: nights.filter((n) => bedSideOf(sources.get(n.sourceId) ?? "") === side),
      daily: results.filter((r) => bedSideOf(r.externalId) === side).map(({ code, day, value }) => ({ code, day, value })),
    }))
    .filter((b) => b.nights.length || b.daily.length);
}

export interface SleepPage {
  summary: Summary;
  sources: SleepSource[];
  nights: Night[];
  before: Night[];
  settings: Record<string, SettingValue>;
  daily: Daily[];
  dailyBefore: Daily[];
}

export function sleepPage(db: Db, today: string, age: number | null, days: number): SleepPage {
  const settings = getSettings(db, ["sleep.workdays", "sleep.goal.min", "sleep.goal.max"]);
  const span = Math.max(1, Math.min(days, 400));
  const from = addDays(today, -(span - 1));
  const prevFrom = addDays(from, -span);
  const prevTo = addDays(from, -1);
  const now = mine(db, from, today);
  const prev = mine(db, prevFrom, prevTo);
  return {
    summary: sleepSummary(db, today, age),
    sources: sleepSources(db),
    nights: pickNights(now.whole, now.spare),
    before: pickNights(prev.whole, prev.spare),
    settings,
    daily: dailyOf(db, from, today, now.bed),
    dailyBefore: dailyOf(db, prevFrom, prevTo, prev.bed),
  };
}
