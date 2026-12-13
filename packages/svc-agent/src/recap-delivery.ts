import {
  fillTranscriptGaps,
  type RecapSource,
  readRecapEdition,
  readTranscript,
  recapProse,
  type TranscriptSeg,
  transcriptBytes,
  transcriptGaps,
} from "@pol/app-kit";
import { asArray, asObject } from "@pol/svc-kit";
import type { HostAttachmentStore, HostTranscriptSegment } from "./deck-audio.ts";
import { formatClock } from "./manuscript-compose.ts";
import { readRanges } from "./recap-reading.ts";
import { sourceTranscript } from "./recap-transcript.ts";
import type { AgentEventRow, DeliverableItem } from "./store.ts";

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

function readingLines(segs: readonly TranscriptSeg[]) {
  const turns: { t: number; end: number; speaker: string; text: string }[] = [];
  for (const seg of segs) {
    const text = normalize(seg.text);
    if (!text) continue;
    const speaker = seg.sp ?? "";
    const last = turns.at(-1);
    if (
      last &&
      last.speaker === speaker &&
      seg.t - last.end <= 1500 &&
      seg.t - last.t < 15_000 &&
      last.text.length + text.length < 320 &&
      !/[.?!。！？][”’"」』)]?$/u.test(last.text)
    ) {
      const separator =
        /[\p{Script=Han}\p{Script=Katakana}]$/u.test(last.text) && /^[\p{Script=Han}\p{Script=Katakana}]/u.test(text) ? "" : " ";
      last.text += separator + text;
      last.end = seg.t + seg.d;
    } else {
      turns.push({ t: seg.t, end: seg.t + seg.d, speaker, text });
    }
  }
  return turns.map((s) => `[${formatClock(s.t)}] ${s.speaker ? `${s.speaker} · ` : ""}${s.text}`);
}

export function recordingFile(store: HostAttachmentStore, job: string) {
  const segs = recapCaptions(store, job);
  if (!segs?.length) return;
  const lines = readingLines(segs);
  const file = { path: "inputs/recording.txt", bytes: new TextEncoder().encode(lines.join("\n")) };
  store.stageFiles(job, [file]);
  return {
    file,
    receipt: {
      source: "recording",
      segmentCount: segs.length,
      path: `/workspace/${file.path}`,
      readThrough: formatClock(segs.at(-1)?.t ?? 0),
      readRanges: readRanges(lines),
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
const normalize = (s: string) => s.replace(/\s+/gu, " ").trim();
const covers = (cue: TranscriptSeg, time: number) => time >= Math.floor(cue.t / 1000) && time <= Math.floor((cue.t + cue.d) / 1000);

function matchesQuote(spoken: readonly TranscriptSeg[], time: number, text: string): boolean {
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

function checkArticleText(value: unknown) {
  if (typeof value !== "string") return;
  if (/^\s*(?:\[|【|<|（|\()\s*(?:插图占位|待补图|待插图|图片占位|insert (?:image|photo|figure)|image placeholder|todo:)/iu.test(value))
    throw new Error("Replace the placeholder with a supplied image block or finish the paragraph.");
}

export function recapArchiveUrl(site: string | undefined, material: Uint8Array | undefined) {
  if (!site || !material || !URL.canParse(site)) return;
  const host = new URL(site);
  if (host.protocol !== "https:" || host.username || host.password) return;
  const path = asObject(JSON.parse(new TextDecoder().decode(material)))?.archivePath;
  if (typeof path !== "string" || !/^\/archive\/e\/[a-z0-9-]+$/i.test(path)) return;
  return new URL(path, host.origin).href;
}

type ReadAttempts = () => readonly Pick<AgentEventRow, "seq" | "kind" | "data">[];

function submittedDraft(read: ReadAttempts, edition: unknown, seq?: number) {
  const events = read();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (!event || event.kind === "routine") return;
    if (event.kind !== "tool_call" || (seq !== undefined && seq !== event.seq)) continue;
    const call = asObject(JSON.parse(event.data));
    const input = asObject(call?.input);
    if (call?.tool !== "deliver_draft" || input?.kind !== "post_article") continue;
    const body = asObject(input.body);
    if (body?.edition === edition && Array.isArray(body?.blocks)) return { seq: event.seq, body };
  }
}

function correctedDraft(request: Record<string, unknown>, read: ReadAttempts): Record<string, unknown> {
  const { edition, revise } = request;
  const attempt = typeof revise === "number" && Number.isSafeInteger(revise) && submittedDraft(read, edition, revise);
  if (!attempt) throw new Error("That draft version is unavailable for this edition and the current event materials.");
  const fixes = asArray(request.corrections);
  if (!fixes?.length || fixes.length > 360 || request.blocks !== undefined) throw new Error("Send corrections for specific blocks only.");
  const blocks = [...(asArray(attempt.body.blocks) ?? [])];
  const changed = new Set<number>();
  for (const item of fixes) {
    const fix = asObject(item);
    const index = typeof fix?.block === "number" ? fix.block - 1 : -1;
    const old = asObject(blocks[index]);
    if (!fix || !old || changed.has(index)) throw new Error("Use an existing block number once per correction.");
    changed.add(index);
    const { block, ...fields } = fix;
    blocks[index] = { ...old, ...fields };
  }
  return { ...attempt.body, blocks };
}

export function bindRecapEdition(
  source: RecapSource,
  raw: unknown,
  previous: readonly DeliverableItem[],
  segs: readonly TranscriptSeg[] | undefined,
  read: ReadAttempts = () => [],
  archiveUrl?: string,
) {
  const request = asObject(raw);
  const body = request && request.revise !== undefined ? correctedDraft(request, read) : request;
  if (!segs?.length || !body) throw new Error("Read the session transcript before delivering either edition.");
  const spoken = segs.filter((s) => s.text.trim()).sort((a, b) => a.t - b.t);
  if (!spoken.length) throw new Error("This recording contains no speech.");
  if (previous.some((item) => readRecapEdition(item.body, source)?.edition === body.edition))
    throw new Error("That edition has already been submitted. Deliver the other edition.");
  if (body.edition === "manuscript") return sourceTranscript(source, spoken);
  checkArticleText(body.lead);
  const issues: string[] = [];
  const inputBlocks = asArray(body.blocks) ?? [];
  if (inputBlocks.length > 360) throw new Error("Use up to 360 blocks per article.");
  const blocks = inputBlocks.map((rawBlock, index) => {
    const b = asObject(rawBlock);
    if (!b) throw new Error("Use a structured content block.");
    checkArticleText(b.text);
    checkArticleText(b.caption);
    if (b.cover !== undefined && (typeof b.cover !== "boolean" || (b.kind !== "image" && b.kind !== "figure")))
      throw new Error("Use cover only on an image from this event.");
    const timeLabel = typeof b.timeLabel === "string" ? b.timeLabel.trim().replace(/^\[([\d:]+)\]$/, "$1") : b.timeLabel;
    if (timeLabel !== undefined || b.kind === "quote") {
      try {
        const time = seconds(timeLabel);
        if (!Number.isSafeInteger(time) || !spoken.some((cue) => covers(cue, time)))
          throw new Error("Use a timestamp from an actual spoken segment of this recording.");
        if (b.kind === "quote" && (typeof b.text !== "string" || !matchesQuote(spoken, time, b.text)))
          throw new Error("Use an exact quotation at its actual recording time or convert it to a paraphrased paragraph.");
      } catch (error) {
        issues.push(`block ${index + 1}: ${error instanceof Error ? error.message : "Check this time."}`);
      }
    }
    if (b.slide !== undefined && !source.pictures.some((p) => p.slide === b.slide))
      throw new Error("Use the slide number of a supplied picture.");
    if (b.kind === "image" || b.kind === "figure") {
      const p = typeof b.asset === "number" ? source.pictures[b.asset - 1] : source.pictures.find((p) => p.cid === b.cid);
      if (!p) throw new Error("Choose the asset number of an original event photo or slide picture in session.json.");
      if (b.slide !== undefined && b.slide !== p.slide) throw new Error("Match the slide number to the selected image.");
      return {
        kind: "image",
        cid: p.cid,
        ...(typeof b.cover === "boolean" ? { cover: b.cover } : {}),
        mime: p.mime,
        size: p.size,
        ...(p.slide ? { slide: p.slide } : {}),
        ...(typeof b.caption === "string" ? { caption: b.caption } : {}),
        ...(typeof timeLabel === "string" ? { timeLabel } : {}),
      };
    }
    return { kind: b.kind, text: b.text, level: b.level, timeLabel, cite: b.cite, slide: b.slide };
  });
  if (issues.length) {
    const base = submittedDraft(read, body.edition, typeof request?.revise === "number" ? request.revise : undefined);
    const hint = base
      ? ` Resubmit this edition with body {edition:"${body.edition}",revise:${base.seq},corrections:[{block:NUMBER,timeLabel:"m:ss"}]}. Use original 1-based block numbers. Include all fixes against that version. Copy exact times from the recording. Change translated quotes to attributed paragraphs using kind and text.`
      : "";
    throw new Error(issues.slice(0, 24).join(" ") + hint);
  }
  const includeSource = archiveUrl && !blocks.some((b) => typeof b.text === "string" && b.text.includes(archiveUrl));
  if (includeSource && blocks.length >= 360) throw new Error("Leave one block for the event source link.");
  const result = {
    edition: body.edition,
    title: body.title,
    lead: body.lead,
    blocks,
  };
  const draft = readRecapEdition(JSON.stringify(result), source);
  if (!draft)
    throw new Error(
      "Use manuscript for the slide transcript. For story, include prose and an inline picture from this event. Copy timeLabel from the recording for each section and quote. Choose at most one separate cover.",
    );
  if (source.recordingParts?.length && source.presentation) {
    const proseBlocks = draft.blocks.filter(
      (b) => (b.kind === "paragraph" || b.kind === "quote") && (!archiveUrl || !b.text?.includes(archiveUrl)),
    );
    const openingProse = proseBlocks[0];
    if (!draft.lead?.trim() && (!openingProse || proseBlocks.length < 2)) {
      throw new Error("Add a short introduction in lead before the sections.");
    }
    const bodyBlocks = draft.lead?.trim() || !openingProse ? draft.blocks : draft.blocks.slice(draft.blocks.indexOf(openingProse) + 1);
    const missingSectionTime = bodyBlocks.some((b, i) => {
      if (b.kind !== "heading" || b.timeLabel) return false;
      const next = bodyBlocks.slice(i + 1).find((item) => item.kind !== "image" && item.kind !== "divider");
      return !next?.timeLabel && !(b.slide && source.flips?.some((f) => f.page === b.slide));
    });
    if (missingSectionTime || !bodyBlocks.some((b) => (b.kind === "paragraph" || b.kind === "quote") && Boolean(b.timeLabel))) {
      throw new Error("Copy a real timeLabel from the recording onto the first paragraph of every section.");
    }
  }
  const prose = draft.blocks
    .filter((b) => b.kind === "paragraph" || b.kind === "quote")
    .map((b) => recapProse(b.text))
    .join(" ");
  if (normalize(prose) === normalize(spoken.map((s) => recapProse(s.text)).join(" ")))
    throw new Error("Write a distinct Edited Article using the talk as evidence.");
  if (includeSource && archiveUrl) return { ...draft, blocks: [...draft.blocks, { kind: "paragraph" as const, text: archiveUrl }] };
  return draft;
}
