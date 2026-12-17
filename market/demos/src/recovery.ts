import { hashCommandInput } from "@pol/app-kit";
import { waitingForDraft } from "./handoffs.ts";
import { cloudSetupIssue, type DemosDeliverable, type DemosEventItem, type DemosTaskDetail, isMissingAiKeyText } from "./model.ts";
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

export function savedTimeoutDraft(task: DemosTaskDetail, lateOnly = false): DemosDeliverable | undefined {
  if (task.state !== "stopped" || task.pending || task.question || task.error || needsReview(task.events)) return undefined;
  if (
    task.stopReason !== "wall time limit reached" &&
    task.stopReason !== "This turn reached its time limit. Send a new message with a smaller step."
  )
    return undefined;
  const events = task.events.slice(task.events.findLastIndex((event) => event.kind === "user") + 1);
  const stop = events.findLast((event) => event.kind === "stopped");
  const delivered = events.findLast((event) => event.kind === "deliverable");
  if (!stop || parseEventJson(stop.data)?.reason !== "wall time limit reached" || !delivered) return undefined;
  if (lateOnly && delivered.seq <= stop.seq) return undefined;
  const content = parseEventJson(delivered.data);
  const draft = task.deliverables.find((item) => item.id === content?.id);
  if (!draft || !content || hashCommandInput({ ...content, blobs: content.blobs ?? [] }) !== hashCommandInput({ ...draft }))
    return undefined;
  let saved = false;
  for (const event of events) {
    if (event.seq > stop.seq && !["plan", "deliverable", "checkpoint"].includes(event.kind)) return undefined;
    if (event.seq <= Math.min(stop.seq, delivered.seq) || event.kind !== "checkpoint") continue;
    const checkpoint = parseEventJson(event.data);
    if (!checkpoint || checkpoint.restoredSeq !== undefined) return undefined;
    saved =
      event.seq > delivered.seq &&
      task.checkpoints.some((item) => item.seq === checkpoint.seq && item.bytes > 0 && item.bytes === checkpoint.bytes);
  }
  return saved ? draft : undefined;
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
  const tail = task.events.at(-1);
  if (terminal?.kind !== "stopped" && tail && Number.isSafeInteger(tail.seq) && tail.seq > 0 && savedTimeoutDraft(task, true)) {
    return { kind: "resume", seq: tail.seq };
  }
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
