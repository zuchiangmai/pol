import type { TranscriptSeg } from "./tape.ts";

const MIN_GAP_MS = 60_000;

export interface TranscriptGap {
  readonly startMs: number;
  readonly endMs: number;
}

const byTime = (a: TranscriptSeg, b: TranscriptSeg) => a.t - b.t;

export function transcriptGaps(segs: readonly TranscriptSeg[], durationMs: number): TranscriptGap[] {
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) return [];
  const spoken = segs.filter((s) => s.text.trim() && s.t >= 0 && s.t < durationMs).sort(byTime);
  if (!spoken.length) return [{ startMs: 0, endMs: durationMs }];
  const gaps: TranscriptGap[] = [];
  let end = 0;
  for (const line of spoken) {
    if (line.t - end >= MIN_GAP_MS) gaps.push({ startMs: end, endMs: line.t });
    end = Math.max(end, line.t + Math.max(0, line.d));
  }
  if (durationMs - end >= MIN_GAP_MS) gaps.push({ startMs: end, endMs: durationMs });
  return gaps;
}

export function fillTranscriptGaps(
  segs: readonly TranscriptSeg[],
  candidates: readonly TranscriptSeg[],
  gaps: readonly TranscriptGap[],
): TranscriptSeg[] {
  const merged = [...segs];
  const starts = new Set(segs.filter((s) => s.text.trim()).map((s) => s.t));
  let i = 0;
  for (const line of [...candidates].sort(byTime)) {
    if (!line.text.trim() || starts.has(line.t) || !Number.isSafeInteger(line.t) || !Number.isSafeInteger(line.d) || line.d < 0) continue;
    while (gaps[i] && line.t >= (gaps[i]?.endMs ?? 0)) i++;
    const gap = gaps[i];
    if (!gap) break;
    if (line.t < gap.startMs || line.t + line.d > gap.endMs) continue;
    merged.push(line);
    starts.add(line.t);
  }
  return merged.sort(byTime);
}

export function recordingBreaks(parts: readonly { t0: number; dur: number }[]): TranscriptGap[] {
  const gaps: TranscriptGap[] = [];
  let end = 0;
  for (const part of [...parts].sort((a, b) => a.t0 - b.t0)) {
    if (Math.abs(part.t0 - end) > 1000) gaps.push({ startMs: Math.min(part.t0, end), endMs: Math.max(part.t0, end) });
    end = Math.max(end, part.t0 + part.dur);
  }
  return gaps;
}

export function alignmentOffset(original: readonly TranscriptSeg[], backup: readonly TranscriptSeg[], gaps: readonly TranscriptGap[]) {
  if (!gaps.length) return;
  const unique = (lines: readonly TranscriptSeg[]) => {
    const times = new Map<string, number>();
    for (const line of lines) {
      const text = line.text.trim().toLowerCase().replace(/\s+/gu, " ");
      if (text.length >= 10) times.set(text, times.has(text) ? -1 : line.t);
    }
    return times;
  };
  const other = unique(backup);
  const offsets: number[] = [];
  let before = false,
    after = false;
  for (const [line, t] of unique(original)) {
    const matched = other.get(line);
    if (t < 0 || matched === undefined || matched < 0) continue;
    if (t < (gaps[0]?.startMs ?? 0)) before = true;
    if (t >= (gaps.at(-1)?.endMs ?? Infinity)) after = true;
    offsets.push(matched - t);
  }
  if (!before || !after || Math.max(...offsets) - Math.min(...offsets) > 1000) return;
  return offsets.sort((a, b) => a - b)[Math.floor(offsets.length / 2)];
}
