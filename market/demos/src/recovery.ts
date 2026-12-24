import { hashCommandInput } from "@pol/app-kit";
import { cloudSetupIssue, type DemosDeliverable, type DemosTaskDetail, type DemosTurnEntry, isMissingAiKeyText } from "./model.ts";
import { parseEventJson } from "./turns.ts";

type Recovery = { kind: "resume"; seq: number; after?: number } | { kind: "retry" } | { kind: "manual" } | { kind: "blocked" };

const MANUAL: Recovery = { kind: "manual" };
const BLOCKED: Recovery = { kind: "blocked" };
const DAY_MS = 86_400_000;

function needsReviewEntries(entries: readonly DemosTurnEntry[]): boolean {
  const answered = new Set<string>();
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry) break;
    if (entry.kind === "user" && entry.mode !== "steer") return false;
    if (entry.kind === "approval") {
      const data = entry.data ? parseEventJson(entry.data) : undefined;
      const tool = entry.tool ?? (typeof data?.tool === "string" ? data.tool : undefined);
      const callId = entry.callId ?? (typeof data?.callId === "string" ? data.callId : undefined);
      if (data?.phase === "req") {
        if (tool !== "ask_owner") return true;
        if (!callId || !answered.has(callId)) return true;
      } else {
        if (tool !== "ask_owner" || data?.allow !== true || data?.skipped || !callId) return true;
        answered.add(callId);
      }
    }
    if (entry.kind === "question") {
      const data = entry.data ? parseEventJson(entry.data) : undefined;
      const qObj = data?.question && typeof data.question === "object" ? (data.question as Record<string, unknown>) : undefined;
      const callId = entry.callId ?? (typeof qObj?.callId === "string" ? qObj.callId : undefined);
      if (!callId || !answered.has(callId)) return true;
    }
  }
  return true;
}

export function savedTimeoutDraft(task: DemosTaskDetail, lateOnly = false): DemosDeliverable | undefined {
  if (task.state !== "stopped" || task.pending || task.question || task.error) return undefined;
  if (
    task.stopReason !== "wall time limit reached" &&
    task.stopReason !== "This turn reached its time limit. Send a new message with a smaller step."
  )
    return undefined;
  const all = task.entries ?? [];
  if (needsReviewEntries(all)) return undefined;
  const lastUserIdx = all.findLastIndex((e) => e.kind === "user" && e.mode !== "steer");
  const slice = all.slice(lastUserIdx + 1);
  const stop = slice.findLast((e) => e.kind === "status" && e.mode === "stopped");
  const delivered = slice.findLast((e) => e.kind === "deliverable");
  const stopData = stop?.data ? parseEventJson(stop.data) : undefined;
  const stopReason = typeof stopData?.stopReason === "string" ? stopData.stopReason : stopData?.reason;
  if (!stop || stopReason !== "wall time limit reached" || !delivered) return undefined;
  if (lateOnly && delivered.entryId <= stop.entryId) return undefined;
  const content = delivered.data ? parseEventJson(delivered.data) : undefined;
  const draft = task.deliverables.find((item) => item.id === content?.id);
  if (!draft || !content) return undefined;
  if (
    typeof content.kind === "string" &&
    typeof content.body === "string" &&
    hashCommandInput({ ...content, blobs: content.blobs ?? [] }) !== hashCommandInput({ ...draft })
  )
    return undefined;
  let saved = false;
  for (const entry of slice) {
    const isAllowedAfterStop =
      entry.kind === "deliverable" || entry.kind === "checkpoint" || (entry.kind === "status" && entry.mode === "plan");
    if (entry.entryId > stop.entryId && !isAllowedAfterStop) return undefined;
    if (entry.entryId <= Math.min(stop.entryId, delivered.entryId) || entry.kind !== "checkpoint") continue;
    const checkpoint = entry.data ? parseEventJson(entry.data) : undefined;
    if (!checkpoint || checkpoint.restoredSeq !== undefined) return undefined;
    saved =
      entry.entryId > delivered.entryId &&
      task.checkpoints.some((item) => item.seq === checkpoint.seq && item.bytes > 0 && item.bytes === checkpoint.bytes);
  }
  return saved ? draft : undefined;
}

export function recoveryFor(task: DemosTaskDetail): Recovery {
  if (task.state !== "failed" && task.state !== "stopped") return BLOCKED;
  if (task.pending || task.question) return MANUAL;
  const entries = task.entries ?? [];
  if (needsReviewEntries(entries)) return MANUAL;
  const terminal = entries.findLast(
    (entry) => entry.kind !== "checkpoint" || (entry.data ? parseEventJson(entry.data)?.restoredSeq !== undefined : false),
  );
  const data = terminal?.data ? parseEventJson(terminal.data) : undefined;
  const reason =
    task.error ??
    task.stopReason ??
    (typeof data?.stopReason === "string"
      ? data.stopReason
      : typeof data?.reason === "string"
        ? data.reason
        : typeof data?.error === "string"
          ? data.error
          : "");
  const errorKind =
    task.errorKind ?? (typeof data?.errorKind === "string" ? data.errorKind : typeof data?.kind === "string" ? data.kind : undefined);
  if (
    cloudSetupIssue(reason) ||
    isMissingAiKeyText(reason) ||
    reason === "The assistant's cloud computer has no pi agent installed." ||
    /daily assistant access is paused/i.test(reason) ||
    errorKind === "provider_setup" ||
    errorKind === "provider_payment" ||
    errorKind === "budget" ||
    errorKind === "price"
  )
    return BLOCKED;
  if (errorKind === "no_progress" || errorKind === "context" || errorKind === "settlement") return MANUAL;
  const daily = errorKind === "daily" || /daily assistant limit has been reached/i.test(reason);
  const terminalText = terminal?.text ?? (typeof data?.text === "string" ? data.text : "");
  const firstTry =
    task.state === "failed" &&
    !task.steps &&
    !task.tokens &&
    !task.checkpoints.length &&
    !task.deliverables.length &&
    entries.length === 1 &&
    terminal?.kind === "user" &&
    terminal.mode !== "steer" &&
    terminalText.trim() !== "" &&
    !(Array.isArray(data?.attachments) && data.attachments.length > 0) &&
    data?.localContext !== true;
  if (firstTry && !daily) return { kind: "retry" };
  const tail = entries.at(-1);
  if (
    !(terminal?.kind === "status" && terminal.mode === "stopped") &&
    tail &&
    Number.isSafeInteger(tail.entryId) &&
    tail.entryId > 0 &&
    savedTimeoutDraft(task, true)
  ) {
    return { kind: "resume", seq: tail.entryId };
  }
  const expectedMode = task.state === "failed" ? "failed" : "stopped";
  if (
    !terminal ||
    terminal.kind !== "status" ||
    terminal.mode !== expectedMode ||
    !Number.isSafeInteger(terminal.entryId) ||
    terminal.entryId <= 0
  )
    return MANUAL;
  if (daily) {
    if (!Number.isSafeInteger(terminal.at) || terminal.at <= 0) return MANUAL;
    const after = terminal.at - (terminal.at % DAY_MS) + DAY_MS;
    if (!Number.isFinite(new Date(after).getTime())) return MANUAL;
    return { kind: "resume", seq: terminal.entryId, after };
  }
  return { kind: "resume", seq: terminal.entryId };
}
