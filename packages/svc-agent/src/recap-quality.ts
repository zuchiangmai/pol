import type { TranscriptSeg } from "@pol/app-kit";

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

function repeated(text: string) {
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
    const text = normalized(cue.text);
    const label = annotation(cue.text);
    if (
      !text ||
      label ||
      !Number.isSafeInteger(cue.t) ||
      cue.t < 0 ||
      !Number.isSafeInteger(cue.d) ||
      cue.d <= 0 ||
      (durationMs !== undefined && (cue.t >= durationMs || cue.t + cue.d > durationMs + 5000)) ||
      repeated(text)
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
