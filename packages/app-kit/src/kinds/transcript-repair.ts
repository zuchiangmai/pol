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
