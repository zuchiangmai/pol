const WINDOW_CHARS = 28_000;
const MAX_PAID_WINDOWS = 4;

export interface TranscriptWindow<T> {
  readonly segs: readonly T[];
  readonly text?: string;
}

/** Keeps every cue in order. Windows without prompt text must be rendered from the source without an AI call. */
export function transcriptWindows<T>(segs: readonly T[], render: (seg: T) => string): TranscriptWindow<T>[] {
  const lines = segs.map(render);
  const spans: { start: number; end: number }[] = [];
  let start = 0;
  let size = 0;
  for (const [index, line] of lines.entries()) {
    if (index > start && size + line.length > WINDOW_CHARS) {
      spans.push({ start, end: index });
      start = index;
      size = 0;
    }
    size += line.length + 1;
  }
  if (start < lines.length) spans.push({ start, end: lines.length });
  const selected =
    spans.length <= MAX_PAID_WINDOWS
      ? spans
      : Array.from({ length: MAX_PAID_WINDOWS }, (_, i) => spans[Math.round((i * (spans.length - 1)) / (MAX_PAID_WINDOWS - 1))]);
  const windows: TranscriptWindow<T>[] = [];
  let cursor = 0;
  for (const span of selected) {
    if (!span) continue;
    if (cursor < span.start) windows.push({ segs: segs.slice(cursor, span.start) });
    const cues = segs.slice(span.start, span.end);
    windows.push({ segs: cues, text: transcriptExcerpts(cues, render, WINDOW_CHARS) });
    cursor = span.end;
  }
  return windows;
}

function clipLine(line: string, limit: number): string {
  if (line.length <= limit) return line;
  if (limit < 3) return limit > 0 ? "…" : "";
  const half = Math.floor((limit - 1) / 2);
  const head = line.slice(0, half).replace(/[\uD800-\uDBFF]$/, "");
  const tail = line.slice(-half).replace(/^[\uDC00-\uDFFF]/, "");
  return `${head}…${tail}`;
}

/** Fits chronological source lines by retaining both endpoints, then filling gaps from the middle out. */
export function transcriptExcerpts<T>(segs: readonly T[], render: (seg: T, index: number) => string, maxChars: number): string {
  if (!segs.length || maxChars <= 0) return "";
  const lines = segs.map(render);
  if (lines.reduce((total, line) => total + line.length + 1, -1) <= maxChars) return lines.join("\n");
  const keep = new Map<number, string>();
  let remaining = maxChars;
  const take = (i: number): void => {
    const line = lines[i];
    if (line === undefined || remaining <= 0) return;
    const cap = Math.floor((maxChars + 1) / Math.min(3, lines.length)) - 1;
    const text = clipLine(line, Math.max(1, cap));
    if (text.length <= remaining) {
      keep.set(i, text);
      remaining -= text.length + 1;
    }
  };
  take(0);
  if (lines.length > 1) take(lines.length - 1);
  const gaps: [number, number][] = [[0, lines.length - 1]];
  for (const [left, right] of gaps) {
    if (remaining <= 0) break;
    if (right <= left + 1) continue;
    const mid = Math.floor((left + right) / 2);
    take(mid);
    if (mid > left + 1) gaps.push([left, mid]);
    if (right > mid + 1) gaps.push([mid, right]);
  }
  return [...keep.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, line]) => line)
    .join("\n");
}
