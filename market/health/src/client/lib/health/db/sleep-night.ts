import { addDays } from "../score/sleep/clock.ts";
import { asleepSpans, buildNights, type Night, pickNights, SLEEP_METRICS, type SleepRow, type Span } from "../score/sleep/night.ts";
import { type Summary, summarize } from "../score/sleep/summary.ts";
import type { Db } from "./engine.ts";
import { getSettings, type SettingValue } from "./setting.ts";

const SLEEP_VERSION = 1;
const DAY_MS = 86_400_000;
const PAD_MS = 2 * DAY_MS;
const TZ_PAD_MS = 14 * 3_600_000;

const metricIds = (db: Db): number[] =>
  db
    .all<{ id: number }>(`SELECT id FROM metric WHERE code IN (${SLEEP_METRICS.map(() => "?").join(", ")})`, [...SLEEP_METRICS])
    .map((r) => Number(r.id));

const hasSleepNight = (db: Db): boolean => db.all("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sleep_night'").length > 0;

export function rebuildSleepScopes(db: Db, scopes: ReadonlyArray<{ metricId: number; from: number; to: number }>): void {
  if (!hasSleepNight(db)) return;
  const ids = new Set(metricIds(db));
  const hit = scopes.filter((s) => ids.has(s.metricId));
  if (!hit.length) return;
  rebuildSleepSpan(db, Math.min(...hit.map((s) => s.from)), Math.max(...hit.map((s) => s.to)));
}

function loadSleepRows(db: Db, from: number, to: number, sourceId?: number): SleepRow[] {
  const ids = metricIds(db);
  if (!ids.length) return [];
  const bySource = sourceId === undefined ? "" : " AND o.source_id = ?";
  return db
    .all<{ code: string; source_id: number; start_ms: number; end_ms: number | null; tz_min: number; value: number | string | null }>(
      `SELECT m.code, o.source_id, o.start_ms, o.end_ms, o.tz_min, o.value
         FROM v_observation o JOIN metric m ON m.id = o.metric_id
        WHERE o.metric_id IN (${ids.map(() => "?").join(", ")})
          AND o.start_ms < ? AND coalesce(o.end_ms, o.start_ms) >= ?${bySource}`,
      [...ids, to, from, ...(sourceId === undefined ? [] : [sourceId])],
    )
    .map((r) => ({
      metric: r.code,
      sourceId: Number(r.source_id),
      start: Number(r.start_ms),
      end: r.end_ms === null ? null : Number(r.end_ms),
      tz: Number(r.tz_min),
      value: r.value,
    }));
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
  return db.all("SELECT 1 FROM sleep_night WHERE version <> ? LIMIT 1", [SLEEP_VERSION]).length > 0;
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
const DEFAULT_WORKDAYS = 0b0011111;

const intOr = (v: SettingValue, d: number | null): number | null => (typeof v === "number" && Number.isInteger(v) ? v : d);

export function sleepSummary(db: Db, today: string, age: number | null): Summary {
  const s = getSettings(db, ["sleep.workdays", "sleep.goal.min", "sleep.goal.max"]);
  const end = dayMs(addDays(today, 1)) + TZ_PAD_MS;
  const sriFrom = dayMs(addDays(today, -SRI_PAD_DAYS)) - TZ_PAD_MS;
  return summarize({
    candidates: readNights(db, addDays(today, -SUMMARY_DAYS), today),
    preferred: null,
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

export interface SleepPage {
  summary: Summary;
  sources: SleepSource[];
  nights: Night[];
  before: Night[];
  settings: Record<string, SettingValue>;
  daily: Array<{ code: string; day: string; value: number }>;
  dailyBefore: Array<{ code: string; day: string; value: number }>;
}

export function sleepPage(db: Db, today: string, age: number | null, days: number): SleepPage {
  const settings = getSettings(db, ["sleep.workdays", "sleep.goal.min", "sleep.goal.max"]);
  const span = Math.max(1, Math.min(days, 400));
  const from = addDays(today, -(span - 1));
  const prevFrom = addDays(from, -span);
  const prevTo = addDays(from, -1);
  const all = db
    .all<{ code: string; day: string; sum: number | null; n: number }>(
      `SELECT m.code, d.day, d.sum, d.n FROM v_daily d JOIN metric m ON m.id = d.metric_id JOIN source s ON s.id = d.source_id
        WHERE s.connector <> 'room' AND m.code IN (${NIGHT_CODES.map(() => "?").join(", ")}) AND d.day BETWEEN ? AND ? ORDER BY d.day`,
      [...NIGHT_CODES, prevFrom, today],
    )
    .filter((r) => r.sum !== null && Number(r.n) > 0)
    .map((r) => ({ code: r.code, day: r.day, value: Number(r.sum) / Number(r.n) }));
  return {
    summary: sleepSummary(db, today, age),
    sources: sleepSources(db),
    nights: pickNights(readNights(db, from, today), null),
    before: pickNights(readNights(db, prevFrom, prevTo), null),
    settings,
    daily: all.filter((r) => r.day >= from),
    dailyBefore: all.filter((r) => r.day < from),
  };
}
