import type { Db } from "./engine.ts";

/** A recorded value as the assistant's tools see it, with the global identity an answer cites it by. */
export interface ObsHit {
  code: string;
  name: string;
  unit: string;
  start_ms: number;
  tz_min: number;
  value: number | string | null;
  corrected: boolean;
  /** The comparator a censored result was printed with (`<0.5` is stored as 0.5) */
  cmp?: "<" | ">" | "<=" | ">=";
  /** The reference range as the report printed it, in `ref_unit` */
  ref?: string;
  /** The unit the report printed the value and range in, when it differs from `unit` */
  ref_unit?: string;
  /** H or L as the report printed it */
  flag?: "H" | "L";
  connector: string;
  external_id: string;
  source: string;
  import: string;
}

/** A report whose text matches, with a short passage around the match. */
export interface ReportHit {
  import: string;
  name: string;
  at: number;
  snippet: string;
  line: number;
}

/** Lines of a report's text, numbered from 1. */
export interface ReportLines {
  import: string;
  name: string;
  at: number;
  total: number;
  from: number;
  lines: string[];
}

const MAX_ROWS = 201;
const READABLE =
  "(m.agg != 'none' OR ((m.code LIKE 'loinc:%' OR m.code LIKE 'x:ocr/%') AND NOT (typeof(o.value) = 'text' AND length(o.value) = 64 AND o.value NOT GLOB '*[^0-9a-f]*')))";
const unitKey = (u: string) => u.normalize("NFKC").replace(/\s+/g, "").replace(/μ/g, "µ").toLowerCase();

function printed(detail: unknown, unit: string, corrected: boolean): Pick<ObsHit, "cmp" | "ref" | "ref_unit" | "flag"> {
  if (typeof detail !== "string") return {};
  let d: { comparator?: unknown; printed?: { ref?: unknown; flag?: unknown; unit?: unknown } };
  try {
    d = JSON.parse(detail);
  } catch {
    return {};
  }
  const cmp = d.comparator;
  const ref = d.printed?.ref;
  const flag = d.printed?.flag;
  const pu = typeof d.printed?.unit === "string" ? d.printed.unit : "";
  return {
    ...(!corrected && (cmp === "<" || cmp === ">" || cmp === "<=" || cmp === ">=") ? { cmp } : {}),
    ...(typeof ref === "string" && ref.trim() ? { ref: ref.trim().slice(0, 60) } : {}),
    ...(typeof ref === "string" && ref.trim() && pu && unitKey(pu) !== unitKey(unit) ? { ref_unit: pu.slice(0, 24) } : {}),
    ...(!corrected && (flag === "H" || flag === "L") ? { flag } : {}),
  };
}
const esc = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const num = (v: unknown) => Number(v);

/**
 * The metrics whose name, code or a learned alias contains one of the words, or whose code is one of `codes` (what
 * the words name in the lexicon), most recorded first; no words and no codes: the most recorded.
 */
export function findMetrics(
  db: Db,
  words: readonly string[],
  limit = 12,
  codes: readonly string[] = [],
): { code: string; name: string; unit: string; n: number }[] {
  const terms = words
    .map((w) => w.trim())
    .filter(Boolean)
    .slice(0, 8);
  const named = [...new Set(codes)].slice(0, 60);
  if (!terms.length && !named.length)
    return db
      .all<{ code: string; name: string; unit: string; n: number }>(
        `SELECT m.code, m.name, m.unit, count(*) AS n FROM observation o JOIN metric m ON m.id = o.metric_id
          WHERE ${READABLE} GROUP BY m.id ORDER BY n DESC LIMIT ?`,
        [Math.min(Math.max(1, limit), 80)],
      )
      .map((r) => ({ ...r, n: num(r.n) }));
  const where = [
    ...terms.map(() => "(m.name LIKE ? ESCAPE '\\' OR m.code LIKE ? ESCAPE '\\' OR a.alias LIKE ? ESCAPE '\\')"),
    ...(named.length ? [`m.code IN (${named.map(() => "?").join(", ")})`] : []),
  ].join(" OR ");
  const params = [...terms.flatMap((t) => [`%${esc(t)}%`, `%${esc(t)}%`, `%${esc(t.toLowerCase())}%`]), ...named];
  return db
    .all<{ code: string; name: string; unit: string; n: number }>(
      `SELECT m.code, m.name, m.unit, (SELECT count(*) FROM observation o WHERE o.metric_id = m.id AND ${READABLE}) AS n
         FROM metric m WHERE m.id IN (SELECT m.id FROM metric m LEFT JOIN metric_alias a ON a.metric_id = m.id WHERE ${where})
        ORDER BY n DESC, length(m.name) LIMIT ?`,
      [...params, Math.min(Math.max(1, limit), 50)],
    )
    .filter((r) => num(r.n) > 0)
    .map((r) => ({ ...r, n: num(r.n) }));
}

/**
 * Recorded values of the given metrics in [from, to), newest first, at most `perCode` of each metric so that one
 * metric recorded every day cannot crowd out another (the current value of each point),
 * with what the report printed beside a value: its comparator, reference range and flag. Text results (阴性, 1+) are
 * included when they are report results (LOINC or a metric made from a report); waveform pointers and other text
 * values, such as profile fields and reproductive records imported from a phone, are not.
 */
export function observations(db: Db, codes: readonly string[], from: number, to: number, perCode = 60): ObsHit[] {
  const list = [...new Set(codes)].slice(0, 20);
  if (!list.length) return [];
  return db
    .all<Omit<ObsHit, "corrected" | "cmp" | "ref" | "ref_unit" | "flag"> & { corrected: number; detail: string | null }>(
      `SELECT code, name, unit, start_ms, tz_min, value, corrected, detail, connector, external_id, source, import FROM (
         SELECT m.code, m.name, m.unit, o.start_ms, o.tz_min, o.value, o.corrected, o.detail, s.connector, s.external_id,
                s.name AS source, i.uid AS import, row_number() OVER (PARTITION BY m.code ORDER BY o.start_ms DESC) AS k
           FROM v_observation o JOIN metric m ON m.id = o.metric_id JOIN source s ON s.id = o.source_id JOIN import i ON i.id = o.import_id
          WHERE m.code IN (${list.map(() => "?").join(", ")}) AND o.start_ms >= ? AND o.start_ms < ? AND ${READABLE})
        WHERE k <= ? ORDER BY start_ms DESC, code`,
      [...list, Math.floor(from), Math.floor(to), Math.min(Math.max(1, perCode), MAX_ROWS)],
    )
    .map(({ detail, ...r }) => ({
      ...r,
      start_ms: num(r.start_ms),
      tz_min: num(r.tz_min),
      corrected: !!r.corrected,
      ...printed(detail, r.unit, !!r.corrected),
    }));
}

function reportAt(db: Db, importId: number): number {
  return num(db.all<{ t: number | null }>("SELECT min(start_ms) AS t FROM observation WHERE import_id = ?", [importId])[0]?.t ?? 0);
}

/**
 * Reports whose text contains the phrase. Three characters or more use the trigram index; shorter (two-character
 * Chinese words such as 血糖) fall back to LIKE, since a trigram MATCH of under three characters finds nothing.
 */
export function searchReports(db: Db, phrase: string, limit = 8): ReportHit[] {
  const q = phrase.trim().slice(0, 100);
  if (!q) return [];
  const n = Math.min(Math.max(1, limit), 20);
  const rows =
    [...q].length >= 3
      ? db.all<{ id: number; text: string }>("SELECT rowid AS id, text FROM report_text WHERE report_text MATCH ? LIMIT ?", [
          `"${q.replace(/"/g, '""')}"`,
          n,
        ])
      : db.all<{ id: number; text: string }>("SELECT rowid AS id, text FROM report_text WHERE text LIKE ? ESCAPE '\\' LIMIT ?", [
          `%${esc(q)}%`,
          n,
        ]);
  const out: ReportHit[] = [];
  for (const r of rows) {
    const imp = db.all<{ uid: string; name: string }>(
      "SELECT i.uid, s.name FROM import i JOIN source s ON s.id = i.source_id WHERE i.id = ? AND i.status = 'done'",
      [num(r.id)],
    )[0];
    if (!imp) continue;
    const lines = r.text.split("\n");
    const low = q.toLowerCase();
    const at = lines.findIndex((l) => l.toLowerCase().includes(low));
    if (at < 0) continue;
    out.push({
      import: imp.uid,
      name: imp.name,
      at: reportAt(db, num(r.id)),
      snippet: lines
        .slice(Math.max(0, at - 1), at + 2)
        .join("\n")
        .slice(0, 400),
      line: at + 1,
    });
  }
  return out;
}

/** Lines [from, from + count) of a confirmed report's text, or null when there is no such report. */
export function readReport(db: Db, uid: string, from = 1, count = 60): ReportLines | null {
  const imp = db.all<{ id: number; name: string }>(
    "SELECT i.id, s.name FROM import i JOIN source s ON s.id = i.source_id WHERE i.uid = ? AND i.status = 'done'",
    [uid],
  )[0];
  if (!imp) return null;
  const text = db.all<{ text: string }>("SELECT text FROM report_text WHERE rowid = ?", [num(imp.id)])[0]?.text ?? "";
  const all = text.split("\n");
  const start = Math.min(Math.max(1, Math.floor(from)), Math.max(1, all.length));
  return {
    import: uid,
    name: imp.name,
    at: reportAt(db, num(imp.id)),
    total: all.length,
    from: start,
    lines: all.slice(start - 1, start - 1 + Math.min(Math.max(1, count), 200)),
  };
}

/** Confirmed reports, newest first: what the assistant can read. */
export function listReports(db: Db, limit = 30): { import: string; name: string; at: number; lines: number }[] {
  return db
    .all<{ id: number; uid: string; name: string; text: string }>(
      `SELECT i.id, i.uid, s.name, t.text FROM report_text t JOIN import i ON i.id = t.rowid JOIN source s ON s.id = i.source_id
        WHERE i.status = 'done' ORDER BY i.uid DESC LIMIT ?`,
      [Math.min(Math.max(1, limit), 100)],
    )
    .map((r) => ({ import: r.uid, name: r.name, at: reportAt(db, num(r.id)), lines: r.text.split("\n").length }));
}
