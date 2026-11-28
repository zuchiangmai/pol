/* 导入批次与写入（库 3 的阶段 1–6、开发指导 M1 第 4 步），所有通道共用：
     begin(source, parser, blobSha?)  建 import 行，status = running
     write(importId, rows)            一个事务里：换算单位、按 agg 校验、UPSERT（uid 大者胜）、span 并入 import.meta
     finish(importId)                 status = done，重建受影响的 daily
   拒收的行不写入，按原因计数记进 import.meta.rejected。只返回代码，不放界面文字。 */
import { toCanonical } from "../metrics/units.ts";
import { uuidv7 } from "../uuidv7.ts";
import { rebuildDaily, scopesOfImport } from "./daily.ts";
import type { Db, SqlValue } from "./engine.ts";

export class HealthDbError extends Error {
  code: string;
  constructor(code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.name = "HealthDbError";
  }
}

export interface SourceSpec {
  connector: string;
  externalId: string;
  name?: string;
  priority?: number;
  meta?: Record<string, unknown> | null;
}

export interface ObsRow {
  /** metric.code */
  metric: string;
  start_ms: number;
  end_ms?: number | null | undefined;
  tz_min: number;
  value: number | string | null;
  /** 值的印刷单位；缺省按规范单位。只对数值型指标有意义 */
  unit?: string | undefined;
  detail?: Record<string, unknown> | null;
}

export type RejectReason = "metric" | "unit" | "value" | "time";

export interface WriteResult {
  written: number;
  rejected: Partial<Record<RejectReason, number>>;
}

export interface BeginOptions {
  uid?: string;
  /** review：OCR 待审，行不写入，候选放 meta.candidates */
  review?: { candidates: unknown };
}

interface MetricRow {
  id: number;
  code: string;
  unit: string;
  agg: string;
}

interface ImportMeta {
  span?: Record<string, [number, number]>;
  rejected?: Partial<Record<RejectReason, number>>;
  candidates?: unknown;
  [k: string]: unknown;
}

export const parseMeta = (s: string | null | undefined): ImportMeta => (s ? (JSON.parse(s) as ImportMeta) : {});

/** pol (P5): an import's uid, as every device takes it */
export const PLAIN_UID = /^[\x21-\x7e]{1,64}$/;

export function sourceId(db: Db, s: SourceSpec): number {
  const priority = s.priority ?? (s.connector === "manual" ? 0 : 100);
  db.exec(
    "INSERT INTO source (connector, external_id, name, priority, meta) VALUES (?, ?, ?, ?, ?) ON CONFLICT (connector, external_id) DO NOTHING",
    [s.connector, s.externalId, s.name ?? (s.externalId || s.connector), priority, s.meta ? JSON.stringify(s.meta) : null],
  );
  return Number(
    (
      db.all<{ id: number }>("SELECT id FROM source WHERE connector = ? AND external_id = ?", [s.connector, s.externalId])[0] as {
        id: number;
      }
    ).id,
  );
}

const V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const asBig = (uid: string): bigint => BigInt(`0x${uid.replaceAll("-", "")}`);

/** A new import's uid: a UUIDv7 above every UUIDv7 uid already here, as the desktop's write::new_uid makes it */
export function newUid(db: Db, make: () => string = uuidv7): string {
  let floor: bigint | null = null;
  for (const r of db.all<{ uid: string }>("SELECT uid FROM import WHERE length(uid) = 36 AND substr(uid, 15, 1) = '7'")) {
    if (!V7.test(r.uid)) continue;
    const v = asBig(r.uid);
    if (floor === null || v > floor) floor = v;
  }
  const u = make();
  if (floor === null || asBig(u) > floor) return u;
  const h = (floor + 1n).toString(16).padStart(32, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** 建导入批次，返回导入 id 与 uid。同一个文件（blob）只能导入一次。 */
export function begin(
  db: Db,
  source: SourceSpec,
  parser: string,
  blobSha?: string | null,
  opts: BeginOptions = {},
): { importId: number; uid: string } {
  return db.tx(() => {
    if (blobSha && db.all("SELECT 1 FROM import WHERE blob = ?", [blobSha]).length) throw new HealthDbError("blob_dup", blobSha);
    const uid = opts.uid ?? newUid(db);
    /* pol (P5): a uid other devices take: 1–64 printable ASCII characters, no space */
    if (!PLAIN_UID.test(uid)) throw new HealthDbError("bad_uid", uid.slice(0, 80));
    const sid = sourceId(db, source);
    const status = opts.review ? "review" : "running";
    /* pol (R6b): the file an import brought stays in meta.file, wherever the blob later goes */
    const m: Record<string, unknown> = {};
    if (opts.review) m.candidates = opts.review.candidates;
    if (blobSha) m.file = blobSha;
    const meta = Object.keys(m).length ? JSON.stringify(m) : null;
    db.exec("INSERT INTO import (uid, source_id, parser, blob, status, meta) VALUES (?, ?, ?, ?, ?, ?)", [
      uid,
      sid,
      parser,
      blobSha ?? null,
      status,
      meta,
    ]);
    const importId = Number((db.all<{ id: number }>("SELECT id FROM import WHERE uid = ?", [uid])[0] as { id: number }).id);
    return { importId, uid };
  });
}

const UPSERT = `INSERT INTO observation (metric_id, start_ms, source_id, end_ms, tz_min, value, import_id, detail)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (metric_id, start_ms, source_id) DO UPDATE SET
    end_ms = excluded.end_ms, tz_min = excluded.tz_min, value = excluded.value, import_id = excluded.import_id, detail = excluded.detail
  WHERE (SELECT uid FROM import WHERE id = excluded.import_id) >= (SELECT uid FROM import WHERE id = observation.import_id)`;

const isInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n);

/** The latest time a row may have, on every writer and in every merge (merge-fixes R13): 9999-12-29T00:00:00Z, so `to`
    plus the daily padding stays inside year 9999 for SQLite's strftime and JS Date alike */
export const MAX_TIME_MS = 253_402_041_600_000;
const inTime = (n: unknown): n is number => isInt(n) && n >= 0 && n <= MAX_TIME_MS;

/** 校验并换算一行。返回要写的值，或拒收原因。 */
export function checkRow(m: MetricRow, r: ObsRow): { value: number | string | null } | { reject: RejectReason } {
  if (!inTime(r.start_ms) || !isInt(r.tz_min) || r.tz_min < -840 || r.tz_min > 840) return { reject: "time" };
  if (r.end_ms != null && (!inTime(r.end_ms) || r.end_ms < r.start_ms)) return { reject: "time" };
  switch (m.agg) {
    case "interval" /* 只有时段，没有数值 */:
      if (r.end_ms == null || r.end_ms <= r.start_ms) return { reject: "time" };
      return r.value === null ? { value: null } : { reject: "value" };
    case "none" /* 文本或 blob 指针 */:
      return typeof r.value === "string" && r.value.length > 0 ? { value: r.value } : { reject: "value" };
    default: {
      /* instant / cumulative 不许 NULL；level 的 NULL = 从此刻起没有读数 */
      if (r.value === null && m.agg === "level") return { value: null };
      if (typeof r.value !== "number" || !Number.isFinite(r.value)) return { reject: "value" };
      /* 安全范围外的整数（5e18）：库按 INTEGER 存，日聚合的 sum() 会溢出，之后这个点所在的整天都算不出来（审核 C2） */
      if (Number.isInteger(r.value) && !Number.isSafeInteger(r.value)) return { reject: "value" };
      const v = toCanonical(m, r.value, r.unit ?? m.unit);
      if (v === null) return { reject: "unit" };
      if (Number.isInteger(v) && !Number.isSafeInteger(v)) return { reject: "value" };
      return Number.isFinite(v) ? { value: v } : { reject: "value" };
    }
  }
}

export interface WriteOptions {
  /** 把 UPSERT 预编译一次再逐行执行（导入大批量时快 3–5 倍）。默认开；false 走逐行 exec，两条路径结果字节一致（health-engine-bench 测试） */
  prepare?: boolean;
}

/** 一个事务：换算、校验、UPSERT，并把本批的 span 并入 import.meta。 */
export function write(db: Db, importId: number, rows: readonly ObsRow[], opts: WriteOptions = {}): WriteResult {
  return db.tx(() => {
    const imp = db.all<{ source_id: number; status: string; meta: string | null }>(
      "SELECT source_id, status, meta FROM import WHERE id = ?",
      [importId],
    )[0];
    if (!imp) throw new HealthDbError("no_import", String(importId));
    if (imp.status !== "running") throw new HealthDbError("import_state", imp.status);
    const meta = parseMeta(imp.meta);
    const span = meta.span ?? {};
    const rejected = meta.rejected ?? {};
    const metrics = new Map<string, MetricRow | null>();
    let written = 0;
    const result: WriteResult = { written: 0, rejected: {} };
    const reject = (why: RejectReason) => {
      rejected[why] = (rejected[why] ?? 0) + 1;
      result.rejected[why] = (result.rejected[why] ?? 0) + 1;
    };
    const stmt = opts.prepare === false ? null : db.prepare(UPSERT);
    const put = (p: SqlValue[]) => (stmt ? stmt.run(p) : db.exec(UPSERT, p));
    try {
      for (const r of rows) {
        let m = metrics.get(r.metric);
        if (m === undefined) {
          m = db.all<MetricRow>("SELECT id, code, unit, agg FROM metric WHERE code = ?", [r.metric])[0] ?? null;
          metrics.set(r.metric, m);
        }
        if (!m) {
          reject("metric");
          continue;
        }
        const c = checkRow(m, r);
        if ("reject" in c) {
          reject(c.reject);
          continue;
        }
        put([m.id, r.start_ms, imp.source_id, r.end_ms ?? null, r.tz_min, c.value, importId, r.detail ? JSON.stringify(r.detail) : null]);
        const cur = span[m.id];
        span[m.id] = cur ? [Math.min(cur[0], r.start_ms), Math.max(cur[1], r.start_ms)] : [r.start_ms, r.start_ms];
        written++;
      }
    } finally {
      stmt?.finalize();
    }
    meta.span = span;
    if (Object.keys(rejected).length) meta.rejected = rejected;
    db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify(meta), importId]);
    result.written = written;
    return result;
  });
}

/** status = done，重建受影响的 daily。 */
export function finish(db: Db, importId: number, opts: { now?: number } = {}): void {
  db.tx(() => {
    const imp = db.all<{ status: string }>("SELECT status FROM import WHERE id = ?", [importId])[0];
    if (!imp) throw new HealthDbError("no_import", String(importId));
    if (imp.status !== "running") throw new HealthDbError("import_state", imp.status);
    db.exec("UPDATE import SET status = 'done' WHERE id = ?", [importId]);
    rebuildDaily(db, scopesOfImport(db, importId), opts);
  });
}
