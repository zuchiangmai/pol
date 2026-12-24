export const MAX_SELF_RECOVERIES_PER_RUN = 3;
export const MAX_SILENT_TOOL_CONTINUATIONS = 3;
export const MAX_REWORK_ROUNDS = 3;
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

export function gardenReworkPrompt(round: number): string {
  return automatedPrompt(
    "The website is not delivered, so the owner has not seen your last reply. Finish it now: correct what the latest pol_deliver_draft result names, if there is one, then submit the complete site with pol_deliver_draft. If the review could not see your change, set gardenFocus to the edited element. If only the owner can decide something, call pol_ask_owner. If the owner's latest message asks for something else, do that instead." +
      (round < MAX_REWORK_ROUNDS
        ? ""
        : " This is the last round. The next site you submit becomes the owner's draft, even with open review points. If you cannot submit it, say plainly what is not done."),
  );
}

export function articleReworkPrompt(missing: string, round: number): string {
  return automatedPrompt(
    `The article is not delivered, so nobody has seen your last reply. ${missing} Finish it now: correct what the latest pol_deliver_draft result names, if there is one, then submit the complete article with pol_deliver_draft. Remove or qualify what the event materials do not support, and never add facts to fill a gap. If the materials cannot support an article, say plainly what is missing. If the owner's latest message asks for something else, do that instead.` +
      (round < MAX_REWORK_ROUNDS ? "" : " This is the last round. If you cannot submit the article, say plainly what is not done."),
  );
}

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
