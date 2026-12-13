import {
  fillTranscriptGaps,
  type RecapSource,
  readRecapEdition,
  readTranscript,
  type TranscriptSeg,
  transcriptBytes,
  transcriptGaps,
} from "@pol/app-kit";
import { asArray, asObject } from "@pol/svc-kit";
import type { HostAttachmentStore, HostTranscriptSegment } from "./deck-audio.ts";
import { formatClock } from "./manuscript-compose.ts";
import type { DeliverableItem } from "./store.ts";

const captionPath = "inputs/recap-captions.json";

export async function prepareRecapRecording(
  source: RecapSource,
  store: HostAttachmentStore,
  job: string,
  read: (cid: string, mime?: string) => Promise<{ readonly segments: readonly HostTranscriptSegment[] }>,
  original: readonly TranscriptSeg[] = [],
) {
  if (!source.audio) throw new Error("This event has no raw audio.");
  if (recapCaptions(store, job)?.length) return;
  if (source.transcript && (!original.length || !source.durationMs))
    throw new Error("The saved transcript is unavailable. Refresh the recording.");
  const parts = source.parts ?? [{ cid: source.audio, offset: 0 }];
  const gaps = source.durationMs ? transcriptGaps(original, source.durationMs) : undefined;
  const segments: HostTranscriptSegment[] = [];
  for (const [index, part] of parts.entries()) {
    const end = parts[index + 1]?.offset ?? source.durationMs;
    if (gaps && end && !gaps.some((gap) => part.offset < gap.endMs && gap.startMs < end)) continue;
    const key = `inputs/recap-audio-${index}-${part.offset}.json`;
    const prior = store.readFile(job, key);
    const spoken: readonly HostTranscriptSegment[] = prior
      ? JSON.parse(new TextDecoder().decode(prior))
      : (await read(part.cid, "mime" in part ? part.mime : undefined)).segments;
    if (!prior && parts.length > 1 && spoken.some((s) => s.text.trim()))
      store.stageFiles(job, [{ path: key, bytes: new TextEncoder().encode(JSON.stringify(spoken)) }]);
    for (const line of spoken) {
      segments.push({ ...line, startMs: line.startMs + part.offset, endMs: line.endMs + part.offset });
    }
  }
  segments.sort((a, b) => a.startMs - b.startMs);
  const recognized = segments.map((s) => ({ t: s.startMs, d: s.endMs - s.startMs, sp: s.speaker ?? "", text: s.text }));
  const segs = gaps ? fillTranscriptGaps(original, recognized, gaps) : recognized;
  if (!segs.some((s) => s.text.trim())) throw new Error("No speech was found in this recording.");
  if (source.durationMs && transcriptGaps(segs, source.durationMs).some((g) => g.endMs === source.durationMs))
    throw new Error("The recording ends with a long gap. Check the ending or retry transcription before preparing both drafts.");
  store.stageFiles(job, [{ path: captionPath, bytes: transcriptBytes({ segs }) }]);
}

export function recapCaptions(store: HostAttachmentStore, job: string) {
  const bytes = store.readFile(job, captionPath);
  if (!bytes) return;
  return readTranscript(bytes)?.segs;
}

export function recordingFile(store: HostAttachmentStore, job: string) {
  const segs = recapCaptions(store, job);
  if (!segs?.length) return;
  const lines = segs.map((s) => `[${formatClock(s.t)}] ${s.sp ? `${s.sp} · ` : ""}${s.text.replace(/\s+/gu, " ").trim()}`);
  const file = { path: "inputs/recording.txt", bytes: new TextEncoder().encode(lines.join("\n")) };
  store.stageFiles(job, [file]);
  return {
    file,
    receipt: {
      source: "recording",
      segmentCount: segs.length,
      path: `/workspace/${file.path}`,
      readThrough: formatClock(segs.at(-1)?.t ?? 0),
      ...(file.bytes.length <= 8000 ? { lines } : {}),
    },
  };
}

function seconds(label: unknown) {
  if (typeof label !== "string" || !/^(?:\d+:)?\d+:[0-5]\d$/.test(label))
    throw new Error("Use the recording time shown next to the source sentence, in m:ss.");
  return label
    .split(":")
    .map(Number)
    .reduce((n, part) => n * 60 + part);
}
interface Speech {
  readonly t: number;
  readonly d: number;
  readonly text: string;
  readonly sp?: string;
}

const normalize = (s: string) => s.replace(/\s+/gu, " ").trim();
const covers = (cue: Speech, time: number) => time >= Math.floor(cue.t / 1000) && time <= Math.floor((cue.t + cue.d) / 1000);

function matchesQuote(spoken: readonly Speech[], time: number, text: string): boolean {
  const wanted = normalize(text);
  if (!wanted) return false;
  return spoken.some((cue, index) => {
    if (!covers(cue, time)) return false;
    const first = normalize(cue.text);
    const words = [first];
    for (let i = index + 1; i < Math.min(index + 4, spoken.length); i++) {
      const next = spoken[i],
        prev = spoken[i - 1];
      if (!next || !prev || next.t > prev.t + prev.d + 2000 || next.sp !== cue.sp) break;
      words.push(normalize(next.text));
    }
    return [" ", ""].some((separator) => {
      const at = words.join(separator).indexOf(wanted);
      return at >= 0 && at < first.length;
    });
  });
}

function checkCoverage(spoken: readonly Speech[], anchors: readonly number[]) {
  const first = spoken[0],
    last = spoken.at(-1);
  if (!first || !last) return;
  const span = last.t - first.t;
  if (!anchors.some((t) => t >= Math.floor((first.t + span * 0.8) / 1000)))
    throw new Error("Cover the closing discussion with a timeLabel from the last part of the transcript.");
  if (span < 600_000) return;
  const opening = Math.ceil((first.t + span * 0.25) / 1000);
  const closing = Math.floor((first.t + span * 0.75) / 1000);
  if (!anchors.some((t) => t <= opening)) throw new Error("Cover the opening of the talk with a timestamp from the first quarter.");
  if (spoken.some((s) => s.t / 1000 > opening && s.t / 1000 < closing) && !anchors.some((t) => t > opening && t < closing))
    throw new Error("Include the middle of the talk with a timestamped paragraph.");
}

export function bindRecapEdition(
  source: RecapSource,
  raw: unknown,
  previous: readonly DeliverableItem[],
  segs: readonly Speech[] | undefined,
) {
  const body = asObject(raw);
  if (!segs?.length || !body) throw new Error("Read the session transcript before delivering either edition.");
  const spoken = segs.filter((s) => s.text.trim().length > 0);
  const last = spoken.at(-1);
  if (!last) throw new Error("This recording contains no speech.");
  const anchors: number[] = [];
  const blocks = (asArray(body.blocks) ?? []).map((rawBlock) => {
    const b = asObject(rawBlock);
    if (!b) throw new Error("Use a structured content block.");
    const timeLabel = typeof b.timeLabel === "string" ? b.timeLabel.trim().replace(/^\[([\d:]+)\]$/, "$1") : b.timeLabel;
    if (timeLabel !== undefined || b.kind === "quote") {
      const time = seconds(timeLabel);
      if (!Number.isSafeInteger(time) || !spoken.some((cue) => covers(cue, time)))
        throw new Error("Use a timestamp from an actual spoken segment of this recording.");
      if (b.kind === "paragraph" || b.kind === "quote") anchors.push(time);
      if (b.kind === "quote" && (typeof b.text !== "string" || !matchesQuote(spoken, time, b.text)))
        throw new Error("Use an exact quotation at its actual recording time or convert it to a paraphrased paragraph.");
    }
    if (b.slide !== undefined && !source.pictures.some((p) => p.slide === b.slide))
      throw new Error("Use the slide number of a supplied picture.");
    if (b.kind === "image" || b.kind === "figure") {
      const p = typeof b.asset === "number" ? source.pictures[b.asset - 1] : source.pictures.find((p) => p.cid === b.cid);
      if (!p) throw new Error("Choose the asset number of a picture listed in session.json.");
      return {
        kind: "image",
        cid: p.cid,
        mime: p.mime,
        size: p.size,
        ...(p.slide ? { slide: p.slide } : {}),
        ...(typeof b.caption === "string" ? { caption: b.caption } : {}),
        ...(typeof timeLabel === "string" ? { timeLabel } : {}),
      };
    }
    return { kind: b.kind, text: b.text, level: b.level, timeLabel, cite: b.cite, slide: b.slide };
  });
  const result = { edition: body.edition, title: body.title, lead: body.lead, blocks };
  const draft = readRecapEdition(JSON.stringify(result), source);
  if (!draft)
    throw new Error(
      "Provide body.edition story or manuscript, plain text paragraphs, an asset image for the story, and timeLabel on manuscript paragraphs and all quotes.",
    );
  if (draft.edition === "manuscript") checkCoverage(spoken, anchors);
  if (previous.some((item) => readRecapEdition(item.body, source)?.edition === draft.edition))
    throw new Error("That edition has already been submitted. Deliver the other edition.");
  return result;
}
