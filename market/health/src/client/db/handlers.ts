/* db.worker 里跑的处理函数：全是对 Db 的纯函数，worker 只负责接线（所以能在 Node 里用 node:sqlite 直接测）。
   界面读只经 v_observation（开发指导 M1 第 3 步）；写只在这里发生。返回的都是能经 postMessage 复制的普通数据。
   不放界面文字：只返回代码和数据。 */

import type { ExportRow } from "../export-csv.ts";
import { batchesOf, eraseBatch, eraseConnector, previewBatch, sourceSummaries } from "../lib/health/db/batches.ts";
import type { Db } from "../lib/health/db/engine.ts";
import { erase, recoverCrashed } from "../lib/health/db/erase.ts";
import { type IngestOutcome, ingestResult, type ResultCandidates } from "../lib/health/db/ingest.ts";
import { editManual, enterManual, type ManualEntry, type ManualKey, removeManual } from "../lib/health/db/manual.ts";
import { exportPlain, type MergeReport, mergeFrom, upgradeForMerge } from "../lib/health/db/merge.ts";
import {
  createMetrics,
  ingestOcr,
  learnAliases,
  type NewMetric,
  type OcrCandidates,
  type OcrInput,
  userMetrics,
} from "../lib/health/db/ocr.ts";
import { initDb, pragmas } from "../lib/health/db/open.ts";
import { confirmReview } from "../lib/health/db/review.ts";
import type { Cursor } from "../lib/health/db/subset.ts";
import { type Inventory, inventory, nextAt } from "../lib/health/db/sync.ts";
import { exportJob, type Job, type PackCheck, packCheck } from "../lib/health/db/sync-pack.ts";
import { begin, finish, HealthDbError, type ObsRow, parseMeta, write } from "../lib/health/db/write.ts";
import { AppleFormatError, type AppleRow, createAppleParser } from "../lib/health/import/apple.ts";
import { entryChunks, listEntries, mainXml, ZipError } from "../lib/health/import/zip.ts";
import { seedMetrics } from "../lib/health/metrics/catalog.ts";
import { allowedUnits } from "../lib/health/metrics/units.ts";
import { sameUnit } from "../lib/health/ocr/unit.ts";

/** 明文库文件的读写：worker 里是 OPFS 的 sahpool，测试里是临时目录。path 给出 SQLite 能 ATTACH 的路径 */
export interface PlainFiles {
  path(name: string): string;
  /** 导出、导入前调：给文件腾出位置（sahpool 的容量是预先划好的） */
  prepare?(): void | Promise<void>;
  write(path: string, bytes: Uint8Array): void | Promise<void>;
  read(path: string): Uint8Array | Promise<Uint8Array>;
  remove(path: string): void | Promise<void>;
}

export interface HandlerEnv {
  files?: PlainFiles;
  now?: () => number;
  /** 长操作（导入 Apple 健康）的进度：worker 转成 {evt: "progress"} 发给页面 */
  progress?: (p: { op: string; done: number; total: number }) => void;
}

export interface AppleImportResult {
  /** 写入（含覆盖）的条数；added：库里新增的行数 */
  written: number;
  added: number;
  rejected: Partial<Record<string, number>>;
  /** 看到的记录、不导入的、坏了的条数；来源（设备）个数 */
  records: number;
  skipped: number;
  broken: number;
  /** Records the native client wrote into Apple Health (source PhysiMind), not imported */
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
  /** staff: 的录入人（身份号），其余没有 */
  by?: string;
  /** 带比较符的值（<0.5）：显示时要带上，不当成精确值 */
  cmp?: "<" | ">" | "<=" | ">=";
  /** pol: for an entry made by hand, the value and unit as typed (detail.raw), to open it for a change */
  raw?: { value: number | string; unit?: string };
}

/** 一次身体成分测量（seca mBCA Pro）：同一检测室设备、同一时刻、带 x:seca/ 指标的那一组值 */
export interface BodyScan {
  start_ms: number;
  tz_min: number;
  /** 检测室设备 id */
  device: string;
  /** 指标码 -> 值（已套用更正，规范单位） */
  values: Record<string, number | string | null>;
}

/** pol: one ForceDecks jump: the x:fd/<test>/ values one lab device saved at one moment (fd-model.ts groups them into times on the plates) */
export interface FdTrial {
  start_ms: number;
  tz_min: number;
  /** 检测室设备 id */
  device: string;
  /** The test, lower case: the code's middle part (cmj) */
  test: string;
  values: Record<string, number | string | null>;
}

export interface MetricHit {
  code: string;
  name: string;
  unit: string;
  agg: string;
  /** 可选的单位，规范单位在最前；只有一个就不必选 */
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

/** 新库建表灌目录；已有的库补外键、补新指标，再清崩溃残留。返回要删的文件（现在没有原始文件，总是空） */
/** SQLite's own quick check of the file's structure, before anything is written to it: the problems it names, none when it is sound. */
export function quickCheck(db: Db): string[] {
  try {
    const rows = db.all<Record<string, unknown>>("PRAGMA quick_check(5)");
    const lines = rows.map((r) => String(Object.values(r)[0]));
    return lines.length === 1 && lines[0] === "ok" ? [] : lines;
  } catch (e) {
    // A file too broken to be read through comes back as an error rather than as rows.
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
  return recoverCrashed(db, env);
}

const num = (v: unknown): number => Number(v);

/** 刪失值的比较符（<0.5 的 <）：写在 detail.comparator */
function comparatorOf(detail: unknown): "<" | ">" | "<=" | ">=" | undefined {
  if (typeof detail !== "string") return undefined;
  try {
    const c = (JSON.parse(detail) as { comparator?: unknown }).comparator;
    return c === "<" || c === ">" || c === "<=" || c === ">=" ? c : undefined;
  } catch {
    return undefined;
  }
}

/** pol: the value and unit an entry made by hand was typed with (manual.ts writes them to detail.raw) */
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

/** LIKE 的通配符转义 */
const like = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function createHandlers(db: Db, env: HandlerEnv = {}) {
  const now = () => env.now?.() ?? Date.now();

  return {
    /** 每个指标最近的一条（已套用更正）。同一时刻有几个来源时取优先级高的（priority 小者） */
    latest(): LatestRow[] {
      const out: LatestRow[] = [];
      const top = db.prepare("SELECT max(start_ms) AS ms FROM v_observation WHERE metric_id = ?");
      const pick = db.prepare(
        `SELECT m.code, m.name, m.unit, m.agg, o.start_ms, o.end_ms, o.tz_min, o.value, o.corrected,
                s.connector, s.external_id, s.name AS source_name, i.meta AS import_meta, o.detail
           FROM v_observation o
           JOIN metric m ON m.id = o.metric_id
           JOIN source s ON s.id = o.source_id
           JOIN import i ON i.id = o.import_id
          WHERE o.metric_id = ? AND o.start_ms = ?
          ORDER BY s.priority, o.source_id LIMIT 1`,
      );
      try {
        for (const id of db.all<{ id: number }>("SELECT id FROM metric").map((r) => num(r.id))) {
          const ms = top.all<{ ms: number | null }>([id])[0]?.ms;
          if (ms === null || ms === undefined) continue;
          const r = pick.all<Record<string, any>>([id, ms])[0];
          if (!r) continue;
          const by = r.connector === "staff" ? (parseMeta(r.import_meta) as { by?: string }).by : undefined;
          const cmp = comparatorOf(r.detail);
          const raw = r.connector === "manual" && !r.corrected ? rawOf(r.detail) : undefined;
          out.push({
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
            /* 更正过的值：原来的比较符不再算数 */
            ...(cmp && !r.corrected ? { cmp } : {}),
            ...(raw ? { raw } : {}),
          });
        }
      } finally {
        top.finalize();
        pick.finalize();
      }
      return out;
    },

    /** 身体成分测量（seca mBCA Pro），最新的在前 */
    bodyScans(): BodyScan[] {
      const rows = db.all<{
        source_id: number;
        start_ms: number;
        tz_min: number;
        device: string;
        code: string;
        value: number | string | null;
      }>(
        `SELECT o.source_id, o.start_ms, o.tz_min, s.external_id AS device, m.code, o.value
           FROM v_observation o
           JOIN metric m ON m.id = o.metric_id
           JOIN source s ON s.id = o.source_id
          WHERE s.connector = 'lab'
            AND (o.source_id, o.start_ms) IN (
                  SELECT o2.source_id, o2.start_ms FROM v_observation o2 JOIN metric m2 ON m2.id = o2.metric_id
                   WHERE m2.code LIKE 'x:seca/%')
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
        const v = r.value as unknown;
        scan.values[r.code] = typeof v === "bigint" ? Number(v) : (v as number | string | null);
      }
      return out;
    },

    /** pol: ForceDecks jumps, newest first */
    fdTrials(): FdTrial[] {
      const rows = db.all<{
        source_id: number;
        start_ms: number;
        tz_min: number;
        device: string;
        code: string;
        value: number | string | null;
      }>(
        `SELECT o.source_id, o.start_ms, o.tz_min, s.external_id AS device, m.code, o.value
           FROM v_observation o
           JOIN metric m ON m.id = o.metric_id
           JOIN source s ON s.id = o.source_id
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
          tr = { start_ms: num(r.start_ms), tz_min: num(r.tz_min), device: r.device, test, values: {} };
          at.set(key, tr);
          out.push(tr);
        }
        const v: unknown = r.value;
        tr.values[r.code] = typeof v === "bigint" ? Number(v) : (v as number | string | null);
      }
      return out;
    },

    /** 搜指标：代码或名称里有这几个字（不分大小写），或别名命中。manual 为真时只给能手填的（瞬时值和累计值） */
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

    /** 按代码取指标（待审里认得的那几行用）：没有的不在结果里 */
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

    /** 手动填写：一批一个导入（write.ts 的 enterManual）。多单位没选单位抛 unit_required */
    enterManual(a: { entries: ManualEntry[] }) {
      const r = enterManual(db, a.entries, { now: now() });
      return { written: r.written, rejected: r.rejected };
    },

    /** pol: an entry made by hand, changed (manual.ts editManual). A value the database refuses throws rejected and changes nothing */
    editManual(a: { key: ManualKey; entry: ManualEntry }) {
      const r = editManual(db, a.key, a.entry, { now: now() });
      return { written: r.written };
    },

    /** pol: an entry made by hand, deleted (manual.ts removeManual) */
    removeManual(a: { key: ManualKey }) {
      removeManual(db, a.key, { now: now() });
      return {};
    },

    /** 收到的结果入库（inbox.ts 的 ingest 经它进来）。plain 不落盘：原始文件（import.blob）还没有，见 store/blobs 的待定 */
    ingest(a: { doc: Record<string, unknown> }): IngestOutcome {
      return ingestResult(db, a.doc, { now: now() });
    },

    /** 给外部分析的导出（export-csv.ts）：from 起已确认的观测（套用更正），只带要写进文件的字段。
        detail 不原样转出（里面有 WHOOP 记录号、睡眠屋实体名、手动录入的原始输入、化验单原文），只挑比较符、印的参考范围和高低；
        来源只给类型（connector），不给 external_id（设备编号、WHOOP 用户号）、不给录入人 */
    exportRows(a: { from: number }): ExportRow[] {
      const rows = db.all<Record<string, any>>(
        `SELECT m.code, m.name, m.unit, m.agg, o.start_ms, o.end_ms, o.tz_min, o.value, o.corrected, s.connector, o.detail
           FROM v_observation o
           JOIN metric m ON m.id = o.metric_id
           JOIN source s ON s.id = o.source_id
           JOIN import i ON i.id = o.import_id
          WHERE i.status = 'done' AND o.start_ms >= ?
          ORDER BY o.start_ms, m.code`,
        [a.from],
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

    /** Apple 健康的导出（iPhone「健康」→ 导出所有健康数据得到的 zip）：读中央目录、只解压主 XML、边读边写，不把整个文件放进内存。
        每台设备一个来源、一个导入批次；累计量按 15 分钟合计（lib/health/import/apple.ts）。原始文件不存（和 Whoop 一样，要重新解读时再导一次）。
        同一份或更新的导出再导一次：键相同的覆盖，不多出行。中途出错、页面关了：整个事务退回，库里不留半截，旧数据不动 */
    async importApple(a: { file: Blob }): Promise<AppleImportResult> {
      const read = async (pos: number, len: number) => new Uint8Array(await a.file.slice(pos, pos + len).arrayBuffer());
      let entries: Awaited<ReturnType<typeof listEntries>>;
      try {
        entries = await listEntries(read, a.file.size);
      } catch (e) {
        /* 只有 zip 本身不对才是「不是 Apple 健康的导出」；读不了文件（iCloud 里还没下载下来）是导入失败 */
        if (e instanceof ZipError) throw new HealthDbError("not_apple");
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
      /* 整个导入一个事务：分批写的时候会盖掉旧导入的同一行（行归到这次导入），中途出错或页面关了要整个退回，
         不能按导入批次删（那会把被盖掉的旧数据一起删掉，审核 2026-11-18）。没提交的事务下次开库自动回滚 */
      try {
        await db.txAsync(async () => {
          for await (const chunk of entryChunks(read, main, 64 * 1024, (done) => env.progress?.({ op: "apple", done, total: main.csize })))
            parser.push(dec.decode(chunk, { stream: true }));
          parser.push(dec.decode());
          parser.end();
          /* 一条记录都没有：在事务里报错，什么都不留 */
          if (!parser.stats().records) throw new HealthDbError("not_apple");
          for (const id of imports.values()) finish(db, id, { now: now() });
        });
        /* 写的条数里有覆盖的（再导一次、同一份文件里的重复记录）：真正新增的是库里多出来的行 */
        result.added = rows() - before;
      } catch (e) {
        if (e instanceof HealthDbError) throw e;
        if (e instanceof AppleFormatError) throw new HealthDbError("not_apple");
        /* 读到一半读不下去（broken，像 iCloud 文件没下载完）是导入失败；只有一开始就不是 zip 才说「不是 Apple 健康的导出」 */
        throw new HealthDbError(
          e instanceof ZipError && e.code === "not_zip" ? "not_apple" : "import_failed",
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

    /** Whoop 同步的一批（lib/health/whoop/decode.ts 出的行）：一个导入批次，来源是这个 Whoop 用户。重拉同一段只覆盖 */
    importWhoop(a: { userId: string; rows: ObsRow[] }) {
      if (!/^[0-9A-Za-z-]{1,64}$/.test(a.userId)) throw new HealthDbError("bad_args", "userId");
      const { importId } = begin(db, { connector: "whoop", externalId: a.userId, name: "WHOOP" }, "whoop-v2");
      const r = write(db, importId, a.rows);
      finish(db, importId, { now: now() });
      return { written: r.written, rejected: r.rejected };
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

    /** 用户从化验单自建的指标（匹配时和目录一起排） */
    userMetrics() {
      return userMetrics(db);
    },

    /** pol: the next HLC for a setting changed on this device (LAN sync §8), as a decimal string */
    nextAt(a: { now: number }): { at: string } {
      return { at: nextAt(db, a.now).toString() };
    },

    /** 这个文件（SHA-256）已经导入过吗：识别前先问，省掉白跑一遍 */
    blobSeen(a: { sha: string }): boolean {
      return db.all("SELECT 1 FROM import WHERE blob = ?", [a.sha]).length > 0;
    },

    /** 化验单拍照识别出的各项进待审（status = review，一行都不可见）。同一个文件已导入过抛 blob_dup */
    ingestOcr(a: OcrInput) {
      return ingestOcr(db, a);
    },

    /** 用户指定好指标和单位之后确认：写入观测，改号，变成 done。OCR 的带全文，并把用户对上的印刷名记进别名表 */
    confirmReview(a: {
      importId: number;
      rows: ObsRow[];
      text?: string;
      aliases?: { name: string; unit: string; panel?: string; code: string }[];
      /** 目录里没有、用户选了「新建」的指标：先建，再写入 */
      newMetrics?: NewMetric[];
      /** 有任何一行被拒收就整个回滚，留在待确认（不能一边显示保存成功一边丢行） */
      strict?: boolean;
      /** 化验单拍照用：同一来源同一时刻已有别的导入写的同一指标（同一天的另一张单子），就整个不写，抛 conflict（detail 是这些指标代码）。
         结果文件不用它：设备更正后重出的结果本来就该按 uid 大者胜接管旧行 */
      noOverwrite?: boolean;
    }) {
      /* 建指标、写入、记别名在同一个事务里：中途失败不留孤儿指标，也不会数据已写入却报失败（审核 A9） */
      return db.tx(() => {
        if (a.newMetrics?.length) createMetrics(db, a.newMetrics);
        /* 新建的指标代码早就有了（上一张单子建的）：沿用库里那个指标的单位写法，免得 mmol/l 对不上 mmol/L 被拒收（审核 A1） */
        const rows = a.rows.map((r) => {
          if (!r.unit || !r.metric.startsWith("x:ocr/")) return r;
          const have = db.all<{ unit: string }>("SELECT unit FROM metric WHERE code = ?", [r.metric])[0]?.unit;
          return have && have !== r.unit && sameUnit(have, r.unit) ? { ...r, unit: have } : r;
        });
        if (a.noOverwrite) {
          const sid = db.all<{ source_id: number }>("SELECT source_id FROM import WHERE id = ?", [a.importId])[0]?.source_id;
          const clash = [
            ...new Set(
              rows
                .filter(
                  (r) =>
                    db.all(
                      "SELECT 1 FROM observation o JOIN metric m ON m.id = o.metric_id WHERE m.code = ? AND o.start_ms = ? AND o.source_id = ? AND o.import_id <> ?",
                      [r.metric, r.start_ms, sid ?? -1, a.importId],
                    ).length,
                )
                .map((r) => r.metric),
            ),
          ];
          if (clash.length) throw new HealthDbError("conflict", JSON.stringify(clash));
        }
        const res = confirmReview(db, a.importId, rows, a.text, { now: now() });
        if (a.strict && Object.keys(res.rejected).length) throw new HealthDbError("rejected", JSON.stringify(res.rejected));
        if (a.aliases?.length) learnAliases(db, a.aliases);
        return { importId: res.importId, written: res.written };
      });
    },

    /** 丢弃待审：擦除，留下墓碑，同一个 id 以后不再收 */
    discardReview(a: { importId: number }) {
      const imp = db.all<{ status: string }>("SELECT status FROM import WHERE id = ?", [a.importId])[0];
      if (!imp) throw new HealthDbError("no_import", String(a.importId));
      if (imp.status !== "review") throw new HealthDbError("import_state", imp.status);
      erase(db, a.importId, { now: now() });
      return {};
    },

    /** 数据来源：每种来源有几次、最近一次是什么时候（lib/health/db/batches.ts） */
    sources() {
      return sourceSummaries(db);
    },

    /** 一种来源的每一次，新的在前 */
    batches(a: { connector: string }) {
      return batchesOf(db, a.connector);
    },

    /** 一次里现在有什么：条数和最新的几条 */
    batch(a: { importId: number; limit?: number }) {
      return previewBatch(db, a.importId, a.limit);
    },

    /** 删除一次：行、全文、日聚合都删，导入留作墓碑 */
    eraseBatch(a: { importId: number }) {
      return eraseBatch(db, a.importId, { now: now() });
    },

    /** 删除一种来源的全部 */
    eraseSource(a: { connector: string }) {
      return eraseConnector(db, a.connector, { now: now() });
    },

    counts(): Counts {
      return {
        observations: num((db.all<{ n: number }>("SELECT count(*) AS n FROM observation")[0] as { n: number }).n),
        reviews: num((db.all<{ n: number }>("SELECT count(*) AS n FROM import WHERE status = 'review'")[0] as { n: number }).n),
        imports: num((db.all<{ n: number }>("SELECT count(*) AS n FROM import WHERE status = 'done'")[0] as { n: number }).n),
      };
    },

    /** 整个库导出成一份明文库文件的字节（加密在主线程做，见 export/pack.ts） */
    async exportPlain(): Promise<{ bytes: Uint8Array }> {
      const files = env.files;
      if (!files) throw new HealthDbError("no_files");
      await files.prepare?.();
      const path = files.path("export-plain.db");
      /* 明文整库副本：中途无论怎么出错都要删掉，不能留在 OPFS 里（审核 C7）。开库时 worker 也会清一遍上次留下的 */
      try {
        await files.remove(path);
        exportPlain(db, path);
        return { bytes: await files.read(path) };
      } finally {
        await files.remove(path);
      }
    },

    /** pol: LAN sync (lan-sync §6): this database's inventory with the synced settings' lines. The web keeps no
        files yet, so it lacks none (it lists no `b` lines) */
    syncInventory(a: { settings: string[] }): Inventory {
      return inventory(db, () => true, a.settings);
    },

    /** pol: imports done or pending here, for the question before a first sync */
    syncJoinable(): number {
      return num((db.all<{ n: number }>("SELECT count(*) AS n FROM import WHERE status IN ('done', 'review')")[0] as { n: number }).n);
    },

    syncImportStatus(a: { uid: string }): string | null {
      return db.all<{ status: string }>("SELECT status FROM import WHERE uid = ?", [a.uid])[0]?.status ?? null;
    },

    /** pol: a LAN sync job exported as a plain database's bytes (the page wraps it in a pack) */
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

    /** pol: merges a LAN sync pack's database, its check inside the merge's transaction */
    async syncMerge(a: { bytes: Uint8Array; check: PackCheck }): Promise<MergeReport> {
      const files = env.files;
      if (!files) throw new HealthDbError("no_files");
      await files.prepare?.();
      const path = files.path("sync-in.db");
      try {
        await files.remove(path);
        await files.write(path, a.bytes);
        return mergeFrom(db, path, { now: now(), check: packCheck(a.check) });
      } finally {
        await files.remove(path);
      }
    },

    /** 把一份明文库合并进来（库 5.3，不覆盖） */
    async mergeBackup(a: { bytes: Uint8Array }): Promise<MergeReport> {
      const files = env.files;
      if (!files) throw new HealthDbError("no_files");
      await files.prepare?.();
      const path = files.path("import-plain.db");
      try {
        await files.remove(path);
        await files.write(path, a.bytes);
        return mergeFrom(db, path, { now: now() });
      } finally {
        await files.remove(path);
      }
    },
  };
}

export type Handlers = ReturnType<typeof createHandlers>;
