import type { DeckFlipPoint, TranscriptSeg } from "@pol/app-kit";

export function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;
}

function slideAtTime(flips: readonly DeckFlipPoint[] | undefined, tMs: number): number {
  if (!flips || flips.length === 0) return 0;
  let current = flips[0]?.page ?? 0;
  for (const flip of flips) {
    if (flip.t <= tMs) current = flip.page;
    else break;
  }
  return current;
}

export function buildTranscriptPromptLines(
  segs: readonly TranscriptSeg[],
  flips: readonly DeckFlipPoint[] | undefined,
  speakers: ReadonlyMap<string, string>,
): string[] {
  const lines: string[] = [];
  for (const seg of segs) {
    const clean = seg.text.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const page = slideAtTime(flips, seg.t);
    const speakerLabel = seg.sp !== "" ? (speakers.get(seg.sp) ?? seg.sp) : "";
    const sp = speakerLabel !== "" ? `[${speakerLabel}]` : "";
    const slideTag = page > 0 ? `(#${page})` : "";
    lines.push(`[${formatClock(seg.t)}]${slideTag}${sp} ${clean}`);
  }
  return lines;
}

export function slideSample<T>(slides: readonly T[], limit: number): readonly T[] {
  if (slides.length <= limit) return slides;
  const pages = Array.from({ length: limit }, (_, i) => Math.round((i * (slides.length - 1)) / Math.max(1, limit - 1)));
  return pages.flatMap((index) => slides.slice(index, index + 1));
}
