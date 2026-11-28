/* 给外部分析的导出：观测行 → 一个 CSV（纯函数，界面文字由调用方给）。人和 AI 都读得懂：
     UTF-8 开头带 BOM（Excel 打开中文不乱码），CRLF，按 RFC 4180 转义；
     每条数据一行，按时间排：日期、时间、时区、结束时间、类别、指标、数值、单位、参考范围、高低、来源、指标编号；
     毫秒存的时长（睡眠阶段）和时段（在床时长）写成分钟；删失值写成「<0.5」；文字结果按界面语言；
     名字、文字结果、参考范围以 = + @ 开头的前面加 '（以「-」开头又不是数的也加），免得用表格软件打开时被当成公式。
   来源只给类型（WHOOP、检测室……），身份、设备编号、WHOOP 用户号和记录号、服务人员、化验单原文都不在这里，也不该交给这里。 */
import { type GroupKey, groupOf } from "./export-groups.ts";
import { unitLabel } from "./model.ts";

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
  /** 来源类型（source.connector）：lab、staff、manual、ocr、whoop、room…… */
  source: string;
  cmp?: "<" | ">" | "<=" | ">=";
  /** 化验单上印的参考范围、高低标记 */
  ref?: string;
  flag?: "H" | "L";
  /** 手动录入时只填了日期（detail.precision = day）：不写时刻 */
  dayOnly?: boolean;
}

export interface CsvLabels {
  /** 12 列的表头 */
  head: readonly string[];
  group(g: GroupKey): string;
  name(code: string, name: string): string;
  unit(u: string): string;
  text(s: string): string;
  source(s: string): string;
  sex: string;
  birth: string;
}

export interface CsvOptions {
  /** 只保留日期，不带时刻和时区 */
  dateOnly: boolean;
  labels: CsvLabels;
  /** 用户在导出页现填的性别、出生年月；不给就没有这两行 */
  basic?: { sex: string; birth: string };
}

const pad = (n: number) => String(n).padStart(2, "0");
/** 当地的日期、时刻（start_ms + 时区偏移，按 UTC 读） */
function local(ms: number, tz: number): { date: string; time: string } {
  const d = new Date(ms + tz * 60_000);
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
  };
}
const offset = (tz: number) => `${tz < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(tz) / 60))}:${pad(Math.abs(tz) % 60)}`;
/** 去掉浮点尾巴：61.000000000000014 → 61 */
const clean = (n: number) => String(Number(n.toPrecision(12)));
const DURATION: Record<string, number> = { ms: 1, s: 1000, min: 60_000, h: 3_600_000 };

/** 用户写进去的文字（名字、文字结果、参考范围）：表格软件会把 = + @ 开头的当公式 */
const risky = (t: string) => /^[=+@\t\r]/.test(t) || (t.startsWith("-") && t.length > 1 && !/^-\d+(\.\d+)?$/.test(t));
/* 开头有空格（含不换行空格）的也看去掉空格后的样子 */
const defuse = (s: string) => (risky(s) || risky(s.replace(/^[\s\u00a0]+/, "")) ? `'${s}` : s);
/** 睡眠里真正的时长（深睡、浅睡、清醒、小睡……）；同组里也有毫秒存的心率变异性、时间戳、指数，不是时长 */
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
  /* 睡眠里的时长（毫秒存的）一律写成分钟，同一个指标一个单位；心率变异性也是毫秒，但不是时长，照旧 */
  const per = Object.hasOwn(DURATION, r.unit) ? DURATION[r.unit] : 0;
  if (per && isSleepDuration(r)) return { value: clean(Math.round((r.value * per) / 6_000) / 10), unit: "min" };
  /* 更正过的值：原来的比较符不再算数 */
  const cmp = r.corrected ? "" : (r.cmp ?? "");
  return { value: `${cmp}${clean(r.value)}`, unit: defuse(l.unit(unitLabel(r.unit))) };
}

export function buildCsv(rows: readonly ExportRow[], o: CsvOptions): string {
  const l = o.labels;
  const lines: string[][] = [[...l.head]];
  if (o.basic) {
    lines.push(["", "", "", "", "", l.sex, defuse(o.basic.sex), "", "", "", "", ""]);
    lines.push(["", "", "", "", "", l.birth, defuse(o.basic.birth), "", "", "", "", ""]);
  }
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
      /* 更正过的值：印的参考范围和高低是针对原值的，不再写 */
      r.ref && !r.corrected ? defuse(r.ref) : "",
      r.corrected ? "" : r.flag === "H" ? "↑" : r.flag === "L" ? "↓" : "",
      defuse(l.source(r.source)),
      defuse(r.code),
    ]);
  }
  return `﻿${lines.map((cols) => cols.map(cell).join(",")).join("\r\n")}\r\n`;
}
