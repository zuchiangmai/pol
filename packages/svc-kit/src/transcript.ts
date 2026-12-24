import {
  type DeckFlipPoint,
  formatMaterialClock,
  readTranscript,
  readTranslation,
  type TranscriptFile,
  type TranscriptSeg,
} from "@pol/app-kit";
import { decode } from "@pol/zu";
import { asArray, asObject } from "./svc-kit.ts";

const WINDOW_CHARS = 28_000;
const MAX_PAID_WINDOWS = 4;
const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;

export interface TranscriptWindow<T> {
  readonly segs: readonly T[];
  readonly text?: string;
}

export interface HostTranscriptSegment {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly timeLabel: string;
  readonly text: string;
  readonly speaker?: string;
}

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

function parseClockToMs(hStr: string | undefined, mStr: string, sStr: string, msStr?: string): number {
  const h = hStr ? Number.parseInt(hStr, 10) : 0;
  const m = Number.parseInt(mStr, 10);
  const s = Number.parseInt(sStr, 10);
  const msRaw = msStr ? msStr.padEnd(3, "0").slice(0, 3) : "0";
  const ms = Number.parseInt(msRaw, 10);
  return Math.max(0, ((h * 60 + m) * 60 + s) * 1000 + (Number.isFinite(ms) ? ms : 0));
}

function stripSubtitleMarkup(raw: string): { readonly speaker?: string; readonly text: string } {
  let speaker: string | undefined;
  const voiceMatch = /<v(?:\.[^>\s]+)*\s+([^>]+)>/i.exec(raw);
  if (voiceMatch?.[1]) {
    speaker = voiceMatch[1].trim();
  }
  const cleaned = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/\{[^}]+\}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return speaker ? { speaker, text: cleaned } : { text: cleaned };
}

export function estimateSegmentDurationMs(text: string): number {
  let cjkCount = 0;
  for (const ch of text) {
    if (CJK_CHAR_RE.test(ch)) cjkCount += 1;
  }
  const words = text
    .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0).length;
  const estMs = Math.round(cjkCount * 240 + words * 380);
  return Math.max(2_500, Math.min(25_000, estMs));
}

export function parseSrtOrVttSegments(text: string): HostTranscriptSegment[] {
  const normalized = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cueTimeRe = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})(?:\s+.*)?$/;
  const out: HostTranscriptSegment[] = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length === 0) continue;
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)\b/i.test(lines[0] ?? "")) continue;

    let timeIdx = -1;
    let match: RegExpExecArray | null = null;
    for (let i = 0; i < Math.min(lines.length, 3); i++) {
      const m = cueTimeRe.exec(lines[i] ?? "");
      if (m) {
        timeIdx = i;
        match = m;
        break;
      }
    }
    if (timeIdx < 0 || !match) continue;
    const startMs = parseClockToMs(match[1], match[2] ?? "0", match[3] ?? "0", match[4]);
    const endMs = Math.max(startMs + 200, parseClockToMs(match[5], match[6] ?? "0", match[7] ?? "0", match[8]));
    const bodyRaw = lines.slice(timeIdx + 1).join(" ");
    const { speaker, text: cueText } = stripSubtitleMarkup(bodyRaw);
    if (!cueText) continue;
    out.push({
      index: out.length + 1,
      startMs,
      endMs,
      timeLabel: formatMaterialClock(startMs),
      text: cueText,
      ...(speaker ? { speaker } : {}),
    });
  }
  return out;
}

export function parsePlainTextTranscriptSegments(rawText: string): HostTranscriptSegment[] {
  const cleaned = rawText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .trim();
  if (!cleaned) return [];

  const lineClockRe = /^\[?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?\]?(?:\s*[-–—:]\s*|\s+)(.+)$/;
  const rawLines = cleaned
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));

  const clocked: Array<{ readonly startMs: number; readonly text: string }> = [];
  for (const line of rawLines) {
    const m = lineClockRe.exec(line);
    if (m?.[5]) {
      const startMs = parseClockToMs(m[1], m[2] ?? "0", m[3] ?? "0", m[4]);
      clocked.push({ startMs, text: m[5].trim() });
    }
  }
  if (clocked.length >= 2 || (clocked.length === 1 && rawLines.length === 1)) {
    return clocked.map((item, idx): HostTranscriptSegment => {
      const nextStart = clocked[idx + 1]?.startMs;
      const endMs = nextStart !== undefined && nextStart > item.startMs ? nextStart : item.startMs + estimateSegmentDurationMs(item.text);
      return {
        index: idx + 1,
        startMs: item.startMs,
        endMs,
        timeLabel: formatMaterialClock(item.startMs),
        text: item.text,
      };
    });
  }

  const sentences = cleaned
    .split(/\n{2,}|(?<=[。！？.!?])\s+/u)
    .map((s) =>
      s
        .replace(/^#+\s*/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((s) => s.length > 0);

  const out: HostTranscriptSegment[] = [];
  let cursorMs = 0;
  for (const sentence of sentences) {
    const dur = estimateSegmentDurationMs(sentence);
    out.push({
      index: out.length + 1,
      startMs: cursorMs,
      endMs: cursorMs + dur,
      timeLabel: formatMaterialClock(cursorMs),
      text: sentence,
    });
    cursorMs += dur;
  }
  return out;
}

export function parseJsonTranscriptSegments(bytes: Uint8Array): HostTranscriptSegment[] | undefined {
  const tapeParsed = readTranscript(bytes);
  if (tapeParsed && tapeParsed.segs.length > 0) {
    return tapeParsed.segs
      .filter((s) => s.text.trim().length > 0)
      .map((s, idx): HostTranscriptSegment => {
        const startMs = Math.max(0, Math.round(s.t));
        const dur = s.d > 0 ? Math.round(s.d) : estimateSegmentDurationMs(s.text);
        return {
          index: idx + 1,
          startMs,
          endMs: startMs + dur,
          timeLabel: formatMaterialClock(startMs),
          text: s.text.trim(),
          ...(s.sp ? { speaker: s.sp } : {}),
        };
      });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return undefined;
  }
  const obj = asObject(parsed);
  const rawSegments = asArray(obj?.segments) ?? (Array.isArray(parsed) ? parsed : undefined);
  if (!rawSegments || rawSegments.length === 0) return undefined;

  const out: HostTranscriptSegment[] = [];
  for (const item of rawSegments) {
    const seg = asObject(item);
    const text = typeof seg?.text === "string" ? seg.text.trim() : "";
    if (!text) continue;
    const startMs =
      typeof seg?.startMs === "number" && Number.isFinite(seg.startMs)
        ? Math.max(0, Math.round(seg.startMs))
        : typeof seg?.start_ms === "number" && Number.isFinite(seg.start_ms)
          ? Math.max(0, Math.round(seg.start_ms))
          : typeof seg?.start === "number" && Number.isFinite(seg.start)
            ? Math.max(0, Math.round(seg.start * 1000))
            : out.length > 0
              ? (out[out.length - 1]?.endMs ?? 0)
              : 0;
    const endMs =
      typeof seg?.endMs === "number" && Number.isFinite(seg.endMs)
        ? Math.max(startMs + 200, Math.round(seg.endMs))
        : typeof seg?.end_ms === "number" && Number.isFinite(seg.end_ms)
          ? Math.max(startMs + 200, Math.round(seg.end_ms))
          : typeof seg?.end === "number" && Number.isFinite(seg.end)
            ? Math.max(startMs + 200, Math.round(seg.end * 1000))
            : startMs + estimateSegmentDurationMs(text);
    const speaker = typeof seg?.speaker === "string" && seg.speaker.trim() !== "" ? seg.speaker.trim() : undefined;
    out.push({
      index: out.length + 1,
      startMs,
      endMs,
      timeLabel: formatMaterialClock(startMs),
      text,
      ...(speaker ? { speaker } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function toTranscriptFile(segments: readonly HostTranscriptSegment[]): TranscriptFile {
  const segs: TranscriptSeg[] = segments.map((s) => ({
    t: Math.max(0, Math.round(s.startMs)),
    d: Math.max(20, Math.round(s.endMs - s.startMs)),
    sp: s.speaker ?? "1",
    text: s.text,
  }));
  return { segs };
}

export function parseTextTranscriptToFile(rawText: string): TranscriptFile | undefined {
  const trimmed = rawText.trim();
  if (!trimmed) return undefined;
  const bytes = Buffer.from(trimmed, "utf8");
  const segments =
    parseJsonTranscriptSegments(bytes) ??
    (/\d{1,2}:\d{2}[,.]\d{1,3}\s*-->/.test(trimmed) ? parseSrtOrVttSegments(trimmed) : undefined) ??
    parsePlainTextTranscriptSegments(trimmed);
  if (!segments.length) return undefined;
  return toTranscriptFile(segments);
}

export function decodeStoredTranscriptSegs(bytes: Uint8Array | undefined): readonly TranscriptSeg[] | undefined {
  if (!bytes) return undefined;
  const direct = readTranscript(bytes);
  if (direct?.segs.length) return direct.segs;
  try {
    const decoded = asObject(decode(bytes));
    const nested = asObject(decoded?.body);
    const rawText = typeof decoded?.text === "string" ? decoded.text : typeof nested?.text === "string" ? nested.text : undefined;
    if (!rawText) return undefined;
    return parseTextTranscriptToFile(rawText)?.segs;
  } catch {
    return undefined;
  }
}

const normalizedSpeech = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}]+/gu, "");

function speechAnnotation(text: string) {
  if (!/^\s*[[(【]/u.test(text) || !/[\])】]\s*$/u.test(text)) return;
  const label = normalizedSpeech(text);
  if (/^(?:pause|silence|静音|停顿)$/u.test(label)) return "pause";
  if (/^(?:inaudible(?:remark)?|unintelligible|nospeech|blankaudio|backgroundnoise|听不清|无法识别|背景噪声)+$/u.test(label))
    return "unknown";
}

export const recapSpeechOnly = (lines: readonly TranscriptSeg[]) => lines.filter((line) => !speechAnnotation(line.text));

function repeatedSpeech(text: string) {
  if (text.length < 24) return false;
  const period = (text + text).indexOf(text, 1);
  return period * 4 <= text.length;
}

export function usableRecapSpeech(input: readonly TranscriptSeg[], durationMs?: number): TranscriptSeg[] {
  const lines = [...input].sort((a, b) => a.t - b.t);
  const bad = new Set<TranscriptSeg>();
  let previous = "";
  let run = 0;
  for (const [i, cue] of lines.entries()) {
    const text = normalizedSpeech(cue.text);
    const label = speechAnnotation(cue.text);
    if (
      !text ||
      label ||
      !Number.isSafeInteger(cue.t) ||
      cue.t < 0 ||
      !Number.isSafeInteger(cue.d) ||
      cue.d <= 0 ||
      (durationMs !== undefined && (cue.t >= durationMs || cue.t + cue.d > durationMs + 5000)) ||
      repeatedSpeech(text)
    ) {
      bad.add(cue);
    }
    const last = lines[i - 1];
    if (!last || last.sp !== cue.sp || text !== previous || cue.t - last.t - last.d > 5000) run = i;
    if (!label && text.length >= 8 && i - run >= 2) {
      if (i - run === 2) for (const line of lines.slice(run, i)) bad.add(line);
      bad.add(cue);
    }
    previous = text;
  }
  return lines
    .filter((line) => !bad.has(line))
    .map((line) => (durationMs !== undefined && line.t + line.d > durationMs ? { ...line, d: Math.max(1, durationMs - line.t) } : line));
}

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

export function mergeTranscriptSegs(
  baseBytes: Uint8Array | undefined,
  patchBytesList: readonly (Uint8Array | undefined)[],
): TranscriptSeg[] {
  const segMap = new Map<number, TranscriptSeg>();
  for (const seg of decodeStoredTranscriptSegs(baseBytes) ?? []) {
    if (seg.text.trim() !== "") segMap.set(seg.t, seg);
  }
  for (const patchBytes of patchBytesList) {
    if (!patchBytes) continue;
    for (const seg of readTranslation(patchBytes)?.segs ?? []) {
      if (seg.text.trim() !== "" && !segMap.has(seg.t)) {
        segMap.set(seg.t, { t: seg.t, d: 2000, sp: "1", text: seg.text });
      }
    }
  }
  return [...segMap.values()].sort((a, b) => a.t - b.t);
}
