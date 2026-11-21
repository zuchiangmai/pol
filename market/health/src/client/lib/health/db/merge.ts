/* 合并（库 5.3，不覆盖；开发指导 M1 第 11 步）：把另一个库的数据并进来。
   对端是一份明文库，已经 ATTACH 成 plain。明文库怎么得到：加密库上 VACUUM INTO 的目标仍是加密的（原型已证实），
   所以用 exportPlain：ATTACH 一个空文件 KEY ''，在里面建同样的表，再按表拷贝。
   全局身份：指标 metric.code、来源 (connector, external_id)、导入 import.uid。本地整数 id 一律翻译，不直接复制。
   规则：只合并 done / erased 的导入；观测按 import.uid 大者胜；更正按 at 大者胜（全程在 SQL 里比较，不经 JS 数字）；
         erased 墓碑对本地同 uid 的导入执行同样的删除，本地没有的也记下墓碑，免得旧的 done 副本以后又把数据带回来；
         本地已 erased 的导入，对端同 uid 是 done 也不复活。
   ATTACH / DETACH 不能在事务里，由 mergeFrom 在事务外做；mergeAttached 自己开事务。 */

import { sameUnit } from "../ocr/unit.ts";
import { CORRECTION_WINS } from "./correction.ts";
import { rebuildDaily, type Scope } from "./daily.ts";
import type { Db } from "./engine.ts";
import { erase } from "./erase.ts";
import { SCHEMA_SQL } from "./open.ts";
import { parseMeta } from "./write.ts";

const NAME = /^[a-z][a-z0-9_]*$/;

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
}

const TABLES = ["metric", "metric_alias", "source", "import", "observation", "correction", "genotype"] as const;

/** 把本库导出成一份明文库文件（走 ATTACH … KEY ''，加密库上也一样）。不能在事务里调用。 */
export function exportPlain(db: Db, path: string): void {
  const stmts = SCHEMA_SQL.replace(/^PRAGMA .*$/gm, "").replace(
    /^CREATE (UNIQUE INDEX|INDEX|TABLE|VIEW|VIRTUAL TABLE) (\w+)/gm,
    "CREATE $1 plain.$2",
  );
  db.exec("ATTACH DATABASE ? AS plain KEY ''", [path]);
  try {
    db.tx(() => {
      db.exec(stmts);
      for (const t of TABLES) db.exec(`INSERT INTO plain."${t}" SELECT * FROM main."${t}"`);
      db.exec("INSERT INTO plain.report_text (rowid, text) SELECT rowid, text FROM main.report_text");
    });
  } finally {
    db.exec("DETACH DATABASE plain");
  }
}

/** 把一个明文库文件合并进来：ATTACH、合并、DETACH。不能在事务里调用。 */
export function mergeFrom(db: Db, path: string, opts: { now?: number } = {}): MergeReport {
  db.exec("ATTACH DATABASE ? AS plain KEY ''", [path]);
  try {
    return mergeAttached(db, "plain", opts);
  } finally {
    db.exec("DETACH DATABASE plain");
  }
}

type Span = Record<string, [number, number]>;

export function mergeAttached(db: Db, schema = "plain", opts: { now?: number } = {}): MergeReport {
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
  };
  return db.tx(() => {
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
    db.exec(
      `INSERT OR IGNORE INTO metric_alias (alias, unit, metric_id) SELECT a.alias, a.unit, mm.l FROM ${P}.metric_alias a JOIN merge_metric mm ON mm.p = a.metric_id`,
    );

    /* 2. 来源：按 (connector, external_id) 对；本地已有的保留本地的名字和优先级 */
    for (const s of db.all<{ id: number; connector: string; external_id: string; name: string; priority: number; meta: string | null }>(
      `SELECT id, connector, external_id, name, priority, meta FROM ${P}.source ORDER BY id`,
    )) {
      let local = db.all<{ id: number }>("SELECT id FROM source WHERE connector = ? AND external_id = ?", [s.connector, s.external_id])[0];
      if (!local) {
        db.exec("INSERT INTO source (connector, external_id, name, priority, meta) VALUES (?, ?, ?, ?, ?)", [
          s.connector,
          s.external_id,
          s.name,
          s.priority,
          s.meta,
        ]);
        local = db.all<{ id: number }>("SELECT id FROM source WHERE connector = ? AND external_id = ?", [
          s.connector,
          s.external_id,
        ])[0] as { id: number };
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
    const newImports: number[] = [];
    const touched: Array<{ localId: number; sourceId: number; span: Span }> = [];
    for (const i of db.all<{
      id: number;
      uid: string;
      source_id: number;
      parser: string;
      blob: string | null;
      status: string;
      meta: string | null;
    }>(`SELECT id, uid, source_id, parser, blob, status, meta FROM ${P}.import WHERE status IN ('done', 'erased', 'review') ORDER BY id`)) {
      const sourceId = mapSource.get(num(i.source_id));
      if (sourceId === undefined) continue;
      const local = db.all<{ id: number; status: string; meta: string | null; source_id: number }>(
        "SELECT id, status, meta, source_id FROM import WHERE uid = ?",
        [i.uid],
      )[0];
      if (!local) {
        if (i.status === "erased") {
          db.exec(
            "INSERT INTO import (id, uid, source_id, parser, blob, status, meta) VALUES ((SELECT coalesce(max(id), 0) + 1 FROM import), ?, ?, ?, NULL, 'erased', NULL)",
            [i.uid, sourceId, i.parser],
          );
          rep.addedImports++;
          continue;
        }
        let blob = i.blob;
        if (blob && db.all("SELECT 1 FROM import WHERE blob = ?", [blob]).length) {
          blob = null;
          rep.droppedBlobs++;
        }
        /* 待审的（OCR 候选还没确认）：「无损导出导入」要带上，不然换手机时没确认的就没了。它没有观测行，候选（按全局指标代码写的）原样在 meta 里；
           确认之前对所有查询不可见（库不变式 6），所以不进 newImports / touched（没有 daily 要重建） */
        if (i.status === "review") {
          db.exec(
            "INSERT INTO import (id, uid, source_id, parser, blob, status, meta) VALUES ((SELECT coalesce(max(id), 0) + 1 FROM import), ?, ?, ?, ?, 'review', ?)",
            [i.uid, sourceId, i.parser, blob, i.meta],
          );
          rep.addedImports++;
          if (blob) rep.neededBlobs.push(blob);
          continue;
        }
        const t = translate(i.meta);
        db.exec(
          "INSERT INTO import (id, uid, source_id, parser, blob, status, meta) VALUES ((SELECT coalesce(max(id), 0) + 1 FROM import), ?, ?, ?, ?, 'done', ?)",
          [i.uid, sourceId, i.parser, blob, JSON.stringify(t.meta)],
        );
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
      } else if (local.status === "done" && i.status === "done") {
        /* 同一个导入：行照常按规则并，span 取并集 */
        db.exec("INSERT INTO merge_import VALUES (?, ?)", [i.id, local.id]);
        const t = translate(i.meta);
        const cur = translate(local.meta).span;
        for (const [k, [a, b]] of Object.entries(t.span)) cur[k] = cur[k] ? [Math.min(cur[k][0], a), Math.max(cur[k][1], b)] : [a, b];
        const lm = parseMeta(local.meta);
        lm.span = cur;
        db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify(lm), local.id]);
        touched.push({ localId: num(local.id), sourceId: num(local.source_id), span: t.span });
      }
      /* 本地已 erased：保持；本地 running / failed、对方没擦除的 review：不碰 */
    }

    /* 4. 观测：翻译 id，uid 大者胜 */
    db.exec(
      `INSERT INTO observation (metric_id, start_ms, source_id, end_ms, tz_min, value, import_id, detail)
       SELECT mm.l, o.start_ms, ms.l, o.end_ms, o.tz_min, o.value, mi.l, o.detail
         FROM ${P}.observation o
         JOIN merge_metric mm ON mm.p = o.metric_id
         JOIN merge_source ms ON ms.p = o.source_id
         JOIN merge_import mi ON mi.p = o.import_id
        WHERE true
       ON CONFLICT (metric_id, start_ms, source_id) DO UPDATE SET
         end_ms = excluded.end_ms, tz_min = excluded.tz_min, value = excluded.value, import_id = excluded.import_id, detail = excluded.detail
       WHERE (SELECT uid FROM import WHERE id = excluded.import_id) >= (SELECT uid FROM import WHERE id = observation.import_id)`,
    );

    /* 5. 更正：at 大者胜，at 相同比值（规则在 correction.ts 的 CORRECTION_WINS） */
    db.exec(
      `INSERT INTO correction (metric_id, source_id, start_ms, at, value)
       SELECT mm.l, ms.l, c.start_ms, c.at, c.value
         FROM ${P}.correction c
         JOIN merge_metric mm ON mm.p = c.metric_id
         JOIN merge_source ms ON ms.p = c.source_id
        WHERE true
       ON CONFLICT (metric_id, source_id, start_ms) DO UPDATE SET at = excluded.at, value = excluded.value WHERE ${CORRECTION_WINS}`,
    );

    /* 6. 新增导入带来的基因型和全文（rowid 翻成新的导入 id） */
    db.exec(
      `INSERT OR IGNORE INTO genotype (import_id, chrom, pos, rsid, genotype) SELECT mi.l, g.chrom, g.pos, g.rsid, g.genotype FROM ${P}.genotype g JOIN merge_import mi ON mi.p = g.import_id`,
    );
    for (const id of newImports) {
      db.exec(
        `INSERT INTO report_text (rowid, text) SELECT mi.l, t.text FROM ${P}.report_text t JOIN merge_import mi ON mi.p = t.rowid WHERE mi.l = ?`,
        [id],
      );
      /* 波形块指针要的文件 */
      const span = touched.find((t) => t.localId === id)?.span ?? {};
      for (const [k, [a, b]] of Object.entries(span)) {
        if (db.all<{ agg: string }>("SELECT agg FROM metric WHERE id = ?", [Number(k)])[0]?.agg !== "none") continue;
        for (const r of db.all<{ value: string }>(
          "SELECT DISTINCT value FROM observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ? AND import_id = ?",
          [Number(k), a, b, id],
        ))
          if (typeof r.value === "string") rep.neededBlobs.push(r.value);
      }
    }

    /* 7. 重建受影响的 daily（擦除的部分 erase 自己已经重建） */
    for (const t of touched)
      for (const [k, [from, to]] of Object.entries(t.span)) scopes.push({ metricId: Number(k), sourceId: t.sourceId, from, to });
    rebuildDaily(db, scopes, opts);

    db.exec("DROP TABLE merge_metric");
    db.exec("DROP TABLE merge_source");
    db.exec("DROP TABLE merge_import");
    return rep;
  });
}
