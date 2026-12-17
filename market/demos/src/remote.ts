import { inferBotIdForTask } from "./bots.ts";
import {
  type AgentRoleId,
  type DemosEventItem,
  type DemosPending,
  type DemosScope,
  type DemosTaskDetail,
  extractErrorEventText,
  isAgentRole,
  isPlainRecord,
  stripStandingInstructionsPrefix,
} from "./model.ts";
import { parseCheckpointList, parseDeliverableList, parsePending, parsePlanList, parseQuestion } from "./storage.ts";

export interface RemoteAgentGetPayload {
  readonly projectId?: string;
  readonly profile?: string;
  readonly job?: string;
  readonly bot?: string;
  readonly owner?: string;
  readonly role?: string;
  readonly state: string;
  readonly steps: number | bigint;
  readonly tokens: number | bigint;
  readonly text?: string;
  readonly draftText?: string;
  readonly pollMs?: number | bigint;
  readonly tainted?: boolean;
  readonly stopReason?: string;
  readonly unread?: number | bigint;
  readonly error?: string;
  readonly pending?: DemosPending;
  readonly question?: { readonly callId: string; readonly prompt: string; readonly options: readonly string[] };
  readonly plan?: readonly { readonly title: string; readonly status: string }[];
  readonly checkpoints?: readonly {
    readonly seq: number | bigint;
    readonly label: string;
    readonly createdAt: number | bigint;
    readonly bytes: number | bigint;
  }[];
  readonly deliverables?: readonly {
    readonly id: string;
    readonly kind: string;
    readonly title: string;
    readonly summary: string;
    readonly body: string;
    readonly createdAt: number | bigint;
    readonly blobs?: readonly {
      readonly path: string;
      readonly cid: string;
      readonly mime: string;
      readonly size: number | bigint;
      readonly alt?: string;
    }[];
  }[];
  readonly events: readonly {
    readonly seq: number | bigint;
    readonly kind: string;
    readonly at: number | bigint;
    readonly data: string;
  }[];
}

interface RemoteAgentListedJob {
  readonly job: string;
  readonly bot?: string;
  readonly owner?: string;
  readonly role?: string;
  readonly state: string;
  readonly ask: string;
  readonly steps: number | bigint;
  readonly tokens: number | bigint;
  readonly deliverableCount?: number | bigint;
  readonly checkpointCount?: number | bigint;
  readonly createdAt: number | bigint;
  readonly updatedAt: number | bigint;
}

export function mergeRemoteTaskSnapshot(params: {
  readonly timing?: DemosTaskDetail["timing"];
  readonly jobId: string;
  readonly remote: RemoteAgentGetPayload;
  readonly existing?: DemosTaskDetail | undefined;
  readonly cityDid: string;
  readonly now: number;
  readonly appendEvents: boolean;
}): DemosTaskDetail {
  const { jobId, remote, existing, cityDid, now, appendEvents } = params;
  const owner = remote.owner || existing?.owner || cityDid;
  const scope: DemosScope = owner !== "" && cityDid !== "" && owner !== cityDid ? "self" : (existing?.scope ?? "city");
  const role: AgentRoleId = isAgentRole(remote.role) ? remote.role : (existing?.role ?? "general");
  const bot = inferBotIdForTask(role, remote.bot ?? existing?.bot);

  const incomingEvents: DemosEventItem[] = remote.events.map((ev) => ({
    seq: Number(ev.seq),
    kind: ev.kind,
    at: Number(ev.at),
    data: ev.data,
  }));
  const baseEvents = appendEvents && existing ? existing.events.filter((e) => e.seq > 0) : [];
  const incomingSeqs = new Set(incomingEvents.map((e) => e.seq));
  const events = [...baseEvents.filter((e) => !incomingSeqs.has(e.seq)), ...incomingEvents].sort((a, b) => a.seq - b.seq);

  const userEventAsk = (() => {
    const firstUser = events.find((e) => e.kind === "user");
    if (!firstUser) return "";
    try {
      const parsed: unknown = JSON.parse(firstUser.data);
      if (!isPlainRecord(parsed)) return "";
      if (typeof parsed.text === "string") return stripStandingInstructionsPrefix(parsed.text);
      if (typeof parsed.ask === "string") return stripStandingInstructionsPrefix(parsed.ask);
      return "";
    } catch {
      return "";
    }
  })();

  const plan = remote.plan !== undefined ? parsePlanList(remote.plan) : appendEvents ? (existing?.plan ?? []) : [];
  const checkpoints = remote.checkpoints !== undefined ? parseCheckpointList(remote.checkpoints) : (existing?.checkpoints ?? []);
  const deliverables =
    remote.deliverables !== undefined ? parseDeliverableList(remote.deliverables) : appendEvents ? (existing?.deliverables ?? []) : [];
  const question = remote.question !== undefined ? parseQuestion(remote.question) : undefined;
  const pending = remote.pending !== undefined ? parsePending(remote.pending) : undefined;
  const mergedText = remote.text !== undefined ? remote.text : appendEvents ? existing?.text : undefined;
  const resolvedError =
    remote.state === "failed" ? (remote.error ?? extractErrorEventText(events)) : remote.state === "queued" ? remote.error : undefined;
  const liveDraft =
    typeof remote.draftText === "string" && remote.draftText.trim() && remote.state === "running" ? remote.draftText : undefined;
  const pollMs = remote.pollMs !== undefined ? Number(remote.pollMs) : undefined;
  const tainted = remote.tainted === true || existing?.tainted === true;
  const stopReason = typeof remote.stopReason === "string" && remote.stopReason.trim() ? remote.stopReason.trim() : undefined;
  const unread = remote.unread !== undefined ? Number(remote.unread) : undefined;

  return {
    job: jobId,
    ...(params.timing ? { timing: params.timing } : {}),
    bot,
    owner,
    scope,
    role,
    state: remote.state,
    ask: userEventAsk || existing?.ask || jobId,
    steps: Number(remote.steps),
    tokens: Number(remote.tokens),
    ...(mergedText !== undefined ? { text: mergedText } : {}),
    ...(liveDraft !== undefined ? { draftText: liveDraft } : {}),
    ...(pollMs !== undefined && Number.isFinite(pollMs) ? { pollMs } : {}),
    ...(tainted ? { tainted: true } : {}),
    ...(stopReason !== undefined ? { stopReason } : {}),
    ...(unread !== undefined && Number.isFinite(unread) ? { unread } : {}),
    ...(resolvedError !== undefined ? { error: resolvedError } : {}),
    ...(remote.state === "waiting_approval" && pending !== undefined ? { pending } : {}),
    ...(remote.state === "waiting_approval" &&
    question !== undefined &&
    (!pending || (pending.tool === "ask_owner" && pending.callId === question.callId))
      ? { question }
      : {}),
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
  const owner = j.owner || existing?.owner || cityDid;
  const scope: DemosScope = owner !== "" && cityDid !== "" && owner !== cityDid ? "self" : (existing?.scope ?? "city");
  const role: AgentRoleId = isAgentRole(j.role) ? j.role : (existing?.role ?? "general");
  const bot = inferBotIdForTask(role, j.bot ?? existing?.bot);
  const cleanAsk = existing?.ask || stripStandingInstructionsPrefix(j.ask) || j.job;

  return {
    job: j.job,
    ...(j.state === "done" && existing?.postDraftId ? { postDraftId: existing.postDraftId } : {}),
    bot,
    owner,
    scope,
    role,
    state: j.state,
    ask: cleanAsk,
    ...(!existing || existing.summaryOnly ? { summaryOnly: true as const } : {}),
    steps: Number(j.steps),
    tokens: Number(j.tokens),
    ...(existing?.text !== undefined ? { text: existing.text } : {}),
    ...(existing?.tainted === true ? { tainted: true } : {}),
    ...(j.state === "stopped" && existing?.stopReason !== undefined ? { stopReason: existing.stopReason } : {}),
    ...(existing?.state === j.state && existing.error !== undefined ? { error: existing.error } : {}),
    ...(j.state === "waiting_approval" && existing?.pending !== undefined ? { pending: existing.pending } : {}),
    ...(j.state === "waiting_approval" && existing?.question !== undefined ? { question: existing.question } : {}),
    plan: existing?.plan ?? [],
    checkpoints: existing?.checkpoints ?? [],
    deliverables: existing?.deliverables ?? [],
    events: existing?.events ?? [],
    createdAt: Number(j.createdAt),
    updatedAt: Number(j.updatedAt),
  };
}
