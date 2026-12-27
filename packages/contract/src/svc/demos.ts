import { type FieldShape, type Ret, service } from "@pol/zu";
import { KEY_CALL, STATE_CALL } from "./keyed.ts";

/** Lifecycle states of an asynchronous cloud agent job (non-RPC internal state used by city-work / workflow). */
export type AgentJobState = "queued" | "running" | "waiting_approval" | "done" | "stopped" | "failed";

/** Specialist role profile identifiers for personal and community tasks. */
export type AgentRoleId = "general" | "editor" | "curator" | "clerk";

/** Deliverable artifact kinds produced by an agent run for local device sign-off. */
export type AgentDeliverableKind = "post_article" | "archive_batch" | "bulletin_notice" | "report" | "plugin_actions";

/** Trigger kinds for persistent bot routines. */
export type AgentRoutineTriggerKind = "schedule" | "event";

export const CITY_NOTE_LIMITS = { topic: 64, text: 240 } as const;
export const AGENT_ATTACHMENT_MAX_BYTES = 512 * 1024 * 1024;
export const AGENT_ATTACHMENT_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
export const AGENT_ATTACHMENT_CHUNK_BYTES = 4 * 1024 * 1024;
export const AGENT_ATTACHMENT_INLINE_MAX_BYTES = 10 * 1024 * 1024;
export const AGENT_ATTACHMENT_HTTP_STREAM_MAX_BYTES = 32 * 1024 * 1024;
export const AGENT_ATTACHMENT_MAX_COUNT = 20;
export const AGENT_ATTACHMENT_IMAGE_MAX_EDGE = 1_600;
export const AGENT_ATTACHMENT_IMAGE_QUALITY = 0.7;
export const AGENT_ATTACHMENT_RECOMPRESS_BYTES = 5 * 1024 * 1024;

export function agentAttachmentMaxBytes(config?: { readonly maxAttachmentBytes?: number } | null): number {
  const raw = config?.maxAttachmentBytes;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 && raw <= 2 * 1024 * 1024 * 1024
    ? raw
    : AGENT_ATTACHMENT_MAX_BYTES;
}

export function agentAttachmentChunkBytes(config?: { readonly maxAttachmentChunkBytes?: number } | null): number {
  const raw = config?.maxAttachmentChunkBytes;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 && raw <= 16 * 1024 * 1024 ? raw : AGENT_ATTACHMENT_CHUNK_BYTES;
}

export function agentAttachmentMaxCount(config?: { readonly maxAttachments?: number } | null): number {
  const raw = config?.maxAttachments;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 && raw <= 100 ? raw : AGENT_ATTACHMENT_MAX_COUNT;
}

export type DemosThreadState = "idle" | "running" | "waiting_input" | "failed" | "stopped";

export type DemosDeviceWorkStatus = "pending" | "submitted" | "declined" | "sign_failed" | "expired";

export type DemosQuestionStatus = "pending" | "answered" | "expired";

export type DemosMessageBlock =
  | { readonly kind: "text"; readonly text: string; readonly interim?: boolean }
  | {
      readonly kind: "image";
      readonly artifactId?: string;
      readonly name?: string;
      readonly mime: string;
      readonly sizeBytes?: number;
      readonly alt?: string;
      readonly skipModel?: boolean;
    }
  | {
      readonly kind: "file";
      readonly artifactId?: string;
      readonly name: string;
      readonly mime: string;
      readonly sizeBytes: number;
      readonly path?: string;
    }
  | {
      readonly kind: "artifact";
      readonly artifactId: string;
      readonly name: string;
      readonly version: number;
      readonly mime: string;
      readonly artifactKind: string;
      readonly description: string;
      readonly sizeBytes: number;
    }
  | { readonly kind: "thinking"; readonly text: string }
  | {
      readonly kind: "tool";
      readonly callId: string;
      readonly tool: string;
      readonly summary?: string;
      readonly status?: "pending" | "running" | "sleeping" | "waiting" | "done" | "error";
      readonly failed?: boolean;
      readonly detail?: string;
    }
  | {
      readonly kind: "question";
      readonly questionId: string;
      readonly prompt: string;
      readonly options?: readonly string[];
      readonly multiSelect?: boolean;
      readonly status: DemosQuestionStatus;
      readonly answer?: string;
    }
  | {
      readonly kind: "device_work";
      readonly workId: string;
      readonly connector: string;
      readonly action: string;
      readonly summary: string;
      readonly payloadJson: string;
      readonly status: DemosDeviceWorkStatus;
      readonly errorReason?: string;
    }
  | {
      readonly kind: "card_feedback";
      readonly cardId?: string;
      readonly action?: string;
      readonly summary?: string;
      readonly text?: string;
      readonly payloadJson?: string;
    }
  | {
      readonly kind: "error";
      readonly summary: string;
      readonly details?: string;
      readonly reason?: string;
      readonly recovery?: "connection" | "model" | "plan";
      readonly retryMayHelp?: boolean;
      readonly errorKind?: string;
      readonly status?: number;
      readonly resetAt?: number;
    };

/** Losslessly normalizes stored SQLite block arrays or JSON strings (including legacy `steps` and `bot_message`) into canonical `DemosMessageBlock[]`. */
export function normalizeDemosMessageBlocks(raw: unknown): DemosMessageBlock[] {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const out: DemosMessageBlock[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const block = item as Record<string, unknown>;
    const kind = block.kind;
    if (kind === "text" && typeof block.text === "string") {
      out.push({
        kind: "text",
        text: block.text,
        ...(block.interim === true ? { interim: true } : {}),
      });
    } else if (kind === "image" && typeof block.mime === "string") {
      out.push({
        kind: "image",
        mime: block.mime,
        ...(typeof block.artifactId === "string" ? { artifactId: block.artifactId } : {}),
        ...(typeof block.name === "string" ? { name: block.name } : {}),
        ...(typeof block.sizeBytes === "number" ? { sizeBytes: block.sizeBytes } : {}),
        ...(typeof block.alt === "string" ? { alt: block.alt } : {}),
        ...(block.skipModel === true ? { skipModel: true } : {}),
      });
    } else if (kind === "file" && typeof block.name === "string" && typeof block.mime === "string") {
      out.push({
        kind: "file",
        name: block.name,
        mime: block.mime,
        sizeBytes: typeof block.sizeBytes === "number" ? block.sizeBytes : 0,
        ...(typeof block.artifactId === "string" ? { artifactId: block.artifactId } : {}),
        ...(typeof block.path === "string" ? { path: block.path } : {}),
      });
    } else if (kind === "artifact" && typeof block.artifactId === "string") {
      out.push({
        kind: "artifact",
        artifactId: block.artifactId,
        name: String(block.name ?? ""),
        version: Number(block.version ?? 1),
        mime: String(block.mime ?? "application/octet-stream"),
        artifactKind: String(block.artifactKind ?? "output"),
        description: String(block.description ?? ""),
        sizeBytes: Number(block.sizeBytes ?? 0),
      });
    } else if (kind === "thinking" && typeof block.text === "string") {
      out.push({ kind: "thinking", text: block.text });
    } else if (kind === "tool" && typeof block.callId === "string") {
      const status =
        block.status === "pending" ||
        block.status === "running" ||
        block.status === "sleeping" ||
        block.status === "waiting" ||
        block.status === "done" ||
        block.status === "error"
          ? block.status
          : block.failed === true
            ? "error"
            : "done";
      out.push({
        kind: "tool",
        callId: block.callId,
        tool: String(block.tool ?? ""),
        ...(typeof block.summary === "string" ? { summary: block.summary } : {}),
        status,
        ...(block.failed === true ? { failed: true } : {}),
        ...(typeof block.detail === "string" ? { detail: block.detail } : {}),
      });
    } else if (kind === "steps" && Array.isArray(block.steps)) {
      for (const stepRaw of block.steps) {
        if (!stepRaw || typeof stepRaw !== "object") continue;
        const st = stepRaw as Record<string, unknown>;
        const failed = st.failed === true;
        out.push({
          kind: "tool",
          callId: String(st.callId ?? ""),
          tool: String(st.tool ?? ""),
          ...(typeof st.summary === "string" ? { summary: st.summary } : {}),
          status: failed ? "error" : "done",
          ...(failed ? { failed: true } : {}),
        });
      }
    } else if (kind === "question" && typeof block.questionId === "string") {
      const status: DemosQuestionStatus = block.status === "answered" ? "answered" : block.status === "expired" ? "expired" : "pending";
      out.push({
        kind: "question",
        questionId: block.questionId,
        prompt: String(block.prompt ?? ""),
        ...(Array.isArray(block.options) ? { options: block.options.map(String) } : {}),
        ...(block.multiSelect === true ? { multiSelect: true } : {}),
        status,
        ...(typeof block.answer === "string" ? { answer: block.answer } : {}),
      });
    } else if (kind === "device_work" && typeof block.workId === "string") {
      const status: DemosDeviceWorkStatus =
        block.status === "submitted"
          ? "submitted"
          : block.status === "declined"
            ? "declined"
            : block.status === "sign_failed"
              ? "sign_failed"
              : block.status === "expired"
                ? "expired"
                : "pending";
      out.push({
        kind: "device_work",
        workId: block.workId,
        connector: String(block.connector ?? ""),
        action: String(block.action ?? ""),
        summary: String(block.summary ?? ""),
        payloadJson: String(block.payloadJson ?? "{}"),
        status,
        ...(typeof block.errorReason === "string" ? { errorReason: block.errorReason } : {}),
      });
    } else if (kind === "card_feedback" && (typeof block.payloadJson === "string" || typeof block.text === "string")) {
      out.push({
        kind: "card_feedback",
        ...(typeof block.cardId === "string" ? { cardId: block.cardId } : {}),
        ...(typeof block.action === "string" ? { action: block.action } : {}),
        ...(typeof block.summary === "string" ? { summary: block.summary } : {}),
        ...(typeof block.text === "string" ? { text: block.text } : {}),
        ...(typeof block.payloadJson === "string" ? { payloadJson: block.payloadJson } : {}),
      });
    } else if (kind === "bot_message" && typeof block.text === "string") {
      const direction = block.direction === "sent" ? "sent" : "received";
      const peerBotId = String(block.peerBotId ?? "");
      const peerOwnerDid = String(block.peerOwnerDid ?? block.peerOwnerId ?? "");
      out.push({
        kind: "card_feedback",
        summary: `${direction === "sent" ? "To" : "From"} ${peerBotId || peerOwnerDid}`,
        payloadJson: JSON.stringify({
          kind: "bot_message",
          direction,
          peerBotId,
          peerOwnerDid,
          text: block.text,
        }),
      });
    } else if (kind === "error" && typeof block.summary === "string") {
      out.push({
        kind: "error",
        summary: block.summary,
        ...(typeof block.details === "string" ? { details: block.details } : {}),
        ...(typeof block.reason === "string" ? { reason: block.reason } : {}),
        ...(block.recovery === "connection" || block.recovery === "model" || block.recovery === "plan" ? { recovery: block.recovery } : {}),
        ...(typeof block.retryMayHelp === "boolean" ? { retryMayHelp: block.retryMayHelp } : {}),
        ...(typeof block.errorKind === "string" ? { errorKind: block.errorKind } : {}),
        ...(typeof block.status === "number" ? { status: block.status } : {}),
        ...(typeof block.resetAt === "number" ? { resetAt: block.resetAt } : {}),
      });
    }
  }
  return out;
}

export type MessageBlock = DemosMessageBlock;

export interface DemosThreadOrigin {
  readonly kind: "chat" | "routine" | "event";
  readonly routineId?: string;
  readonly triggerJson?: string;
  readonly verified: boolean;
}

export interface DemosThreadMessage {
  readonly seq: number;
  readonly eventSeq: number;
  readonly messageId: string;
  readonly threadId: string;
  readonly role: "user" | "bot" | "system";
  readonly authorDid?: string;
  readonly authorBotId?: string;
  readonly requestId?: string;
  readonly createdAt: number;
  readonly blocks: readonly DemosMessageBlock[];
}

export interface DemosThreadEvent {
  readonly eventSeq: number;
  readonly type: "message.created" | "message.updated" | "thread.state";
  readonly threadId: string;
  readonly seq?: number;
  readonly message?: DemosThreadMessage;
  readonly state?: DemosThreadState;
  readonly at: number;
}

export interface DemosThreadSummary {
  readonly threadId: string;
  readonly botId: string;
  readonly ownerDid: string;
  readonly title: string;
  readonly state: DemosThreadState;
  readonly tokens: number;
  readonly artifactCount: number;
  readonly origin?: DemosThreadOrigin;
  readonly unread?: number;
  readonly error?: string;
  readonly errorKind?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosBotSummary {
  readonly botId: string;
  readonly ownerDid: string;
  readonly agentDid: string;
  readonly displayName?: string;
  readonly botOnly?: boolean;
  readonly memoryCount: number;
  readonly routineCount: number;
  readonly skillCount: number;
  readonly homeThreadId?: string;
  readonly homeState?: DemosThreadState;
  readonly unread?: number;
  readonly grantedScopes?: readonly string[];
  readonly updatedAt: number;
}

export interface DemosArtifactSummary {
  readonly artifactId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly name: string;
  readonly version: number;
  readonly artifactKind: string;
  readonly mime: string;
  readonly description: string;
  readonly sizeBytes: number;
  readonly createdAt: number;
}

export interface DemosRoutineSummary {
  readonly id: string;
  readonly ownerDid: string;
  readonly botId: string;
  readonly name: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly schedule?: string;
  readonly timezone?: string;
  readonly eventType?: string;
  readonly lastRunAt?: number;
  readonly lastThreadId?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosDeviceWorkItem {
  readonly workId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly connector: string;
  readonly action: string;
  readonly summary: string;
  readonly payloadJson: string;
  readonly status: DemosDeviceWorkStatus;
  readonly errorReason?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosDeviceGrantItem {
  readonly grantId: string;
  readonly botId: string;
  readonly ownerDid: string;
  readonly agentDid: string;
  readonly source: "cap_grant" | "local";
  readonly can: string[];
  readonly active: boolean;
  readonly key?: string;
  readonly cap?: string;
  readonly connector?: string;
  readonly end?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const LIVE_TOOL_SLOT_SHAPE = {
  type: "map",
  req: ["callId", "name", "status"],
  fields: {
    callId: { type: "string" },
    name: { type: "string" },
    status: { type: "string", doc: "pending|running|sleeping|waiting|done" },
    app: { type: "string" },
    detail: { type: "string", doc: "Owner-only single-line summary <= 600 chars." },
    participants: { type: "list", items: { type: "string" } },
  },
} as const satisfies FieldShape;

export const LIVE_SHAPE = {
  type: "map",
  req: ["phase"],
  fields: {
    phase: { type: "string", doc: "queued|thinking|streaming|tool|compacting" },
    text: { type: "string", doc: "In-progress streaming assistant text (ephemeral; never cached)." },
    tools: { type: "list", items: LIVE_TOOL_SLOT_SHAPE },
    retryAt: { type: "integer" },
    compacting: { type: "boolean" },
  },
} as const satisfies FieldShape;

export const QUEUED_DISPATCH_SHAPE = {
  type: "map",
  req: ["dispatchId", "requestId", "triggerKind", "createdAt"],
  fields: {
    dispatchId: { type: "string" },
    requestId: { type: "string" },
    triggerKind: { type: "string" },
    askerDid: { type: "string" },
    mode: { type: "string", doc: "steer|followUp" },
    text: { type: "string" },
    createdAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const BLOB_ITEM_SHAPE = {
  type: "map",
  req: ["path", "cid", "mime", "size"],
  fields: {
    path: { type: "string", doc: "Relative workspace path that produced this blob." },
    cid: { type: "string", doc: "Content-addressed blob CID string held by the city host." },
    mime: { type: "string", doc: "Verified media MIME type." },
    size: { type: "integer", doc: "Size in bytes." },
    alt: { type: "string", doc: "Optional accessibility caption." },
  },
} as const satisfies FieldShape;

export const DELIVERABLE_SHAPE = {
  type: "map",
  req: ["id", "kind", "title", "summary", "body", "createdAt"],
  fields: {
    id: { type: "string", doc: "Stable deliverable identifier within the thread." },
    kind: { type: "string", doc: "Deliverable kind: post_article, archive_batch, bulletin_notice, report, or plugin_actions." },
    title: { type: "string", doc: "Human-readable deliverable title." },
    summary: { type: "string", doc: "Brief summary for review cards." },
    body: { type: "string", doc: "JSON-encoded structured deliverable payload ready for local signing." },
    createdAt: { type: "integer", doc: "Creation timestamp in epoch milliseconds." },
    blobs: { type: "list", items: BLOB_ITEM_SHAPE, doc: "Generated or promoted host blobs referenced by this deliverable." },
  },
} as const satisfies FieldShape;

export const INLINE_ATTACHMENT_SHAPE = {
  type: "map",
  req: ["name", "mime"],
  fields: {
    name: { type: "string", doc: "Filename staged under /workspace/inputs/." },
    mime: { type: "string", doc: "MIME media type of the attachment." },
    text: { type: "string", doc: "Optional UTF-8 text payload (<= 10 MiB)." },
    base64: { type: "string", doc: "Optional base64-encoded binary payload (<= 10 MiB)." },
    cid: { type: "string", doc: "Optional host blob CID string to stage directly." },
  },
} as const satisfies FieldShape;

export const THREAD_MEMBER_INPUT_SHAPE = {
  type: "map",
  req: ["memberKind", "ownerDid"],
  fields: {
    memberKind: { type: "string", doc: "user | bot" },
    ownerDid: { type: "string" },
    botId: { type: "string" },
    displayName: { type: "string" },
  },
} as const satisfies FieldShape;

export const THREAD_MEMBER_SHAPE = {
  type: "map",
  req: ["threadId", "memberKind", "ownerDid", "displayName", "joinedAt"],
  fields: {
    threadId: { type: "string" },
    memberKind: { type: "string", doc: "user | bot" },
    ownerDid: { type: "string" },
    botId: { type: "string" },
    displayName: { type: "string" },
    joinedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const THREAD_ORIGIN_SHAPE = {
  type: "map",
  req: ["kind", "verified"],
  fields: {
    kind: { type: "string", doc: "chat | routine | event" },
    routineId: { type: "string" },
    triggerJson: { type: "string", doc: "Trigger metadata JSON associated with routine/event origin." },
    verified: { type: "boolean", doc: "True iff host verified done settlement and source records after latest trigger." },
  },
} as const satisfies FieldShape;

export const THREAD_SUMMARY_SHAPE = {
  type: "map",
  req: ["threadId", "botId", "ownerDid", "title", "state", "tokens", "artifactCount", "createdAt", "updatedAt"],
  fields: {
    threadId: { type: "string" },
    botId: { type: "string" },
    ownerDid: { type: "string" },
    title: { type: "string" },
    state: { type: "string", doc: "Thread lifecycle state: idle, running, waiting_input, failed, or stopped." },
    tokens: { type: "integer" },
    artifactCount: { type: "integer" },
    origin: THREAD_ORIGIN_SHAPE,
    unread: { type: "integer" },
    error: { type: "string" },
    errorKind: { type: "string" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const MESSAGE_SHAPE = {
  type: "map",
  req: ["seq", "eventSeq", "messageId", "threadId", "role", "createdAt", "blocksJson"],
  fields: {
    seq: { type: "integer" },
    eventSeq: { type: "integer" },
    messageId: { type: "string" },
    threadId: { type: "string" },
    role: { type: "string", doc: "Message author role: user, bot, or system." },
    authorDid: { type: "string" },
    authorBotId: { type: "string" },
    requestId: { type: "string" },
    createdAt: { type: "integer" },
    blocksJson: { type: "string", doc: "JSON-encoded DemosMessageBlock array." },
  },
} as const satisfies FieldShape;

export const THREAD_EVENT_SHAPE = {
  type: "map",
  req: ["eventSeq", "type", "threadId", "at"],
  fields: {
    eventSeq: { type: "integer" },
    type: { type: "string", doc: "message.created | message.updated | thread.state" },
    threadId: { type: "string" },
    seq: { type: "integer" },
    message: MESSAGE_SHAPE,
    state: { type: "string" },
    at: { type: "integer" },
  },
} as const satisfies FieldShape;

export const BOT_SHAPE = {
  type: "map",
  req: ["botId", "ownerDid", "agentDid", "memoryCount", "routineCount", "skillCount", "updatedAt"],
  fields: {
    botId: { type: "string" },
    ownerDid: { type: "string" },
    agentDid: { type: "string" },
    displayName: { type: "string" },
    botOnly: { type: "boolean" },
    memoryCount: { type: "integer" },
    routineCount: { type: "integer" },
    skillCount: { type: "integer" },
    homeThreadId: { type: "string" },
    homeState: { type: "string" },
    unread: { type: "integer" },
    grantedScopes: { type: "list", items: { type: "string" } },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const SKILL_SHAPE = {
  type: "map",
  req: ["slug", "revision", "name", "summary", "steps", "learned", "canRestore"],
  fields: {
    slug: { type: "string" },
    revision: { type: "string" },
    name: { type: "string" },
    summary: { type: "string" },
    steps: { type: "list", items: { type: "string" } },
    markdown: { type: "string" },
    learned: { type: "boolean" },
    canRestore: { type: "boolean" },
  },
} as const satisfies FieldShape;

export const MEMORY_SHAPE = {
  type: "map",
  req: ["id", "bot", "topic", "text", "updatedAt"],
  fields: {
    id: { type: "string", doc: "Stable memory entry identifier." },
    bot: { type: "string", doc: "Persistent bot identifier." },
    scope: { type: "string", doc: "bot | user" },
    topic: { type: "string", doc: "Memory topic category." },
    text: { type: "string", doc: "Memory entry text." },
    origin: { type: "string", doc: "Server-recorded save channel (owner or agent)." },
    kind: { type: "string", doc: "Owner-selected use (general, profile, project or article)." },
    updatedAt: { type: "integer", doc: "Last update timestamp in epoch milliseconds." },
  },
} as const satisfies FieldShape;

export const ARTIFACT_SHAPE = {
  type: "map",
  req: ["artifactId", "threadId", "botId", "name", "version", "artifactKind", "mime", "description", "sizeBytes", "createdAt"],
  fields: {
    artifactId: { type: "string" },
    threadId: { type: "string" },
    botId: { type: "string" },
    name: { type: "string" },
    version: { type: "integer" },
    artifactKind: { type: "string" },
    mime: { type: "string" },
    description: { type: "string" },
    sizeBytes: { type: "integer" },
    createdAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const DEMOS_ROUTINE_SHAPE = {
  type: "map",
  req: ["id", "ownerDid", "botId", "name", "prompt", "enabled", "createdAt", "updatedAt"],
  fields: {
    id: { type: "string" },
    ownerDid: { type: "string" },
    botId: { type: "string" },
    name: { type: "string" },
    prompt: { type: "string" },
    enabled: { type: "boolean" },
    schedule: { type: "string", doc: "Optional cron schedule string." },
    timezone: { type: "string", doc: "Optional IANA timezone identifier." },
    eventType: { type: "string", doc: "Optional external webhook or connector trigger identifier." },
    lastRunAt: { type: "integer" },
    lastThreadId: { type: "string" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const DEVICE_WORK_SHAPE = {
  type: "map",
  req: ["workId", "threadId", "botId", "connector", "action", "summary", "payloadJson", "status", "createdAt", "updatedAt"],
  fields: {
    workId: { type: "string" },
    threadId: { type: "string" },
    botId: { type: "string" },
    connector: { type: "string" },
    action: { type: "string" },
    summary: { type: "string" },
    payloadJson: { type: "string" },
    status: { type: "string", doc: "Device task state: pending, submitted, declined, sign_failed, or expired." },
    errorReason: { type: "string" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const DEVICE_GRANT_SHAPE = {
  type: "map",
  req: ["grantId", "botId", "ownerDid", "agentDid", "source", "can", "active", "createdAt", "updatedAt"],
  fields: {
    grantId: { type: "string" },
    botId: { type: "string" },
    ownerDid: { type: "string" },
    agentDid: { type: "string" },
    source: { type: "string", doc: "cap_grant | local" },
    can: { type: "list", items: { type: "string" } },
    active: { type: "boolean" },
    key: { type: "string" },
    cap: { type: "string" },
    connector: { type: "string" },
    end: { type: "integer" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

const SETTINGS_RET_SHAPE = {
  ...STATE_CALL.ret,
  fields: {
    ...STATE_CALL.ret.fields,
    shortTexts: { type: "boolean", doc: "Personal chats support short texts." },
    maxAttachmentBytes: { type: "integer", doc: "Maximum bytes accepted per uploaded chat attachment (512 MiB)." },
    maxAttachmentChunkBytes: { type: "integer", doc: "Maximum bytes accepted per upload chunk (4 MiB)." },
    maxAttachmentHttpStreamBytes: { type: "integer", doc: "Maximum bytes accepted per single non-chunked HTTP stream upload (32 MiB)." },
    maxAttachmentInlineBytes: { type: "integer", doc: "Maximum bytes accepted for inline attachments or model images (10 MiB)." },
    maxAttachments: { type: "integer", doc: "Maximum number of attachments accepted per chat message." },
    rosterRevision: { type: "string", doc: "Current personal roster revision for the signed-in caller." },
    rosterState: { type: "string", doc: "Current personal roster JSON state for the signed-in caller." },
    conflict: { type: "boolean", doc: "True when optimistic rosterBase check conflicted." },
  },
} as const satisfies FieldShape;

/**
 * Orthogonal 8-group, 33-call `svc.demos` contract:
 * threads(8) · bots(5) · skills(3) · memory(3) · artifacts(4) · routines(4) · devices(4) · settings(2)
 */
export const description = service({
  $type: "svc",
  v: 1,
  name: "demos",
  doc: "Host-managed assistant with durable threads, structured blocks, chunked artifacts, device approvals, and city grants.",
  calls: {
    "threads-list": {
      doc: "Lists agent threads for the caller or an authorized shared scope.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          bot: { type: "string" },
          limit: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["threads"],
        fields: {
          threads: { type: "list", items: THREAD_SUMMARY_SHAPE },
        },
      },
    },
    "threads-create": {
      doc: "Creates a new conversation thread or returns the bot's persistent Home thread.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          bot: { type: "string" },
          title: { type: "string" },
          isHome: { type: "boolean" },
          members: { type: "list", items: THREAD_MEMBER_INPUT_SHAPE },
        },
      },
      ret: {
        type: "map",
        req: ["thread"],
        fields: {
          thread: THREAD_SUMMARY_SHAPE,
        },
      },
    },
    "threads-get": {
      doc: "Returns thread summary metadata, bidirectional paged messages, live progress, queued inputs, and compiled deliverables.",
      args: {
        type: "map",
        req: ["threadId"],
        fields: {
          threadId: { type: "string" },
          limit: { type: "integer", doc: "Page size (0..500; 0 skips transcript and returns summary + deliverables)." },
          beforeSeq: { type: "integer", doc: "Exclusive upper message seq bound for paging backward." },
          afterSeq: { type: "integer", doc: "Exclusive lower message seq bound for paging forward." },
        },
      },
      ret: {
        type: "map",
        req: ["thread", "messages", "cursor", "hasMoreBefore", "queued"],
        fields: {
          thread: THREAD_SUMMARY_SHAPE,
          messages: { type: "list", items: MESSAGE_SHAPE },
          cursor: { type: "integer", doc: "Latest monotonic eventSeq cursor for incremental subscription." },
          hasMoreBefore: { type: "boolean" },
          hasMoreAfter: { type: "boolean" },
          beforeSeq: { type: "integer", doc: "Oldest returned message seq to pass as next beforeSeq." },
          live: LIVE_SHAPE,
          queued: { type: "list", items: QUEUED_DISPATCH_SHAPE },
          deliverables: { type: "list", items: DELIVERABLE_SHAPE },
        },
      },
    },
    "threads-send": {
      doc: "Sends a user message with optional staged or inline attachments and card feedback to a thread.",
      args: {
        type: "map",
        req: ["text"],
        fields: {
          text: { type: "string" },
          threadId: { type: "string" },
          bot: { type: "string" },
          owner: { type: "string" },
          title: { type: "string" },
          soul: { type: "string" },
          requestId: { type: "string" },
          artifactIds: { type: "list", items: { type: "string" }, doc: "Previously uploaded artifact IDs to attach to this turn." },
          inlineAttachments: {
            type: "list",
            items: INLINE_ATTACHMENT_SHAPE,
            doc: "Small inline attachments (<= 10 MiB each) staged directly with this turn.",
          },
          cardFeedback: { type: "string", doc: "Optional structured card feedback JSON for this turn only." },
          uiLang: { type: "string", doc: "Optional UI language tag for replies when no conversation language is set." },
          replyMode: { type: "string", doc: "Optional reply style hint (chat or messages)." },
          whenBusy: { type: "string", doc: "Optional busy handling hint (steer or followUp)." },
        },
      },
      ret: {
        type: "map",
        req: ["threadId", "state"],
        fields: {
          threadId: { type: "string" },
          state: { type: "string" },
          seq: { type: "integer" },
          eventSeq: { type: "integer" },
        },
      },
      errs: { conflict: "The requestId was already used with different arguments." },
    },
    "threads-stop": {
      doc: "Stops an active run and cancels queued dispatches on a thread.",
      args: {
        type: "map",
        req: ["threadId"],
        fields: {
          threadId: { type: "string" },
          requestId: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["threadId", "state"],
        fields: {
          threadId: { type: "string" },
          state: { type: "string" },
        },
      },
    },
    "threads-answer": {
      doc: "Submits an answer or skips a pending structured question block on a thread.",
      args: {
        type: "map",
        req: ["threadId", "questionId", "answer"],
        fields: {
          threadId: { type: "string" },
          questionId: { type: "string" },
          answer: { type: "string" },
          skip: { type: "boolean" },
          requestId: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["threadId", "state"],
        fields: {
          threadId: { type: "string" },
          state: { type: "string" },
        },
      },
    },
    "threads-members": {
      doc: "Lists thread participants and optionally adds authorized users or bots to a thread.",
      args: {
        type: "map",
        req: ["threadId"],
        fields: {
          threadId: { type: "string" },
          add: { type: "list", items: THREAD_MEMBER_INPUT_SHAPE },
        },
      },
      ret: {
        type: "map",
        req: ["members"],
        fields: {
          members: { type: "list", items: THREAD_MEMBER_SHAPE },
        },
      },
    },
    "threads-subscribe": {
      doc: "Reads or SSE-streams incremental thread events and message updates after a monotonic eventSeq cursor.",
      args: {
        type: "map",
        req: ["threadId"],
        fields: {
          threadId: { type: "string" },
          afterSeq: { type: "integer", doc: "Legacy message seq lower bound when afterEventSeq is omitted." },
          afterEventSeq: { type: "integer", doc: "Exclusive lower monotonic eventSeq cursor." },
          limit: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["threadId", "state", "cursor", "messages", "events"],
        fields: {
          threadId: { type: "string" },
          state: { type: "string" },
          cursor: { type: "integer", doc: "Latest monotonic eventSeq cursor." },
          messages: { type: "list", items: MESSAGE_SHAPE },
          events: { type: "list", items: THREAD_EVENT_SHAPE },
          live: LIVE_SHAPE,
          thread: THREAD_SUMMARY_SHAPE,
        },
      },
    },

    "bots-list": {
      doc: "Lists bots in the caller's personal scope or a shared city scope.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["bots"],
        fields: {
          bots: { type: "list", items: BOT_SHAPE },
        },
      },
    },
    "bots-get": {
      doc: "Returns bot summary counts, soul instructions, memories, installed skills, and active city grants.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          markRead: { type: "boolean", doc: "Reset unread count on the bot's Home thread." },
        },
      },
      ret: {
        type: "map",
        req: ["bot", "soul", "memoriesJson", "skillsJson"],
        fields: {
          bot: BOT_SHAPE,
          soul: { type: "string" },
          memoriesJson: { type: "string" },
          skillsJson: { type: "string" },
          grantedScopes: { type: "list", items: { type: "string" } },
        },
      },
    },
    "bots-save": {
      doc: "Creates or updates a bot's displayName, soul, memories, skills, and (for city bots by coordinators) reconciles city cap/grant scopes.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          displayName: { type: "string" },
          soul: { type: "string" },
          memoryOpsJson: { type: "string" },
          skillChangeJson: { type: "string" },
          grantedScopes: {
            type: "list",
            items: { type: "string" },
            doc: "Coordinator-selected city cap/grant scopes (<service>/<call> or <service>/*). Empty array revokes the city pass.",
          },
          grantTtlSeconds: { type: "integer", doc: "Optional time-to-live in seconds for the city cap/grant." },
          grantEnd: { type: "integer", doc: "Optional expiry timestamp in epoch milliseconds for the city cap/grant." },
          promoteToOwner: { type: "string" },
          promoteAsBot: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: BOT_SHAPE,
          grantedScopes: { type: "list", items: { type: "string" } },
          grant: DEVICE_GRANT_SHAPE,
        },
      },
    },
    "bots-remove": {
      doc: "Removes a non-default persistent bot from an authorized scope.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["removed"],
        fields: {
          removed: { type: "boolean" },
        },
      },
    },
    "bots-promote": {
      doc: "Clones and promotes a source bot's soul and skills into a target bot in an authorized target scope.",
      args: {
        type: "map",
        req: ["sourceOwner", "sourceBot", "targetBot"],
        fields: {
          sourceOwner: { type: "string" },
          sourceBot: { type: "string" },
          targetBot: { type: "string" },
          targetOwner: { type: "string" },
          name: { type: "string" },
          copyRoutines: { type: "boolean" },
        },
      },
      ret: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: BOT_SHAPE,
        },
      },
    },

    "skills-list": {
      doc: "Lists built-in and custom skills installed on a bot.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["skills"],
        fields: {
          skills: { type: "list", items: SKILL_SHAPE },
        },
      },
    },
    "skills-save": {
      doc: "Creates, updates, or restores a skill on a bot.",
      args: {
        type: "map",
        req: ["bot", "slug"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          slug: { type: "string", doc: "Stable skill slug; empty string allocates a new slug." },
          revision: { type: "string" },
          name: { type: "string" },
          summary: { type: "string" },
          steps: { type: "list", items: { type: "string" } },
          markdown: { type: "string" },
          restore: { type: "boolean", doc: "Restore a customized built-in skill to its default definition." },
        },
      },
      ret: {
        type: "map",
        req: ["skills"],
        fields: {
          skills: { type: "list", items: SKILL_SHAPE },
        },
      },
    },
    "skills-remove": {
      doc: "Removes a custom skill from a bot.",
      args: {
        type: "map",
        req: ["bot", "slug"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          slug: { type: "string" },
          revision: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["skills"],
        fields: {
          skills: { type: "list", items: SKILL_SHAPE },
        },
      },
    },

    "memory-list": {
      doc: "Lists persistent transparent memory entries for a bot.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          notesOnly: { type: "boolean" },
        },
      },
      ret: {
        type: "map",
        req: ["memories"],
        fields: {
          memories: { type: "list", items: MEMORY_SHAPE },
        },
      },
    },
    "memory-save": {
      doc: "Creates or updates a persistent memory entry for a bot.",
      args: {
        type: "map",
        req: ["bot", "text"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          id: { type: "string" },
          expectedUpdatedAt: { type: "integer" },
          topic: { type: "string" },
          text: { type: "string" },
          scope: { type: "string", doc: "bot | user" },
          kind: { type: "string" },
          until: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["memory"],
        fields: {
          memory: MEMORY_SHAPE,
        },
      },
    },
    "memory-remove": {
      doc: "Removes a persistent memory entry from a bot.",
      args: {
        type: "map",
        req: ["bot", "id"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          id: { type: "string" },
          expectedUpdatedAt: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["removed"],
        fields: {
          removed: { type: "boolean" },
        },
      },
    },

    "artifacts-list": {
      doc: "Lists versioned artifacts produced across threads or by a specific bot.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          threadId: { type: "string" },
          bot: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["artifacts"],
        fields: {
          artifacts: { type: "list", items: ARTIFACT_SHAPE },
        },
      },
    },
    "artifacts-get": {
      doc: "Fetches artifact metadata and optionally inline base64 content and text preview.",
      args: {
        type: "map",
        req: ["artifactId"],
        fields: {
          artifactId: { type: "string" },
          includeContent: { type: "boolean" },
        },
      },
      ret: {
        type: "map",
        req: ["artifact"],
        fields: {
          artifact: ARTIFACT_SHAPE,
          contentBase64: { type: "string" },
          textPreview: { type: "string" },
        },
      },
    },
    "artifacts-content": {
      doc: "Fetches the binary base64 payload and optional text preview of an artifact version.",
      args: {
        type: "map",
        req: ["artifactId"],
        fields: {
          artifactId: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["artifactId", "name", "version", "mime", "contentBase64"],
        fields: {
          artifactId: { type: "string" },
          name: { type: "string" },
          version: { type: "integer" },
          mime: { type: "string" },
          contentBase64: { type: "string" },
          textPreview: { type: "string" },
        },
      },
    },
    "artifacts-upload": {
      doc: "Uploads a private binary attachment in one call or sequential <= 4 MiB chunks up to 512 MiB and returns uploadId/artifactId.",
      args: {
        type: "map",
        req: ["name", "mime", "bytes"],
        fields: {
          name: { type: "string", doc: "Filename staged under /workspace/inputs/." },
          mime: { type: "string", doc: "MIME media type of the attachment." },
          bytes: { type: "bytes", doc: "Raw binary payload of the attachment or current sequential chunk (<= 4 MiB)." },
          owner: { type: "string" },
          bot: { type: "string" },
          threadId: { type: "string" },
          clientNonce: { type: "string", doc: "Optional client-chosen deduplication nonce scoped to the caller." },
          uploadId: { type: "string", doc: "Existing upload identifier when appending subsequent chunks." },
          offset: { type: "integer", doc: "Zero-based byte offset of this chunk within the attachment." },
          totalSize: { type: "integer", doc: "Declared total file size in bytes (<= 512 MiB)." },
          done: { type: "boolean", doc: "False for intermediate chunks; true (default) finalizes the upload." },
        },
      },
      ret: {
        type: "map",
        req: ["uploadId", "size", "mime", "offset", "complete"],
        fields: {
          uploadId: { type: "string", doc: "Opaque host-staged upload identifier." },
          artifactId: { type: "string", doc: "Finalized artifact identifier when complete is true." },
          size: { type: "integer", doc: "Bytes written so far or final staged size in bytes." },
          mime: { type: "string", doc: "Normalized MIME media type." },
          offset: { type: "integer", doc: "Next expected byte offset for resumable chunked uploads." },
          complete: { type: "boolean", doc: "Whether the staged upload has been finalized." },
          artifact: ARTIFACT_SHAPE,
        },
      },
    },

    "routines-list": {
      doc: "Lists scheduled or webhook-triggered routines for an owner and optional bot.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          bot: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["routines"],
        fields: {
          routines: { type: "list", items: DEMOS_ROUTINE_SHAPE },
        },
      },
    },
    "routines-save": {
      doc: "Creates or updates a scheduled or event-driven routine on a bot.",
      args: {
        type: "map",
        req: ["bot", "name", "prompt"],
        fields: {
          id: { type: "string" },
          owner: { type: "string" },
          bot: { type: "string" },
          name: { type: "string" },
          prompt: { type: "string" },
          enabled: { type: "boolean" },
          schedule: { type: "string" },
          timezone: { type: "string" },
          eventType: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["routine"],
        fields: {
          routine: DEMOS_ROUTINE_SHAPE,
        },
      },
    },
    "routines-remove": {
      doc: "Removes a routine by identifier.",
      args: {
        type: "map",
        req: ["id"],
        fields: {
          id: { type: "string" },
          owner: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["removed"],
        fields: {
          removed: { type: "boolean" },
        },
      },
    },
    "routines-run": {
      doc: "Executes an immediate run of a saved routine.",
      args: {
        type: "map",
        req: ["id"],
        fields: {
          id: { type: "string" },
          owner: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["state"],
        fields: {
          threadId: { type: "string" },
          state: { type: "string" },
          skipped: { type: "boolean" },
          reason: { type: "string" },
        },
      },
    },

    "devices-pending": {
      doc: "Lists pending client-side device signing or local connector actions awaiting user approval.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          threadId: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["items"],
        fields: {
          items: { type: "list", items: DEVICE_WORK_SHAPE },
        },
      },
    },
    "devices-submit": {
      doc: "Submits client approval, decline, or local signing failure (sign_failed) for a pending device work item.",
      args: {
        type: "map",
        req: ["workId"],
        fields: {
          workId: { type: "string" },
          approve: { type: "boolean", doc: "Shorthand for outcome approved/declined." },
          outcome: { type: "string", doc: "approved | declined | sign_failed" },
          signedPayloadJson: { type: "string" },
          errorReason: { type: "string", doc: "Sanitized local signing failure reason when outcome is sign_failed." },
          grantScope: { type: "string" },
          requestId: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["item"],
        fields: {
          item: DEVICE_WORK_SHAPE,
        },
      },
    },
    "devices-grants": {
      doc: "Lists verified city cap/grant passes and active local connector grants for an owner or bot.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          bot: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["grants"],
        fields: {
          grants: { type: "list", items: DEVICE_GRANT_SHAPE },
        },
      },
    },
    "devices-revoke": {
      doc: "Immediately revokes a city bot's cap/grant pass or a local connector grant.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          grantId: { type: "string" },
          bot: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["revoked"],
        fields: {
          revoked: { type: "boolean" },
          cid: { type: "string" },
        },
      },
    },

    "settings-get": {
      doc: "Returns service key status, active provider/model, attachment upload limits, and personal roster state.",
      args: {
        type: "map",
        fields: {
          ...STATE_CALL.args.fields,
          scope: { type: "string", doc: "Optional scope selector (city or personal)." },
        },
      },
      ret: SETTINGS_RET_SHAPE,
    },
    "settings-save": {
      doc: "Updates the city provider key (coordinator only) or saves the caller's personal roster state.",
      args: {
        type: "map",
        fields: {
          key: KEY_CALL.args.fields.key,
          rosterBase: { type: "string", doc: "Expected prior roster revision for optimistic personal roster save." },
          rosterState: { type: "string", doc: "Validated personal roster JSON state." },
        },
      },
      ret: SETTINGS_RET_SHAPE,
    },
  },
});

export type DemosThreadSnapshot = Ret<typeof description, "threads-get">;
export type DemosThreadSubscribeSnapshot = Ret<typeof description, "threads-subscribe">;
export type DemosWireThreadSummary = DemosThreadSnapshot["thread"];
export type DemosWireMessage = DemosThreadSnapshot["messages"][number];
export type DemosWireThreadEvent = DemosThreadSubscribeSnapshot["events"][number];
export type DemosLiveStateWire = NonNullable<DemosThreadSnapshot["live"]>;
export type DemosQueuedDispatch = DemosThreadSnapshot["queued"][number];
export type DemosCompiledDeliverable = NonNullable<DemosThreadSnapshot["deliverables"]>[number];
export type DemosSkillSummary = Ret<typeof description, "skills-list">["skills"][number];
export type DemosMemoryEntry = Ret<typeof description, "memory-list">["memories"][number];

export const DEMOS_SERVICE = description;
