import { type TranscriptGap, type TranscriptSeg, transcriptGaps } from "@pol/app-kit";
import { asArray, asObject } from "@pol/svc-kit";
import type { HostTranscriptSegment } from "./deck-audio.ts";

const normalized = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}]+/gu, "");

function annotation(text: string) {
  if (!/^\s*[[(【]/u.test(text) || !/[\])】]\s*$/u.test(text)) return;
  const label = normalized(text);
  if (/^(?:pause|silence|静音|停顿)$/u.test(label)) return "pause";
  if (/^(?:inaudible(?:remark)?|unintelligible|nospeech|blankaudio|backgroundnoise|听不清|无法识别|背景噪声)+$/u.test(label))
    return "unknown";
}

export const recapSpeechOnly = (lines: readonly TranscriptSeg[]) => lines.filter((line) => !annotation(line.text));

export function recognizedRecapSpeech(segments: readonly HostTranscriptSegment[], durationMs?: number) {
  const cues: TranscriptSeg[] = [];
  for (const segment of segments) {
    if (annotation(segment.text) === "unknown") continue;
    const { startMs, endMs } = segment;
    const padding = durationMs === undefined ? 0 : Math.min(2000, Math.max(1000, durationMs / 100));
    const end =
      durationMs !== undefined && endMs > durationMs && endMs - durationMs < padding && durationMs - startMs > endMs - durationMs
        ? durationMs
        : endMs;
    cues.push({ t: startMs, d: end - startMs, sp: segment.speaker ?? "", text: segment.text });
  }
  return checkRecapSpeech(cues, durationMs, true);
}

function repeated(text: string) {
  if (text.length < 24) return false;
  const period = (text + text).indexOf(text, 1);
  return period * 4 <= text.length;
}

function suspectSpeech(lines: readonly TranscriptSeg[], durationMs: number | undefined, confirmedPauses: boolean) {
  const bad = new Set<TranscriptSeg>();
  let previous = "";
  let run = 0;
  for (const [i, cue] of lines.entries()) {
    const text = normalized(cue.text);
    const label = annotation(cue.text);
    if (
      !text ||
      (label && (!confirmedPauses || label !== "pause")) ||
      !Number.isSafeInteger(cue.t) ||
      cue.t < 0 ||
      !Number.isSafeInteger(cue.d) ||
      cue.d <= 0 ||
      (durationMs !== undefined && cue.t + cue.d > durationMs) ||
      repeated(text)
    )
      bad.add(cue);
    const last = lines[i - 1];
    if (!last || last.sp !== cue.sp || text !== previous || cue.t - last.t - last.d > 5000) run = i;
    if (!label && text.length >= 8 && i - run >= 2) {
      if (i - run === 2) for (const line of lines.slice(run, i)) bad.add(line);
      bad.add(cue);
    }
    previous = text;
  }
  return bad;
}

export function checkRecapSpeech(input: readonly TranscriptSeg[], durationMs?: number, confirmedPauses = false) {
  const lines = [...input].sort((a, b) => a.t - b.t);
  const bad = suspectSpeech(lines, durationMs, confirmedPauses);
  const usable = lines.filter((line) => !bad.has(line));
  const end = durationMs ?? usable.reduce((max, s) => Math.max(max, s.t + s.d), 0);
  const gaps = transcriptGaps(usable, end);
  if (bad.size && durationMs) {
    let i = 0;
    let covered = 0;
    let nextGap = 0;
    const repairs: TranscriptGap[] = [];
    for (const line of lines) {
      if (!bad.has(line)) {
        covered = Math.max(covered, line.t + line.d);
        i++;
        continue;
      }
      const startMs = Math.max(covered, 0, line.t);
      const endMs = usable[i]?.t ?? durationMs;
      if (startMs >= endMs || (repairs.at(-1)?.endMs ?? 0) >= endMs) continue;
      while ((gaps[nextGap]?.endMs ?? Infinity) <= startMs) nextGap++;
      if ((gaps[nextGap]?.startMs ?? Infinity) > startMs) repairs.push({ startMs, endMs });
    }
    gaps.push(...repairs);
    gaps.sort((a, b) => a.startMs - b.startMs);
  }
  const damaged = [...bad];
  let index = 0;
  const requiredSpeech = gaps.filter((gap) => {
    while ((damaged[index]?.t ?? Infinity) < gap.startMs) index++;
    return (damaged[index]?.t ?? Infinity) < gap.endMs;
  });
  return { usable, gaps, requiredSpeech, damaged: bad.size > 0 };
}

export function draftOmissions(input: readonly TranscriptSeg[], checked: ReturnType<typeof checkRecapSpeech>, bytes: Uint8Array) {
  const { usable } = checked;
  const gaps = checked.gaps.filter((g) => g.endMs - g.startMs <= 5000);
  if (!gaps.length || usable.length + gaps.length !== input.length) return;
  try {
    const raw = asArray(asObject(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)))?.segs);
    if (!raw || raw.length !== input.length || input.some((line, i) => asObject(raw[i])?.sp !== line.sp)) return;
  } catch {
    return;
  }
  const lines = [...input].sort((a, b) => a.t - b.t);
  let index = 0;
  let omittedMs = 0;
  let speechMs = 0;
  let covered = 0;
  for (const [i, line] of lines.entries()) {
    const gap = gaps[index];
    if (!gap || Math.max(covered, line.t) !== gap.startMs || line.text.trim() !== "…") {
      if (!/[\p{L}\p{N}]/u.test(line.text.normalize("NFKC").replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)|<[^>]*>/gu, ""))) return;
      speechMs += Math.max(0, line.t + line.d - Math.max(covered, line.t));
      covered = Math.max(covered, line.t + line.d);
      continue;
    }
    const next = lines[i + 1];
    if (
      line.sp !== "" ||
      !Number.isSafeInteger(line.t) ||
      !Number.isSafeInteger(line.d) ||
      line.d <= 0 ||
      line.t + line.d > gap.endMs ||
      !covered ||
      line.t + line.d <= gap.startMs ||
      !next ||
      next.t !== gap.endMs ||
      next.t - Math.min(covered, line.t) > 5000
    )
      return;
    omittedMs += gap.endMs - gap.startMs;
    index++;
  }
  return index === gaps.length && omittedMs * 100 <= speechMs ? gaps : undefined;
}

export function missingRecapSpeech(lines: readonly TranscriptSeg[], durationMs?: number, expected: readonly TranscriptGap[] = []) {
  const checked = checkRecapSpeech(lines, durationMs, true);
  const words = recapSpeechOnly(checked.usable);
  if (!words.length || (checked.damaged && !checked.gaps.length)) return [{ startMs: 0, endMs: durationMs ?? Infinity }];
  const missing = [...checked.gaps];
  let i = 0;
  for (const gap of expected) {
    while ((words[i]?.t ?? Infinity) < gap.startMs) i++;
    if ((words[i]?.t ?? Infinity) >= gap.endMs) missing.push(gap);
  }
  return missing;
}
