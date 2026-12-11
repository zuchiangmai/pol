import { hexId, inferBotIdForTask } from "./bots.ts";
import {
  type AgentRoleId,
  DEMOS_ROLES,
  type DemosAttachment,
  type DemosBot,
  type DemosEventItem,
  type DemosMemoryItem,
  type DemosPending,
  type DemosScope,
  type DemosTaskDetail,
  extractErrorEventText,
  isAgentRole,
  isPlainRecord,
  stripStandingInstructionsPrefix,
} from "./model.ts";
import {
  lastPositiveSeq,
  parseCheckpointList,
  parseDeliverableList,
  parsePending,
  parsePlanList,
  parseQuestion,
  synthesizeAiDeliverable,
} from "./storage.ts";
import { buildPersonalAiChatHistory } from "./turns.ts";

export interface RemoteAgentGetPayload {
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
  readonly jobId: string;
  readonly remote: RemoteAgentGetPayload;
  readonly existing?: DemosTaskDetail | undefined;
  readonly cityDid: string;
  readonly me: string;
  readonly now: number;
  readonly appendEvents: boolean;
}): DemosTaskDetail {
  const { jobId, remote, existing, cityDid, me, now, appendEvents } = params;
  const owner = remote.owner ?? existing?.owner ?? me;
  const scope: DemosScope = cityDid !== "" && owner === cityDid ? "city" : (existing?.scope ?? "self");
  const role: AgentRoleId = isAgentRole(remote.role) ? remote.role : (existing?.role ?? "editor");
  const bot = inferBotIdForTask(scope, role, remote.bot ?? existing?.bot);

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
  const resolvedError = remote.error ?? (remote.state === "failed" ? extractErrorEventText(events) : undefined);
  const liveDraft =
    typeof remote.draftText === "string" && remote.draftText.length > 0 && (remote.state === "running" || remote.state === "queued")
      ? remote.draftText
      : undefined;
  const pollMs = remote.pollMs !== undefined ? Number(remote.pollMs) : undefined;
  const tainted = remote.tainted === true || existing?.tainted === true;
  const stopReason = typeof remote.stopReason === "string" && remote.stopReason.trim() ? remote.stopReason.trim() : undefined;
  const unread = remote.unread !== undefined ? Number(remote.unread) : undefined;

  return {
    job: jobId,
    bot,
    owner,
    scope,
    role,
    state: remote.state,
    ask: existing?.ask || userEventAsk || jobId,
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
    ...(remote.state === "waiting_approval" && question !== undefined ? { question } : {}),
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
  readonly me: string;
}): DemosTaskDetail {
  const { summary: j, existing, cityDid, me } = params;
  const owner = j.owner ?? existing?.owner ?? me;
  const scope: DemosScope = cityDid !== "" && owner === cityDid ? "city" : (existing?.scope ?? "self");
  const role: AgentRoleId = isAgentRole(j.role) ? j.role : (existing?.role ?? "editor");
  const bot = inferBotIdForTask(scope, role, j.bot ?? existing?.bot);
  const cleanAsk = existing?.ask || stripStandingInstructionsPrefix(j.ask) || j.job;

  return {
    job: j.job,
    bot,
    owner,
    scope,
    role,
    state: j.state,
    ask: cleanAsk,
    steps: Number(j.steps),
    tokens: Number(j.tokens),
    ...(existing?.text !== undefined ? { text: existing.text } : {}),
    ...(existing?.tainted === true ? { tainted: true } : {}),
    ...(existing?.stopReason !== undefined ? { stopReason: existing.stopReason } : {}),
    ...(existing?.error !== undefined ? { error: existing.error } : {}),
    ...(existing?.pending !== undefined ? { pending: existing.pending } : {}),
    ...(existing?.question !== undefined ? { question: existing.question } : {}),
    plan: existing?.plan ?? [],
    checkpoints: existing?.checkpoints ?? [],
    deliverables: existing?.deliverables ?? [],
    events: existing?.events ?? [],
    createdAt: Number(j.createdAt),
    updatedAt: Number(j.updatedAt),
  };
}

export function preparePersonalAiMessages(params: {
  readonly ask: string;
  readonly targetBot: DemosBot;
  readonly role: AgentRoleId;
  readonly botMemories: readonly DemosMemoryItem[];
  readonly allAttachments: readonly DemosAttachment[];
  readonly priorEvents: readonly DemosEventItem[];
}): readonly { readonly role: "system" | "user" | "assistant"; readonly content: string }[] {
  const roleSpec = DEMOS_ROLES.find((r) => r.id === params.role) ?? DEMOS_ROLES[0];
  const memorySection =
    params.botMemories.length > 0
      ? `\n\nPersistent memories:\n${params.botMemories.map((m) => `- [${m.topic}] ${m.text}`).join("\n")}`
      : "";
  const systemPrompt = `You are ${params.targetBot.name} (${roleSpec?.title ?? "Agent"}: ${params.targetBot.prompt || roleSpec?.summary || ""}).${memorySection} Draft clean, ready-to-sign content without filler.`;
  const attachmentBlock =
    params.allAttachments.length > 0
      ? `\n\nAttached inputs:\n${params.allAttachments
          .map((a) => `- ${a.name} (${a.mime})${a.text ? `:\n${a.text.slice(0, 4000)}` : ""}`)
          .join("\n")}`
      : "";
  return buildPersonalAiChatHistory(params.priorEvents, systemPrompt, `${params.ask}${attachmentBlock}`);
}

export function finalizePersonalAiDetail(params: {
  readonly jobId: string;
  readonly botId: string;
  readonly owner: string;
  readonly scope: DemosScope;
  readonly role: AgentRoleId;
  readonly ask: string;
  readonly responseText: string;
  readonly responseTokens: number;
  readonly allAttachments: readonly DemosAttachment[];
  readonly includeLocalContext: boolean;
  readonly existingJob?: DemosTaskDetail;
  readonly startedAt: number;
  readonly doneAt: number;
  readonly deliverableRandomBytes: Uint8Array;
}): DemosTaskDetail {
  const priorEvents = params.existingJob?.events ?? [];
  const deliverable = synthesizeAiDeliverable(
    `deliv_${hexId(params.deliverableRandomBytes)}`,
    params.role,
    params.ask,
    params.responseText,
    params.doneAt,
  );
  const baseSeq = lastPositiveSeq(priorEvents);
  const nextEvents: DemosEventItem[] = [
    ...priorEvents,
    {
      seq: baseSeq + 1,
      kind: "user",
      at: params.startedAt,
      data: JSON.stringify({
        text: params.ask,
        attachments: params.allAttachments.map((a) => a.name),
        localContext: params.includeLocalContext,
      }),
    },
    {
      seq: baseSeq + 2,
      kind: "assistant",
      at: params.doneAt,
      data: JSON.stringify({
        step: (params.existingJob?.steps ?? 0) + 1,
        text: params.responseText,
        tokens: params.responseTokens,
      }),
    },
    {
      seq: baseSeq + 3,
      kind: "deliverable",
      at: params.doneAt,
      data: JSON.stringify(deliverable),
    },
  ];

  return {
    job: params.jobId,
    bot: params.botId,
    owner: params.owner,
    scope: params.scope,
    role: params.role,
    state: "done",
    ask: params.existingJob?.ask ?? params.ask,
    steps: (params.existingJob?.steps ?? 0) + 1,
    tokens: (params.existingJob?.tokens ?? 0) + params.responseTokens,
    text: params.responseText,
    plan: [{ title: "Draft deliverable", status: "done" }],
    checkpoints: params.existingJob?.checkpoints ?? [],
    deliverables: [...(params.existingJob?.deliverables ?? []), deliverable],
    events: nextEvents,
    createdAt: params.existingJob?.createdAt ?? params.startedAt,
    updatedAt: params.doneAt,
  };
}
