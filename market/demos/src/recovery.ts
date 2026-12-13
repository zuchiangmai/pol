import { waitingForDraft } from "./handoffs.ts";
import { cloudSetupIssue, type DemosEventItem, type DemosTaskDetail, isMissingAiKeyText } from "./model.ts";
import { parseEventJson } from "./turns.ts";

type Recovery = { kind: "resume"; seq: number; after?: number } | { kind: "retry" } | { kind: "manual" } | { kind: "blocked" };

const MANUAL: Recovery = { kind: "manual" };
const BLOCKED: Recovery = { kind: "blocked" };
const DAY_MS = 86_400_000;

function needsReview(events: readonly DemosEventItem[]): boolean {
  const answered = new Set<string>();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (!event) break;
    if (event.kind === "user") return false;
    if (event.kind === "approval_res") {
      const data = parseEventJson(event.data);
      if (data?.tool !== "ask_owner" || data.allow !== true || data.skipped || typeof data.callId !== "string") return true;
      answered.add(data.callId);
    }
    if (event.kind === "approval_req" || event.kind === "question") {
      const data = parseEventJson(event.data);
      if (event.kind === "approval_req" && data?.tool !== "ask_owner") return true;
      if (typeof data?.callId !== "string" || !answered.has(data.callId)) return true;
    }
  }
  return true;
}

export function recoveryFor(task: DemosTaskDetail): Recovery {
  if ((task.state !== "failed" && task.state !== "stopped") || waitingForDraft(task)) return BLOCKED;
  if (task.pending || task.question || needsReview(task.events)) return MANUAL;
  const terminal = task.events.findLast(
    (ev) => ev.kind !== "handoff" && (ev.kind !== "checkpoint" || parseEventJson(ev.data)?.restoredSeq !== undefined),
  );
  const data = terminal && parseEventJson(terminal.data);
  const reason =
    task.error ?? task.stopReason ?? (typeof data?.reason === "string" ? data.reason : typeof data?.error === "string" ? data.error : "");
  if (
    cloudSetupIssue(reason) ||
    isMissingAiKeyText(reason) ||
    reason === "The assistant's cloud computer has no pi agent installed." ||
    /daily assistant access is paused/i.test(reason) ||
    data?.kind === "provider_setup" ||
    data?.kind === "provider_payment" ||
    data?.kind === "budget" ||
    data?.kind === "price"
  )
    return BLOCKED;
  if (data?.kind === "no_progress" || data?.kind === "context" || data?.kind === "settlement") return MANUAL;
  const daily = data?.kind === "daily" || /daily assistant limit has been reached/i.test(reason);
  const firstTry =
    task.state === "failed" &&
    !task.steps &&
    !task.tokens &&
    !task.checkpoints.length &&
    !task.deliverables.length &&
    task.events.length === 1 &&
    terminal?.kind === "user" &&
    typeof data?.text === "string" &&
    data.text.trim() !== "" &&
    !(Array.isArray(data.attachments) && data.attachments.length > 0) &&
    data.localContext !== true;
  if (firstTry && !daily) return { kind: "retry" };
  if (
    !terminal ||
    terminal.kind !== (task.state === "failed" ? "error" : "stopped") ||
    !Number.isSafeInteger(terminal.seq) ||
    terminal.seq <= 0
  )
    return MANUAL;
  if (daily) {
    if (!Number.isSafeInteger(terminal.at) || terminal.at <= 0) return MANUAL;
    const after = terminal.at - (terminal.at % DAY_MS) + DAY_MS;
    if (!Number.isFinite(new Date(after).getTime())) return MANUAL;
    return { kind: "resume", seq: terminal.seq, after };
  }
  return { kind: "resume", seq: terminal.seq };
}
