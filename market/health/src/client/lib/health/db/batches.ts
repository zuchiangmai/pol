/* pol: where the data came from, and taking it back. A 数据来源 is a connector (manual, ocr, apple_health, whoop,
   lab, staff, room…); each of its imports is a batch the person can look into and delete, or the connector's
   batches can be deleted all at once. Deleting goes through erase(): the rows, the report text and the daily
   aggregates go, and the import stays as a tombstone, so a lab result once deleted is not taken in again and a
   backup merged later deletes it too.

   A row belongs to the newest import that delivered it (write.ts), so what a batch holds now can be less than it
   brought: counts and previews are of what it holds now. */
import type { Db } from "./engine.ts";
import { erase } from "./erase.ts";
import { HealthDbError, parseMeta } from "./write.ts";

/** One connector with something in it. */
export interface SourceSummary {
  connector: string;
  /** Batches that hold data or wait for review */
  batches: number;
  /** When the newest of them came in (ms), when it can be told */
  last: number | null;
}

/** One batch of a connector, newest first. */
export interface BatchRow {
  importId: number;
  /** When it came in (ms): the time in its UUIDv7, else the earliest time it holds */
  at: number | null;
  /** The source it came from: a device, a lab, a person entering for someone */
  source: string;
  /** done, or review (waiting in 待确认) */
  status: string;
  /** How many kinds of measure it wrote */
  metrics: number;
  /** The span of time its rows cover (ms), null when it wrote none */
  from: number | null;
  to: number | null;
}

export interface BatchItem {
  code: string;
  name: string;
  unit: string;
  start_ms: number;
  value: number | string | null;
}

export interface BatchPreview {
  /** Rows it holds now */
  rows: number;
  /** Its newest rows, at most the limit asked for */
  items: BatchItem[];
  /** It kept a report's full text */
  text: boolean;
}

const LISTED = "('done','review')";

/** The time a UUIDv7 was made, or null for any other string. */
/**
 * pol: the time in a UUIDv7 in every form the desktop's parser (Rust uuid::Uuid::parse_str) takes: hyphenated, 32
 * hex digits, braced or urn:uuid: (that prefix in lower case only), hex digits in either case; null for anything else or another version. Variant bits are not checked.
 */
export function uuidTimeStrict(uid: string): number | null {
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

export function uuidTime(uid: string): number | null {
  const hex = uid.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(hex) || hex[12] !== "7") return null;
  return Number.parseInt(hex.slice(0, 12), 16);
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
    if (!had) out.set(r.connector, { connector: r.connector, batches: 1, last: at });
    else {
      had.batches++;
      if (at !== null && (had.last === null || at > had.last)) had.last = at;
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

export function batchesOf(db: Db, connector: string): BatchRow[] {
  const rows = db.all<{ id: number; uid: string; name: string; status: string; meta: string | null }>(
    `SELECT i.id, i.uid, s.name, i.status, i.meta FROM import i JOIN source s ON s.id = i.source_id
      WHERE s.connector = ? AND i.status IN ${LISTED}`,
    [connector],
  );
  return rows
    .map((r): BatchRow => {
      const span = Object.values(spanOf(r.meta));
      return {
        importId: Number(r.id),
        at: whenOf(r.uid, r.meta),
        source: r.name,
        status: r.status,
        metrics: span.length,
        from: span.length ? Math.min(...span.map(([a]) => a)) : null,
        to: span.length ? Math.max(...span.map(([, b]) => b)) : null,
      };
    })
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || b.importId - a.importId);
}

/** What a batch holds now: found through its span, as erase() finds it. */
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
        `SELECT m.code, m.name, m.unit, o.start_ms, o.value FROM v_observation o JOIN metric m ON m.id = o.metric_id
          WHERE o.metric_id = ? AND o.start_ms BETWEEN ? AND ? AND o.import_id = ? ORDER BY o.start_ms DESC LIMIT ?`,
        [...args, limit],
      ),
    );
  }
  items.sort((a, b) => Number(b.start_ms) - Number(a.start_ms) || a.code.localeCompare(b.code));
  const text = db.all("SELECT 1 FROM report_text WHERE rowid = ?", [importId]).length > 0;
  return { rows, items: items.slice(0, limit).map((i) => ({ ...i, start_ms: Number(i.start_ms) })), text };
}

/** Deletes one batch. Only a listed one: one still being written, or already deleted, is not a person's to delete here. */
export function eraseBatch(db: Db, importId: number, opts: { now?: number } = {}): { deleted: number } {
  const imp = db.all<{ status: string }>("SELECT status FROM import WHERE id = ?", [importId])[0];
  if (!imp) throw new HealthDbError("no_import", String(importId));
  if (imp.status !== "done" && imp.status !== "review") throw new HealthDbError("import_state", imp.status);
  return { deleted: erase(db, importId, opts).deleted };
}

/** Deletes every listed batch of a connector, in one transaction. */
export function eraseConnector(db: Db, connector: string, opts: { now?: number } = {}): { deleted: number; batches: number } {
  return db.tx(() => {
    const ids = db
      .all<{ id: number }>(
        `SELECT i.id FROM import i JOIN source s ON s.id = i.source_id WHERE s.connector = ? AND i.status IN ${LISTED} ORDER BY i.id`,
        [connector],
      )
      .map((r) => Number(r.id));
    let deleted = 0;
    // erase() renumbers the import it deletes, so each is looked up by the id it has before any of them is erased:
    // the new number is max(id) + 1, which none of the ids still waiting can be.
    for (const id of ids) deleted += erase(db, id, opts).deleted;
    return { deleted, batches: ids.length };
  });
}
