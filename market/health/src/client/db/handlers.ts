import { type BikeRide, type BikeSeries, normalizedPower } from "../devices/bike/bike-model.ts";
import { type DynamoMode, type DynamoSide, type DynamoTest, repsOf, secondsOf } from "../devices/dynamo/dynamo-model.ts";
import type { ExportCount, ExportRow } from "../export/export-csv.ts";
import {
  findMetrics,
  listReports,
  type ObsHit,
  observations,
  type ReportHit,
  type ReportLines,
  readReport,
  searchReports,
} from "../lib/health/db/ai-query.ts";
import { batchesOf, eraseBatch, eraseConnector, previewBatch, sourceSummaries } from "../lib/health/db/batches.ts";
import {
  addMessage,
  type ChatRow,
  type ChatSession,
  eraseAllSessions,
  eraseSession,
  listSessions,
  readKey,
  readSession,
  writeKey,
} from "../lib/health/db/chat.ts";
import { type CvdRecord, cvdRecord, enterSurvey, type SurveyAnswers } from "../lib/health/db/cvd.ts";
import { rebuildDaily, scopesOfImport } from "../lib/health/db/daily.ts";
import type { Db } from "../lib/health/db/engine.ts";
import { erase, eraseReplaced, recoverCrashed, withoutKeyChecks } from "../lib/health/db/erase.ts";
import { type IngestOutcome, ingestResult, type ResultCandidates } from "../lib/health/db/ingest.ts";
import { type LibSub, listSubs, setSub } from "../lib/health/db/lib-sub.ts";
import {
  addDoc,
  clearCleared,
  exportMine,
  hasUsable,
  type LibDoc,
  type LibPack,
  type LibRead,
  libFlags,
  listDocs,
  listPacks,
  loadCatalog,
  type MineFile,
  packBegin,
  packDone,
  packDrop,
  packMembers,
  packRemove,
  packSetState,
  readSection,
  removeDoc,
  saveCatalog,
  searchLibrary,
  setLibFlag,
  wasCleared,
} from "../lib/health/db/library.ts";
import { editManual, enterManual, type ManualEntry, type ManualKey, removeManual } from "../lib/health/db/manual.ts";
import { exportPlain, type MergeReport, mergeFrom, upgradeForMerge } from "../lib/health/db/merge.ts";
import { dropMoved, LINKS, type LinkConnector, newLinkRows } from "../lib/health/db/moved.ts";
import {
  besideOthers,
  createMetrics,
  ingestOcr,
  learnAliases,
  type NewMetric,
  type OcrCandidates,
  type OcrInput,
  pendingOf,
  renameOcrReview,
  splitOcrReview,
  userMetrics,
} from "../lib/health/db/ocr.ts";
import { initDb, pragmas } from "../lib/health/db/open.ts";
import { confirmReview, lookupAlias, type PrintedName } from "../lib/health/db/review.ts";
import { fitBase, fitRides, rideFitness } from "../lib/health/db/ride-fitness.ts";
import {
  eraseRoomStay,
  importRoom,
  type RoomImport,
  roomFirst,
  roomLatest,
  roomSeries,
  roomStays,
  setRoomFirst,
} from "../lib/health/db/room.ts";
import { type RoomReport, type RoomReportArgs, roomReport } from "../lib/health/db/room-report.ts";
import { getSettings, type SettingValue, setSetting } from "../lib/health/db/setting.ts";
import {
  type BedNights,
  latestBedHeart,
  nightVitals,
  readNights,
  rebuildAllSleep,
  roomNights,
  type SleepPage,
  type SleepSource,
  sleepPage,
  sleepSources,
  sleepStale,
  sleepSummary,
} from "../lib/health/db/sleep-night.ts";
import type { Cursor } from "../lib/health/db/subset.ts";
import { type Inventory, inventory, nextAt } from "../lib/health/db/sync.ts";
import { exportJob, type Job, type PackCheck, packCheck } from "../lib/health/db/sync-pack.ts";
import { begin, finish, HealthDbError, type ObsRow, parseMeta, write } from "../lib/health/db/write.ts";
import { AppleFormatError, type AppleRow, createAppleParser } from "../lib/health/import/apple.ts";
import { entryChunks, listEntries, mainXml, ZipError } from "../lib/health/import/zip.ts";
import { SIDE_PRIORITY } from "../lib/health/metrics/bed.ts";
import { seedMetrics } from "../lib/health/metrics/catalog.ts";
import { allowedUnits } from "../lib/health/metrics/units.ts";
import { sameUnit } from "../lib/health/ocr/unit.ts";
import { type LibFound, type Manifest, parseCatalog, parseManifest, sourceOf } from "../lib/health/packs.ts";
import type { FitRide, RideFitness } from "../lib/health/score/fitness/vo2max.ts";
import { localDay } from "../lib/health/score/sleep/clock.ts";
import type { Night } from "../lib/health/score/sleep/night.ts";
import type { Summary } from "../lib/health/score/sleep/summary.ts";

export const PLAIN_NAMES = ["export-plain.db", "import-plain.db", "sync-plain.db", "sync-in.db"] as const;

export interface PlainFiles {
  path(name: (typeof PLAIN_NAMES)[number]): string;
  prepare?(): void | Promise<void>;
  write(path: string, bytes: Uint8Array): void | Promise<void>;
  read(path: string): Uint8Array | Promise<Uint8Array>;
  remove(path: string): void | Promise<void>;
}

export interface HandlerEnv {
  files?: PlainFiles;
  library?: Db;
  now?: () => number;
  progress?: (p: { op: string; done: number; total: number }) => void;
}

export interface AppleImportResult {
  written: number;
  added: number;
  rejected: Partial<Record<string, number>>;
  records: number;
  skipped: number;
  broken: number;
  own: number;
  sources: number;
}

export interface LatestRow {
  code: string;
  name: string;
  unit: string;
  agg: string;
  start_ms: number;
  end_ms: number | null;
  tz_min: number;
  value: number | string | null;
  corrected: boolean;
  connector: string;
  externalId: string;
  sourceName: string;
  by?: string;
  cmp?: "<" | ">" | "<=" | ">=";
  raw?: { value: number | string; unit?: string };
  summed?: true;
}

export interface BodyScan {
  start_ms: number;
  tz_min: number;
  device: string;
  values: Record<string, number | string | null>;
}

export interface FdTrial {
  uid: string;
  start_ms: number;
  tz_min: number;
  device: string;
  test: string;
  values: Record<string, number | string | null>;
}

export interface MetricHit {
  code: string;
  name: string;
  unit: string;
  agg: string;
  units: string[];
}

export interface ReviewItem {
  importId: number;
  uid: string;
  parser: string;
  connector: string;
  externalId: string;
  candidates: ResultCandidates | OcrCandidates | { kind: string; [k: string]: unknown };
}

export interface Counts {
  observations: number;
  reviews: number;
  imports: number;
}

export function quickCheck(db: Db): string[] {
  try {
    const rows = db.all<Record<string, unknown>>("PRAGMA quick_check(5)");
    const lines = rows.map((r) => String(Object.values(r)[0]));
    return lines.length === 1 && lines[0] === "ok" ? [] : lines;
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
}

export function openPrepared(db: Db, env: { now?: number } = {}): string[] {
  const has = db.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'metric'").length > 0;
  if (!has) initDb(db);
  else {
    pragmas(db);
    seedMetrics(db);
  }
  upgradeForMerge(db, env.now ?? Date.now());
  if (sleepStale(db)) db.tx(() => rebuildAllSleep(db));
  return recoverCrashed(db, env);
}

const num = (v: unknown): number => Number(v);

function sideOf(detail: unknown): DynamoSide | null {
  if (typeof detail !== "string") return null;
  try {
    const side = (JSON.parse(detail) as { s?: unknown }).s;
    return side === "left" || side === "right" ? side : null;
  } catch {
    return null;
  }
}

function comparatorOf(detail: unknown): "<" | ">" | "<=" | ">=" | undefined {
  if (typeof detail !== "string") return undefined;
  try {
    const c = (JSON.parse(detail) as { comparator?: unknown }).comparator;
    return c === "<" || c === ">" || c === "<=" || c === ">=" ? c : undefined;
  } catch {
    return undefined;
  }
}

function rawOf(detail: unknown): LatestRow["raw"] {
  if (typeof detail !== "string") return undefined;
  try {
    const raw = (JSON.parse(detail) as { raw?: { value?: unknown; unit?: unknown } }).raw;
    if (!raw || (typeof raw.value !== "number" && typeof raw.value !== "string")) return undefined;
    return { value: raw.value, ...(typeof raw.unit === "string" ? { unit: raw.unit } : {}) };
  } catch {
    return undefined;
  }
}

function rowOf(r: Record<string, any>): LatestRow {
  const by = r.connector === "staff" ? (parseMeta(r.import_meta) as { by?: string }).by : undefined;
  const cmp = r.corrected ? undefined : comparatorOf(r.detail);
  const raw = r.connector === "manual" && !r.corrected ? rawOf(r.detail) : undefined;
  return {
    code: r.code,
    name: r.name,
    unit: r.unit,
    agg: r.agg,
    start_ms: num(r.start_ms),
    end_ms: r.end_ms === null ? null : num(r.end_ms),
    tz_min: num(r.tz_min),
    value: r.value as LatestRow["value"],
    corrected: !!r.corrected,
    connector: r.connector,
    externalId: r.external_id,
    sourceName: r.source_name,
    ...(by ? { by } : {}),
    ...(cmp ? { cmp } : {}),
    ...(raw ? { raw } : {}),
  };
}

const bare = ({ cmp: _cmp, raw: _raw, ...r }: LatestRow): LatestRow => r;

export const HISTORY_MAX = 200;

const like = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function createHandlers(db: Db, env: HandlerEnv = {}) {
  const now = () => env.now?.() ?? Date.now();
  const manifests = new Map<string, Manifest | null>();
  const seriesOf = (r: { source_id: number; start_ms: number; end_ms: number }, code: string): [number, number][] =>
    db
      .all<{ t: number; v: unknown }>(
        `SELECT o.start_ms AS t, o.value AS v FROM v_observation o JOIN metric m ON m.id = o.metric_id
          WHERE m.code = ? AND o.source_id = ? AND o.start_ms >= ? AND o.start_ms < ? ORDER BY o.start_ms`,
        [code, r.source_id, r.start_ms, r.end_ms],
      )
      .filter((x) => x.v !== null)
      .map((x) => [num(x.t), num(x.v)]);

  return {
    latest(): LatestRow[] {
      const out: LatestRow[] = [];
      const shown = `(m.agg <> 'level' OR o.value IS NOT NULL OR o.detail IS NOT NULL) AND NOT (s.connector = 'room' AND instr(s.external_id, '/') > 0 AND s.priority >= ${SIDE_PRIORITY})`;
      const top = db.prepare(
        `SELECT o.start_ms AS ms FROM v_observation o JOIN source s ON s.id = o.source_id JOIN metric m ON m.id = o.metric_id WHERE o.metric_id = ? AND ${shown} ORDER BY o.start_ms DESC LIMIT 1`,
      );
      const pick = db.prepare(
        `SELECT m.code, m.name, m.unit, m.agg, o.start_ms, o.end_ms, o.tz_min, o.value, o.corrected,
                s.connector, s.external_id, s.name AS source_name, i.meta AS import_meta, o.detail
           FROM v_observation o
           JOIN metric m ON m.id = o.metric_id
           JOIN source s ON s.id = o.source_id
           JOIN import i ON i.id = o.import_id
          WHERE o.metric_id = ? AND o.start_ms = ? AND ${shown}
          ORDER BY s.priority, o.source_id LIMIT 1`,
      );
      const total = db.prepare(
        `SELECT d.sum, s.connector, s.external_id, s.name AS source_name
           FROM v_daily d JOIN source s ON s.id = d.source_id
          WHERE d.metric_id = ? AND d.day = ? AND d.sum IS NOT NULL`,
      );
      try {
        for (const id of db.all<{ id: number }>("SELECT id FROM metric").map((r) => num(r.id))) {
          const ms = top.all<{ ms: number | null }>([id])[0]?.ms;
          if (ms === null || ms === undefined) continue;
          const r = pick.all<Record<string, any>>([id, ms])[0];
          if (!r) continue;
          const day =
            r.agg === "cumulative" && r.connector !== "lab"
              ? total.all<Record<string, any>>([id, localDay(num(r.start_ms), num(r.tz_min))])[0]
              : undefined;
          const summed = day && num(day.sum) !== r.value ? day : null;
          out.push(
            summed
              ? {
                  ...bare(rowOf(r)),
                  value: num(summed.sum),
                  corrected: false,
                  connector: summed.connector,
                  externalId: summed.external_id,
                  sourceName: summed.source_name,
                  summed: true as const,
                }
              : rowOf(r),
          );
        }
        const own = out.findIndex((r) => r.code === "loinc:8867-4");
        const bed = latestBedHeart(db, own < 0 ? null : num(out[own]?.start_ms));
        if (bed)
          out.splice(own < 0 ? out.length : own, own < 0 ? 0 : 1, {
            code: "loinc:8867-4",
            name: bed.name,
            unit: bed.unit,
            agg: bed.agg,
            start_ms: bed.start_ms,
            end_ms: null,
            tz_min: bed.tz_min,
            value: bed.value,
            corrected: false,
            connector: "room",
            externalId: bed.external_id,
            sourceName: bed.source_name,
          });
      } finally {
        top.finalize();
        pick.finalize();
        total.finalize();
      }
      return out;
    },

    history(a: { codes: string[] }): LatestRow[] {
      const read = db.prepare(
        `SELECT m.code, m.name, m.unit, m.agg, o.start_ms, o.end_ms, o.tz_min, o.value, o.corrected,
                s.connector, s.external_id, s.name AS source_name, i.meta AS import_meta, o.detail
           FROM v_observation o
           JOIN metric m ON m.id = o.metric_id
           JOIN source s ON s.id = o.source_id
           JOIN import i ON i.id = o.import_id
          WHERE o.metric_id = (SELECT id FROM metric WHERE code = ?) AND o.value IS NOT NULL
          ORDER BY o.start_ms DESC, s.priority, o.source_id`,
      );
      try {
        return a.codes.flatMap((code) => {
          const out: LatestRow[] = [];
          for (const r of read.all<Record<string, any>>([code])) {
            if (out.at(-1)?.start_ms === num(r.start_ms)) continue;
            if (out.length === HISTORY_MAX) break;
            out.push(rowOf(r));
          }
          return out;
        });
      } finally {
        read.finalize();
      }
    },

    bodyScans(): BodyScan[] {
      const rows = db.all<{
        source_id: number;
        start_ms: number;
        tz_min: number;
        device: string;
        code: string;
        value: number | string | null;
      }>(
        `WITH k AS (
           SELECT DISTINCT o2.source_id, o2.start_ms
             FROM metric m2 CROSS JOIN v_observation o2 ON o2.metric_id = m2.id
            WHERE m2.code LIKE 'x:seca/%')
         SELECT o.source_id, o.start_ms, o.tz_min, s.external_id AS device, m.code, o.value
           FROM k
          CROSS JOIN metric m
          CROSS JOIN v_observation o ON o.metric_id = m.id AND o.start_ms = k.start_ms AND o.source_id = k.source_id
           JOIN source s ON s.id = o.source_id
          WHERE s.connector = 'lab'
          ORDER BY o.start_ms DESC, o.source_id`,
      );
      const out: BodyScan[] = [];
      const at = new Map<string, BodyScan>();
      for (const r of rows) {
        const key = `${r.source_id}|${r.start_ms}`;
        let scan = at.get(key);
        if (!scan) {
          scan = { start_ms: num(r.start_ms), tz_min: num(r.tz_min), device: r.device, values: {} };
          at.set(key, scan);
          out.push(scan);
        }
        const v: unknown = r.value;
        scan.values[r.code] = typeof v === "bigint" ? Number(v) : (v as number | string | null);
      }
      return out;
    },

    fdTrials(): FdTrial[] {
      const rows = db.all<{
        uid: string;
        source_id: number;
        start_ms: number;
        tz_min: number;
        device: string;
        code: string;
        value: number | string | null;
      }>(
        `SELECT i.uid, o.source_id, o.start_ms, o.tz_min, s.external_id AS device, m.code, o.value
           FROM metric m
          CROSS JOIN v_observation o ON o.metric_id = m.id
           JOIN source s ON s.id = o.source_id
           JOIN import i ON i.id = o.import_id
          WHERE s.connector = 'lab' AND m.code LIKE 'x:fd/%'
          ORDER BY o.start_ms DESC, o.source_id`,
      );
      const out: FdTrial[] = [];
      const at = new Map<string, FdTrial>();
      for (const r of rows) {
        const test = r.code.split("/")[1] ?? "";
        const key = `${r.source_id}|${r.start_ms}|${test}`;
        let tr = at.get(key);
        if (!tr) {
          tr = { uid: r.uid, start_ms: num(r.start_ms), tz_min: num(r.tz_min), device: r.device, test, values: {} };
          at.set(key, tr);
          out.push(tr);
        }
        const v: unknown = r.value;
        tr.values[r.code] = typeof v === "bigint" ? Number(v) : (v as number | string | null);
      }
      return out;
    },

    fitRides(a: { now: number }): FitRide[] {
      return fitRides(db, a.now);
    },

    fitBase(a: { now: number }): Pick<RideFitness, "kg" | "rest"> {
      return fitBase(db, a.now);
    },

    bikeRides(): BikeRide[] {
      const rides = db.all<{ uid: string; source_id: number; device: string; start_ms: number; end_ms: number; tz_min: number }>(
        `SELECT i.uid, o.source_id, s.external_id AS device, o.start_ms, o.end_ms, o.tz_min
           FROM v_observation o
           JOIN metric m ON m.id = o.metric_id
           JOIN source s ON s.id = o.source_id
           JOIN import i ON i.id = o.import_id
          WHERE s.connector = 'lab' AND m.code = 'x:bike/session' AND o.end_ms IS NOT NULL
          ORDER BY o.start_ms DESC, o.source_id`,
      );
      return rides.map((r) => {
        const ride = { source_id: num(r.source_id), start_ms: num(r.start_ms), end_ms: num(r.end_ms) };
        const values: Record<string, number | null> = {};
        for (const v of db.all<{ code: string; value: unknown }>(
          `SELECT m.code, o.value FROM metric m CROSS JOIN v_observation o ON o.metric_id = m.id
            WHERE o.source_id = ? AND o.start_ms = ? AND m.code LIKE 'x:bike/%' AND m.code NOT LIKE '%\\_1s' ESCAPE '\\'`,
          [ride.source_id, ride.start_ms],
        ))
          values[v.code] = v.value === null ? null : num(v.value);
        const power = seriesOf(ride, "x:bike/power_1s").map(([, v]) => v);
        return {
          ...ride,
          uid: r.uid,
          device: r.device,
          tz_min: num(r.tz_min),
          values,
          np: normalizedPower(power),
          fitness: rideFitness(db, ride),
        };
      });
    },

    dynamoTests(): DynamoTest[] {
      const tests = db.all<{
        uid: string;
        source_id: number;
        device: string;
        start_ms: number;
        end_ms: number;
        tz_min: number;
        detail: unknown;
      }>(
        `SELECT i.uid, o.source_id, s.external_id AS device, o.start_ms, o.end_ms, o.tz_min, o.detail
           FROM v_observation o
           JOIN metric m ON m.id = o.metric_id
           JOIN source s ON s.id = o.source_id
           JOIN import i ON i.id = o.import_id
          WHERE s.connector = 'lab' AND m.code = 'x:dynamo/session' AND o.end_ms IS NOT NULL
          ORDER BY o.start_ms DESC, o.source_id`,
      );
      return tests.map((r) => {
        const test = { source_id: num(r.source_id), start_ms: num(r.start_ms), end_ms: num(r.end_ms) };
        const one = new Map<string, unknown>();
        for (const v of db.all<{ code: string; value: unknown }>(
          `SELECT m.code, o.value FROM metric m CROSS JOIN v_observation o ON o.metric_id = m.id
            WHERE o.source_id = ? AND o.start_ms = ? AND m.code IN ('x:dynamo/movement', 'x:dynamo/force_max', 'x:dynamo/rom_max', 'x:dynamo/bad_s')`,
          [test.source_id, test.start_ms],
        ))
          one.set(v.code, v.value);
        const mode: DynamoMode | null = one.has("x:dynamo/force_max") ? "force" : one.has("x:dynamo/rom_max") ? "rom" : null;
        const best = mode ? one.get(`x:dynamo/${mode}_max`) : null;
        const movement = one.get("x:dynamo/movement");
        const points = mode ? seriesOf(test, `x:dynamo/${mode}_5hz`) : [];
        return {
          ...test,
          uid: r.uid,
          device: r.device,
          tz_min: num(r.tz_min),
          side: sideOf(r.detail),
          movement: typeof movement === "string" ? movement : null,
          mode,
          best: best === null || best === undefined ? null : num(best),
          bad_s: one.has("x:dynamo/bad_s") ? num(one.get("x:dynamo/bad_s")) : 0,
          reps: mode ? repsOf(mode, secondsOf(test.start_ms, points)).reps.length : 0,
        };
      });
    },

    dynamoSeries(a: { source_id: number; start_ms: number; end_ms: number; mode: DynamoMode }): [number, number][] {
      return seriesOf(a, `x:dynamo/${a.mode}_5hz`);
    },

    bikeSeries(a: { source_id: number; start_ms: number }): BikeSeries | null {
      const end = db.all<{ end_ms: number }>(
        `SELECT o.end_ms FROM v_observation o JOIN metric m ON m.id = o.metric_id
          WHERE m.code = 'x:bike/session' AND o.source_id = ? AND o.start_ms = ? AND o.end_ms IS NOT NULL`,
        [a.source_id, a.start_ms],
      )[0];
      if (!end) return null;
      const ride = { source_id: a.source_id, start_ms: a.start_ms, end_ms: num(end.end_ms) };
      return {
        power: seriesOf(ride, "x:bike/power_1s"),
        cadence: seriesOf(ride, "x:bike/cadence_1s"),
        hr: seriesOf(ride, "x:bike/hr_1s"),
      };
    },

    searchMetrics(a: { q: string; manual?: boolean | undefined; limit?: number }): MetricHit[] {
      const q = a.q.trim();
      if (!q) return [];
      const kinds = a.manual ? "AND m.agg IN ('instant','cumulative')" : "";
      const rows = db.all<{ code: string; name: string; unit: string; agg: string }>(
        `SELECT DISTINCT m.code, m.name, m.unit, m.agg FROM metric m
          LEFT JOIN metric_alias a ON a.metric_id = m.id
          WHERE (m.name LIKE ? ESCAPE '\\' OR m.code LIKE ? ESCAPE '\\' OR a.alias LIKE ? ESCAPE '\\') ${kinds}
          ORDER BY (lower(m.name) LIKE lower(?) ESCAPE '\\') DESC, length(m.name), m.name LIMIT ?`,
        [like(q), like(q), like(q.toLowerCase()), `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, Math.min(a.limit ?? 30, 100)],
      );
      return rows.map((r) => ({ ...r, units: allowedUnits(r) }));
    },

    metricsByCode(a: { codes: string[] }): MetricHit[] {
      const out: MetricHit[] = [];
      for (const code of [...new Set(a.codes)].slice(0, 500)) {
        const r = db.all<{ code: string; name: string; unit: string; agg: string }>(
          "SELECT code, name, unit, agg FROM metric WHERE code = ?",
          [code],
        )[0];
        if (r) out.push({ ...r, units: allowedUnits(r) });
      }
      return out;
    },

    enterManual(a: { entries: ManualEntry[] }) {
      const r = withoutKeyChecks(db, () => enterManual(db, a.entries, { now: now() }));
      return { written: r.written, rejected: r.rejected };
    },

    editManual(a: { key: ManualKey; entry: ManualEntry }) {
      const r = withoutKeyChecks(db, () => editManual(db, a.key, a.entry, { now: now() }));
      return { written: r.written };
    },

    removeManual(a: { key: ManualKey }) {
      withoutKeyChecks(db, () => removeManual(db, a.key, { now: now() }));
      return {};
    },

    ingest(a: { doc: Record<string, unknown> }): IngestOutcome {
      return ingestResult(db, a.doc, { now: now() });
    },

    exportCounts(a: { from: number }): ExportCount[] {
      return db
        .all<{ code: string; name: string; unit: string; n: number; first: number; last: number }>(
          `SELECT m.code, m.name, m.unit, count(*) AS n, min(o.start_ms) AS first, max(o.start_ms) AS last
             FROM v_observation o
             JOIN metric m ON m.id = o.metric_id
             JOIN import i ON i.id = o.import_id
            WHERE i.status = 'done' AND o.start_ms >= ?
            GROUP BY m.id ORDER BY m.code`,
          [a.from],
        )
        .map((r) => ({ ...r, n: num(r.n), first: num(r.first), last: num(r.last) }));
    },

    exportRows(a: { from: number; to?: number }): ExportRow[] {
      const rows = db.all<Record<string, any>>(
        `SELECT m.code, m.name, m.unit, m.agg, o.start_ms, o.end_ms, o.tz_min, o.value, o.corrected, s.connector, o.detail
           FROM v_observation o
           JOIN metric m ON m.id = o.metric_id
           JOIN source s ON s.id = o.source_id
           JOIN import i ON i.id = o.import_id
          WHERE i.status = 'done' AND o.start_ms >= ? AND o.start_ms < ?
          ORDER BY o.start_ms, m.code`,
        [a.from, a.to ?? Number.MAX_SAFE_INTEGER],
      );
      return rows.map((r) => {
        let d: { comparator?: unknown; precision?: unknown; printed?: { ref?: unknown; flag?: unknown } } = {};
        try {
          d = r.detail ? JSON.parse(r.detail) : {};
        } catch {
          d = {};
        }
        const cmp = d.comparator;
        const ref = d.printed?.ref;
        const flag = d.printed?.flag;
        return {
          code: r.code,
          name: r.name,
          unit: r.unit,
          agg: r.agg,
          start_ms: num(r.start_ms),
          end_ms: r.end_ms === null ? null : num(r.end_ms),
          tz_min: num(r.tz_min),
          value: typeof r.value === "bigint" ? Number(r.value) : (r.value as ExportRow["value"]),
          corrected: !!r.corrected,
          source: r.connector,
          ...(cmp === "<" || cmp === ">" || cmp === "<=" || cmp === ">=" ? { cmp } : {}),
          ...(typeof ref === "string" && ref ? { ref } : {}),
          ...(flag === "H" || flag === "L" ? { flag } : {}),
          ...(d.precision === "day" ? { dayOnly: true } : {}),
        };
      });
    },

    async importApple(a: { file: Blob }): Promise<AppleImportResult> {
      const read = async (pos: number, len: number) => new Uint8Array(await a.file.slice(pos, pos + len).arrayBuffer());
      let entries: Awaited<ReturnType<typeof listEntries>>;
      try {
        entries = await listEntries(read, a.file.size);
      } catch (e) {
        if (e instanceof ZipError) {
          const [p, k, three, four] = await read(0, 4);
          const zip = p === 0x50 && k === 0x4b && three === 3 && four === 4;
          throw new HealthDbError(zip ? "damaged" : "not_apple");
        }
        throw new HealthDbError("import_failed", e instanceof Error ? e.message : String(e));
      }
      const main = mainXml(entries);
      if (!main) throw new HealthDbError("not_apple");
      const imports = new Map<string, number>();
      const result: AppleImportResult = { written: 0, added: 0, rejected: {}, records: 0, skipped: 0, broken: 0, own: 0, sources: 0 };
      const rows = () => Number((db.all<{ n: number }>("SELECT count(*) AS n FROM observation")[0] as { n: number }).n);
      const before = rows();
      const put = (rows: AppleRow[]) => {
        const by = new Map<string, ObsRow[]>();
        for (const { source, ...row } of rows) {
          const list = by.get(source);
          if (list) list.push(row);
          else by.set(source, [row]);
        }
        for (const [source, list] of by) {
          let id = imports.get(source);
          if (id === undefined) {
            id = begin(db, { connector: "apple_health", externalId: source, name: source }, "apple-export-1").importId;
            imports.set(source, id);
          }
          const w = write(db, id, list);
          result.written += w.written;
          for (const [k, n] of Object.entries(w.rejected)) result.rejected[k] = (result.rejected[k] ?? 0) + (n ?? 0);
        }
      };
      const parser = createAppleParser({ onRows: put });
      const dec = new TextDecoder();
      try {
        await db.txAsync(async () => {
          for await (const chunk of entryChunks(read, main, 64 * 1024, (done) => env.progress?.({ op: "apple", done, total: main.csize })))
            parser.push(dec.decode(chunk, { stream: true }));
          parser.push(dec.decode());
          parser.end();
          if (!parser.stats().records) throw new HealthDbError("not_apple");
          for (const id of imports.values()) finish(db, id, { now: now() });
        });
        result.added = rows() - before;
      } catch (e) {
        if (e instanceof HealthDbError) throw e;
        if (e instanceof AppleFormatError) throw new HealthDbError("not_apple");
        throw new HealthDbError(
          e instanceof ZipError ? (e.code === "not_zip" ? "not_apple" : "damaged") : "import_failed",
          e instanceof Error ? e.message : String(e),
        );
      }
      const st = parser.stats();
      result.records = st.records;
      result.skipped = Object.values(st.skippedTypes).reduce((x, y) => x + y, 0);
      result.broken = st.broken;
      result.own = st.own;
      result.sources = imports.size;
      return result;
    },

    importRoom(a: RoomImport) {
      return importRoom(db, a, now());
    },

    eraseRoomStay(a: { stay: string }) {
      return withoutKeyChecks(db, () => eraseRoomStay(db, a.stay));
    },

    roomStays() {
      return roomStays(db);
    },
    roomLatest(a: { room: string; before?: number }) {
      return roomLatest(db, a.room, a.before);
    },

    roomSeries(a: {
      room?: string;
      from: number;
      to: number;
      size: number;
      shift?: number;
      until?: number;
      heard?: Record<string, number>;
      codes?: string[];
    }) {
      return roomSeries(db, a);
    },

    roomFirst(a: { room: string }) {
      return roomFirst(db, a.room);
    },

    setRoomFirst(a: { room: string; side: "left" | "right"; first: boolean; set_at: string; set_by: string }) {
      setRoomFirst(db, a);
    },

    importLink(a: { connector: LinkConnector; userId: string; rows: ObsRow[] }) {
      const kind = Object.hasOwn(LINKS, a.connector) ? LINKS[a.connector] : undefined;
      if (!kind) throw new HealthDbError("bad_args", "connector");
      if (!/^[0-9A-Za-z-]{1,64}$/.test(a.userId)) throw new HealthDbError("bad_args", "userId");
      if (!a.rows.length) return { written: 0, rejected: {} };
      return withoutKeyChecks(db, () =>
        db.tx(() => {
          const rows = newLinkRows(db, a.connector, a.userId, a.rows);
          if (!rows.length) return { written: 0, rejected: {} };
          const { importId } = begin(db, { connector: a.connector, externalId: a.userId, name: kind.name }, kind.parser);
          const r = write(db, importId, rows);
          const moved = dropMoved(db, scopesOfImport(db, importId));
          finish(db, importId, { now: now() });
          rebuildDaily(db, moved, { now: now() });
          eraseReplaced(db, importId, { now: now() });
          return { written: r.written, rejected: r.rejected };
        }),
      );
    },

    reviews(): ReviewItem[] {
      return db
        .all<{ id: number; uid: string; parser: string; meta: string | null; connector: string; external_id: string }>(
          `SELECT i.id, i.uid, i.parser, i.meta, s.connector, s.external_id FROM import i JOIN source s ON s.id = i.source_id
            WHERE i.status = 'review' ORDER BY i.id`,
        )
        .map((r) => ({
          importId: num(r.id),
          uid: r.uid,
          parser: r.parser,
          connector: r.connector,
          externalId: r.external_id,
          candidates: parseMeta(r.meta).candidates as ReviewItem["candidates"],
        }));
    },

    userMetrics() {
      return userMetrics(db);
    },

    nextAt(a: { now: number }): { at: string } {
      return { at: nextAt(db, a.now).toString() };
    },

    blobSeen(a: { sha: string }): boolean {
      return db.all("SELECT 1 FROM import WHERE blob = ?", [a.sha]).length > 0;
    },

    aliasCodes(a: { items: PrintedName[] }): (string | null)[] {
      return a.items.map((it) => lookupAlias(db, it));
    },

    blobKept(a: { sha: string }): boolean {
      return (
        db.all(
          "SELECT 1 FROM import WHERE status = 'done' AND (blob = ? OR (CASE WHEN json_valid(meta) THEN json_extract(meta, '$.file') END) = ?)",
          [a.sha, a.sha],
        ).length > 0
      );
    },

    pendingOf(a: { sha: string }): number[] {
      return pendingOf(db, a.sha);
    },

    renameReview(a: { importId: number; picks: { name: string; panel?: string; named?: string; pre?: string }[] }): void {
      renameOcrReview(db, a.importId, a.picks);
    },

    ingestOcr(a: OcrInput) {
      return ingestOcr(db, a);
    },

    confirmReview(a: {
      importId: number;
      rows: ObsRow[];
      text?: string;
      aliases?: (PrintedName & { code: string })[];
      newMetrics?: NewMetric[];
      strict?: boolean;
      noOverwrite?: boolean;
      keep?: number[];
    }) {
      return withoutKeyChecks(db, () =>
        db.tx(() => {
          if (a.newMetrics?.length) createMetrics(db, a.newMetrics);
          const rows = a.rows.map((r) => {
            if (!r.unit || !r.metric.startsWith("x:ocr/")) return r;
            const have = db.all<{ unit: string }>("SELECT unit FROM metric WHERE code = ?", [r.metric])[0]?.unit;
            return have && have !== r.unit && sameUnit(have, r.unit) ? { ...r, unit: have } : r;
          });
          const rest = a.keep ? splitOcrReview(db, a.importId, a.keep) : null;
          const kept = a.noOverwrite ? besideOthers(db, a.importId, rows) : rows;
          const res = confirmReview(db, a.importId, kept, a.text, { now: now() });
          if (a.strict && Object.keys(res.rejected).length) throw new HealthDbError("rejected", JSON.stringify(res.rejected));
          if (a.aliases?.length) learnAliases(db, a.aliases, nextAt(db, now()));
          if (rows.length && !res.written) erase(db, res.importId, { now: now() });
          return { importId: res.importId, written: res.written, rest };
        }),
      );
    },

    discardReview(a: { importId: number }) {
      const imp = db.all<{ status: string }>("SELECT status FROM import WHERE id = ?", [a.importId])[0];
      if (!imp) throw new HealthDbError("no_import", String(a.importId));
      if (imp.status !== "review") throw new HealthDbError("import_state", imp.status);
      withoutKeyChecks(db, () => erase(db, a.importId, { now: now() }));
      return {};
    },

    sources() {
      return sourceSummaries(db);
    },

    batches(a: { connector: string }) {
      return batchesOf(db, a.connector);
    },

    batch(a: { importId: number; limit?: number }) {
      return previewBatch(db, a.importId, a.limit);
    },

    eraseBatch(a: { importId: number }) {
      return withoutKeyChecks(db, () => eraseBatch(db, a.importId, { now: now() }));
    },

    eraseSource(a: { connector: string }) {
      return withoutKeyChecks(db, () => eraseConnector(db, a.connector, { now: now() }));
    },

    counts(): Counts {
      return {
        observations: num((db.all<{ n: number }>("SELECT count(*) AS n FROM observation")[0] as { n: number }).n),
        reviews: num((db.all<{ n: number }>("SELECT count(*) AS n FROM import WHERE status = 'review'")[0] as { n: number }).n),
        imports: num((db.all<{ n: number }>("SELECT count(*) AS n FROM import WHERE status = 'done'")[0] as { n: number }).n),
      };
    },

    async exportPlain(): Promise<{ bytes: Uint8Array }> {
      const files = env.files;
      if (!files) throw new HealthDbError("no_files");
      await files.prepare?.();
      const path = files.path("export-plain.db");
      try {
        await files.remove(path);
        exportPlain(db, path);
        return { bytes: await files.read(path) };
      } finally {
        await files.remove(path);
      }
    },

    chatSessions(): ChatSession[] {
      return listSessions(db);
    },

    chatRead(a: { session: string }): ChatRow[] {
      return readSession(db, a.session);
    },

    chatAdd(a: ChatRow) {
      addMessage(db, a);
    },

    chatErase(a: { session: string }) {
      eraseSession(db, a.session);
    },

    chatEraseAll(): number {
      return eraseAllSessions(db);
    },

    aiKey(a: { vendor: string }): { key: string; model: string } | null {
      return readKey(db, a.vendor);
    },

    aiSetKey(a: { vendor: string; key: string | null; model: string }) {
      db.tx(() => writeKey(db, a.vendor, a.key, a.model, nextAt(db, now())));
    },

    aiFindMetrics(a: { words: string[]; limit?: number; codes?: string[] }) {
      return findMetrics(db, a.words, a.limit, a.codes);
    },

    aiObservations(a: { codes: string[]; from: number; to: number; perCode?: number }): ObsHit[] {
      return observations(db, a.codes, a.from, a.to, a.perCode);
    },

    aiSearchReports(a: { q: string }): ReportHit[] {
      return searchReports(db, a.q);
    },

    aiReadReport(a: { import: string; from?: number; count?: number }): ReportLines | null {
      return readReport(db, a.import, a.from, a.count);
    },

    aiListReports() {
      return listReports(db);
    },

    libList(): LibDoc[] {
      if (!env.library) throw new HealthDbError("no_library");
      return listDocs(env.library);
    },

    libUsable(): boolean {
      return env.library ? hasUsable(env.library) : false;
    },

    libWasReset(): boolean {
      return env.library ? wasCleared(env.library) : false;
    },

    libResetSeen(): void {
      if (env.library) clearCleared(env.library);
    },

    libAdd(a: { sha: string; name: string; raw: Uint8Array }): { id: number; parts: number; fresh: boolean } {
      if (!env.library) throw new HealthDbError("no_library");
      return addDoc(env.library, { ...a, now: now() });
    },

    libRemove(a: { id: number }): boolean {
      return env.library ? removeDoc(env.library, a.id) : false;
    },

    libMine(a: { cap: number }): { files: MineFile[]; left: number } {
      return env.library ? exportMine(env.library, a.cap) : { files: [], left: 0 };
    },

    libFlags(): { asked: boolean; autoOff: string[] } {
      return env.library ? libFlags(env.library) : { asked: false, autoOff: [] };
    },

    libSetFlag(a: { asked: true } | { pack: string; auto: boolean }): void {
      if (env.library) setLibFlag(env.library, a);
    },

    libWithdrawn(): Record<string, string> {
      const out: Record<string, string> = {};
      if (!env.library) return out;
      const stored = loadCatalog(env.library);
      const cat = stored ? parseCatalog(stored.body) : null;
      if (cat?.ok) for (const p of cat.value.packs) for (const sha of p.withdrawnFiles) out[sha] ??= "";
      for (const h of listPacks(env.library)) {
        const m = parseManifest(h.manifest, { id: h.id, version: h.version });
        if (m.ok) for (const w of m.value.withdrawn) out[w.sha256] = w.reason || (out[w.sha256] ?? "");
      }
      return out;
    },

    sleepNights(a: { from: string; to: string }): Night[] {
      return readNights(db, a.from, a.to);
    },

    sleepSummary(a: { today: string; age: number | null }): { summary: Summary; sources: SleepSource[]; vitals: SleepPage["daily"] } {
      return { summary: sleepSummary(db, a.today, a.age), sources: sleepSources(db), vitals: nightVitals(db, a.today) };
    },

    roomReport(a: RoomReportArgs): RoomReport {
      return roomReport(db, a);
    },

    roomNights(a: { room: string; from: number; to: number }): BedNights[] {
      return roomNights(db, a);
    },

    sleepPage(a: { today: string; age: number | null; days: number }): SleepPage {
      return sleepPage(db, a.today, a.age, a.days);
    },

    getSettings(a: { keys: string[] }): Record<string, SettingValue> {
      return getSettings(db, a.keys);
    },

    cvdRecord(a: { now: number }): CvdRecord {
      return cvdRecord(db, a.now);
    },

    cvdSurvey(a: { answers: SurveyAnswers; settings: Record<string, SettingValue>; tz_min: number; waistCm?: number }): void {
      const t = now();
      db.tx(() => {
        enterSurvey(db, { answers: a.answers, settings: a.settings, tz_min: a.tz_min, at: t, settingAt: nextAt(db, t) });
        if (a.waistCm !== undefined) {
          if (!(a.waistCm >= 50 && a.waistCm <= 200)) throw new HealthDbError("rejected", "waist");
          enterManual(db, [{ metric: "x:waist_circumference", value: a.waistCm, unit: "cm", at: { ms: t, tz_min: a.tz_min } }], { now: t });
        }
      });
    },

    setSettings(a: { values: Record<string, SettingValue> }): void {
      db.tx(() => {
        const at = nextAt(db, now());
        for (const [key, value] of Object.entries(a.values)) setSetting(db, key, value, at);
      });
    },

    libSubs(): LibSub[] {
      return listSubs(db);
    },

    libSubSet(a: { pack: string; picked: LibSub["picked"] }): void {
      db.tx(() => setSub(db, a.pack, a.picked, nextAt(db, now())));
    },

    libPacks(): LibPack[] {
      return env.library ? listPacks(env.library) : [];
    },

    libCatalog(): { body: string; fetched: number } | null {
      return env.library ? loadCatalog(env.library) : null;
    },

    libSaveCatalog(a: { body: string }): void {
      if (env.library) saveCatalog(env.library, a.body, now());
    },

    libPackBegin(a: { id: string; kind: "public" | "expert"; version: number; manifest: string }): void {
      if (!env.library) throw new HealthDbError("no_library");
      packBegin(env.library, { ...a, now: now() });
    },

    libPackFile(a: { pack: string; topic: string; sha: string; name: string; raw: Uint8Array }): number {
      if (!env.library) throw new HealthDbError("no_library");
      return addDoc(env.library, { ...a, now: now() }).parts;
    },

    libPackMembers(a: { pack: string }): { sha: string; topic: string }[] {
      return env.library ? packMembers(env.library, a.pack) : [];
    },

    libPackDone(a: { id: string; version: number; manifest: string }): boolean {
      return env.library ? packDone(env.library, { ...a, now: now() }) : false;
    },

    libPackState(a: { id: string; state: "active" | "withdrawn"; missing: number | null }): void {
      if (env.library) packSetState(env.library, a);
    },

    libPackDrop(a: { pack: string; topics?: string[]; shas?: string[]; members?: { topic: string; sha: string }[] }): number {
      return env.library ? packDrop(env.library, a) : 0;
    },

    libPackRemove(a: { id: string }): void {
      if (env.library) packRemove(env.library, a.id);
    },

    libSearch(a: { groups: string[][]; limit?: number }): LibFound[] {
      const lib = env.library;
      if (!lib) return [];
      const hits = searchLibrary(lib, a.groups, a.limit);
      const packs = new Map(listPacks(lib).map((p) => [p.id, p]));
      return hits.map((h) => {
        const p = packs.get(h.pack);
        if (!p) return { ...h, src: null };
        const key = `${p.id}@${p.version}`;
        let m = manifests.get(key);
        if (m === undefined) {
          const r = parseManifest(p.manifest, { id: p.id, version: p.version });
          m = r.ok ? r.value : null;
          manifests.set(key, m);
        }
        return { ...h, src: m ? sourceOf(m, h.topic) : null };
      });
    },

    libRead(a: { sha: string; sec: number; at?: number; from?: number; go?: "here" | "next" | "prev" }): LibRead | null {
      return env.library ? readSection(env.library, a) : null;
    },

    syncInventory(a: { settings: string[] }): Inventory {
      return inventory(db, () => true, a.settings);
    },

    syncJoinable(): number {
      return num((db.all<{ n: number }>("SELECT count(*) AS n FROM import WHERE status IN ('done', 'review')")[0] as { n: number }).n);
    },

    syncImportStatus(a: { uid: string }): string | null {
      return db.all<{ status: string }>("SELECT status FROM import WHERE uid = ?", [a.uid])[0]?.status ?? null;
    },

    async syncExport(a: { job: Job; batchRows: number }): Promise<{ bytes: Uint8Array; next: Cursor | null }> {
      const files = env.files;
      if (!files) throw new HealthDbError("no_files");
      await files.prepare?.();
      const path = files.path("sync-plain.db");
      try {
        await files.remove(path);
        const { next } = exportJob(db, a.job, a.batchRows, path);
        return { bytes: await files.read(path), next };
      } finally {
        await files.remove(path);
      }
    },

    async syncMerge(a: { bytes: Uint8Array; check: PackCheck }): Promise<MergeReport> {
      const files = env.files;
      if (!files) throw new HealthDbError("no_files");
      await files.prepare?.();
      const path = files.path("sync-in.db");
      try {
        await files.remove(path);
        await files.write(path, a.bytes);
        return withoutKeyChecks(db, () => mergeFrom(db, path, { now: now(), check: packCheck(a.check) }));
      } finally {
        await files.remove(path);
      }
    },

    async mergeBackup(a: { bytes: Uint8Array }): Promise<MergeReport> {
      const files = env.files;
      if (!files) throw new HealthDbError("no_files");
      await files.prepare?.();
      const path = files.path("import-plain.db");
      try {
        await files.remove(path);
        await files.write(path, a.bytes);
        return withoutKeyChecks(db, () => mergeFrom(db, path, { now: now() }));
      } finally {
        await files.remove(path);
      }
    },
  };
}

export type Handlers = ReturnType<typeof createHandlers>;
