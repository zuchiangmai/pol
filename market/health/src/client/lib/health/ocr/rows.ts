import type { Box, OcrLine } from "./types.ts";

export interface Item {
  name: string;
  panel?: string;
  specimen?: "urine";
  v: number | string;
  cmp?: "<" | ">" | "<=" | ">=";
  unit: string;
  ref?: string;
  flag?: "H" | "L";
  text: string;
}

const cy = (b: Box) => b.y + b.h / 2;

const overlap = (a: Box, b: { y: number; h: number }): number => {
  const top = Math.max(a.y, b.y);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  return Math.max(0, bottom - top) / Math.min(a.h, b.h);
};

interface Row {
  y: number;
  h: number;
  cells: OcrLine[];
}

export function groupRows(lines: readonly OcrLine[]): Row[] {
  const rows: Row[] = [];
  for (const l of [...lines].sort((a, b) => cy(a.box) - cy(b.box))) {
    const row = rows.find((r) => overlap(l.box, r) > 0.5);
    if (row) {
      const top = Math.min(row.y, l.box.y);
      row.h = Math.max(row.y + row.h, l.box.y + l.box.h) - top;
      row.y = top;
      row.cells.push(l);
    } else rows.push({ y: l.box.y, h: l.box.h, cells: [l] });
  }
  for (const r of rows) r.cells.sort((a, b) => a.box.x - b.box.x);
  return rows.sort((a, b) => a.y - b.y);
}

const digits = (s: string): string => (/[0-9]/.test(s) && /^[0-9Oo.,\-–—~<>≤≥↑↓HL%*\s]+$/.test(s) ? s.replace(/[Oo]/g, "0") : s);
const thousands = (s: string): string => s.replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, (m) => m.replace(/,/g, ""));

const decimal = (s: string): string => s.replace(/^([<>≤≥=\s]*-?\d+),(\d{1,2})(?!\d)/, "$1.$2");

const FLAG: Record<string, "H" | "L"> = { H: "H", h: "H", "↑": "H", "\u9ad8": "H", L: "L", l: "L", "↓": "L", "\u4f4e": "L" };
const QUAL =
  /^(阴性|阳性|弱阳性|正常|异常|未检出|检出|痕量|neg(ative)?|pos(itive)?|normal|abnormal|trace|nil|none|absent|present|reactive|non-?reactive|borderline|equivocal|indeterminate|detected|not ?detected|few|rare|occasional|moderate|many|numerous|clear|hazy|cloudy|turbid|slightly ?turbid|yellow|pale ?yellow|light ?yellow|dark ?yellow|straw|amber|colou?rless|orange|red|brown|[1-4]\+|[+\-±]{1,4})$/i;
const SHORT_TEXT = /^[A-Za-z一-鿿][A-Za-z一-鿿 +\-/]{0,23}$/;
const RANGE_RESULT = /^(\d+(?:\.\d+)?)\s*[-–—~]\s*(\d+(?:\.\d+)?)$/;

export function parseValue(raw: string, inResultColumn = false): { v: number | string; cmp?: Item["cmp"]; flag?: "H" | "L" } | null {
  const s = decimal(thousands(digits(raw.normalize("NFKC").trim().replace(/−/g, "-"))));
  const m = /^(<=|>=|<|>|≤|≥)?\s*(-?\d+(?:\.\d+)?)\s*([HLhl↑↓高低])?\s*\*?$/.exec(s);
  if (m) {
    const c = m[1];
    const cmp = c === "≤" ? "<=" : c === "≥" ? ">=" : (c as Item["cmp"] | undefined);
    return { v: Number(m[2]), ...(cmp ? { cmp } : {}), ...(m[3] ? { flag: FLAG[m[3]] as "H" | "L" } : {}) };
  }
  if (inResultColumn) {
    const r = RANGE_RESULT.exec(s);
    if (r) return { v: `${r[1]}-${r[2]}` };
  }
  const q = /^(.*?)\s*([↑↓])?$/.exec(s);
  let text = (q?.[1] ?? s).trim();
  const paren = /^(.*?)\s*[（(]\s*([^()（）]*?)\s*[)）]$/.exec(text);
  if (paren) {
    const base = (paren[1] ?? "").trim();
    const inner = (paren[2] ?? "").trim();
    if (!base && QUAL.test(inner)) text = inner;
    else if (QUAL.test(base)) text = base;
  }
  const flag = q?.[2] ? { flag: FLAG[q[2]] as "H" | "L" } : {};
  if (QUAL.test(text)) return { v: text, ...flag };
  if (inResultColumn && SHORT_TEXT.test(text) && /[a-z一-鿿]/i.test(text)) return { v: text.replace(/\s+/g, " "), ...flag };
  return null;
}
