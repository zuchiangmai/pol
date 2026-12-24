import { asArray, asObject } from "@pol/svc-kit";
import { AgentInterruption, describeStop, INTERRUPTION_MESSAGES, isSafeInterruptionReason } from "./interruption.ts";
import type { AgentJobRow, ResolvedDraftAttempt } from "./store.ts";

export const UNFINISHED_ARTICLE = "The article is unfinished and was not delivered.";
const stalled = new AgentInterruption("no_progress").message;
const reasons = new Set([
  UNFINISHED_ARTICLE,
  "No cloud computer became available. Please try again later.",
  "The cloud computer stopped after work began. Review the task before continuing.",
  "All cloud computers are busy. Retry the file operation later.",
  "The assistant took too long to connect. Try again.",
  "stopped by user",
  "interrupted",
  "step limit reached",
  "token limit reached",
  "wall time limit reached",
  ...INTERRUPTION_MESSAGES,
]);

export function safeJobReason(job: AgentJobRow): string | undefined {
  const reason = job.state === "failed" ? job.error : job.state === "stopped" ? job.stopReason : undefined;
  return reason && (reasons.has(reason) || isSafeInterruptionReason(reason)) ? describeStop(reason) : undefined;
}

export function draftProgress(job: AgentJobRow, deliveryAttempted: boolean) {
  const reason = safeJobReason(job);
  return {
    ...(reason ? { reason } : {}),
    ...(deliveryAttempted ? { deliveryAttempted: true } : {}),
  };
}

function reviewReason(result: unknown) {
  const error = asObject(result)?.error;
  if (typeof error !== "string") return;
  if (error.startsWith("Invalid fact review response.")) return "Fact review returned an invalid response. The draft still needs review.";
  if (error.startsWith("Fact review reached its output limit.")) return "Fact review reached its output limit before returning a verdict.";
  if (error.startsWith("Revise and resubmit for fact review.")) return "Fact review requested corrections before delivery.";
  if (error.startsWith("Fact review requires transcript or slide evidence.")) return "Fact review needs the transcript or slides.";
}

function manuscript(title: unknown, raw: unknown) {
  let body: Record<string, unknown> | undefined;
  try {
    body = asObject(typeof raw === "string" ? JSON.parse(raw) : raw);
  } catch {
    return;
  }
  if (!body || typeof title !== "string" || !title.trim()) return;
  const blocks = asArray(body.blocks) ?? [];
  const parts = [title, body.subtitle, body.lead, body.text];
  let prose = typeof body.text === "string" && !!body.text.trim();
  for (const value of blocks) {
    const block = asObject(value);
    if (!block) continue;
    if ((block.kind === "paragraph" || block.kind === "quote") && typeof block.text === "string" && block.text.trim()) prose = true;
    parts.push(block.text, block.caption, block.alt);
  }
  if (!prose) return;
  const text = parts.filter((part): part is string => typeof part === "string" && !!part.trim()).join("\n\n");
  const limit = 64_000;
  const notice = "\n[Truncated draft excerpt]";
  return {
    title: title.trim().slice(0, 300),
    blockCount: blocks.length,
    text: text.length > limit ? text.slice(0, limit - notice.length) + notice : text,
  };
}

export function draftEvidence(job: AgentJobRow, attempts: readonly ResolvedDraftAttempt[], latestReply?: string) {
  const accepted = job.deliverables.findLast((item) => item.kind === "post_article");
  if (accepted) {
    return {
      article: { id: accepted.id, title: accepted.title.slice(0, 300) },
      text: manuscript(accepted.title, accepted.body)?.text,
    };
  }
  const reply = latestReply?.slice(0, 4000);
  let reason: string | undefined;
  for (let i = attempts.length - 1; i >= 0; i--) {
    const attempt = attempts[i];
    if (!attempt || attempt.inputKind !== "post_article") continue;
    const draft = manuscript(attempt.title, attempt.body);
    if (attempt.resultError && job.state === "stopped" && job.stopReason === stalled) {
      reason ??= reviewReason({ error: attempt.resultError });
    }
    if (draft) {
      return { candidate: { title: draft.title, blockCount: draft.blockCount, approved: false }, text: draft.text, reason, reply };
    }
  }
  return { reason, reply };
}
