import { parseMeta } from "./write.ts";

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
  by?: string;
  cmp?: "<" | ">" | "<=" | ">=";
  raw?: { value: number | string; unit?: string };
  summed?: true;
}

export const num = (v: unknown): number => Number(v);

function comparatorOf(detail: unknown): "<" | ">" | "<=" | ">=" | undefined {
  if (typeof detail !== "string") return undefined;
  try {
    const c = (JSON.parse(detail) as { comparator?: unknown }).comparator;
    return c === "<" || c === ">" || c === "<=" || c === ">=" ? c : undefined;
  } catch {
    return undefined;
  }
}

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

export function rowOf(r: Record<string, any>): LatestRow {
  const by = r.connector === "staff" ? (parseMeta(r.import_meta) as { by?: string }).by : undefined;
  const cmp = r.corrected ? undefined : comparatorOf(r.detail);
  const raw = r.connector === "manual" && !r.corrected ? rawOf(r.detail) : undefined;
  return {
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
    ...(cmp ? { cmp } : {}),
    ...(raw ? { raw } : {}),
  };
}

export const bare = ({ cmp: _cmp, raw: _raw, ...r }: LatestRow): LatestRow => r;

export const HISTORY_MAX = 200;
