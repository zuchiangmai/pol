import { allowedUnits, fromCanonical } from "../metrics/units.ts";
import { parseRange, sideOf } from "../ocr/range.ts";
import { pickUnit } from "../ocr/unit.ts";
import type { Db } from "./engine.ts";
import { parseMeta } from "./write.ts";

const DAY = 86_400_000;
const MAX_AGE = 365 * DAY;
const PER_METRIC = 12;

type Cmp = "<" | ">" | "<=" | ">=";

export interface Finding {
  code: string;
  name: string;
  kind: "new" | "still" | "back";
  side: "H" | "L";
  value: number;
  cmp?: Cmp;
  unit: string;
  ref: string;
  at: number;
  tz_min: number;
  prev?: { value: number; cmp?: Cmp; at: number; tz_min: number };
}

export interface Findings {
  list: Finding[];
  upTo: number;
}

interface Row {
  code: string;
  name: string;
  unit: string;
  value: number | bigint;
  start_ms: number | bigint;
  tz_min: number | bigint;
  import_id: number | bigint;
  corrected: number | bigint;
  detail: string | null;
}

interface Judged {
  row: Row;
  at: number;
  value: number;
  cmp?: Cmp;
  unit: string;
  ref: string;
  side: "H" | "L" | null;
}

const isCmp = (c: unknown): c is Cmp => c === "<" || c === ">" || c === "<=" || c === ">=";

function judge(row: Row): Judged | null {
  if (!row.detail) return null;
  let d: { comparator?: unknown; printed?: { unit?: unknown; ref?: unknown } | null };
  try {
    d = JSON.parse(row.detail);
  } catch {
    return null;
  }
  const ref = typeof d.printed?.ref === "string" ? d.printed.ref.trim().slice(0, 60) : "";
  const printed = typeof d.printed?.unit === "string" ? d.printed.unit.trim().slice(0, 30) : "";
  const range = ref ? parseRange(ref, printed) : null;
  if (!range) return null;
  const metric = { code: row.code, unit: row.unit };
  const unit = pickUnit(allowedUnits(metric), printed);
  const raw = unit === null ? null : fromCanonical(metric, Number(row.value), unit);
  if (raw === null) return null;
  const value = Number(raw.toPrecision(10));
  const cmp = !row.corrected && isCmp(d.comparator) ? d.comparator : undefined;
  let side = sideOf(value, range);
  if (cmp) {
    const below = cmp === "<" || cmp === "<=";
    const edge = below ? range.lo : range.hi;
    const out =
      edge !== undefined && (below ? value < edge || (value === edge && cmp === "<") : value > edge || (value === edge && cmp === ">"));
    if (out) side = below ? "L" : "H";
    else if (side !== null || (edge !== undefined && !(below && edge <= 0))) return null;
  }
  return { row, at: Number(row.start_ms), value, ...(cmp ? { cmp } : {}), unit: printed || unit || "", ref, side };
}

const ORDER = { new: 0, still: 1, back: 2 } as const;

export function findingsSince(db: Db, since: number, now: number): Findings {
  const done = db
    .all<{ id: number | bigint; meta: string | null }>(
      `SELECT i.id, i.meta FROM import i JOIN source s ON s.id = i.source_id WHERE s.connector = 'ocr' AND i.status = 'done'`,
    )
    .map((r) => ({ id: Number(r.id), meta: r.meta }));
  const upTo = Math.max(0, ...done.map((r) => r.id));
  const from = since > upTo ? 0 : since;
  const metrics = new Set<number>();
  for (const r of done) {
    if (r.id <= from) continue;
    for (const [id, [, last]] of Object.entries(parseMeta(r.meta).span ?? {})) if (last >= now - MAX_AGE) metrics.add(Number(id));
  }
  const list: Finding[] = [];
  for (const id of metrics) {
    const rows = db.all<Row>(
      `SELECT m.code, m.name, m.unit, o.value, o.start_ms, o.tz_min, o.import_id, o.corrected, o.detail
         FROM v_observation o JOIN metric m ON m.id = o.metric_id
        WHERE o.metric_id = ? AND o.start_ms <= ? AND typeof(o.value) IN ('integer', 'real')
        ORDER BY o.start_ms DESC, o.import_id DESC LIMIT ?`,
      [id, now + DAY, PER_METRIC],
    );
    const top = rows[0];
    if (!top || Number(top.import_id) <= from || Number(top.start_ms) < now - MAX_AGE) continue;
    const cur = judge(top);
    if (!cur) continue;
    let prev: Judged | null = null;
    for (const r of rows) {
      if (Number(r.start_ms) === cur.at) continue;
      prev = judge(r);
      break;
    }
    const before = prev?.side ?? null;
    const side = cur.side ?? before;
    if (!side) continue;
    const beside = prev && prev.unit === cur.unit ? prev : null;
    list.push({
      code: top.code,
      name: top.name,
      kind: cur.side === null ? "back" : cur.side === before ? "still" : "new",
      side,
      value: cur.value,
      ...(cur.cmp ? { cmp: cur.cmp } : {}),
      unit: cur.unit,
      ref: cur.ref,
      at: cur.at,
      tz_min: Number(top.tz_min),
      ...(beside
        ? {
            prev: {
              value: beside.value,
              ...(beside.cmp ? { cmp: beside.cmp } : {}),
              at: beside.at,
              tz_min: Number(beside.row.tz_min),
            },
          }
        : {}),
    });
  }
  list.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || b.at - a.at || (a.code < b.code ? -1 : 1));
  return { list, upTo };
}
