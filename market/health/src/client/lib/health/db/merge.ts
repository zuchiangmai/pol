import { sameUnit } from "../ocr/unit.ts";
import { uuidTime } from "./batches.ts";
import { mergeChat } from "./chat.ts";
import { CORRECTION_WINS } from "./correction.ts";
import { rebuildDaily, type Scope } from "./daily.ts";
import type { Db } from "./engine.ts";
import { erase, referenced } from "./erase.ts";
import { HLC_SHIFT } from "./hlc.ts";
import { mergeLibSub } from "./lib-sub.ts";
import { dropEmptyMealTables, MEAL_TABLES, mergeMeals } from "./meals.ts";
import { dropMoved } from "./moved.ts";
import { SCHEMA_SQL } from "./open.ts";
import { BED_REACH_MS } from "./room.ts";
import { mergeSetting } from "./setting.ts";
import { rebuildAllSleep, rebuildSleepRange } from "./sleep-night.ts";
import { utf8Cmp } from "./utf8.ts";
import { HealthDbError, MAX_TIME_MS, PLAIN_UID, parseMeta } from "./write.ts";

const NAME = /^[a-z][a-z0-9_]*$/;

export const MAX_SKEW_MS = 86_400_000;
const NEXT_ID = "(SELECT coalesce(max(id), 0) + 1 FROM import)";
const SHA = /^[0-9a-f]{64}$/;
const IN_TIME = `o.start_ms BETWEEN 0 AND ${MAX_TIME_MS} AND (o.end_ms IS NULL OR o.end_ms BETWEEN 0 AND ${MAX_TIME_MS})`;
const ROW_SHAPE = `${IN_TIME} AND typeof(o.tz_min) = 'integer' AND o.tz_min BETWEEN -840 AND 840 AND (o.end_ms IS NULL OR o.end_ms >= o.start_ms)`;
const SAFE = Number.MAX_SAFE_INTEGER;
const numberOk = (v: string) =>
  `((typeof(${v}) = 'integer' AND ${v} BETWEEN -${SAFE} AND ${SAFE}) OR (typeof(${v}) = 'real' AND ${v} BETWEEN -1.7976931348623157e308 AND 1.7976931348623157e308 AND NOT (${v} = round(${v}) AND abs(${v}) > ${SAFE})))`;
const NUMBER_OK = numberOk("o.value");
const CORRECTION_OK = `coalesce(c.value IS NULL OR (lm.agg = 'none' AND typeof(c.value) = 'text') OR (lm.agg NOT IN ('none', 'interval') AND ${numberOk("c.value")}), 0)`;
const valueOk = (agg: string) =>
  `CASE ${agg} WHEN 'interval' THEN o.end_ms IS NOT NULL AND o.end_ms > o.start_ms AND o.value IS NULL WHEN 'none' THEN typeof(o.value) = 'text' AND length(o.value) > 0 WHEN 'level' THEN o.value IS NULL OR ${NUMBER_OK} ELSE ${NUMBER_OK} END`;
const rowOk = (agg: string) => `(coalesce(${ROW_SHAPE}, 0) AND coalesce(${valueOk(agg)}, 0))`;

function withFile(meta: string | null, blob: string | null): string | null {
  const m = metaObj(meta);
  const had = "file" in m;
  if (had && !(typeof m.file === "string" && SHA.test(m.file))) delete m.file;
  if (!("file" in m) && blob !== null) m.file = blob;
  if (!had && !("file" in m)) return meta;
  return Object.keys(m).length ? JSON.stringify(m) : null;
}

const GT = (a: string, b: string) => `((${b} IS NULL AND ${a} IS NOT NULL) OR ${a} > ${b})`;
const U_NEW = "(SELECT uid FROM import WHERE id = excluded.import_id)";
const U_OLD = "(SELECT uid FROM import WHERE id = observation.import_id)";
const OBSERVATION_WINS = `${U_NEW} > ${U_OLD}
   OR (${U_NEW} = ${U_OLD} AND (
        typeof(excluded.value) > typeof(observation.value)
     OR (typeof(excluded.value) = typeof(observation.value) AND (
          ${GT("excluded.value", "observation.value")}
       OR (excluded.value IS observation.value AND (
            ${GT("excluded.end_ms", "observation.end_ms")}
         OR (excluded.end_ms IS observation.end_ms AND (
              ${GT("excluded.tz_min", "observation.tz_min")}
           OR (excluded.tz_min IS observation.tz_min AND ${GT("excluded.detail", "observation.detail")})))))))))`;

const defaultPriority = (connector: string): number => (connector === "manual" ? 0 : connector === "derived" ? 1000 : 100);

const I64_MAX = (1n << 63n) - 1n;
export function setAtOf(meta: Record<string, unknown>): bigint {
  const v = meta.set_at;
  if (typeof v !== "string" || !/^(0|[1-9][0-9]*)$/.test(v) || v.length > 19) return 0n;
  const n = BigInt(v);
  return n <= I64_MAX ? n : 0n;
}
const setByOf = (meta: Record<string, unknown>): string => (typeof meta.set_by === "string" ? meta.set_by : "");
export const metaObj = (s: string | null): Record<string, unknown> => {
  try {
    const v: unknown = s ? JSON.parse(s) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export function upgradeForMerge(db: Db, now: number): void {
  db.tx(() => {
    const v = Number((db.all<{ user_version: number }>("PRAGMA user_version")[0] as { user_version: number }).user_version);
    if (v < 1) {
      const at = (BigInt(Math.floor(now)) << HLC_SHIFT).toString();
      for (const s of db.all<{ id: number; connector: string; priority: number; meta: string | null }>(
        "SELECT id, connector, priority, meta FROM source",
      )) {
        const m = metaObj(s.meta);
        if (Number(s.priority) === defaultPriority(s.connector) || setAtOf(m) !== 0n) continue;
        db.exec("UPDATE source SET meta = ? WHERE id = ?", [JSON.stringify({ ...m, set_at: at, set_by: setByOf(m) }), s.id]);
      }
    }
    if (v < 2) {
      for (const i of db.all<{ id: number; blob: string; meta: string | null }>(
        "SELECT id, blob, meta FROM import WHERE blob IS NOT NULL",
      )) {
        const m = metaObj(i.meta);
        if (typeof m.file === "string") continue;
        db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify({ ...m, file: i.blob }), i.id]);
      }
      const held = new Map<number, Span>();
      for (const r of db.all<{ import_id: number; metric_id: number; a: number; b: number }>(
        "SELECT import_id, metric_id, min(start_ms) AS a, max(start_ms) AS b FROM observation GROUP BY 1, 2",
      )) {
        const id = Number(r.import_id);
        const span = held.get(id) ?? {};
        span[String(Number(r.metric_id))] = [Number(r.a), Number(r.b)];
        held.set(id, span);
      }
      for (const [id, rows] of held) {
        const meta = db.all<{ meta: string | null }>("SELECT meta FROM import WHERE id = ?", [id])[0]?.meta ?? null;
        const m = metaObj(meta);
        const span = widen((m.span ?? {}) as Span, rows);
        if (span) db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify({ ...m, span }), id]);
      }
    }
    if (v < 3) {
      for (const [name, ddl] of PATCH_001)
        if (!db.all("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", [name]).length) db.exec(ddl);
      db.exec("PRAGMA user_version = 3");
    }
    if (v < 4) {
      for (const [name, ddl] of PATCH_002)
        if (!db.all("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", [name]).length) db.exec(ddl);
      db.exec("PRAGMA user_version = 4");
    }
    if (v < 5) {
      for (const [name, ddl] of PATCH_003)
        if (!db.all("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", [name]).length) db.exec(ddl);
      rebuildAllSleep(db);
      db.exec("PRAGMA user_version = 5");
    }
    if (v < 7) {
      for (const [name, ddl] of PATCH_005)
        if (!db.all("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", [name]).length) db.exec(ddl);
      db.exec("PRAGMA user_version = 7");
    }
  });
}

const PATCH_001: Array<[string, string]> = [
  ...SCHEMA_SQL.matchAll(/^CREATE TABLE (chat_message|chat_erased|api_key) [\s\S]*?\) STRICT, WITHOUT ROWID;/gm),
].map((m) => [m[1] as string, m[0]]);
if (PATCH_001.map(([name]) => name).join() !== "chat_message,chat_erased,api_key")
  throw new Error(`schema.sql no longer yields patch 001's three tables: ${PATCH_001.map(([name]) => name).join() || "none"}`);

const PATCH_002: Array<[string, string]> = [...SCHEMA_SQL.matchAll(/^CREATE TABLE (lib_sub) [\s\S]*?\) STRICT, WITHOUT ROWID;/gm)].map(
  (m) => [m[1] as string, m[0]],
);
if (PATCH_002.map(([name]) => name).join() !== "lib_sub")
  throw new Error(`schema.sql no longer yields patch 002's table: ${PATCH_002.map(([name]) => name).join() || "none"}`);
const PATCH_003: Array<[string, string]> = [
  ...SCHEMA_SQL.matchAll(/^CREATE TABLE (setting|sleep_night) [\s\S]*?\) STRICT, WITHOUT ROWID;/gm),
].map((m) => [m[1] as string, m[0]]);
if (PATCH_003.map(([name]) => name).join() !== "setting,sleep_night")
  throw new Error(`schema.sql no longer yields patch 003's tables: ${PATCH_003.map(([name]) => name).join() || "none"}`);
const PATCH_005: Array<[string, string]> = [
  ...SCHEMA_SQL.matchAll(/^CREATE TABLE (meal|meal_item|meal_nutrient) [\s\S]*?\) STRICT(?:, WITHOUT ROWID)?;/gm),
].map((m) => [m[1] as string, m[0]]);
if (PATCH_005.map(([name]) => name).join() !== MEAL_TABLES.join())
  throw new Error(`schema.sql no longer yields patch 005's tables: ${PATCH_005.map(([name]) => name).join() || "none"}`);
const P1 = PATCH_001.map(([name]) => name);
const P2 = PATCH_002.map(([name]) => name);
const P3 = PATCH_003.map(([name]) => name);
const P5 = PATCH_005.map(([name]) => name).reverse();
const SHAPES = [[], P5, [...P3, ...P5], [...P2, ...P3, ...P5], [...P1, ...P2, ...P3, ...P5]];

function widen(span: Span, rows: Span): Span | null {
  const out: Span = { ...span };
  let changed = false;
  for (const [k, [a, b]] of Object.entries(rows)) {
    const c = out[k];
    const next: [number, number] = c ? [Math.min(c[0], a), Math.max(c[1], b)] : [a, b];
    if (!c || next[0] !== c[0] || next[1] !== c[1]) {
      out[k] = next;
      changed = true;
    }
  }
  return changed ? out : null;
}

function checkUtf8(db: Db, P: string): void {
  for (const t of [
    "metric",
    "metric_alias",
    "source",
    "import",
    "observation",
    "correction",
    "genotype",
    "report_text",
    "chat_message",
    "chat_erased",
    "api_key",
    "lib_sub",
    "setting",
    ...MEAL_TABLES,
  ]) {
    const cols = db.all<{ name: string }>(`PRAGMA ${P}.table_info("${t}")`).map((c) => String(c.name));
    if (!cols.length) continue;
    const bad = cols.map((c) => `(typeof("${c}") = 'text' AND NOT utf8_ok(CAST("${c}" AS BLOB)))`).join(" OR ");
    if (db.all(`SELECT 1 FROM ${P}."${t}" WHERE ${bad} LIMIT 1`).length)
      throw new HealthDbError("backup_db", `${t}: text that is not UTF-8`);
  }
}

export interface MergeReport {
  addedMetrics: number;
  addedSources: number;
  addedImports: number;
  erasedImports: number;
  skippedMetrics: string[];
  droppedBlobs: number;
  neededBlobs: string[];
  orphanBlobs: string[];
  refusedImports: number;
  refusedCorrections: number;
  confirmedReviews: number;
  refusedRows: number;
}

const TABLES = [
  "metric",
  "metric_alias",
  "source",
  "import",
  "observation",
  "correction",
  "genotype",
  "chat_message",
  "chat_erased",
  "lib_sub",
  "setting",
  ...MEAL_TABLES,
] as const;

export const plainSchema = (): string =>
  SCHEMA_SQL.replace(/^PRAGMA .*$/gm, "").replace(/^CREATE (UNIQUE INDEX|INDEX|TABLE|VIEW|VIRTUAL TABLE) (\w+)/gm, "CREATE $1 plain.$2");

export function exportPlain(db: Db, path: string): void {
  db.exec("ATTACH DATABASE ? AS plain KEY ''", [path]);
  try {
    db.tx(() => {
      db.exec(plainSchema());
      for (const t of TABLES) db.exec(`INSERT INTO plain."${t}" SELECT * FROM main."${t}"`);
      db.exec("INSERT INTO plain.report_text (rowid, text) SELECT rowid, text FROM main.report_text");
      dropEmptyMealTables(db, "plain");
    });
  } finally {
    db.exec("DETACH DATABASE plain");
  }
}

export function mergeFrom(db: Db, path: string, opts: MergeOptions = {}): MergeReport {
  db.exec("PRAGMA trusted_schema = OFF");
  db.exec("ATTACH DATABASE ? AS plain KEY ''", [path]);
  try {
    const ok = db.all<{ quick_check: string }>("PRAGMA plain.quick_check");
    if (ok.length !== 1 || ok[0]?.quick_check !== "ok") throw new HealthDbError("backup_db", "not a health database");
    const have = objectsOf(db, "plain");
    if (!SHAPES.some((without) => have === expectedObjects(db, without))) throw new HealthDbError("backup_db", "not a health database");
    return mergeAttached(db, "plain", opts);
  } finally {
    db.exec("DETACH DATABASE plain");
  }
}

export const definition = (sql: string): string =>
  sql
    .split("\n")
    .map((l) => l.split("--")[0] ?? "")
    .join(" ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");

function objectsOf(db: Db, schema: string): string {
  return JSON.stringify(
    db
      .all<{ type: string; name: string; sql: string | null }>(`SELECT type, name, sql FROM ${schema}.sqlite_schema`)
      .map((o) => [o.type, o.name, o.sql === null ? null : definition(o.sql)])
      .sort((a, b) => utf8Cmp(JSON.stringify(a), JSON.stringify(b))),
  );
}

function expectedObjects(db: Db, without: readonly string[] = []): string {
  db.exec("ATTACH DATABASE ':memory:' AS expect KEY ''");
  try {
    db.exec(plainSchema().replace(/^CREATE (UNIQUE INDEX|INDEX|TABLE|VIEW|VIRTUAL TABLE) plain\./gm, "CREATE $1 expect."));
    for (const t of without) db.exec(`DROP TABLE expect."${t}"`);
    return objectsOf(db, "expect");
  } finally {
    db.exec("DETACH DATABASE expect");
  }
}

type Span = Record<string, [number, number]>;

interface MergeOptions {
  now?: number;
  check?: (db: Db, schema: string) => void;
}

export function mergeAttached(db: Db, schema = "plain", opts: MergeOptions = {}): MergeReport {
  if (!NAME.test(schema)) throw new RangeError("schema");
  const P = schema;
  const rep: MergeReport = {
    addedMetrics: 0,
    addedSources: 0,
    addedImports: 0,
    erasedImports: 0,
    skippedMetrics: [],
    droppedBlobs: 0,
    neededBlobs: [],
    orphanBlobs: [],
    refusedImports: 0,
    refusedCorrections: 0,
    confirmedReviews: 0,
    refusedRows: 0,
  };
  const now = opts.now ?? Date.now();
  const maxAt = (BigInt(Math.floor(now + MAX_SKEW_MS)) << HLC_SHIFT).toString();
  checkUtf8(db, P);
  return db.tx(() => {
    opts.check?.(db, P);
    db.exec("CREATE TEMP TABLE merge_metric (p INTEGER PRIMARY KEY, l INTEGER NOT NULL)");
    db.exec("CREATE TEMP TABLE merge_source (p INTEGER PRIMARY KEY, l INTEGER NOT NULL)");
    db.exec("CREATE TEMP TABLE merge_import (p INTEGER PRIMARY KEY, l INTEGER NOT NULL)");
    const num = (v: unknown) => Number(v);

    for (const m of db.all<{ id: number; code: string; name: string; unit: string; agg: string }>(
      `SELECT id, code, name, unit, agg FROM ${P}.metric ORDER BY id`,
    )) {
      const local = db.all<{ id: number; unit: string; agg: string }>("SELECT id, unit, agg FROM metric WHERE code = ?", [m.code])[0];
      if (!local) {
        db.exec("INSERT INTO metric (code, name, unit, agg) VALUES (?, ?, ?, ?)", [m.code, m.name, m.unit, m.agg]);
        const id = num((db.all<{ id: number }>("SELECT id FROM metric WHERE code = ?", [m.code])[0] as { id: number }).id);
        db.exec("INSERT INTO merge_metric VALUES (?, ?)", [m.id, id]);
        rep.addedMetrics++;
      } else if (local.agg !== m.agg || (local.unit !== m.unit && !(m.code.startsWith("x:ocr/") && sameUnit(local.unit, m.unit))))
        rep.skippedMetrics.push(m.code);
      else db.exec("INSERT INTO merge_metric VALUES (?, ?)", [m.id, local.id]);
    }
    db.exec(
      `INSERT INTO metric_alias (alias, unit, metric_id)
       SELECT a.alias, a.unit, mm.l FROM ${P}.metric_alias a JOIN merge_metric mm ON mm.p = a.metric_id WHERE true
       ON CONFLICT (alias, unit) DO UPDATE SET metric_id = excluded.metric_id
       WHERE (SELECT code FROM metric WHERE id = excluded.metric_id) < (SELECT code FROM metric WHERE id = metric_alias.metric_id)`,
    );

    for (const s of db.all<{ id: number; connector: string; external_id: string; name: string; priority: number; meta: string | null }>(
      `SELECT id, connector, external_id, name, priority, meta FROM ${P}.source ORDER BY id`,
    )) {
      let local = db.all<{ id: number; name: string; priority: number; meta: string | null }>(
        "SELECT id, name, priority, meta FROM source WHERE connector = ? AND external_id = ?",
        [s.connector, s.external_id],
      )[0];
      if (local) {
        const rm = metaObj(s.meta);
        const lm = metaObj(local.meta);
        const ra = setAtOf(rm);
        const la = setAtOf(lm);
        const cmp =
          ra !== la
            ? ra > la
              ? 1
              : -1
            : utf8Cmp(setByOf(rm), setByOf(lm)) ||
              Math.sign(Number(s.priority) - Number(local.priority)) ||
              utf8Cmp(String(s.name), String(local.name));
        if (cmp > 0 && ra <= BigInt(maxAt)) {
          const next: Record<string, unknown> = { ...lm };
          delete next.set_at;
          delete next.set_by;
          if (rm.set_at !== undefined) next.set_at = rm.set_at;
          if (rm.set_by !== undefined) next.set_by = rm.set_by;
          db.exec("UPDATE source SET name = ?, priority = ?, meta = ? WHERE id = ?", [
            s.name,
            s.priority,
            Object.keys(next).length ? JSON.stringify(next) : null,
            local.id,
          ]);
        }
      } else {
        let meta = s.meta;
        const rm = metaObj(s.meta);
        if (setAtOf(rm) > BigInt(maxAt)) {
          delete rm.set_at;
          delete rm.set_by;
          meta = Object.keys(rm).length ? JSON.stringify(rm) : null;
        }
        db.exec("INSERT INTO source (connector, external_id, name, priority, meta) VALUES (?, ?, ?, ?, ?)", [
          s.connector,
          s.external_id,
          s.name,
          s.priority,
          meta,
        ]);
        local = db.all<{ id: number; name: string; priority: number; meta: string | null }>(
          "SELECT id, name, priority, meta FROM source WHERE connector = ? AND external_id = ?",
          [s.connector, s.external_id],
        )[0] as { id: number; name: string; priority: number; meta: string | null };
        rep.addedSources++;
      }
      db.exec("INSERT INTO merge_source VALUES (?, ?)", [s.id, local.id]);
    }

    const mapMetric = new Map(db.all<{ p: number; l: number }>("SELECT p, l FROM merge_metric").map((r) => [num(r.p), num(r.l)]));
    const mapSource = new Map(db.all<{ p: number; l: number }>("SELECT p, l FROM merge_source").map((r) => [num(r.p), num(r.l)]));
    const translate = (meta: string | null): { meta: Record<string, unknown>; span: Span } => {
      const m = parseMeta(meta);
      const span: Span = {};
      for (const [k, v] of Object.entries(m.span ?? {})) {
        const l = mapMetric.get(Number(k));
        if (l !== undefined) span[l] = v;
      }
      return { meta: { ...m, span }, span };
    };
    const scopes: Scope[] = [];
    const doneBoth: number[] = [];
    const newImports: number[] = [];
    const touched: Array<{ localId: number; sourceId: number; span: Span }> = [];
    const known = (uid: string) => db.all("SELECT 1 FROM import WHERE uid = ?", [uid]).length > 0;
    const plausible = (uid: string, sourceId: number): boolean => {
      if (!PLAIN_UID.test(uid)) return false;
      if (known(uid)) return true;
      const t = uuidTime(uid);
      if (t !== null) return t <= now + MAX_SKEW_MS && uid.length === 36 && uid === uid.toLowerCase();
      const c = db.all<{ connector: string }>("SELECT connector FROM source WHERE id = ?", [sourceId])[0]?.connector;
      return c === "lab" || c === "staff" || c === "room";
    };
    const claim = (blob: string, uid: string, self: number | null): boolean => {
      const h = db.all<{ id: number; uid: string; status: string }>("SELECT id, uid, status FROM import WHERE blob = ? AND id IS NOT ?", [
        blob,
        self,
      ])[0];
      if (!h) return true;
      if (h.status === "running" || utf8Cmp(uid, h.uid) >= 0) return false;
      db.exec("UPDATE import SET blob = NULL WHERE id = ?", [h.id]);
      return true;
    };
    for (const i of db.all<{
      id: number;
      uid: string;
      source_id: number;
      parser: string;
      blob: string | null;
      status: string;
      meta: string | null;
    }>(`SELECT id, uid, source_id, parser, blob, status, meta FROM ${P}.import WHERE status IN ('done', 'erased', 'review') ORDER BY id`)) {
      if (i.blob !== null && !SHA.test(i.blob)) i.blob = null;
      if (i.status !== "erased") i.meta = withFile(i.meta, i.blob);
      const sourceId = mapSource.get(num(i.source_id));
      if (sourceId === undefined) continue;
      if (!plausible(i.uid, sourceId)) {
        rep.refusedImports++;
        continue;
      }
      const local = db.all<{ id: number; status: string; meta: string | null; source_id: number; blob: string | null }>(
        "SELECT id, status, meta, source_id, blob FROM import WHERE uid = ?",
        [i.uid],
      )[0];
      if (!local) {
        if (i.status === "erased") {
          db.exec(
            `INSERT INTO import (id, uid, source_id, parser, blob, status, meta) VALUES (${NEXT_ID}, ?, ?, ?, NULL, 'erased', NULL)`,
            [i.uid, sourceId, i.parser],
          );
          rep.addedImports++;
          continue;
        }
        let blob = i.blob;
        if (blob && !claim(blob, i.uid, null)) {
          blob = null;
          rep.droppedBlobs++;
        }
        if (i.status === "review") {
          db.exec(`INSERT INTO import (id, uid, source_id, parser, blob, status, meta) VALUES (${NEXT_ID}, ?, ?, ?, ?, 'review', ?)`, [
            i.uid,
            sourceId,
            i.parser,
            blob,
            i.meta,
          ]);
          rep.addedImports++;
          if (blob) rep.neededBlobs.push(blob);
          continue;
        }
        const t = translate(i.meta);
        db.exec(`INSERT INTO import (id, uid, source_id, parser, blob, status, meta) VALUES (${NEXT_ID}, ?, ?, ?, ?, 'done', ?)`, [
          i.uid,
          sourceId,
          i.parser,
          blob,
          JSON.stringify(t.meta),
        ]);
        const id = num((db.all<{ id: number }>("SELECT id FROM import WHERE uid = ?", [i.uid])[0] as { id: number }).id);
        db.exec("INSERT INTO merge_import VALUES (?, ?)", [i.id, id]);
        newImports.push(id);
        touched.push({ localId: id, sourceId, span: t.span });
        rep.addedImports++;
        if (blob) rep.neededBlobs.push(blob);
        continue;
      }
      if ((local.status === "done" || local.status === "review") && i.status === "erased") {
        const r = erase(db, num(local.id), { ...opts, later: true });
        rep.orphanBlobs.push(...r.orphanBlobs);
        rep.erasedImports++;
      } else if (local.status === "review" && i.status === "done") {
        let blob = local.blob;
        if (i.blob && i.blob !== local.blob && claim(i.blob, i.uid, num(local.id))) {
          if (local.blob) rep.orphanBlobs.push(local.blob);
          blob = i.blob;
          rep.neededBlobs.push(blob);
        }
        const t = translate(i.meta);
        const lf = metaObj(local.meta).file;
        if (typeof t.meta.file !== "string" && typeof lf === "string") t.meta.file = lf;
        db.exec(
          `UPDATE import SET status = 'done', parser = ?, blob = NULL, meta = ?, id = (SELECT max(id) + 1 FROM import) WHERE id = ?`,
          [i.parser, JSON.stringify(t.meta), local.id],
        );
        const id = num((db.all<{ id: number }>("SELECT id FROM import WHERE uid = ?", [i.uid])[0] as { id: number }).id);
        if (blob) db.exec("UPDATE import SET blob = ? WHERE id = ?", [blob, id]);
        db.exec("INSERT INTO merge_import VALUES (?, ?)", [i.id, id]);
        newImports.push(id);
        touched.push({ localId: id, sourceId: num(local.source_id), span: t.span });
        rep.confirmedReviews++;
      } else if (local.status === "done" && i.status === "done") {
        db.exec("INSERT INTO merge_import VALUES (?, ?)", [i.id, local.id]);
        const t = translate(i.meta);
        const lm = parseMeta(local.meta);
        const cur: Span = { ...(lm.span ?? {}) };
        for (const [k, [a, b]] of Object.entries(t.span)) {
          const c = cur[k];
          cur[k] = c ? [Math.min(c[0], a), Math.max(c[1], b)] : [a, b];
        }
        lm.span = cur;
        const rf = metaObj(i.meta).file;
        if (typeof lm.file !== "string" && typeof rf === "string") lm.file = rf;
        db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify(lm), local.id]);
        touched.push({ localId: num(local.id), sourceId: num(local.source_id), span: t.span });
        if (i.blob && !local.blob && claim(i.blob, i.uid, num(local.id))) {
          db.exec("UPDATE import SET blob = ? WHERE id = ?", [i.blob, local.id]);
          rep.neededBlobs.push(i.blob);
        }
        doneBoth.push(num(local.id));
      } else if (local.status === "review" && i.status === "review") {
        const lm = metaObj(local.meta);
        const rf = metaObj(i.meta).file;
        if (typeof lm.file !== "string" && typeof rf === "string") {
          lm.file = rf;
          db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify(lm), local.id]);
        }
        if (i.blob && !local.blob && claim(i.blob, i.uid, num(local.id))) {
          db.exec("UPDATE import SET blob = ? WHERE id = ?", [i.blob, local.id]);
          rep.neededBlobs.push(i.blob);
        }
      }
    }

    const displaced = db
      .all<{ id: number }>(
        `SELECT DISTINCT l.import_id AS id
           FROM ${P}.observation o
           JOIN merge_metric mm ON mm.p = o.metric_id
           JOIN merge_source ms ON ms.p = o.source_id
           JOIN merge_import mi ON mi.p = o.import_id
           JOIN source s ON s.id = ms.l AND s.connector = 'manual' AND s.external_id = ''
           JOIN observation l ON l.metric_id = mm.l AND l.start_ms = o.start_ms AND l.source_id = ms.l
          WHERE l.import_id <> mi.l`,
      )
      .map((r) => num(r.id));

    rep.refusedRows = num(
      (
        db.all<{ n: number }>(
          `SELECT (SELECT count(*) FROM ${P}.observation o JOIN merge_import mi ON mi.p = o.import_id
                    LEFT JOIN merge_metric mm ON mm.p = o.metric_id LEFT JOIN metric lm ON lm.id = mm.l
                    WHERE NOT coalesce(${ROW_SHAPE}, 0) OR (lm.agg IS NOT NULL AND NOT coalesce(${valueOk("lm.agg")}, 0)))
                + (SELECT count(*) FROM ${P}.correction c
                    LEFT JOIN merge_metric mm ON mm.p = c.metric_id LEFT JOIN metric lm ON lm.id = mm.l
                    WHERE c.start_ms NOT BETWEEN 0 AND ? OR (lm.agg IS NOT NULL AND NOT ${CORRECTION_OK})) AS n`,
          [MAX_TIME_MS],
        )[0] as { n: number }
      ).n,
    );

    db.exec(
      `INSERT INTO observation (metric_id, start_ms, source_id, end_ms, tz_min, value, import_id, detail)
       SELECT mm.l, o.start_ms, ms.l, o.end_ms, o.tz_min, o.value, mi.l, o.detail
         FROM ${P}.observation o
         JOIN merge_metric mm ON mm.p = o.metric_id
         JOIN metric lm ON lm.id = mm.l
         JOIN merge_source ms ON ms.p = o.source_id
         JOIN merge_import mi ON mi.p = o.import_id
        WHERE ms.l = (SELECT source_id FROM import WHERE id = mi.l)
          AND ${rowOk("lm.agg")}
       ON CONFLICT (metric_id, start_ms, source_id) DO UPDATE SET
         end_ms = excluded.end_ms, tz_min = excluded.tz_min, value = excluded.value, import_id = excluded.import_id, detail = excluded.detail
       WHERE ${OBSERVATION_WINS}`,
    );

    const came = new Map<number, Span>();
    for (const r of db.all<{ l: number; m: number; a: number; b: number }>(
      `SELECT mi.l AS l, mm.l AS m, min(o.start_ms) AS a, max(o.start_ms) AS b
         FROM ${P}.observation o JOIN merge_metric mm ON mm.p = o.metric_id JOIN metric lm ON lm.id = mm.l
         JOIN merge_import mi ON mi.p = o.import_id
        WHERE ${rowOk("lm.agg")}
        GROUP BY 1, 2`,
    )) {
      const span = came.get(num(r.l)) ?? {};
      span[String(num(r.m))] = [num(r.a), num(r.b)];
      came.set(num(r.l), span);
    }
    for (const [id, rows] of came) {
      const sid = num(
        (db.all<{ source_id: number }>("SELECT source_id FROM import WHERE id = ?", [id])[0] as { source_id: number }).source_id,
      );
      for (const [k, [a, b]] of Object.entries(rows)) scopes.push({ metricId: Number(k), sourceId: sid, from: a, to: b });
      const m = parseMeta(db.all<{ meta: string | null }>("SELECT meta FROM import WHERE id = ?", [id])[0]?.meta);
      const span = widen(m.span ?? {}, rows);
      if (span) db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify({ ...m, span }), id]);
    }

    for (const id of displaced) {
      const st = db.all<{ status: string; meta: string | null }>("SELECT status, meta FROM import WHERE id = ?", [id])[0];
      if (st?.status !== "done") continue;
      let rows = 0;
      for (const [k, [a, b]] of Object.entries(parseMeta(st.meta).span ?? {}))
        rows += num(
          (
            db.all<{ n: number }>(
              "SELECT count(*) AS n FROM observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ? AND import_id = ?",
              [Number(k), a, b, id],
            )[0] as { n: number }
          ).n,
        );
      if (rows === 0) {
        rep.orphanBlobs.push(...erase(db, id, opts).orphanBlobs);
        rep.erasedImports++;
      }
    }

    rep.refusedCorrections = num(
      (db.all<{ n: number }>(`SELECT count(*) AS n FROM ${P}.correction WHERE at > CAST(? AS INTEGER)`, [maxAt])[0] as { n: number }).n,
    );
    db.exec(
      `INSERT INTO correction (metric_id, source_id, start_ms, at, value)
       SELECT mm.l, ms.l, c.start_ms, c.at, c.value
         FROM ${P}.correction c
         JOIN merge_metric mm ON mm.p = c.metric_id
         JOIN merge_source ms ON ms.p = c.source_id
         JOIN metric lm ON lm.id = mm.l
        WHERE c.at <= CAST(? AS INTEGER) AND c.start_ms BETWEEN 0 AND ${MAX_TIME_MS} AND ${CORRECTION_OK}
       ON CONFLICT (metric_id, source_id, start_ms) DO UPDATE SET at = excluded.at, value = excluded.value WHERE ${CORRECTION_WINS}`,
      [maxAt],
    );
    for (const r of db.all<{ metric_id: number; source_id: number; start_ms: number }>(
      `SELECT l.metric_id, l.source_id, l.start_ms
         FROM ${P}.correction c
         JOIN merge_metric mm ON mm.p = c.metric_id
         JOIN merge_source ms ON ms.p = c.source_id
         JOIN correction l ON l.metric_id = mm.l AND l.source_id = ms.l AND l.start_ms = c.start_ms
        WHERE l.at = c.at AND l.value IS c.value`,
    ))
      scopes.push({ metricId: num(r.metric_id), sourceId: num(r.source_id), from: num(r.start_ms), to: num(r.start_ms) });

    db.exec(
      `INSERT INTO genotype (import_id, chrom, pos, rsid, genotype)
       SELECT mi.l, g.chrom, g.pos, g.rsid, g.genotype FROM ${P}.genotype g JOIN merge_import mi ON mi.p = g.import_id WHERE true
       ON CONFLICT (import_id, chrom, pos) DO UPDATE SET genotype = excluded.genotype, rsid = excluded.rsid
       WHERE ${GT("excluded.genotype", "genotype.genotype")} OR (excluded.genotype IS genotype.genotype AND ${GT("excluded.rsid", "genotype.rsid")})`,
    );
    for (const id of [...newImports, ...doneBoth]) {
      const win = db.all<{ text: string }>(
        `SELECT t.text FROM ${P}.report_text t JOIN merge_import mi ON mi.p = t.rowid
          WHERE mi.l = ? AND (NOT EXISTS (SELECT 1 FROM report_text WHERE rowid = ?) OR t.text > (SELECT text FROM report_text WHERE rowid = ?))`,
        [id, id, id],
      )[0];
      if (win) {
        db.exec("DELETE FROM report_text WHERE rowid = ?", [id]);
        db.exec("INSERT INTO report_text (rowid, text) VALUES (?, ?)", [id, win.text]);
      }
    }
    for (const id of newImports) {
      const span = touched.find((t) => t.localId === id)?.span ?? {};
      for (const [k, [a, b]] of Object.entries(span)) {
        if (db.all<{ agg: string }>("SELECT agg FROM metric WHERE id = ?", [Number(k)])[0]?.agg !== "none") continue;
        for (const r of db.all<{ value: string }>(
          "SELECT DISTINCT value FROM observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ? AND import_id = ?",
          [Number(k), a, b, id],
        ))
          if (typeof r.value === "string" && SHA.test(r.value)) rep.neededBlobs.push(r.value);
      }
    }

    rep.refusedRows += mergeMeals(db, P);
    mergeChat(db, P, maxAt);
    mergeLibSub(db, P, maxAt);
    mergeSetting(db, P, maxAt);

    for (const t of touched)
      for (const [k, [from, to]] of Object.entries(t.span)) scopes.push({ metricId: Number(k), sourceId: t.sourceId, from, to });
    rebuildDaily(db, [...scopes, ...dropMoved(db, scopes)], opts);
    const rooms = new Set(db.all<{ id: number }>("SELECT id FROM source WHERE connector = 'room'").map((r) => num(r.id)));
    const air = scopes.filter((s) => rooms.has(s.sourceId));
    if (air.length)
      rebuildSleepRange(
        db,
        air.reduce((at, s) => Math.min(at, s.from), Number.POSITIVE_INFINITY) - BED_REACH_MS,
        air.reduce((at, s) => Math.max(at, s.to), 0),
      );

    rep.neededBlobs = [...new Set(rep.neededBlobs)].sort(utf8Cmp);
    rep.orphanBlobs = [...new Set(rep.orphanBlobs)].filter((sha) => !referenced(db, sha));
    rep.skippedMetrics.sort(utf8Cmp);

    db.exec("DROP TABLE merge_metric");
    db.exec("DROP TABLE merge_source");
    db.exec("DROP TABLE merge_import");
    return rep;
  });
}
