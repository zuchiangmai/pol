import type { OcrLine } from "./types.ts";

/** A text run from a PDF page's text layer, in page pixels: x is the left edge, y the baseline, h the font height. */
export interface TextRun {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const MIN_CHARS = 20;
const MAX_BAD = 0.1;
const SAME_LINE = 0.35;
const JOIN_GAP = 0.6;
const SPLIT = /\s{2,}|\t/;

const bad = (c: string) => {
  const n = c.codePointAt(0) ?? 0;
  return n === 0xfffd || (n >= 0xe000 && n <= 0xf8ff) || n < 0x20;
};

function pieces(r: TextRun): TextRun[] {
  const s = r.str.normalize("NFKC");
  if (!s.trim()) return [];
  const len = [...s].length;
  const per = r.w / Math.max(len, 1);
  const out: TextRun[] = [];
  let at = 0;
  for (const part of s.split(new RegExp(`(${SPLIT.source})`))) {
    const n = [...part].length;
    if (part.trim() && !SPLIT.test(part)) {
      const lead = [...part].length - [...part.trimStart()].length;
      const t = part.trim();
      out.push({ str: t, x: r.x + (at + lead) * per, y: r.y, w: [...t].length * per, h: r.h });
    }
    at += n;
  }
  return out;
}

/**
 * Turns a page's text runs into OCR-shaped lines: splits a run at wide spaces, then joins runs on the same baseline
 * whose gap is narrower than a space, so a table cell that the PDF wrote in several runs becomes one box.
 */
export function textLines(runs: readonly TextRun[]): OcrLine[] {
  const all = runs.flatMap(pieces).filter((r) => r.h > 0 && Number.isFinite(r.x) && Number.isFinite(r.y));
  all.sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: TextRun[][] = [];
  for (const r of all) {
    const row = rows.find((g) => Math.abs((g[0] as TextRun).y - r.y) < SAME_LINE * Math.max((g[0] as TextRun).h, r.h));
    if (row) row.push(r);
    else rows.push([r]);
  }
  const out: OcrLine[] = [];
  const emit = (c: TextRun) => out.push({ text: c.str, box: { x: c.x, y: c.y - c.h, w: c.w, h: c.h }, score: 1 });
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    const cells: TextRun[] = [];
    for (const r of row) {
      const prev = cells.at(-1);
      const gap = prev ? r.x - (prev.x + prev.w) : Number.POSITIVE_INFINITY;
      if (!prev || gap >= JOIN_GAP * Math.max(prev.h, r.h)) {
        cells.push({ ...r });
        continue;
      }
      const sp = gap > 0.2 * r.h && /\w$/.test(prev.str) && /^\w/.test(r.str) ? " " : "";
      const right = Math.max(prev.x + prev.w, r.x + r.w);
      cells[cells.length - 1] = {
        str: prev.str + sp + r.str,
        x: prev.x,
        y: Math.max(prev.y, r.y),
        w: right - prev.x,
        h: Math.max(prev.h, r.h),
      };
    }
    cells.forEach(emit);
  }
  return out;
}

/** Whether a page's text layer is worth reading instead of the rendered image: enough characters, few unmapped glyphs. */
export function usable(lines: readonly OcrLine[]): boolean {
  const chars = lines.flatMap((l) => [...l.text.replace(/\s/g, "")]);
  if (chars.length < MIN_CHARS) return false;
  return chars.filter(bad).length / chars.length <= MAX_BAD;
}

interface ImageOps {
  save: number;
  restore: number;
  transform: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
  paintImageXObject: number;
  paintInlineImageXObject: number;
  paintImageMaskXObject: number;
  paintImageXObjectRepeat: number;
  paintImageMaskXObjectRepeat: number;
  paintInlineImageXObjectGroup: number;
  paintImageMaskXObjectGroup: number;
}

const numbers = (m: unknown): number[] | null =>
  Array.isArray(m) ? m.map(Number) : m instanceof Float32Array || m instanceof Float64Array ? Array.from(m) : null;

const det = (m: unknown): number => {
  const [a = 1, b = 0, c = 0, d = 1] = numbers(m) ?? [];
  return a * d - b * c;
};

const pairs = (m: unknown): number => (numbers(m)?.length ?? 2) / 2;

const transforms = (list: unknown): number =>
  Array.isArray(list) ? list.reduce((n: number, x: unknown) => n + Math.abs(det((x as { transform?: unknown } | null)?.transform)), 0) : 0;

/**
 * How much of a page its images cover, from the page's operator list: each image is the unit square under the current
 * transform, so its area is the transform's determinant, including the repeated and grouped draws pdf.js folds small
 * images into. Overlaps count twice; the share is capped at 1.
 */
export function imageShare(list: { fnArray: readonly number[]; argsArray: readonly unknown[] }, op: ImageOps, pageArea: number): number {
  const stack: number[] = [];
  let scale = 1;
  let area = 0;
  list.fnArray.forEach((fn, i) => {
    const raw = list.argsArray[i];
    const args: unknown[] = Array.isArray(raw) ? raw : [];
    if (fn === op.save) stack.push(scale);
    else if (fn === op.restore) scale = stack.pop() ?? 1;
    else if (fn === op.transform) scale *= det(args);
    else if (fn === op.paintFormXObjectBegin) {
      stack.push(scale);
      scale *= det(args[0]);
    } else if (fn === op.paintFormXObjectEnd) scale = stack.pop() ?? 1;
    else if (fn === op.paintImageXObject || fn === op.paintInlineImageXObject || fn === op.paintImageMaskXObject) area += Math.abs(scale);
    else if (fn === op.paintImageXObjectRepeat) area += Math.abs(scale * Number(args[1]) * Number(args[2])) * pairs(args[3]);
    else if (fn === op.paintImageMaskXObjectRepeat) area += Math.abs(scale * det(args.slice(1, 5))) * pairs(args[5]);
    else if (fn === op.paintInlineImageXObjectGroup) area += Math.abs(scale) * transforms(args[1]);
    else if (fn === op.paintImageMaskXObjectGroup) area += Math.abs(scale) * transforms(args[0]);
  });
  return pageArea > 0 ? Math.min(1, area / pageArea) : 0;
}
