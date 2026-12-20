import type { description } from "@pol/contract/svc/agent";
import type { Ret } from "@pol/zu";
import { type DemosTaskDetail, extractErrorEventText, stripStandingInstructionsPrefix } from "./model.ts";
import { parseCheckpointList, parseDeliverableList, parsePlanList, taskEvents, taskFields } from "./storage.ts";
import { parseEventJson } from "./turns.ts";

type Snapshot<T> = { readonly [K in keyof T]: Snapshot<T[K]> };
export type RemoteAgentGetPayload = Snapshot<Ret<typeof description, "get">>;
type RemoteAgentListedJob = Ret<typeof description, "list">["jobs"][number];

export function mergeRemoteTaskSnapshot(params: {
  readonly timing?: DemosTaskDetail["timing"];
  readonly jobId: string;
  readonly remote: Omit<RemoteAgentGetPayload, "job"> & { readonly job?: string };
  readonly existing?: DemosTaskDetail | undefined;
  readonly cityDid: string;
  readonly now: number;
  readonly appendEvents: boolean;
}): DemosTaskDetail {
  const { jobId, remote, existing, cityDid, now, appendEvents } = params;
  const events = taskEvents(remote.events, appendEvents ? existing?.events : undefined);
  const prompt = events.find((e) => e.kind === "user");
  const first = prompt && parseEventJson(prompt.data);
  const ask = first?.text ?? first?.ask;
  const userEventAsk = typeof ask === "string" ? stripStandingInstructionsPrefix(ask) : "";

  const plan = remote.plan !== undefined ? parsePlanList(remote.plan) : appendEvents ? (existing?.plan ?? []) : [];
  const checkpoints = remote.checkpoints !== undefined ? parseCheckpointList(remote.checkpoints) : (existing?.checkpoints ?? []);
  const deliverables =
    remote.deliverables !== undefined ? parseDeliverableList(remote.deliverables) : appendEvents ? (existing?.deliverables ?? []) : [];
  const mergedText = remote.text !== undefined ? remote.text : appendEvents ? existing?.text : undefined;
  const resolvedError =
    remote.state === "failed" ? (remote.error ?? extractErrorEventText(events)) : remote.state === "queued" ? remote.error : undefined;
  const liveDraft =
    typeof remote.draftText === "string" && remote.draftText.trim() && remote.state === "running" ? remote.draftText : undefined;
  const stopReason = typeof remote.stopReason === "string" && remote.stopReason.trim() ? remote.stopReason.trim() : undefined;
  const unread = remote.unread !== undefined ? Number(remote.unread) : undefined;

  return {
    job: jobId,
    ...(params.timing ? { timing: params.timing } : {}),
    ...taskFields(remote, cityDid, existing),
    ask: userEventAsk || existing?.ask || jobId,
    ...(mergedText !== undefined ? { text: mergedText } : {}),
    ...(liveDraft !== undefined ? { draftText: liveDraft } : {}),
    ...(stopReason !== undefined ? { stopReason } : {}),
    ...(unread !== undefined && Number.isFinite(unread) ? { unread } : {}),
    ...(resolvedError !== undefined ? { error: resolvedError } : {}),
    plan,
    checkpoints,
    deliverables,
    events,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

export function mergeListedJobSummary(params: {
  readonly summary: RemoteAgentListedJob;
  readonly existing?: DemosTaskDetail | undefined;
  readonly cityDid: string;
}): DemosTaskDetail {
  const { summary: j, existing, cityDid } = params;
  const cleanAsk = existing?.ask || stripStandingInstructionsPrefix(j.ask) || j.job;

  return {
    job: j.job,
    ...(j.state === "done" && existing?.postDraftId ? { postDraftId: existing.postDraftId } : {}),
    ...taskFields({ ...j, pending: existing?.pending, question: existing?.question }, cityDid, existing),
    ask: cleanAsk,
    ...(!existing || existing.summaryOnly ? { summaryOnly: true as const } : {}),
    ...(existing?.text !== undefined ? { text: existing.text } : {}),
    ...(j.state === "stopped" && existing?.stopReason !== undefined ? { stopReason: existing.stopReason } : {}),
    ...(existing?.state === j.state && existing.error !== undefined ? { error: existing.error } : {}),
    plan: existing?.plan ?? [],
    checkpoints: existing?.checkpoints ?? [],
    deliverables: existing?.deliverables ?? [],
    events: existing?.events ?? [],
    createdAt: Number(j.createdAt ?? existing?.createdAt ?? 0),
    updatedAt: Number(j.updatedAt ?? existing?.updatedAt ?? 0),
  };
}
