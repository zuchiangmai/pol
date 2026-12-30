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
import { type AppleImportResult, importApple } from "../lib/health/db/apple-import.ts";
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
import {
  type BodyScan,
  bikeRides,
  bikeSeries,
  bodyScans,
  dynamoSeries,
  dynamoTests,
  type FdTrial,
  fdTrials,
} from "../lib/health/db/lab-results.ts";
import { historyRows, type LatestRow, latestRows, num } from "../lib/health/db/latest.ts";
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
import {
  importMeals,
  lastMealDay,
  type Meal,
  type MealImport,
  type MealIn,
  mealAccounts,
  mealKeysOf,
  mealsOf,
  outKey,
} from "../lib/health/db/meals.ts";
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
import { type DayValue, recentDays } from "../lib/health/db/recent-days.ts";
import { confirmReview, lookupAlias, type PrintedName } from "../lib/health/db/review.ts";
import { fitBase, fitRides } from "../lib/health/db/ride-fitness.ts";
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
import { begin, finish, HealthDbError, type ObsRow, parseMeta, type SourceSpec, write } from "../lib/health/db/write.ts";
import type { BikeRide, BikeSeries } from "../lib/health/lab/bike.ts";
import type { DynamoMode, DynamoTest } from "../lib/health/lab/dynamo.ts";
import { seedMetrics } from "../lib/health/metrics/catalog.ts";
import { DIET_PREFIX } from "../lib/health/metrics/diet.ts";
import { allowedUnits } from "../lib/health/metrics/units.ts";
import { sameUnit } from "../lib/health/ocr/unit.ts";
import { type LibFound, type Manifest, parseCatalog, parseManifest, sourceOf } from "../lib/health/packs.ts";
import type { FitRide, RideFitness } from "../lib/health/score/fitness/vo2max.ts";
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

const like = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function createHandlers(db: Db, env: HandlerEnv = {}) {
  const now = () => env.now?.() ?? Date.now();
  const manifests = new Map<string, Manifest | null>();

  return {
    latest(): LatestRow[] {
      return latestRows(db);
    },

    history(a: { codes: string[] }): LatestRow[] {
      return historyRows(db, a);
    },

    recentDays(a: { codes: string[]; from: string; to: string }): DayValue[] {
      return recentDays(db, a);
    },

    bodyScans(): BodyScan[] {
      return bodyScans(db);
    },

    fdTrials(): FdTrial[] {
      return fdTrials(db);
    },

    fitRides(a: { now: number }): FitRide[] {
      return fitRides(db, a.now);
    },

    fitBase(a: { now: number }): Pick<RideFitness, "kg" | "rest"> {
      return fitBase(db, a.now);
    },

    bikeRides(): BikeRide[] {
      return bikeRides(db);
    },

    dynamoTests(): DynamoTest[] {
      return dynamoTests(db);
    },

    dynamoSeries(a: { source_id: number; start_ms: number; end_ms: number; mode: DynamoMode }): [number, number][] {
      return dynamoSeries(db, a);
    },

    bikeSeries(a: { source_id: number; start_ms: number }): BikeSeries | null {
      return bikeSeries(db, a);
    },

    searchMetrics(a: { q: string; manual?: boolean | undefined; limit?: number }): MetricHit[] {
      const q = a.q.trim();
      if (!q) return [];
      const kinds = a.manual ? "AND m.agg IN ('instant','cumulative')" : "";
      const rows = db.all<{ code: string; name: string; unit: string; agg: string }>(
        `SELECT DISTINCT m.code, m.name, m.unit, m.agg FROM metric m
          LEFT JOIN metric_alias a ON a.metric_id = m.id
          WHERE (m.name LIKE ? ESCAPE '\\' OR m.code LIKE ? ESCAPE '\\' OR a.alias LIKE ? ESCAPE '\\') AND m.code NOT GLOB '${DIET_PREFIX}*' ${kinds}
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
      const rows = db.all<{
        code: string;
        name: string;
        unit: string;
        agg: string;
        start_ms: number;
        end_ms: number | null;
        tz_min: number;
        value: number | string | null;
        corrected: number;
        connector: string;
        detail: string | null;
      }>(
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
      return importApple(db, a, { now, progress: (done, total) => env.progress?.({ op: "apple", done, total }) });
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

    eraseSource(a: { connector: string; account?: string }) {
      return withoutKeyChecks(db, () =>
        db.tx(() => {
          const keys = mealKeysOf(db, a.connector, a.account).map(outKey);
          const kept = getSettings(db, keys);
          const at = nextAt(db, now());
          for (const key of keys) if (kept[key] !== null) setSetting(db, key, null, at);
          return eraseConnector(db, a.connector, { now: now(), account: a.account });
        }),
      );
    },

    meals(a: { from?: string }): Meal[] {
      return mealsOf(db, a);
    },

    mealAccounts(): string[] {
      return mealAccounts(db);
    },

    lastMeal(): string | null {
      return lastMealDay(db);
    },

    importMeals(a: { source: SourceSpec; parser: string; asOf: number; meals: MealIn[] }): MealImport {
      return importMeals(db, a, { now: now() });
    },

    leaveMealOut(a: { keys: string[]; out: boolean }): void {
      db.tx(() => {
        const at = nextAt(db, now());
        for (const key of a.keys) setSetting(db, outKey(key), a.out ? 1 : null, at);
      });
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
