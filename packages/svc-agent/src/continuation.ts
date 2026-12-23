export const MAX_SELF_RECOVERIES_PER_RUN = 3;
export const MAX_SILENT_TOOL_CONTINUATIONS = 3;
const AUTOMATED_CONTINUATION_LABEL = "[Automated runtime notice, not from the user]";

const MIN_CONTINUATION_OVERLAP = 4;
const MAX_CONTINUATION_OVERLAP = 240;
const CONTINUATION_MARKER = /^(?:…|\.{3})[^\S\n]*/;

function automatedPrompt(body: string): string {
  return `${AUTOMATED_CONTINUATION_LABEL} ${body}`;
}

export function isAutomatedContinuationMessage(content: string): boolean {
  return content.startsWith(AUTOMATED_CONTINUATION_LABEL);
}

export const SILENT_TOOL_CONTINUATION_PROMPT = automatedPrompt(
  "Your last turn ended right after a tool result without a final reply. Continue the original task from the latest tool result without repeating completed tool calls. If you need information or a decision from the user, ask them instead of guessing; otherwise run any remaining tools needed and provide the final concise response.",
);

export function cutReplyAtLimitPrompt(cut: string): string {
  const trimmed = cut.trimEnd();
  if (!trimmed) {
    return automatedPrompt(
      "Your previous reply hit the output limit before writing visible text. Continue and provide your response concisely.",
    );
  }
  const end = trimmed.slice(-200);
  const words = /(?:\S+\s+){0,5}\S+$/.exec(end)?.[0] ?? end;
  const suffix = words.slice(-80);
  const first = suffix.charCodeAt(0);
  const intact = first >= 0xdc00 && first <= 0xdfff ? suffix.slice(1) : suffix;
  const quoted = intact.replace(/["\\]/g, "\\$&");
  return automatedPrompt(
    `Your previous reply hit the output limit. It ended with: "${quoted}" Continue it: start by repeating those last words exactly, then carry on without repeating anything else.`,
  );
}

function continuationOverlap(cut: string, continuation: string, minimum = MIN_CONTINUATION_OVERLAP): number {
  const longest = Math.min(cut.length, continuation.length, MAX_CONTINUATION_OVERLAP);
  for (let size = longest; size >= minimum; size -= 1) {
    if (cut.endsWith(continuation.slice(0, size))) return size;
  }
  return 0;
}

function continuationRepeat(cut: string, continuation: string, requested = false): number {
  const target = requested ? cut.trimEnd() : cut;
  const minimum = requested
    ? Math.min(MIN_CONTINUATION_OVERLAP, /\S+$/.exec(target)?.[0].length ?? MIN_CONTINUATION_OVERLAP)
    : MIN_CONTINUATION_OVERLAP;
  const marker = CONTINUATION_MARKER.exec(continuation)?.[0] ?? "";
  const afterMarker = marker ? continuationOverlap(target, continuation.slice(marker.length), minimum) : 0;
  return afterMarker ? marker.length + afterMarker : continuationOverlap(target, continuation, minimum);
}

export function joinCutReply(cut: string, continuation: string, requested = true): string {
  if (!cut) return continuation;
  if (!continuation) return cut;
  const repeat = continuationRepeat(cut, continuation, requested);
  const base = repeat > 0 ? cut.trimEnd() : cut;
  return base + continuation.slice(repeat);
}

export function joinStreamingCutReply(cut: string, draft: string): string {
  if (!cut) return draft;
  if (!draft) return cut;
  if (draft === "." || draft === "..") return cut;
  const clean = draft.replace(CONTINUATION_MARKER, "");
  if (!clean) return cut;
  const target = cut.trimEnd();
  if (clean.length <= MAX_CONTINUATION_OVERLAP) {
    const maxLen = Math.min(target.length, MAX_CONTINUATION_OVERLAP);
    for (let len = maxLen; len >= clean.length; len -= 1) {
      if (target.slice(-len).startsWith(clean)) return cut;
    }
  }
  return joinCutReply(cut, draft, true);
}
