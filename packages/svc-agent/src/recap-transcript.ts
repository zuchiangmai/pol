import type { DeckFlipPoint, RecapEdition, RecapSource, TranscriptSeg } from "@pol/app-kit";

const MAX_BLOCKS = 120;
const MAX_PARAGRAPH = 5000;
const MAX_BODY = 200_000;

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
    const line = `[${formatClock(seg.t)}]${slideTag}${sp} ${clean}`;
    lines.push(line);
  }
  return lines;
}

export function slideSample<T>(slides: readonly T[], limit: number): readonly T[] {
  if (slides.length <= limit) return slides;
  const pages = Array.from({ length: limit }, (_, i) => Math.round((i * (slides.length - 1)) / Math.max(1, limit - 1)));
  return pages.flatMap((index) => slides.slice(index, index + 1));
}

interface Paragraph {
  readonly kind: "paragraph";
  readonly timeLabel: string;
  readonly slide?: number;
  text: string;
}

function paragraphs(source: RecapSource, speech: readonly TranscriptSeg[], compact: boolean) {
  const turns = source.flips ?? [];
  const lines: { t: number; block: Paragraph }[] = [];
  let index = 0;
  let page = 0;
  for (const cue of speech) {
    let turn = turns[index];
    while (turn && turn.t <= cue.t) {
      page = turn.page;
      turn = turns[++index];
    }
    if (source.flipEnd !== undefined && cue.t >= source.flipEnd) page = 0;
    const slide = page > 0 && !compact ? page : undefined;
    const timeLabel = formatClock(cue.t);
    const marker = compact && page > 0 ? ` (#${page})` : "";
    let text = `[${timeLabel}]${marker} ${cue.sp ? `${cue.sp} · ` : ""}${cue.text}`;
    const previous = lines.at(-1)?.block;
    if (previous && previous.slide === slide && previous.text.length + 1 + text.length <= MAX_PARAGRAPH) {
      previous.text += `\n${text}`;
      continue;
    }
    while (text) {
      if (lines.length >= MAX_BLOCKS) return;
      const width = Math.ceil(text.length / Math.ceil(text.length / MAX_PARAGRAPH));
      const to = width < text.length && /[\uD800-\uDBFF]/.test(text.charAt(width - 1)) ? width - 1 : width;
      const part = text.slice(0, to);
      if (!part.trim()) throw new Error("The transcript contains an oversized blank section. Check the original recording.");
      lines.push({ t: cue.t, block: { kind: "paragraph", timeLabel, ...(slide ? { slide } : {}), text: part } });
      text = text.slice(to);
    }
  }
  return lines;
}

function tooLong() {
  return new Error("The complete transcript is too long for a Post draft. Split the recording into shorter sessions.");
}

export function sourceTranscript(source: RecapSource, speech: readonly TranscriptSeg[]): RecapEdition {
  const pictures = source.pictures.filter((p) => p.slide && p.slide > 0).sort((a, b) => (a.slide ?? 0) - (b.slide ?? 0));
  if (!pictures.length) throw new Error("Slides + Transcript needs at least one original presentation slide.");
  const timed = source.flips?.some((turn) => turn.page > 0);
  const slides = pictures.map(({ cid, mime, size, slide }, index) => {
    const t = source.flips?.find((turn) => turn.page === slide)?.t;
    return {
      t: t ?? (!timed && index === 0 ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY),
      block: {
        kind: "image" as const,
        cid,
        mime,
        size,
        ...(slide ? { slide } : {}),
        ...(t !== undefined ? { timeLabel: formatClock(t) } : {}),
      },
    };
  });
  const slideCount = source.slideCount ?? slides.length;
  const draft = (lines: NonNullable<ReturnType<typeof paragraphs>>, images: Readonly<typeof slides>): RecapEdition => ({
    edition: "manuscript",
    verbatim: true,
    slideCount,
    blocks: [...images, ...lines].sort((a, b) => a.t - b.t).map((item) => item.block),
  });
  const precise = (edition: RecapEdition): RecapEdition => {
    if (!source.recordingParts?.length || !source.audio || speech.length > 12000) return edition;
    const full = { ...edition, cueTimes: speech.flatMap((cue) => [cue.t, cue.d]) };
    return JSON.stringify(full).length <= MAX_BODY ? full : edition;
  };
  const byPage = paragraphs(source, speech, false);
  if (byPage && byPage.length + slides.length <= MAX_BLOCKS) {
    const complete = draft(byPage, slides);
    if (JSON.stringify(complete).length <= MAX_BODY) return precise(complete);
  }
  const lines = paragraphs(source, speech, true);
  if (!lines) throw tooLong();
  const available = MAX_BODY - JSON.stringify(draft(lines, [])).length;
  const sizes = new Map(slides.map((s) => [s, JSON.stringify(s.block).length + 1]));
  for (let count = Math.min(slides.length, MAX_BLOCKS - lines.length); count > 0; count--) {
    const selected = slideSample(slides, count);
    if (selected.reduce((sum, s) => sum + (sizes.get(s) ?? 0), 0) <= available) return precise(draft(lines, selected));
  }
  throw tooLong();
}
