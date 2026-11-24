/* pol: the packs LAN sync sends (the health repo's docs/lan-sync.md §6.5), ported from the desktop app's
   health-core/src/merge.rs export_subset and export_part: a plain database holding some imports, or one part of a
   large one, that mergeFrom takes like any backup. */

import type { Db } from "./engine.ts";
import { metaObj, plainSchema } from "./merge.ts";
import { utf8Cmp } from "./sync.ts";

/** Where the next part of a split import starts: after this (metric code, start_ms) */
export interface Cursor {
  code: string;
  start_ms: number;
}

/** An import's span as the desktop reads it (write.rs span_of): metric id → [from, to], skipping anything malformed */
export function spanOf(meta: string | null): Array<[number, number, number]> {
  const span = metaObj(meta).span;
  const out: Array<[number, number, number]> = [];
  if (!span || typeof span !== "object" || Array.isArray(span)) return out;
  for (const [k, v] of Object.entries(span)) {
    if (!/^-?[0-9]+$/.test(k) || !Array.isArray(v) || v.length !== 2) continue;
    const [a, b]: readonly unknown[] = v;
    if (Number.isSafeInteger(a) && Number.isSafeInteger(b)) out.push([Number(k), a as number, b as number]);
  }
  return out.sort((x, y) => x[0] - y[0]);
}

const COPIED = ["metric", "metric_alias", "source"] as const;

function intoPlain<T>(db: Db, path: string, fn: () => T): T {
  db.exec("ATTACH DATABASE ? AS plain KEY ''", [path]);
  try {
    return db.tx(() => {
      db.exec(plainSchema());
      for (const t of COPIED) db.exec(`INSERT INTO plain."${t}" SELECT * FROM main."${t}"`);
      return fn();
    });
  } finally {
    db.exec("DETACH DATABASE plain");
  }
}

const ROWS = "FROM main.observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ? AND import_id = ?";

/**
 * Writes a plain database holding only the imports `uids` (any listed status: tombstones travel as such), the rows
 * they own now (found through their spans over the primary key, as erase finds them), their genotypes and report
 * text, plus the whole metric, alias and source tables (small; sources carry the R3 settings) and, when asked, the
 * whole correction table. `path` must not exist. Not inside a transaction.
 */
export function exportSubset(db: Db, uids: readonly string[], corrections: boolean, path: string): void {
  intoPlain(db, path, () => {
    db.exec("DROP TABLE IF EXISTS temp.subset_uid");
    db.exec("CREATE TEMP TABLE subset_uid (uid TEXT PRIMARY KEY)");
    try {
      for (const u of uids) db.exec("INSERT OR IGNORE INTO temp.subset_uid VALUES (?)", [u]);
      db.exec("INSERT INTO plain.import SELECT * FROM main.import WHERE uid IN (SELECT uid FROM temp.subset_uid)");
      for (const i of db.all<{ id: number; meta: string | null }>("SELECT id, meta FROM plain.import WHERE status = 'done'")) {
        const id = Number(i.id);
        for (const [metric, from, to] of spanOf(i.meta)) db.exec(`INSERT INTO plain.observation SELECT * ${ROWS}`, [metric, from, to, id]);
        db.exec("INSERT INTO plain.genotype SELECT * FROM main.genotype WHERE import_id = ?", [id]);
        db.exec("INSERT INTO plain.report_text (rowid, text) SELECT rowid, text FROM main.report_text WHERE rowid = ?", [id]);
      }
      if (corrections) db.exec("INSERT INTO plain.correction SELECT * FROM main.correction");
    } finally {
      db.exec("DROP TABLE temp.subset_uid");
    }
  });
}

const first = <T>(db: Db, sql: string, p: Array<number | string>): T | undefined => db.all<Record<string, T>>(sql, p)[0]?.v;

/**
 * One part of a large done import (§6.5): a plain database like exportSubset's, holding the import and about
 * `maxRows` of its rows in (metric code, start_ms) order, starting after `after`. A part never splits one start_ms
 * of a metric, so it can hold a few more. Genotypes and report text travel in the first part only. Returns where the
 * next part starts, or null when this one is the last. `path` must not exist. Not inside a transaction.
 */
export function exportPart(db: Db, uid: string, after: Cursor | null, maxRows: number, path: string): Cursor | null {
  const max = Math.max(1, Math.floor(maxRows));
  return intoPlain(db, path, () => {
    const imp = db.all<{ id: number; meta: string | null }>("SELECT id, meta FROM import WHERE uid = ? AND status = 'done'", [uid])[0];
    if (!imp) throw new RangeError("no_import");
    const id = Number(imp.id);
    db.exec("INSERT INTO plain.import SELECT * FROM main.import WHERE id = ?", [id]);
    if (!after) {
      db.exec("INSERT INTO plain.genotype SELECT * FROM main.genotype WHERE import_id = ?", [id]);
      db.exec("INSERT INTO plain.report_text (rowid, text) SELECT rowid, text FROM main.report_text WHERE rowid = ?", [id]);
    }
    /* (code, metric, from, to), in code order by bytes, as Rust sorts the tuples */
    const spans = (meta: string | null) => {
      const out: Array<[string, number, number, number]> = [];
      for (const [metric, from, to] of spanOf(meta)) {
        const code = first<string>(db, "SELECT code AS v FROM metric WHERE id = ?", [metric]);
        if (code !== undefined) out.push([code, metric, from, to]);
      }
      return out.sort((x, y) => utf8Cmp(x[0], y[0]) || x[1] - y[1] || x[2] - y[2] || x[3] - y[3]);
    };
    let budget = max;
    let next: Cursor | null = null;
    for (const [code, metric, from, to] of spans(imp.meta)) {
      let lo = from;
      if (after) {
        const c = utf8Cmp(code, after.code);
        if (c < 0) continue;
        if (c === 0) lo = Math.max(from, after.start_ms + 1);
      }
      if (lo > to) continue;
      if (budget <= 0) {
        /* the budget is spent: stop before the first metric that still has rows */
        if (first(db, `SELECT 1 AS v ${ROWS} LIMIT 1`, [metric, lo, to, id]) !== undefined) break;
        continue;
      }
      const cut = first<number>(db, `SELECT start_ms AS v ${ROWS} ORDER BY start_ms LIMIT 1 OFFSET ?`, [metric, lo, to, id, budget - 1]);
      const hi = cut === undefined ? to : Number(cut);
      db.exec(`INSERT INTO plain.observation SELECT * ${ROWS}`, [metric, lo, hi, id]);
      budget -= Number(first<number>(db, "SELECT changes() AS v", []));
      if (cut !== undefined) {
        next = { code, start_ms: hi };
        if (budget <= 0) break;
      }
    }
    /* a part that took the last rows exactly: is anything left after its cursor? */
    if (next) {
      const n: Cursor = next;
      const more = spans(imp.meta).some(([code, metric, from, to]) => {
        const c = utf8Cmp(code, n.code);
        const lo = c === 0 ? Math.max(from, n.start_ms + 1) : from;
        return c >= 0 && lo <= to && first(db, `SELECT 1 AS v ${ROWS} LIMIT 1`, [metric, lo, to, id]) !== undefined;
      });
      if (!more) next = null;
    }
    return next;
  });
}
