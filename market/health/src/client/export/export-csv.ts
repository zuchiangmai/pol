import { type GroupKey, groupOf } from "../export-groups.ts";
import { unitLabel } from "../model.ts";

export interface ExportRow {
  code: string;
  name: string;
  unit: string;
  agg: string;
  start_ms: number;
  end_ms: number | null;
  tz_min: number;
  value: number | string | null;
  corrected: boolean;
  source: string;
  cmp?: "<" | ">" | "<=" | ">=";
  ref?: string;
  flag?: "H" | "L";
  dayOnly?: boolean;
}

export interface CsvLabels {
  head: readonly string[];
  group(g: GroupKey): string;
  name(code: string, name: string): string;
  unit(u: string): string;
  text(s: string): string;
  source(s: string): string;
  sex: string;
  birth: string;
}

export interface ExportCount {
  code: string;
  name: string;
  unit: string;
  n: number;
  first: number;
  last: number;
}

interface CsvOptions {
  dateOnly: boolean;
  labels: CsvLabels;
  basic?: { sex: string; birth: string };
}

const pad = (n: number) => String(n).padStart(2, "0");
function local(ms: number, tz: number): { date: string; time: string } {
  const d = new Date(ms + tz * 60_000);
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
  };
}
const offset = (tz: number) => `${tz < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(tz) / 60))}:${pad(Math.abs(tz) % 60)}`;
const clean = (n: number) => String(Number(n.toPrecision(12)));
const DURATION: Record<string, number> = { ms: 1, s: 1000, min: 60_000, h: 3_600_000 };

const risky = (t: string) => /^[=+@\t\r]/.test(t) || (t.startsWith("-") && t.length > 1 && !/^-\d+(\.\d+)?$/.test(t));
const defuse = (s: string) => (risky(s) || risky(s.replace(/^[\s\u00a0]+/, "")) ? `'${s}` : s);
const isSleepDuration = (r: ExportRow) =>
  groupOf(r) === "sleep" &&
  /light|deep|\brem\b|awake|nap|asleep|in bed|duration|latency/i.test(r.name) &&
  !/hrv|rmssd|sdnn|index|capacity|heart|start|end|report/i.test(r.name);
const cell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

function cellValue(r: ExportRow, l: CsvLabels): { value: string; unit: string } {
  if (r.agg === "interval")
    return r.end_ms === null ? { value: "", unit: "" } : { value: clean(Math.round((r.end_ms - r.start_ms) / 6_000) / 10), unit: "min" };
  if (r.value === null) return { value: "", unit: "" };
  if (typeof r.value === "string") return { value: defuse(l.text(r.value)), unit: "" };
  const per = Object.hasOwn(DURATION, r.unit) ? DURATION[r.unit] : 0;
  if (per && isSleepDuration(r)) return { value: clean(Math.round((r.value * per) / 6_000) / 10), unit: "min" };
  const cmp = r.corrected ? "" : (r.cmp ?? "");
  return { value: `${cmp}${clean(r.value)}`, unit: defuse(l.unit(unitLabel(r.unit))) };
}

const joined = (lines: readonly string[][]): string => lines.map((cols) => `${cols.map(cell).join(",")}\r\n`).join("");

export function csvHead(o: CsvOptions): string {
  const l = o.labels;
  const lines: string[][] = [[...l.head]];
  if (o.basic) {
    lines.push(["", "", "", "", "", l.sex, defuse(o.basic.sex), "", "", "", "", ""]);
    lines.push(["", "", "", "", "", l.birth, defuse(o.basic.birth), "", "", "", "", ""]);
  }
  return `﻿${joined(lines)}`;
}

export function csvRows(rows: readonly ExportRow[], o: CsvOptions): string {
  const l = o.labels;
  const lines: string[][] = [];
  const sorted = [...rows].sort((a, b) => a.start_ms - b.start_ms || a.code.localeCompare(b.code));
  for (const r of sorted) {
    const at = local(r.start_ms, r.tz_min);
    const end = r.end_ms === null ? null : local(r.end_ms, r.tz_min);
    const v = cellValue(r, l);
    lines.push([
      at.date,
      o.dateOnly || r.dayOnly ? "" : at.time,
      o.dateOnly || r.dayOnly ? "" : offset(r.tz_min),
      end ? (o.dateOnly ? end.date : `${end.date} ${end.time}`) : "",
      l.group(groupOf(r)),
      defuse(l.name(r.code, r.name)),
      v.value,
      v.unit,
      r.ref && !r.corrected ? defuse(r.ref) : "",
      r.corrected ? "" : r.flag === "H" ? "↑" : r.flag === "L" ? "↓" : "",
      defuse(l.source(r.source)),
      defuse(r.code),
    ]);
  }
  return joined(lines);
}
