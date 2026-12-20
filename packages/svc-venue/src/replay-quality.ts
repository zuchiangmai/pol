import {
  stillTranslates,
  type TakePart,
  type TranscriptGap,
  type TranscriptSeg,
  type TranslatedSeg,
  transcriptGaps,
} from "@pol/app-kit/kinds";
import { Cid, RAW } from "@pol/zu";
import { OPUS_CLOCK_HZ, OPUS_PACKET_20MS_SAMPLES, parseOggOpusStream, VENUE_PREROLL_SAMPLES } from "./ogg.ts";

const PACKET_MS = (1000 * OPUS_PACKET_20MS_SAMPLES) / OPUS_CLOCK_HZ;
const EDGE_MS = (1000 * VENUE_PREROLL_SAMPLES) / OPUS_CLOCK_HZ;

type ReplayIssue = "audio_parts" | "audio_timeline" | "no_speech" | "speech_timeline" | "repeated_speech";

interface ReplayCheck {
  readonly ok: boolean;
  readonly reason?: ReplayIssue;
  readonly durationMs: number;
  readonly segs: TranscriptSeg[];
  readonly repairs: number;
  readonly gaps: readonly TranscriptGap[];
}

function validPart(part: TakePart): boolean {
  return (
    Number.isSafeInteger(part.dur) &&
    part.dur > 0 &&
    Number.isSafeInteger(part.size) &&
    part.size > 0 &&
    part.file.trim() !== "" &&
    part.mime === "audio/ogg" &&
    (!part.blob || (part.blob.ref.toString() === part.file && part.blob.mime === part.mime && Number(part.blob.size) === part.size))
  );
}

export async function verifyReplayAudio(
  parts: readonly TakePart[],
  readBlob: (file: string) => Promise<Uint8Array | undefined>,
): Promise<boolean> {
  try {
    for (const part of parts) {
      if (!validPart(part)) return false;
      const bytes = await readBlob(part.file);
      if (!bytes || bytes.byteLength !== part.size || Cid.of(RAW, bytes).toString() !== part.file) return false;
      const stream = parseOggOpusStream(bytes, true);
      const end = Number(stream.lastGranulePosition);
      if (end <= stream.head.preSkip || end > stream.totalPacketSamples || !stream.head.channels) return false;
      const heardMs = (1000 * (end - stream.head.preSkip)) / OPUS_CLOCK_HZ;
      if (Math.abs(heardMs - part.dur) > PACKET_MS) return false;
    }
    return parts.length > 0;
  } catch {
    return false;
  }
}

const SOUND_LABEL =
  /^(?:music|instrumental|applause|laughter|silence|pause|inaudible|unintelligible|backgroundnoise|noise|blankaudio|nospeech|unk|end|音乐|音樂|停顿|停頓|静音|靜音|听不清|聽不清|掌声|掌聲|笑声|笑聲|背景噪声)$/u;

function words(value: string): string {
  const text = value.trim().normalize("NFKC").toLowerCase();
  const key = text.replace(/[^\p{L}\p{N}]/gu, "");
  return /^[([【〈<♪]/u.test(text) && SOUND_LABEL.test(key) ? "" : key;
}

function looping(text: string) {
  return text.length >= 24 && (text + text).indexOf(text, 1) * 4 <= text.length;
}

export function inspectReplay(
  parts: readonly TakePart[],
  input: readonly TranscriptSeg[],
  timeline?: readonly { readonly wall: number; readonly playback: number }[],
): ReplayCheck {
  let durationMs = 0;
  const fail = (reason: ReplayIssue): ReplayCheck => ({ ok: false, reason, durationMs, segs: [], repairs: 0, gaps: [] });
  if (!parts.length) return fail("audio_parts");
  if (timeline && timeline.length !== parts.length) return fail("audio_timeline");
  const cuts: number[] = [];
  let wallEnd: number | undefined;
  for (const [i, part] of parts.entries()) {
    if (!validPart(part)) return fail("audio_parts");
    if (part.n !== i || part.t0 !== durationMs || !Number.isSafeInteger(durationMs + part.dur)) return fail("audio_timeline");
    if (timeline) {
      const point = timeline[i];
      if (
        !point ||
        point.playback !== durationMs ||
        !Number.isSafeInteger(point.wall) ||
        point.wall <= (timeline[i - 1]?.wall ?? -1) ||
        !Number.isSafeInteger(point.wall + part.dur)
      )
        return fail("audio_timeline");
      if (wallEnd !== undefined) {
        if (wallEnd - point.wall > PACKET_MS) return fail("audio_timeline");
        if (point.wall - wallEnd > EDGE_MS) cuts.push(durationMs);
      }
      wallEnd = point.wall + part.dur;
    }
    durationMs += part.dur;
  }

  let repairs = 0;
  let cutIndex = 0;
  let previousKey = "";
  let repetitions = 0;
  let spoken = false;
  const segs: TranscriptSeg[] = [];
  for (const [i, cue] of input.entries()) {
    const prior = input[i - 1];
    if (prior && cue.t === prior.t && cue.d === prior.d && cue.sp === prior.sp && cue.text === prior.text) {
      repairs++;
      continue;
    }
    const text = cue.text.trim();
    if (!text || text.includes("\uFFFD")) return fail("no_speech");
    const start = Math.max(0, cue.t);
    let end = Math.min(durationMs, cue.t + cue.d);
    if (
      !Number.isSafeInteger(cue.t) ||
      !Number.isSafeInteger(cue.d) ||
      cue.t < -EDGE_MS ||
      end <= start ||
      cue.t + cue.d > durationMs + EDGE_MS
    )
      return fail("speech_timeline");
    while ((cuts[cutIndex] ?? Infinity) <= start) cutIndex++;
    const cut = cuts[cutIndex];
    if (cut !== undefined && end > cut) {
      if (end - cut > EDGE_MS) return fail("speech_timeline");
      end = cut;
    }
    const prev = segs.at(-1);
    if (prev && start < prev.t + prev.d) {
      if (start <= prev.t || prev.t + prev.d - start > EDGE_MS) return fail("speech_timeline");
      segs[segs.length - 1] = { ...prev, d: start - prev.t };
      repairs++;
    }
    const key = words(text);
    if (key) spoken = true;
    repetitions = key === previousKey && prev && prev.sp === cue.sp && start - prev.t - prev.d <= 5000 ? repetitions + 1 : 1;
    if (looping(key) || (key.length >= 8 && repetitions >= 3)) return fail("repeated_speech");
    previousKey = key;
    if (start !== cue.t || end - start !== cue.d || text !== cue.text) repairs++;
    segs.push({ t: start, d: end - start, sp: cue.sp, text });
  }
  if (!spoken) return fail("no_speech");
  return { ok: true, durationMs, segs, repairs, gaps: transcriptGaps(segs, durationMs) };
}

export function alignReplayCaptions(segs: readonly TranscriptSeg[], captions: readonly TranslatedSeg[]): TranslatedSeg[] | undefined {
  if (!segs.length || captions.length !== segs.length) return;
  const ordered = [...captions].sort((a, b) => a.t - b.t);
  const out: TranslatedSeg[] = [];
  for (const [i, source] of segs.entries()) {
    const row = ordered[i];
    if (!row?.text.trim() || !Number.isSafeInteger(row.t) || !stillTranslates(row.of, source.text)) return;
    if (!source.text.trim() || !Number.isSafeInteger(source.t) || !Number.isSafeInteger(source.d) || source.d <= 0) return;
    const key = words(row.text);
    if ((words(source.text) && !key) || looping(key) || row.text.includes("\uFFFD")) return;
    if (row.t <= (ordered[i - 1]?.t ?? -1) || source.t <= (segs[i - 1]?.t ?? -1)) return;
    if (source.t !== row.t && (!row.of || Math.abs(row.t - source.t) > EDGE_MS)) return;
    out.push({ t: source.t, text: row.text.trim(), of: source.text });
  }
  return out;
}
