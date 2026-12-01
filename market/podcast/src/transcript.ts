import { clipLength, clipStarts } from "./edit.ts";
import type { Clip, EpisodeDraft, SttToken, TranscriptSeg } from "./model.ts";

const MIN_SEG_MS = 20;
const PAUSE_GAP_MS = 350;
const MAX_SEG_CHARS = 24;
const MAX_SEG_MS = 4000;
const HARD_BREAK = /[。！？!?；;…\n]$/;
const SOFT_BREAK = /[，,、：:]$/;
const ONLY_PUNCT = /^[，。！？；：、,.!?;:…\s]+$/;

/** Visual and timeline state of one transcript segment derived from `draft.clips` and `draft.ignoredSegs`. */
export interface SegmentView {
  readonly seg: TranscriptSeg;
  readonly state: "active" | "ignored" | "deleted";
  readonly episodeFromMs: number | undefined;
  readonly episodeToMs: number | undefined;
}

interface ActiveCue {
  readonly segId: string;
  readonly speakerId: string;
  readonly speaker: string;
  readonly fromMs: number;
  readonly toMs: number;
  readonly text: string;
}

/** Groups STT tokens into natural phrase segments anchored in session time. */
export function buildTranscriptSegs(
  session: string,
  offsetMs: number,
  tokens: readonly SttToken[],
  fallbackText: string | undefined,
  fallbackDurationMs: number,
  newId: () => string,
): TranscriptSeg[] {
  const out: TranscriptSeg[] = [];
  if (tokens.length === 0) {
    const clean = (fallbackText ?? "").trim();
    if (!clean) return out;
    return [
      {
        id: newId(),
        session,
        fromMs: Math.max(0, Math.round(offsetMs)),
        toMs: Math.max(0, Math.round(offsetMs)) + Math.max(500, Math.round(fallbackDurationMs)),
        speaker: "1",
        text: clean.slice(0, 500),
      },
    ];
  }

  let bufText = "";
  let bufFrom = 0;
  let bufTo = 0;
  let bufSpeaker = "";

  const flush = (): void => {
    const text = bufText.trim();
    if (text) {
      const fromMs = Math.max(0, Math.round(bufFrom));
      const toMs = Math.max(fromMs + MIN_SEG_MS, Math.round(bufTo));
      out.push({
        id: newId(),
        session,
        fromMs,
        toMs,
        speaker: bufSpeaker || "1",
        text: text.slice(0, 500),
      });
    }
    bufText = "";
    bufFrom = 0;
    bufTo = 0;
  };

  for (const tok of tokens) {
    const raw = tok.text;
    if (!raw) continue;
    const speaker = (tok.speaker ?? "").trim() || bufSpeaker || "1";
    const tStart = Math.max(0, offsetMs + Math.round(tok.start));
    const tEnd = Math.max(tStart + MIN_SEG_MS, offsetMs + Math.round(tok.end));
    const isPunct = ONLY_PUNCT.test(raw);

    if (bufText !== "" && !isPunct) {
      const speakerChanged = speaker !== bufSpeaker;
      const pauseBreak = tStart - bufTo >= PAUSE_GAP_MS;
      const lenBreak = ([...bufText.trim()].length >= MAX_SEG_CHARS || bufTo - bufFrom >= MAX_SEG_MS) && /^[\s\u4e00-\u9fff]/.test(raw);
      if (speakerChanged || pauseBreak || lenBreak) flush();
    }

    if (bufText === "") {
      bufFrom = tStart;
      bufTo = tEnd;
      bufSpeaker = speaker;
      bufText = raw;
    } else {
      bufText += raw;
      bufTo = Math.max(bufTo, tEnd);
    }

    const trimmed = bufText.trim();
    if (HARD_BREAK.test(trimmed)) {
      flush();
    } else if (SOFT_BREAK.test(trimmed) && ([...trimmed].length >= 6 || bufTo - bufFrom >= 1200)) {
      flush();
    }
  }
  flush();

  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1] as TranscriptSeg;
    const cur = out[i] as TranscriptSeg;
    if (cur.fromMs < prev.toMs && cur.toMs > prev.toMs + MIN_SEG_MS) {
      out[i] = { ...cur, fromMs: prev.toMs };
    }
  }
  return out;
}

/** Resolves the display label for a transcript speaker key. */
export function speakerNameOf(
  draft: Pick<EpisodeDraft, "transcript" | "assets">,
  speakerId: string,
  fallback: (id: string) => string,
): string {
  const mapped = draft.transcript?.speakers[speakerId]?.trim();
  if (mapped) return mapped;
  const key = speakerId.trim();
  return key ? fallback(key) : "";
}

/** Distinct speaker keys present in the draft's transcript in order of first appearance. */
export function distinctSpeakersOf(draft: Pick<EpisodeDraft, "transcript">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const seg of draft.transcript?.segs ?? []) {
    if (!seg.speaker || seen.has(seg.speaker)) continue;
    seen.add(seg.speaker);
    out.push(seg.speaker);
  }
  return out;
}

function firstEpisodeSpan(
  clips: readonly Clip[],
  starts: readonly number[],
  seg: TranscriptSeg,
): { readonly played: number; readonly fromMs: number | undefined; readonly toMs: number | undefined } {
  let played = 0;
  let fromMs: number | undefined;
  let toMs: number | undefined;
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i] as Clip;
    if (clip.session !== seg.session) continue;
    const a = Math.max(clip.fromMs, seg.fromMs);
    const b = Math.min(clip.toMs, seg.toMs);
    if (b <= a) continue;
    played += b - a;
    if (fromMs === undefined) {
      const start = starts[i] ?? 0;
      fromMs = start + (a - clip.fromMs);
      toMs = start + (b - clip.fromMs);
    }
  }
  return { played, fromMs, toMs };
}

/** Computes each transcript segment's live state (`active`, `ignored`, `deleted`) and episode timing. */
export function segmentStatesOf(draft: Pick<EpisodeDraft, "transcript" | "clips" | "ignoredSegs">): SegmentView[] {
  const segs = draft.transcript?.segs ?? [];
  if (segs.length === 0) return [];
  const starts = clipStarts(draft.clips);
  const ignored = new Set(draft.ignoredSegs ?? []);
  return segs.map((seg) => {
    const span = firstEpisodeSpan(draft.clips, starts, seg);
    if (span.played >= MIN_SEG_MS && span.fromMs !== undefined && span.toMs !== undefined) {
      return { seg, state: "active", episodeFromMs: span.fromMs, episodeToMs: span.toMs };
    }
    return {
      seg,
      state: ignored.has(seg.id) ? "ignored" : "deleted",
      episodeFromMs: undefined,
      episodeToMs: undefined,
    };
  });
}

/** Projects active transcript segments onto final episode playback time along `draft.clips`. */
export function activeCuesOf(draft: Pick<EpisodeDraft, "transcript" | "clips" | "assets">): ActiveCue[] {
  const segs = draft.transcript?.segs ?? [];
  if (segs.length === 0 || draft.clips.length === 0) return [];
  const bySession = new Map<string, TranscriptSeg[]>();
  for (const seg of segs) {
    const list = bySession.get(seg.session);
    if (list) list.push(seg);
    else bySession.set(seg.session, [seg]);
  }
  for (const list of bySession.values()) list.sort((a, b) => a.fromMs - b.fromMs);

  const speakers = draft.transcript?.speakers ?? {};
  const cues: ActiveCue[] = [];
  let epAt = 0;
  for (const clip of draft.clips) {
    const list = bySession.get(clip.session) ?? [];
    for (const seg of list) {
      if (seg.toMs <= clip.fromMs) continue;
      if (seg.fromMs >= clip.toMs) break;
      const a = Math.max(clip.fromMs, seg.fromMs);
      const b = Math.min(clip.toMs, seg.toMs);
      if (b - a < MIN_SEG_MS) continue;
      const text = seg.text.trim();
      if (!text) continue;
      const fromMs = epAt + (a - clip.fromMs);
      const toMs = epAt + (b - clip.fromMs);
      const prev = cues.at(-1);
      if (prev && prev.segId === seg.id && prev.toMs === fromMs) {
        cues[cues.length - 1] = { ...prev, toMs };
      } else {
        cues.push({
          segId: seg.id,
          speakerId: seg.speaker,
          speaker: speakers[seg.speaker]?.trim() || "",
          fromMs,
          toMs,
          text,
        });
      }
    }
    epAt += clipLength(clip);
  }
  return cues;
}

function clockStamp(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const two = (n: number): string => String(n).padStart(2, "0");
  return h > 0 ? `${two(h)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}

function subtitleTime(ms: number, decimal: "." | ","): string {
  const safe = Math.max(0, Math.round(ms));
  const h = Math.floor(safe / 3_600_000);
  const m = Math.floor((safe % 3_600_000) / 60_000);
  const s = Math.floor((safe % 60_000) / 1000);
  const milli = safe % 1000;
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(h)}:${two(m)}:${two(s)}${decimal}${String(milli).padStart(3, "0")}`;
}

/** Formats active episode transcript as plain text grouped by speaker turns. */
export function exportTranscriptTxt(
  draft: Pick<EpisodeDraft, "transcript" | "clips" | "assets">,
  fallbackSpeaker: (id: string) => string,
): string {
  const cues = activeCuesOf(draft);
  if (cues.length === 0) return "";
  const turns: { speaker: string; fromMs: number; texts: string[] }[] = [];
  let prevEnd = 0;
  for (const cue of cues) {
    const label = cue.speaker || (cue.speakerId ? fallbackSpeaker(cue.speakerId) : "");
    const last = turns.at(-1);
    if (last && last.speaker === label && cue.fromMs - prevEnd <= 3000) {
      last.texts.push(cue.text);
    } else {
      turns.push({ speaker: label, fromMs: cue.fromMs, texts: [cue.text] });
    }
    prevEnd = cue.toMs;
  }
  return `${turns
    .map((t) => {
      const head = t.speaker ? `[${clockStamp(t.fromMs)}] ${t.speaker}` : `[${clockStamp(t.fromMs)}]`;
      return `${head}\n${t.texts.join(" ")}`;
    })
    .join("\n\n")}\n`;
}

/** Formats active episode transcript as SubRip (`.srt`) captions in episode playback time. */
export function exportTranscriptSrt(
  draft: Pick<EpisodeDraft, "transcript" | "clips" | "assets">,
  fallbackSpeaker?: (id: string) => string,
): string {
  const cues = activeCuesOf(draft);
  if (cues.length === 0) return "";
  const multiSpeaker = new Set(cues.map((c) => c.speaker || c.speakerId).filter(Boolean)).size > 1;
  const arrow = "--" + ">";
  const blocks = cues.map((cue, idx) => {
    const label = cue.speaker || (cue.speakerId && fallbackSpeaker ? fallbackSpeaker(cue.speakerId) : "");
    const line = multiSpeaker && label ? `${label}：${cue.text}` : cue.text;
    return `${idx + 1}\n${subtitleTime(cue.fromMs, ",")} ${arrow} ${subtitleTime(cue.toMs, ",")}\n${line}`;
  });
  return `${blocks.join("\n\n")}\n`;
}

/** Formats active episode transcript as WebVTT (`.vtt`) captions in episode playback time. */
export function exportTranscriptVtt(
  draft: Pick<EpisodeDraft, "transcript" | "clips" | "assets">,
  fallbackSpeaker?: (id: string) => string,
): string {
  const cues = activeCuesOf(draft);
  if (cues.length === 0) return "WEBVTT\n";
  const arrow = "--" + ">";
  const blocks = cues.map((cue) => {
    const label = cue.speaker || (cue.speakerId && fallbackSpeaker ? fallbackSpeaker(cue.speakerId) : "");
    const text = label ? `<v ${label.replaceAll(">", "")}>${cue.text}` : cue.text;
    return `${subtitleTime(cue.fromMs, ".")} ${arrow} ${subtitleTime(cue.toMs, ".")}\n${text}`;
  });
  return `WEBVTT\n\n${blocks.join("\n\n")}\n`;
}
