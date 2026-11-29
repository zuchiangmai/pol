/* 合并（库 5.3，不覆盖；开发指导 M1 第 11 步）：把另一个库的数据并进来。
   对端是一份明文库，已经 ATTACH 成 plain。明文库怎么得到：加密库上 VACUUM INTO 的目标仍是加密的（原型已证实），
   所以用 exportPlain：ATTACH 一个空文件 KEY ''，在里面建同样的表，再按表拷贝。
   全局身份：指标 metric.code、来源 (connector, external_id)、导入 import.uid。本地整数 id 一律翻译，不直接复制。
   规则：合并 done / erased / review 的导入；观测按 import.uid 大者胜；更正按 at 大者胜（全程在 SQL 里比较，不经 JS 数字）；
         erased 墓碑对本地同 uid 的导入执行同样的删除，本地没有的也记下墓碑，免得旧的 done 副本以后又把数据带回来；
         本地已 erased 的导入，对端同 uid 是 done 也不复活。
   ATTACH / DETACH 不能在事务里，由 mergeFrom 在事务外做；mergeAttached 自己开事务。
   pol: with LAN sync this merge runs again and again between every pair of devices, so it follows the rules agreed
   with the desktop app (the health repo's docs/merge-fixes.md v3, R1–R8 and G1–G4, plus the desktop's own guards):
   merging in any order, any number of times, leaves every device with the same rows. */

import { sameUnit } from "../ocr/unit.ts";
import { uuidTimeStrict } from "./batches.ts";
import { CORRECTION_WINS } from "./correction.ts";
import { rebuildDaily, type Scope } from "./daily.ts";
import type { Db } from "./engine.ts";
import { erase, referenced } from "./erase.ts";
import { HLC_SHIFT } from "./hlc.ts";
import { SCHEMA_SQL } from "./open.ts";
import { HealthDbError, MAX_TIME_MS, PLAIN_UID, parseMeta } from "./write.ts";

const NAME = /^[a-z][a-z0-9_]*$/;

/** Clock skew tolerated between devices (the desktop's MAX_SKEW_MS): later corrections, uids and source edits are refused */
export const MAX_SKEW_MS = 86_400_000;
const NEXT_ID = "(SELECT coalesce(max(id), 0) + 1 FROM import)";
const SHA = /^[0-9a-f]{64}$/;
/** R13: a pack row's times within the writers' bound (write.ts MAX_TIME_MS) */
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

/** A remote import's meta as it may arrive (R6b v6): meta.file if a sha, else the blob if a sha, else none */
function withFile(meta: string | null, blob: string | null): string | null {
  const m = metaObj(meta);
  const had = "file" in m;
  if (had && !(typeof m.file === "string" && SHA.test(m.file))) delete m.file;
  if (!("file" in m) && blob !== null) m.file = blob;
  if (!had && !("file" in m)) return meta;
  return Object.keys(m).length ? JSON.stringify(m) : null;
}

const utf8 = new TextEncoder();
/** Strings in UTF-8 byte order, as SQLite's BINARY collation and Rust compare them */
export function byteCmp(a: string, b: string): number {
  const x = utf8.encode(a);
  const y = utf8.encode(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number);
  return x.length - y.length;
}

/** a beats b where a NULL loses to any value (a plain `>` is NULL there) */
const GT = (a: string, b: string) => `((${b} IS NULL AND ${a} IS NOT NULL) OR ${a} > ${b})`;
const U_NEW = "(SELECT uid FROM import WHERE id = excluded.import_id)";
const U_OLD = "(SELECT uid FROM import WHERE id = observation.import_id)";
/** R1: a larger uid wins; the same import on both sides is decided by the row's value, so neither side takes the other's */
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

/** Connector defaults for a source's priority, shared with the desktop (R3) */
export const defaultPriority = (connector: string): number => (connector === "manual" ? 0 : connector === "derived" ? 1000 : 100);

const I64_MAX = (1n << 63n) - 1n;
/** meta.set_at of a source: an HLC as a decimal string that fits in i64 (G5); 0 when absent or anything else */
export function setAtOf(meta: Record<string, unknown>): bigint {
  const v = meta.set_at;
  if (typeof v !== "string" || !/^(0|[1-9][0-9]*)$/.test(v) || v.length > 19) return 0n;
  const n = BigInt(v);
  return n <= I64_MAX ? n : 0n;
}
const setByOf = (meta: Record<string, unknown>): string => (typeof meta.set_by === "string" ? meta.set_by : "");
export const metaObj = (s: string | null): Record<string, unknown> => {
  try {
    const v = s ? (JSON.parse(s) as unknown) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/**
 * One-time upgrades for merging, each once per database (PRAGMA user_version):
 * 1. R3: a source whose priority is not its connector's default and carries no set_at gets set_at = now, so a choice
 *    made before sync is not reverted by another device's default.
 * 2. R6b: an import holding a file and no meta.file gets meta.file = its blob. R10: every import's span covers the rows
 *    it holds (rows outside it, left by an older merge, made erase fail).
 */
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
    if (v < 2) db.exec("PRAGMA user_version = 2");
  });
}

/** `span` widened to cover `rows`; null when it already does */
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

/** R11: every text value in the attached pack is valid UTF-8, or the whole pack is refused (before any transaction) */
function checkUtf8(db: Db, P: string): void {
  for (const t of ["metric", "metric_alias", "source", "import", "observation", "correction", "genotype", "report_text"]) {
    const cols = db.all<{ name: string }>(`PRAGMA ${P}.table_info("${t}")`).map((c) => String(c.name));
    if (!cols.length) continue;
    const bad = cols.map((c) => `(typeof("${c}") = 'text' AND NOT utf8_ok(CAST("${c}" AS BLOB)))`).join(" OR ");
    if (db.all(`SELECT 1 FROM ${P}."${t}" WHERE ${bad} LIMIT 1`).length)
      throw new HealthDbError("backup_db", `${t}: text that is not UTF-8`);
  }
}

export interface MergeReport {
  /** 本地新增的指标、来源、导入数 */
  addedMetrics: number;
  addedSources: number;
  addedImports: number;
  /** 本地被对端的墓碑擦除的导入数 */
  erasedImports: number;
  /** 对端有、但 unit 或 agg 和本地同 code 的指标对不上，整个指标的行都没合并 */
  skippedMetrics: string[];
  /** 新增导入里，对端的 blob 与本地另一个导入的 blob 相同（两台设备各自导入了同一个文件）：这个导入不带 blob */
  droppedBlobs: number;
  /** 新增导入需要的 blob（导入的 blob 和 agg = none 的指针值），调用方对照本地文件补缺的 */
  neededBlobs: string[];
  /** 被擦除而不再有引用的 blob，可以删文件 */
  orphanBlobs: string[];
  /** pol: imports whose uid is not plausible (a UUIDv7 from the future, or not one on a source that isn't lab, staff or room) */
  refusedImports: number;
  /** pol: corrections from more than MAX_SKEW_MS in the future */
  refusedCorrections: number;
  /** pol: reviews still pending here that the other side has confirmed, now confirmed here too (R2) */
  confirmedReviews: number;
  /** Rows skipped for a time, offset or value the writers would refuse (R13, R14), and corrections skipped for a time outside 0..=MAX_TIME_MS or a value putCorrection would refuse (R15) */
  refusedRows: number;
}

const TABLES = ["metric", "metric_alias", "source", "import", "observation", "correction", "genotype"] as const;

/** The schema's statements with every object created in schema `plain` */
export const plainSchema = (): string =>
  SCHEMA_SQL.replace(/^PRAGMA .*$/gm, "").replace(/^CREATE (UNIQUE INDEX|INDEX|TABLE|VIEW|VIRTUAL TABLE) (\w+)/gm, "CREATE $1 plain.$2");

/** 把本库导出成一份明文库文件（走 ATTACH … KEY ''，加密库上也一样）。不能在事务里调用。 */
export function exportPlain(db: Db, path: string): void {
  db.exec("ATTACH DATABASE ? AS plain KEY ''", [path]);
  try {
    db.tx(() => {
      db.exec(plainSchema());
      for (const t of TABLES) db.exec(`INSERT INTO plain."${t}" SELECT * FROM main."${t}"`);
      db.exec("INSERT INTO plain.report_text (rowid, text) SELECT rowid, text FROM main.report_text");
    });
  } finally {
    db.exec("DETACH DATABASE plain");
  }
}

/** 把一个明文库文件合并进来：ATTACH、合并、DETACH。不能在事务里调用。
    pol: the file is untrusted (a backup, a sync pack), so it is checked first, as the desktop's merge_from_checked:
    attached with trusted_schema off, quick_check passes, and its objects are exactly the schema's (by type, name
    and definition, comments and whitespace aside), else backup_db */
export function mergeFrom(db: Db, path: string, opts: MergeOptions = {}): MergeReport {
  db.exec("PRAGMA trusted_schema = OFF");
  db.exec("ATTACH DATABASE ? AS plain KEY ''", [path]);
  try {
    const ok = db.all<{ quick_check: string }>("PRAGMA plain.quick_check");
    if (ok.length !== 1 || ok[0]?.quick_check !== "ok" || objectsOf(db, "plain") !== expectedObjects(db))
      throw new HealthDbError("backup_db", "not a health database");
    return mergeAttached(db, "plain", opts);
  } finally {
    db.exec("DETACH DATABASE plain");
  }
}

/** SQL without `--` comments, with whitespace collapsed (the schema has no `--` inside string literals) */
export const definition = (sql: string): string =>
  sql
    .split("\n")
    .map((l) => l.split("--")[0] ?? "")
    .join(" ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");

/** (type, name, definition) of every object in a schema, sorted, as one string to compare */
function objectsOf(db: Db, schema: string): string {
  return JSON.stringify(
    db
      .all<{ type: string; name: string; sql: string | null }>(`SELECT type, name, sql FROM ${schema}.sqlite_schema`)
      .map((o) => [o.type, o.name, o.sql === null ? null : definition(o.sql)])
      .sort((a, b) => byteCmp(JSON.stringify(a), JSON.stringify(b))),
  );
}

/** The objects a database made from the schema has: the schema run once into an empty in-memory database */
function expectedObjects(db: Db): string {
  db.exec("ATTACH DATABASE ':memory:' AS expect KEY ''");
  try {
    db.exec(plainSchema().replace(/^CREATE (UNIQUE INDEX|INDEX|TABLE|VIEW|VIRTUAL TABLE) plain\./gm, "CREATE $1 expect."));
    return objectsOf(db, "expect");
  } finally {
    db.exec("DETACH DATABASE expect");
  }
}

type Span = Record<string, [number, number]>;

export interface MergeOptions {
  now?: number;
  /** pol: run inside the merge's transaction before anything is merged (LAN sync's pack check); a throw leaves
      nothing merged */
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

    /* 1. 指标：按 code 对 */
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
        /* 用户建的 x:ocr 指标，单位按印的写法存（mmol/L 和 mmol/l 是同一个代码）：写法不同但同一个单位就照常对上（数据流分析 2026-11-16） */
        rep.skippedMetrics.push(m.code);
      else db.exec("INSERT INTO merge_metric VALUES (?, ?)", [m.id, local.id]);
    }
    /* G3: one (alias, unit) mapped to two measures on two devices: the smaller metric code wins, on both */
    db.exec(
      `INSERT INTO metric_alias (alias, unit, metric_id)
       SELECT a.alias, a.unit, mm.l FROM ${P}.metric_alias a JOIN merge_metric mm ON mm.p = a.metric_id WHERE true
       ON CONFLICT (alias, unit) DO UPDATE SET metric_id = excluded.metric_id
       WHERE (SELECT code FROM metric WHERE id = excluded.metric_id) < (SELECT code FROM metric WHERE id = metric_alias.metric_id)`,
    );

    /* 2. 来源：按 (connector, external_id) 对。两边都有的（R3）：(set_at, set_by, priority, name) 大的一边的名字和优先级胜；
          set_at 在 MAX_SKEW_MS 以后的不算数 */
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
            : byteCmp(setByOf(rm), setByOf(lm)) ||
              Math.sign(Number(s.priority) - Number(local.priority)) ||
              byteCmp(String(s.name), String(local.name));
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
        /* a stamp from the future would let a later HLC here run ahead: the new source comes in unstamped (R3, G1) */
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

    /* 3. 导入：按 uid 对，只看 done / erased */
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
    /* imports on both sides already done here: their full text is decided by R1 below */
    const doneBoth: number[] = [];
    const newImports: number[] = [];
    const touched: Array<{ localId: number; sourceId: number; span: Span }> = [];
    const known = (uid: string) => db.all("SELECT 1 FROM import WHERE uid = ?", [uid]).length > 0;
    /* P1 (the desktop's plausible_uid): a larger uid wins rows, so a crafted backup could take every row with uid "zzzz".
       Taken: a uid known here; else a UUIDv7 not from the future, written hyphenated in lower case; else, on a lab,
       staff or room source, any uid (signed results are ingested under their own id) */
    const plausible = (uid: string, sourceId: number): boolean => {
      /* P5 first, so a bad uid already stored here can't pass either */
      if (!PLAIN_UID.test(uid)) return false;
      if (known(uid)) return true;
      const t = uuidTimeStrict(uid);
      if (t !== null) return t <= now + MAX_SKEW_MS && uid.length === 36 && uid === uid.toLowerCase();
      const c = db.all<{ connector: string }>("SELECT connector FROM source WHERE id = ?", [sourceId])[0]?.connector;
      return c === "lab" || c === "staff" || c === "room";
    };
    /* R6: a file has one owner, the non-erased import with the smallest uid among those that brought it. True when
       `uid` may hold `blob` (another holder with a larger uid lets it go first, for the unique index) */
    const claim = (blob: string, uid: string, self: number | null): boolean => {
      const h = db.all<{ id: number; uid: string; status: string }>("SELECT id, uid, status FROM import WHERE blob = ? AND id IS NOT ?", [
        blob,
        self,
      ])[0];
      if (!h) return true;
      /* R6c: a running import keeps its file while it is written */
      if (h.status === "running" || byteCmp(uid, h.uid) >= 0) return false;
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
      /* P5: a blob that isn't a sha arrives as NULL */
      if (i.blob !== null && !SHA.test(i.blob)) i.blob = null;
      /* R6b (v6), one place for every path: the file the import brought is its meta.file when that is a sha, else its
         blob (packs from before R6b carry none); a meta.file that isn't a sha is dropped from what is copied */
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
        /* 待审的（OCR 候选还没确认）：「无损导出导入」要带上，不然换手机时没确认的就没了。它没有观测行，候选（按全局指标代码写的）原样在 meta 里；
           确认之前对所有查询不可见（库不变式 6），所以不进 newImports / touched（没有 daily 要重建） */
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
      /* 本地还在待确认、对方已丢弃（或确认后擦除）：这边也擦掉，不然一台设备上丢弃的在另一台还挂着（数据流分析 2026-11-16） */
      if ((local.status === "done" || local.status === "review") && i.status === "erased") {
        const r = erase(db, num(local.id), opts);
        rep.orphanBlobs.push(...r.orphanBlobs);
        rep.erasedImports++;
      } else if (local.status === "review" && i.status === "done") {
        /* R2: confirmed there, still pending here: it becomes the other side's import, renumbered as confirmReview does,
           and its rows, genotypes and full text come in as for a new import. A NULL there never clears the file here */
        let blob = local.blob;
        if (i.blob && i.blob !== local.blob && claim(i.blob, i.uid, num(local.id))) {
          if (local.blob) rep.orphanBlobs.push(local.blob);
          blob = i.blob;
          rep.neededBlobs.push(blob);
        }
        const t = translate(i.meta);
        /* R6b: the other side's meta, keeping this side's meta.file when that one has none */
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
        /* 同一个导入：行照常按规则并，span 取并集（R8：本地的 span 本来就是本地的指标 id，不再翻译） */
        db.exec("INSERT INTO merge_import VALUES (?, ?)", [i.id, local.id]);
        const t = translate(i.meta);
        const lm = parseMeta(local.meta);
        const cur: Span = { ...(lm.span ?? {}) };
        for (const [k, [a, b]] of Object.entries(t.span)) {
          const c = cur[k];
          cur[k] = c ? [Math.min(c[0], a), Math.max(c[1], b)] : [a, b];
        }
        lm.span = cur;
        /* R6b: meta.file from the other side when this one has none */
        const rf = metaObj(i.meta).file;
        if (typeof lm.file !== "string" && typeof rf === "string") lm.file = rf;
        db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify(lm), local.id]);
        touched.push({ localId: num(local.id), sourceId: num(local.source_id), span: t.span });
        /* R6: the file there and not here: this import takes it, unless an import with a smaller uid holds it */
        if (i.blob && !local.blob && claim(i.blob, i.uid, num(local.id))) {
          db.exec("UPDATE import SET blob = ? WHERE id = ?", [i.blob, local.id]);
          rep.neededBlobs.push(i.blob);
        }
        doneBoth.push(num(local.id));
      } else if (local.status === "review" && i.status === "review") {
        /* R6b: both pending: meta.file from the other side when this one has none, and its file under R6 */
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
      /* 本地已 erased：保持（墓碑总是胜）；本地 running / failed：不碰 */
    }

    /* R7b: the manual imports here that hold a point the other side brings; one left with no rows below is erased */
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

    /* 4. 观测：翻译 id，uid 大者胜；同一个导入两边的行按值定（R1，只在合并里；本地写入仍是 >=）。
          R9：行的来源要和它的导入的来源是同一个 */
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

    /* R10: each merged import's span covers the rows that came with it (rows that lost included: a wider span is
       harmless, a row outside it can't be erased or exported) */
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
      /* the days of those rows are built again too, also where they lie outside the span the other side sent */
      const sid = num(
        (db.all<{ source_id: number }>("SELECT source_id FROM import WHERE id = ?", [id])[0] as { source_id: number }).source_id,
      );
      for (const [k, [a, b]] of Object.entries(rows)) scopes.push({ metricId: Number(k), sourceId: sid, from: a, to: b });
      const m = parseMeta(db.all<{ meta: string | null }>("SELECT meta FROM import WHERE id = ?", [id])[0]?.meta);
      const span = widen(m.span ?? {}, rows);
      if (span) db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify({ ...m, span }), id]);
    }

    /* R7b: a manual import that held rows before and holds none now is erased, so its tombstone travels */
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

    /* 5. 更正：at 大者胜，at 相同比值（规则在 correction.ts 的 CORRECTION_WINS）。G1：at 在 MAX_SKEW_MS 以后的不收，
          不然它会一直胜过之后本地的每一次更正 */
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
    /* R5: the days of every point a merged correction now decides are built again */
    for (const r of db.all<{ metric_id: number; source_id: number; start_ms: number }>(
      `SELECT l.metric_id, l.source_id, l.start_ms
         FROM ${P}.correction c
         JOIN merge_metric mm ON mm.p = c.metric_id
         JOIN merge_source ms ON ms.p = c.source_id
         JOIN correction l ON l.metric_id = mm.l AND l.source_id = ms.l AND l.start_ms = c.start_ms
        WHERE l.at = c.at AND l.value IS c.value`,
    ))
      scopes.push({ metricId: num(r.metric_id), sourceId: num(r.source_id), from: num(r.start_ms), to: num(r.start_ms) });

    /* 6. 基因型和全文（rowid 翻成本地的导入 id）。同一个导入两边都有时按值定（R1）：基因型大者胜，全文本地没有就补上、两边都有时字节序大者胜 */
    db.exec(
      `INSERT INTO genotype (import_id, chrom, pos, rsid, genotype)
       SELECT mi.l, g.chrom, g.pos, g.rsid, g.genotype FROM ${P}.genotype g JOIN merge_import mi ON mi.p = g.import_id WHERE true
       ON CONFLICT (import_id, chrom, pos) DO UPDATE SET genotype = excluded.genotype, rsid = excluded.rsid
       WHERE ${GT("excluded.genotype", "genotype.genotype")} OR (excluded.genotype IS genotype.genotype AND ${GT("excluded.rsid", "genotype.rsid")})`,
    );
    for (const id of [...newImports, ...doneBoth]) {
      /* report_text is FTS5: a text that wins replaces the local one by DELETE then INSERT */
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
      /* 波形块指针要的文件 */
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

    /* 7. 重建受影响的 daily（擦除的部分 erase 自己已经重建） */
    for (const t of touched)
      for (const [k, [from, to]] of Object.entries(t.span)) scopes.push({ metricId: Number(k), sourceId: t.sourceId, from, to });
    rebuildDaily(db, scopes, opts);

    /* P2, P3, R4: as the desktop reports them. Erase (step 3) judged orphans before later steps added rows: a file
       referenced again stays */
    rep.neededBlobs = [...new Set(rep.neededBlobs)].sort(byteCmp);
    rep.orphanBlobs = [...new Set(rep.orphanBlobs)].filter((sha) => !referenced(db, sha));
    rep.skippedMetrics.sort(byteCmp);

    db.exec("DROP TABLE merge_metric");
    db.exec("DROP TABLE merge_source");
    db.exec("DROP TABLE merge_import");
    return rep;
  });
}
