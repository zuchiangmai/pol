import {
  detectArticleLang,
  fillTranscriptGaps,
  manuscriptSubtitle,
  parseManuscriptInline,
  RECAP_SUBTITLE_MAX,
  type RecapSource,
  RecapSpeakers,
  readRecapEdition,
  readTranscript,
  recapArticles,
  recapBoldHtml,
  recapProse,
  type TranscriptGap,
  type TranscriptSeg,
  transcriptBytes,
} from "@pol/app-kit";
import { asArray, asObject } from "@pol/svc-kit";
import type { HostAttachmentStore, HostTranscriptSegment } from "./deck-audio.ts";
import { checkRecapSpeech, draftOmissions, missingRecapSpeech, recapSpeechOnly, recognizedRecapSpeech } from "./recap-quality.ts";
import { personalArticle } from "./recap-tracks.ts";
import { formatClock } from "./recap-transcript.ts";
import type { AgentEventRow, AgentJobRow, AgentStore, DeliverableBlobItem, DeliverableItem } from "./store.ts";

export class IncompleteRecording extends Error {
  constructor() {
    super("The recording is incomplete. Retry recognition of the affected audio.");
  }
}

const captionPath = "inputs/recap-captions.json";

export async function prepareRecapRecording(
  source: RecapSource,
  store: HostAttachmentStore,
  job: string,
  read: (cid: string, mime?: string) => Promise<{ readonly segments: readonly HostTranscriptSegment[] }>,
  original: readonly TranscriptSeg[] = [],
  originalBytes?: Uint8Array,
) {
  if (!source.audio) throw new Error("This event has no raw audio.");
  const plan = source.durationMs ? checkRecapSpeech(original, source.durationMs) : undefined;
  let breaks: Set<number> | undefined;
  if (plan?.damaged && originalBytes && source.reviewOnly && source.recording) {
    const session = recapSession(undefined, store.readFile(job, "inputs/session.json"), source);
    const omitted = draftOmissions(original, plan, originalBytes);
    if (omitted && JSON.stringify(omitted) === JSON.stringify(session.unverifiedGaps)) {
      const skipped = new Set(omitted);
      breaks = new Set(omitted.map((gap) => gap.endMs));
      plan.gaps = plan.gaps.filter((gap) => !skipped.has(gap));
      plan.requiredSpeech = plan.requiredSpeech.filter((gap) => !skipped.has(gap));
    }
  }
  const saved = stagedCaptions(store, job);
  if (saved?.length) {
    if (!missingRecapSpeech(saved, source.durationMs, plan?.requiredSpeech).length) return breaks;
    store.removeFile(job, captionPath);
  }
  if (source.transcript && (!original.length || !source.durationMs))
    throw new Error("The saved transcript is unavailable. Refresh the recording.");
  const parts = source.parts ?? [{ cid: source.audio, offset: 0 }];
  const timeline = source.recordingParts?.length ? source.recordingParts : parts;
  const ends = new Map(timeline.map((part, i) => [part.offset, timeline[i + 1]?.offset ?? source.durationMs]));
  const maxCoveredBefore = (plan?.usable ?? []).reduce((max, s) => Math.max(max, s.t + s.d), 0);
  const recognized: TranscriptSeg[] = [];
  const checkpoints: { key: string; start: number; end: number }[] = [];
  for (const [index, part] of parts.entries()) {
    const end = ends.get(part.offset);
    if (plan && (!end || !plan.gaps.some((gap) => part.offset < gap.endMs && gap.startMs < end))) continue;
    const key = `inputs/recap-audio-${index}-${part.offset}.json`;
    const prior = store.readFile(job, key);
    const spoken: readonly HostTranscriptSegment[] = prior
      ? JSON.parse(new TextDecoder().decode(prior))
      : (await read(part.cid, "mime" in part ? part.mime : undefined)).segments;
    const checked = recognizedRecapSpeech(spoken, end === undefined ? undefined : end - part.offset);
    const isFinalTail =
      source.durationMs !== undefined &&
      end === source.durationMs &&
      !plan?.requiredSpeech.some((gap) => part.offset < gap.endMs && gap.startMs < end);
    const allowSilentFinalChunk =
      isFinalTail &&
      !checked.damaged &&
      !spoken.length &&
      maxCoveredBefore > 0 &&
      source.durationMs - Math.max(part.offset, maxCoveredBefore) <= Math.min(180_000, Math.floor(source.durationMs * 0.1));
    if ((!checked.usable.length && !allowSilentFinalChunk) || checked.damaged) {
      if (prior) store.removeFile(job, key);
      throw new IncompleteRecording();
    }
    if (!prior && parts.length > 1) store.stageFiles(job, [{ path: key, bytes: new TextEncoder().encode(JSON.stringify(spoken)) }]);
    checkpoints.push({ key, start: part.offset, end: end ?? Infinity });
    for (const line of checked.usable) recognized.push({ ...line, t: line.t + part.offset });
    if (isFinalTail && source.durationMs !== undefined) {
      const partLastEnd = checked.usable.reduce(
        (max, line) => Math.max(max, line.t + line.d + part.offset),
        Math.max(part.offset, maxCoveredBefore),
      );
      if (partLastEnd < source.durationMs) {
        recognized.push({ t: partLastEnd, d: source.durationMs - partLastEnd, sp: "", text: "[Silence]" });
      }
    }
  }
  const segs = fillTranscriptGaps(plan?.usable ?? [], recognized, plan?.gaps ?? [{ startMs: 0, endMs: Infinity }]);
  const missing = missingRecapSpeech(segs, source.durationMs, plan?.requiredSpeech);
  if (missing.length) {
    for (const { key, start, end } of checkpoints)
      if (missing.some((gap) => start < gap.endMs && gap.startMs < end)) store.removeFile(job, key);
    throw new IncompleteRecording();
  }
  store.stageFiles(job, [{ path: captionPath, bytes: transcriptBytes({ segs }) }]);
  return breaks;
}

function stagedCaptions(store: HostAttachmentStore, job: string) {
  const bytes = store.readFile(job, captionPath);
  if (!bytes) return;
  return readTranscript(bytes)?.segs;
}

export function recapCaptions(store: HostAttachmentStore, job: string) {
  const lines = stagedCaptions(store, job);
  return lines && recapSpeechOnly(lines);
}

function readingLines(segs: readonly TranscriptSeg[], breaks?: ReadonlySet<number>) {
  const turns: { t: number; end: number; speaker: string; text: string }[] = [];
  for (const seg of segs) {
    const text = normalize(seg.text);
    if (!text) continue;
    const speaker = seg.sp ?? "";
    const last = turns.at(-1);
    if (
      last &&
      last.speaker === speaker &&
      !breaks?.has(seg.t) &&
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

function readRanges(lines: readonly string[]) {
  const ranges: { offset: number; limit: number }[] = [];
  let bytes = 0;
  for (const [i, line] of lines.entries()) {
    const length = Buffer.byteLength(line) + 1;
    let page = ranges.at(-1);
    if (!page || bytes + length > 40 * 1024 || page.limit >= 1600) {
      bytes = 0;
      page = { offset: i + 1, limit: 0 };
      ranges.push(page);
    }
    bytes += length;
    page.limit++;
  }
  return ranges;
}

export function recordingFile(store: HostAttachmentStore, job: string, breaks?: ReadonlySet<number>) {
  const segs = recapCaptions(store, job);
  if (!segs?.length) return;
  const lines = readingLines(segs, breaks);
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

function matchesQuote(spoken: readonly TranscriptSeg[], time: number, text: string, gaps: readonly TranscriptGap[]): boolean {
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
      if (gaps.some((gap) => gap.startMs >= prev.t && gap.startMs < next.t)) break;
      words.push(normalize(next.text));
    }
    return [" ", ""].some((separator) => {
      const at = words.join(separator).indexOf(wanted);
      return at >= 0 && at < first.length;
    });
  });
}

const SELF_ANNOUNCING_HEADING_RE =
  /^(?:先看结论|核心结论|核心要点|核心干货|一句话总结|内容摘要|全文总结|总结与展望|结语|小结|TL;?DR|Key\s+Takeaways?|Executive\s+Summary|Bottom\s+Line|In\s+Conclusion)\s*[:：]?$/iu;

export function pressParagraph(raw: string) {
  const parsed = parseManuscriptInline(raw);
  if (parsed.text.length > 4000 || (recapBoldHtml(parsed.text, parsed.marks)?.length ?? 0) > 12000) {
    throw new Error("Split this paragraph into shorter blocks so both Post and Archive can keep the full text and emphasis.");
  }
  return parsed;
}

function checkArticleText(value: unknown) {
  if (typeof value !== "string") return;
  if (/^\s*(?:\[|【|<|（|\()\s*(?:插图占位|待补图|待插图|图片占位|insert (?:image|photo|figure)|image placeholder|todo:)/iu.test(value))
    throw new Error("Replace the placeholder with a supplied image block or finish the paragraph.");
}

function checkHeadingText(value: unknown) {
  if (typeof value !== "string") return;
  if (SELF_ANNOUNCING_HEADING_RE.test(value.trim()))
    throw new Error(
      "Remove self-announcing summary headings (such as TL;DR, Key Takeaways, or Executive Summary); open directly on the concrete finding or name the section subject.",
    );
}

export function recapSession(site: string | undefined, material: Uint8Array | undefined, source: RecapSource) {
  const data = material && asObject(JSON.parse(new TextDecoder().decode(material)));
  if (
    (data?.event !== undefined && data.event !== source.event) ||
    (data?.recordingRef !== undefined && (typeof data.recordingRef !== "string" || !source.from.includes(data.recordingRef)))
  )
    throw new Error("The staged session does not match the current event and recording. Load its materials again.");
  const context = {
    ...(typeof data?.eventTitle === "string" ? { eventTitle: data.eventTitle.slice(0, 300) } : {}),
    ...(typeof data?.session === "string" ? { recording: data.session.slice(0, 300) } : {}),
    agendaSpeakers: (asArray(data?.agendaSpeakers) ?? [])
      .filter((v): v is string => typeof v === "string" && !!v.trim() && v.length <= 160)
      .slice(0, 50),
  };
  const host = site && URL.canParse(site) ? new URL(site) : undefined;
  const path = data?.archivePath;
  const archiveUrl =
    host?.protocol === "https:" && !host.username && !host.password && typeof path === "string" && /^\/archive\/e\/[a-z0-9-]+$/i.test(path)
      ? new URL(path, host.origin).href
      : undefined;
  const unverifiedGaps = asArray(data?.unverifiedGaps)?.map((entry) => {
    const gap = asObject(entry);
    const startMs = gap?.startMs;
    const endMs = gap?.endMs;
    if (
      typeof startMs !== "number" ||
      typeof endMs !== "number" ||
      !Number.isSafeInteger(startMs) ||
      !Number.isSafeInteger(endMs) ||
      startMs < 0 ||
      endMs <= startMs ||
      endMs - startMs > 5000
    )
      throw new Error("Invalid transcript gap in the staged session.");
    return { startMs, endMs };
  });
  return { context, archiveUrl, unverifiedGaps };
}

export function recapSpeakers(body: Record<string, unknown> | undefined): string[] | undefined {
  const names = body?.speakers ?? (typeof body?.speaker === "string" && body.speaker.trim() ? [body.speaker] : undefined);
  if (names === undefined) return;
  if (!RecapSpeakers.is(names) || names.some((name) => /[\r\n]/u.test(name) || /^(?:did:|https?:)/iu.test(name.trim())))
    throw new Error("Include up to 12 verified names in body.speakers, each on one line of up to 160 characters.");
  return [...new Set(names.map(normalize))];
}

export function recapAlt(value: unknown) {
  if (value === undefined) return;
  if (typeof value !== "string" || value.length > 1000) throw new Error("Use up to 1000 characters for image alt text.");
  checkArticleText(value);
  return value.trim() || undefined;
}

export function recapSubtitle(value: unknown, title: unknown, lead: unknown) {
  if (value === undefined || (typeof value === "string" && !value.trim())) return;
  const subtitle = manuscriptSubtitle(
    value,
    typeof title === "string" ? normalize(title) : undefined,
    typeof lead === "string" ? normalize(lead) : undefined,
  );
  if (!subtitle)
    throw new Error(
      `Write body.subtitle as one line of up to ${RECAP_SUBTITLE_MAX} characters distinct from the title and lead, or omit it.`,
    );
  checkArticleText(subtitle);
  return subtitle;
}

type ReadAttempts = () => readonly Pick<AgentEventRow, "seq" | "kind" | "data">[];

function submittedDraft(read: ReadAttempts, lang: unknown, seq?: number) {
  const events = read();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (!event || event.kind === "routine") return;
    if (event.kind !== "tool_call" || (seq !== undefined && seq !== event.seq)) continue;
    const call = asObject(JSON.parse(event.data));
    const input = asObject(call?.input);
    if (call?.tool !== "deliver_draft" || input?.kind !== "post_article") continue;
    const body = asObject(input.body);
    if (Array.isArray(body?.blocks) && (lang === undefined || body.lang === lang || body.edition === lang)) {
      return { seq: event.seq, title: input.title ?? body.title, body };
    }
  }
}

function correctedDraft(request: Record<string, unknown>, read: ReadAttempts): Record<string, unknown> {
  const { lang, edition, revise } = request;
  const attempt = typeof revise === "number" && Number.isSafeInteger(revise) && submittedDraft(read, lang ?? edition, revise);
  if (!attempt) throw new Error("That draft version is unavailable for this article and the current event materials.");
  const fixes = asArray(request.corrections);
  const headerChange =
    (typeof request.title === "string" && request.title !== attempt.title) ||
    request.subtitle !== undefined ||
    request.lead !== undefined ||
    request.speakers !== undefined;
  if (
    (request.corrections !== undefined && !fixes) ||
    (!fixes?.length && !headerChange) ||
    (fixes?.length ?? 0) > 360 ||
    request.blocks !== undefined
  )
    throw new Error("Send revised speakers, title, subtitle or lead, or corrections for specific blocks only.");
  const blocks = [...(asArray(attempt.body.blocks) ?? [])];
  const changed = new Set<number>();
  for (const item of fixes ?? []) {
    const fix = asObject(item);
    const index = typeof fix?.block === "number" ? fix.block - 1 : -1;
    const old = asObject(blocks[index]);
    if (!fix || !old || changed.has(index)) throw new Error("Use an existing block number once per correction.");
    changed.add(index);
    const { block, ...fields } = fix;
    blocks[index] = { ...old, ...fields };
  }
  return {
    ...attempt.body,
    title: request.title ?? attempt.title,
    ...(request.subtitle !== undefined ? { subtitle: request.subtitle } : {}),
    ...(request.lead !== undefined ? { lead: request.lead } : {}),
    ...(request.speakers !== undefined ? { speakers: request.speakers } : {}),
    blocks,
  };
}

export function bindRecapEdition(
  source: RecapSource,
  raw: unknown,
  previous: readonly DeliverableItem[],
  segs: readonly TranscriptSeg[] | undefined,
  read: ReadAttempts = () => [],
  archiveUrl?: string,
  promotedBlobs: readonly DeliverableBlobItem[] = [],
  unverifiedGaps: readonly TranscriptGap[] = [],
) {
  const request = asObject(raw);
  const body = request && request.revise !== undefined ? correctedDraft(request, read) : request;
  if (!segs?.length || !body) throw new Error("Read the session transcript before delivering the article.");
  const spoken = segs.filter((s) => s.text.trim()).sort((a, b) => a.t - b.t);
  if (!spoken.length) throw new Error("This recording contains no speech.");
  if (body.edition === "manuscript" || body.verbatim === true) {
    throw new Error("Do not submit a raw manuscript edition. Deliver the complete illustrated Recap in body.blocks.");
  }
  if (body.eventRef !== undefined && body.eventRef !== source.event)
    throw new Error("Use the event reference from the recording or omit body.eventRef.");
  const speakers = recapSpeakers(body);
  checkArticleText(body.lead);
  const subtitle = recapSubtitle(body.subtitle, body.title, body.lead);
  const issues: string[] = [];
  const inputBlocks = asArray(body.blocks) ?? [];
  if (inputBlocks.length > 360) throw new Error("Use up to 360 blocks per article.");
  const blobByPath = new Map<string, DeliverableBlobItem>();
  const blobByCid = new Map<string, DeliverableBlobItem>();
  for (const blob of promotedBlobs) {
    blobByPath.set(blob.path, blob);
    blobByPath.set(`/workspace/${blob.path}`, blob);
    blobByCid.set(blob.cid, blob);
  }
  const maxSlide = source.slideCount ?? 2000;
  const blocks = inputBlocks.map((rawBlock, index) => {
    const b = asObject(rawBlock);
    if (!b) throw new Error("Use a structured content block.");
    const content = typeof b.text === "string" ? (b.kind === "paragraph" ? pressParagraph(b.text) : { text: b.text }) : undefined;
    checkArticleText(content?.text);
    if (b.kind === "heading") checkHeadingText(b.text);
    checkArticleText(b.caption);
    if (b.cover !== undefined && (typeof b.cover !== "boolean" || (b.kind !== "image" && b.kind !== "figure")))
      throw new Error("Use cover only on an image from this event.");
    const timeLabel = typeof b.timeLabel === "string" ? b.timeLabel.trim().replace(/^\[([\d:]+)\]$/, "$1") : b.timeLabel;
    if (b.kind === "quote" && !timeLabel)
      throw new Error("Add the verified recording time to each direct quote or paraphrase it in a paragraph.");
    if (timeLabel !== undefined) {
      try {
        const time = seconds(timeLabel);
        if (!Number.isSafeInteger(time) || !spoken.some((cue) => covers(cue, time)))
          throw new Error("Use a timestamp from an actual spoken segment of this recording.");
        if (b.kind === "quote" && (typeof b.text !== "string" || !matchesQuote(spoken, time, b.text, unverifiedGaps)))
          throw new Error("Use an exact quotation at its actual recording time or convert it to a paraphrased paragraph.");
      } catch (error) {
        issues.push(`block ${index + 1}: ${error instanceof Error ? error.message : "Check this time."}`);
      }
    }
    if (b.slide !== undefined) {
      const slideNum = typeof b.slide === "number" ? b.slide : -1;
      const inPictures = source.pictures.some((p) => p.slide === slideNum);
      const validSlideRange = Number.isSafeInteger(slideNum) && slideNum >= 1 && slideNum <= maxSlide;
      if (!inPictures && !(source.presentationFile && validSlideRange)) {
        throw new Error("Use the slide number of a supplied presentation page.");
      }
    }
    if (b.kind === "image" || b.kind === "figure") {
      const mediaPath = typeof b.mediaPath === "string" ? b.mediaPath.trim() : "";
      const matchedBlob =
        (mediaPath ? blobByPath.get(mediaPath) : undefined) ?? (typeof b.cid === "string" ? blobByCid.get(b.cid) : undefined);
      const visualMatch = mediaPath ? /(?:^|\/)visual-(\d+)\.[a-z0-9]+$/i.exec(mediaPath) : null;
      const isDeckMediaPath = Boolean(mediaPath && /^\/?(?:workspace\/)?work\/deck\/[^/]+\.png$/i.test(mediaPath));
      const p =
        typeof b.asset === "number"
          ? source.pictures[b.asset - 1]
          : ((typeof b.cid === "string"
              ? source.pictures.find((item) => item.cid === b.cid && (!isDeckMediaPath || item.slide === b.slide))
              : undefined) ??
            (matchedBlob
              ? source.pictures.find((item) => item.cid === matchedBlob.cid && (!isDeckMediaPath || item.slide === b.slide))
              : undefined) ??
            (visualMatch ? source.pictures[Number(visualMatch[1]) - 1] : undefined));
      if (!p && !matchedBlob) {
        throw new Error("Choose an original event photo asset, supplied slide CID, or promoted rendered slide mediaPath.");
      }
      const alt = recapAlt(b.alt);
      const cleanCaption = typeof b.caption === "string" ? b.caption.trim() : "";
      if (p) {
        if (b.slide !== undefined && b.slide !== p.slide) throw new Error("Match the slide number to the selected image.");
        const keepCaption = Boolean(p.slide) && cleanCaption !== "";
        return {
          kind: "image" as const,
          cid: p.cid,
          ...(typeof b.cover === "boolean" ? { cover: b.cover } : {}),
          mime: p.mime,
          size: p.size,
          ...(p.slide ? { slide: p.slide } : {}),
          ...(keepCaption ? { caption: cleanCaption } : {}),
          ...(alt ? { alt } : {}),
          ...(typeof timeLabel === "string" ? { timeLabel } : {}),
        };
      }
      if (
        source.reviewOnly &&
        (!source.presentationFile ||
          typeof b.slide !== "number" ||
          !mediaPath ||
          !/^\/?(?:workspace\/)?work\/deck\/[^/]+\.png$/i.test(mediaPath))
      )
        throw new Error("Use the supplied photo asset or a rendered slide from this event’s deck.");
      const blob = matchedBlob!;
      if (!blob.mime.startsWith("image/")) throw new Error("Only image files may be placed inline.");
      const rendered = /^work\/deck\/slide-(\d+)\.png$/.exec(blob.path);
      if (!rendered || Number(rendered[1]) !== b.slide || !mediaPath || blobByPath.get(mediaPath) !== blob)
        throw new Error("Match the slide number to its rendered PNG path.");
      const slide = typeof b.slide === "number" && Number.isSafeInteger(b.slide) && b.slide >= 1 ? b.slide : undefined;
      return {
        kind: "image" as const,
        cid: blob.cid,
        ...(typeof b.cover === "boolean" ? { cover: b.cover } : {}),
        mime: blob.mime,
        size: blob.size,
        ...(slide !== undefined ? { slide } : {}),
        ...(cleanCaption ? { caption: cleanCaption } : {}),
        ...(alt ? { alt } : {}),
        ...(typeof timeLabel === "string" ? { timeLabel } : {}),
      };
    }
    return {
      kind: b.kind,
      ...content,
      ...(typeof b.level === "number" ? { level: b.level } : {}),
      ...(typeof timeLabel === "string" ? { timeLabel } : {}),
      ...(typeof b.cite === "string" ? { cite: b.cite } : {}),
      ...(typeof b.slide === "number" ? { slide: b.slide } : {}),
    };
  });
  if (issues.length) {
    const base = submittedDraft(read, body.lang ?? body.edition, typeof request?.revise === "number" ? request.revise : undefined);
    const hint = base
      ? ` Resubmit with body {lang:"${String(body.lang ?? "")}",revise:${base.seq},corrections:[{block:NUMBER,timeLabel:"m:ss"}]}. Use original 1-based block numbers or omit timeLabel.`
      : "";
    throw new Error(issues.slice(0, 24).join(" ") + hint);
  }
  const lang = detectArticleLang(
    blocks.map((item) => ({
      kind: String(item.kind ?? ""),
      ...("text" in item && typeof item.text === "string" ? { text: item.text } : {}),
    })),
    typeof body.lead === "string" ? body.lead : undefined,
    typeof body.lang === "string" ? body.lang : undefined,
  );
  if (
    previous.some((item) => {
      const prior = readRecapEdition(item.body, source, item.blobs);
      if (!prior || prior.edition === "manuscript" || prior.verbatim) return false;
      return detectArticleLang(prior.blocks, prior.lead, prior.lang) === lang;
    })
  ) {
    throw new Error(`An article for language ${lang} has already been submitted. Deliver the paired language edition instead.`);
  }
  const hasSource = (text: unknown) => archiveUrl && typeof text === "string" && text.includes(archiveUrl);
  const includeSource =
    archiveUrl &&
    !hasSource(body.lead) &&
    !hasSource(subtitle) &&
    !blocks.some(
      (b) => ("text" in b && hasSource(b.text)) || ("cite" in b && hasSource(b.cite)) || ("caption" in b && hasSource(b.caption)),
    );
  if (includeSource && blocks.length >= 360) throw new Error("Leave one block for the event source link.");
  const captions =
    !unverifiedGaps.length && (!source.transcript || source.reviewOnly || source.audio) && spoken.length <= 12_000
      ? spoken.map((seg) => ({
          t: seg.t,
          ...(seg.d !== undefined && seg.d >= 0 ? { d: seg.d } : {}),
          ...(seg.sp ? { sp: seg.sp } : {}),
          text: seg.text.trim(),
        }))
      : undefined;
  const result = {
    edition: "story" as const,
    workKind: "recap" as const,
    eventRef: source.event,
    lang,
    ...(captions?.length ? { captions } : {}),
    ...(source.slideCount && source.slideCount > 0 ? { slideCount: source.slideCount } : {}),
    title: body.title,
    ...(speakers?.length ? { speakers } : {}),
    ...(subtitle ? { subtitle } : {}),
    lead: body.lead,
    blocks,
  };
  const draft = readRecapEdition(JSON.stringify(result), source, promotedBlobs);
  if (!draft)
    throw new Error(
      "Deliver an illustrated Recap with prose blocks and at least one inline slide or event photo (up to 80 images, at most one separate cover).",
    );
  const figures = draft.blocks.filter((b) => b.kind === "image");
  const used = new Set(figures.map((b) => b.cid));
  if (used.size !== figures.length) throw new Error("Use each event image only once.");
  if (promotedBlobs.some((blob) => !used.has(blob.cid))) throw new Error("Only attach slides used in the article.");
  const prose = draft.blocks
    .filter((b) => b.kind === "paragraph" || b.kind === "quote")
    .map((b) => recapProse(b.text))
    .join(" ");
  if (normalize(prose) === normalize(spoken.map((s) => recapProse(s.text)).join(" ")))
    throw new Error("Write a distinct Recap using the talk as evidence.");
  if (includeSource && archiveUrl) return { ...draft, blocks: [...draft.blocks, { kind: "paragraph" as const, text: archiveUrl }] };
  return draft;
}

export function checkRecapDelivery(store: AgentStore, targetJob: AgentJobRow): { ok: true } | { ok: false; reason: string } {
  const tRecap = store.recap(targetJob.id);
  if (tRecap) {
    const articles = recapArticles(targetJob.deliverables, tRecap);
    if (!articles) {
      return { ok: false, reason: "Deliver the illustrated Recap before finishing." };
    }
    const request = personalArticle(store.recapTrigger(targetJob.id));
    if (
      request &&
      (articles.length !== 1 ||
        articles[0]?.lang !== request.language ||
        request.subtitleLanguages.some((lang) => !articles[0]?.captionTracks?.some((t) => t.lang === lang)))
    )
      return { ok: false, reason: "Deliver exactly the requested article and all of its subtitle tracks." };
    if (!tRecap.reviewOnly) {
      const hasEn = articles.some((a) => a.lang === "en");
      const hasZh = articles.some((a) => a.lang === "zh-Hans");
      if (!hasEn || !hasZh) {
        return { ok: false, reason: "Deliver both English (en) and Simplified Chinese (zh-Hans) editions of the Recap." };
      }
    }
  }
  return { ok: true };
}
