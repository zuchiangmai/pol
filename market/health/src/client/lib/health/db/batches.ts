import type { Db } from "./engine.ts";
import { erase } from "./erase.ts";
import { HealthDbError, parseMeta } from "./write.ts";

export interface SourceSummary {
  connector: string;
  batches: number;
  last: number | null;
  first: number | null;
}

export interface BatchRow {
  importId: number;
  at: number | null;
  source: string;
  status: string;
  metrics: number;
}

interface BatchItem {
  code: string;
  name: string;
  unit: string;
  agg: string;
  start_ms: number;
  end_ms: number | null;
  value: number | string | null;
}

export interface BatchPreview {
  rows: number;
  items: BatchItem[];
  text: boolean;
}

const LISTED = "('done','review')";

export function uuidTime(uid: string): number | null {
  const H = "[0-9a-fA-F]";
  const g = `(${H}{8})-(${H}{4})-(${H}{4})-(${H}{4})-(${H}{12})`;
  const m =
    new RegExp(`^${g}$`).exec(uid) ??
    new RegExp(`^\\{${g}\\}$`).exec(uid) ??
    new RegExp(`^urn:uuid:${g}$`).exec(uid) ??
    new RegExp(`^(${H}{8})(${H}{4})(${H}{4})(${H}{4})(${H}{12})$`).exec(uid);
  if (!m) return null;
  const hex = m.slice(1).join("");
  return hex[12] === "7" ? Number.parseInt(hex.slice(0, 12), 16) : null;
}

const spanOf = (meta: string | null): Record<string, [number, number]> => parseMeta(meta).span ?? {};

export function sourceSummaries(db: Db): SourceSummary[] {
  const out = new Map<string, SourceSummary>();
  const rows = db.all<{ connector: string; uid: string; meta: string | null }>(
    `SELECT s.connector, i.uid, i.meta FROM import i JOIN source s ON s.id = i.source_id WHERE i.status IN ${LISTED}`,
  );
  for (const r of rows) {
    const at = whenOf(r.uid, r.meta);
    const had = out.get(r.connector);
    if (!had) out.set(r.connector, { connector: r.connector, batches: 1, last: at, first: at });
    else {
      had.batches++;
      if (at !== null && (had.last === null || at > had.last)) had.last = at;
      if (at !== null && (had.first === null || at < had.first)) had.first = at;
    }
  }
  return [...out.values()].sort((a, b) => (b.last ?? 0) - (a.last ?? 0) || a.connector.localeCompare(b.connector));
}

function whenOf(uid: string, meta: string | null): number | null {
  const t = uuidTime(uid);
  if (t !== null) return t;
  const starts = Object.values(spanOf(meta)).map(([from]) => from);
  return starts.length ? Math.min(...starts) : null;
}

export const NAMED_SOURCES: ReadonlySet<string> = new Set(["apple_health", "lab", "room"]);

export function batchesOf(db: Db, connector: string): BatchRow[] {
  const rows = db.all<{ id: number; uid: string; name: string; status: string; meta: string | null }>(
    `SELECT i.id, i.uid, s.name, i.status, i.meta FROM import i JOIN source s ON s.id = i.source_id
      WHERE s.connector = ? AND i.status IN ${LISTED}`,
    [connector],
  );
  const spans = new Map<number, [number, number]>();
  for (const r of rows)
    for (const [id, [from, to]] of Object.entries(spanOf(r.meta))) {
      const had = spans.get(Number(id));
      spans.set(Number(id), had ? [Math.min(had[0], from), Math.max(had[1], to)] : [from, to]);
    }
  const metrics = new Map<number, number>();
  for (const [id, [from, to]] of NAMED_SOURCES.has(connector) ? [] : spans)
    for (const o of db.all<{ import_id: number }>(
      `SELECT DISTINCT import_id FROM observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ?
        AND source_id IN (SELECT id FROM source WHERE connector = ?)`,
      [id, from, to, connector],
    ))
      metrics.set(Number(o.import_id), (metrics.get(Number(o.import_id)) ?? 0) + 1);
  return rows
    .map(
      (r): BatchRow => ({
        importId: Number(r.id),
        at: whenOf(r.uid, r.meta),
        source: r.name,
        status: r.status,
        metrics: metrics.get(Number(r.id)) ?? 0,
      }),
    )
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || b.importId - a.importId);
}

export function previewBatch(db: Db, importId: number, limit = 50): BatchPreview {
  const imp = db.all<{ status: string; meta: string | null }>("SELECT status, meta FROM import WHERE id = ?", [importId])[0];
  if (!imp) throw new HealthDbError("no_import", String(importId));
  let rows = 0;
  const items: BatchItem[] = [];
  for (const [id, [from, to]] of Object.entries(spanOf(imp.meta))) {
    const args = [Number(id), from, to, importId];
    rows += Number(
      (
        db.all<{ n: number }>(
          "SELECT count(*) AS n FROM observation WHERE metric_id = ? AND start_ms BETWEEN ? AND ? AND import_id = ?",
          args,
        )[0] as { n: number }
      ).n,
    );
    items.push(
      ...db.all<BatchItem>(
        `SELECT m.code, m.name, m.unit, m.agg, o.start_ms, o.end_ms, o.value FROM v_observation o JOIN metric m ON m.id = o.metric_id
          WHERE o.metric_id = ? AND o.start_ms BETWEEN ? AND ? AND o.import_id = ? ORDER BY o.start_ms DESC LIMIT ?`,
        [...args, limit],
      ),
    );
  }
  items.sort((a, b) => Number(b.start_ms) - Number(a.start_ms) || a.code.localeCompare(b.code));
  const text = db.all("SELECT 1 FROM report_text WHERE rowid = ?", [importId]).length > 0;
  return {
    rows,
    items: items.slice(0, limit).map((i) => ({
      ...i,
      start_ms: Number(i.start_ms),
      end_ms: i.end_ms === null ? null : Number(i.end_ms),
    })),
    text,
  };
}

export function eraseBatch(db: Db, importId: number, opts: { now?: number } = {}): { deleted: number } {
  const imp = db.all<{ status: string }>("SELECT status FROM import WHERE id = ?", [importId])[0];
  if (!imp) throw new HealthDbError("no_import", String(importId));
  if (imp.status !== "done" && imp.status !== "review") throw new HealthDbError("import_state", imp.status);
  return { deleted: erase(db, importId, opts).deleted };
}

export function eraseConnector(
  db: Db,
  connector: string,
  opts: { now?: number; account?: string | undefined } = {},
): { deleted: number; batches: number } {
  return db.tx(() => {
    const ids = db
      .all<{ id: number }>(
        `SELECT i.id FROM import i JOIN source s ON s.id = i.source_id WHERE s.connector = ? AND s.external_id = coalesce(?, s.external_id) AND i.status IN ${LISTED} ORDER BY i.id`,
        [connector, opts.account ?? null],
      )
      .map((r) => Number(r.id));
    let deleted = 0;
    for (const id of ids) deleted += erase(db, id, opts).deleted;
    return { deleted, batches: ids.length };
  });
}
