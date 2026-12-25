import { type FieldShape, type Ret, service } from "@pol/zu";
import { KEY_CALL, STATE_CALL } from "./keyed.ts";
import { confirmTelegram, guideTelegram } from "./telegram.ts";

/** Lifecycle states of an asynchronous cloud agent job. */
export type AgentJobState = "queued" | "running" | "waiting_approval" | "done" | "stopped" | "failed";

/** Specialist role profile identifiers for personal and community tasks. */
export type AgentRoleId = "general" | "editor" | "curator" | "clerk";

/** Deliverable artifact kinds produced by an agent run for local device sign-off. */
export type AgentDeliverableKind = "post_article" | "archive_batch" | "bulletin_notice" | "report" | "plugin_actions";

/** Trigger kinds for persistent bot routines. */
export type AgentRoutineTriggerKind = "schedule" | "event";

export type AgentImPlatformId = "telegram";

export type AgentImChannelStatus = "pending_claim" | "connected" | "error";

export type PolTurnEntryKind =
  | "user"
  | "assistant"
  | "tool_call"
  | "tool_result"
  | "approval"
  | "question"
  | "routine"
  | "delegation"
  | "deliverable"
  | "checkpoint"
  | "status";

const POL_TURN_ENTRY_SHAPE = {
  type: "map",
  req: ["entryId", "kind", "at"],
  fields: {
    entryId: { type: "integer", doc: "Native pi-durable EntryId (monotonic, fork-scoped)." },
    kind: {
      type: "string",
      doc: "user|assistant|tool_call|tool_result|approval|question|routine|delegation|deliverable|checkpoint|status",
    },
    at: { type: "integer" },
    requestId: { type: "string", doc: "Client idempotency key for ReliableOutbox join." },
    text: { type: "string", doc: "Visible user/assistant/status text." },
    mode: { type: "string", doc: "steer|followUp|messages|interim|final" },
    callId: { type: "string" },
    tool: { type: "string" },
    isError: { type: "boolean" },
    data: { type: "string", doc: "Sanitized JSON card payload (never raw tool output/secrets)." },
  },
} as const satisfies FieldShape;

const AGENT_VIEW_META_SHAPE = {
  type: "map",
  req: ["state", "owner", "role", "steps", "tokens", "createdAt", "updatedAt"],
  fields: {
    state: { type: "string" },
    owner: { type: "string" },
    role: { type: "string" },
    steps: { type: "integer" },
    tokens: { type: "integer" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
    bot: { type: "string" },
    projectId: { type: "string" },
    roomId: { type: "string" },
    holder: { type: "string" },
    cap: { type: "string" },
    profile: { type: "string" },
    model: { type: "string" },
    replyMode: { type: "string" },
    ask: { type: "string" },
    text: { type: "string" },
    stopReason: { type: "string" },
    error: { type: "string" },
    errorKind: { type: "string", doc: "daily|provider_setup|provider_payment|budget|price|no_progress|context|settlement" },
    unread: { type: "integer" },
    pollMs: { type: "integer", doc: "Omitted on SSE stream frames." },
    inChat: { type: "boolean" },
    hasBackgroundOrigin: { type: "boolean" },
    delegatedChildren: { type: "list", items: { type: "string" } },
  },
} as const satisfies FieldShape;

const LIVE_TOOL_SLOT_SHAPE = {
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

const AGENT_LIVE_SHAPE = {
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

const QUEUED_INPUT_SHAPE = {
  type: "map",
  req: ["submissionId", "mode"],
  fields: {
    submissionId: { type: "integer" },
    mode: { type: "string", doc: "steer|followUp" },
    requestId: { type: "string", doc: "Caller-scoped client requestId stripped from clientSubmissionKey." },
    text: { type: "string" },
  },
} as const satisfies FieldShape;

const RECAP_PROVENANCE_SHAPE = {
  type: "map",
  req: ["triggerJson", "verified"],
  fields: {
    triggerJson: { type: "string", doc: "Latest routine trigger JSON (recapSource/cityArticle/automaticArticle/manual)." },
    verified: { type: "boolean", doc: "True iff verified done settlement committed after latest routine trigger." },
    cityEditorial: { type: "boolean" },
    manual: { type: "boolean" },
    eventTitle: { type: "string" },
    eventPath: { type: "string" },
    waitingFor: { type: "string", doc: "JSON RecapWait while queued for Archive materials." },
  },
} as const satisfies FieldShape;

const PENDING_SHAPE = {
  type: "map",
  req: ["callId", "tool", "input"],
  fields: {
    callId: { type: "string", doc: "Identifier of the tool call awaiting approval." },
    tool: { type: "string", doc: "Name of the tool awaiting approval." },
    input: { type: "string", doc: "JSON-encoded arguments proposed by the model." },
  },
} as const satisfies FieldShape;

const ATTACHMENT_SHAPE = {
  type: "map",
  req: ["name", "mime"],
  fields: {
    name: { type: "string", doc: "Filename staged under /workspace/inputs/." },
    mime: { type: "string", doc: "MIME media type of the attachment." },
    text: { type: "string", doc: "Optional UTF-8 text payload." },
    base64: { type: "string", doc: "Optional base64-encoded binary payload." },
    cid: { type: "string", doc: "Optional host blob CID string to stage directly." },
    uploadId: { type: "string", doc: "Optional host-staged upload identifier returned by agent/upload." },
  },
} as const satisfies FieldShape;

const PLAN_STEP_SHAPE = {
  type: "map",
  req: ["title", "status"],
  fields: {
    title: { type: "string", doc: "Short step label." },
    status: { type: "string", doc: "Step status: pending, in_progress, done, or skipped." },
  },
} as const satisfies FieldShape;

const CHECKPOINT_SHAPE = {
  type: "map",
  req: ["seq", "label", "createdAt", "bytes"],
  fields: {
    seq: { type: "integer", doc: "Monotonic checkpoint sequence number within the job." },
    label: { type: "string", doc: "Short summary of what changed at this checkpoint." },
    createdAt: { type: "integer", doc: "Creation timestamp in epoch milliseconds." },
    bytes: { type: "integer", doc: "Compressed .tar.zst archive byte size." },
  },
} as const satisfies FieldShape;

const BLOB_ITEM_SHAPE = {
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

const DELIVERABLE_SHAPE = {
  type: "map",
  req: ["id", "kind", "title", "summary", "body", "createdAt"],
  fields: {
    id: { type: "string", doc: "Stable deliverable identifier within the job." },
    kind: { type: "string", doc: "Deliverable kind: post_article, archive_batch, bulletin_notice, or report." },
    title: { type: "string", doc: "Human-readable deliverable title." },
    summary: { type: "string", doc: "Brief summary for review cards." },
    body: { type: "string", doc: "JSON-encoded structured deliverable payload ready for local signing." },
    createdAt: { type: "integer", doc: "Creation timestamp in epoch milliseconds." },
    blobs: { type: "list", items: BLOB_ITEM_SHAPE, doc: "Generated or promoted host blobs referenced by this deliverable." },
  },
} as const satisfies FieldShape;

const QUESTION_SHAPE = {
  type: "map",
  req: ["callId", "prompt", "options"],
  fields: {
    callId: { type: "string", doc: "Pending callId to answer via approve." },
    prompt: { type: "string", doc: "Clarifying question for the task owner." },
    options: { type: "list", items: { type: "string" }, doc: "Suggested multiple-choice answers." },
  },
} as const satisfies FieldShape;

const SUMMARY_SHAPE = {
  type: "map",
  req: ["job", "state", "ask", "steps", "tokens", "createdAt", "updatedAt"],
  fields: {
    job: { type: "string" },
    projectId: { type: "string", doc: "Opaque project identifier for routing personal conversations and drafts." },
    bot: { type: "string" },
    owner: { type: "string" },
    holder: { type: "string" },
    cap: { type: "string" },
    role: { type: "string" },
    profile: { type: "string" },
    state: { type: "string" },
    ask: { type: "string" },
    steps: { type: "integer" },
    tokens: { type: "integer" },
    model: { type: "string" },
    deliverableCount: { type: "integer" },
    checkpointCount: { type: "integer" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

const CITY_PASS_SHAPE = {
  type: "map",
  req: ["bot", "key", "who", "cap", "can", "active", "createdAt", "updatedAt"],
  fields: {
    bot: { type: "string", doc: "City bot identifier bound to this pass." },
    key: { type: "string", doc: "Record key of the city-signed cap/grant record." },
    who: { type: "string", doc: "Agent Ed25519 did:key public identity." },
    cap: { type: "string", doc: "CID of the current city-signed cap/grant record." },
    can: { type: "list", items: { type: "string" }, doc: "Granted service call scopes (<service>/<call> or <service>/*)." },
    end: { type: "integer", doc: "Optional expiry timestamp in epoch milliseconds." },
    active: { type: "boolean", doc: "Whether the cap/grant record is currently live and unexpired in city storage." },
    createdAt: { type: "integer", doc: "Creation timestamp in epoch milliseconds." },
    updatedAt: { type: "integer", doc: "Last update timestamp in epoch milliseconds." },
  },
} as const satisfies FieldShape;

const SKILL_FIELDS = {
  name: { type: "string" },
  summary: { type: "string" },
  steps: { type: "list", items: { type: "string" } },
} as const;
export const CITY_NOTE_LIMITS = { topic: 64, text: 240 } as const;
export const AGENT_ATTACHMENT_MAX_BYTES = 512 * 1024 * 1024;
export const AGENT_ATTACHMENT_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
export const AGENT_ATTACHMENT_CHUNK_BYTES = 4 * 1024 * 1024;
export const AGENT_ATTACHMENT_INLINE_MAX_BYTES = 10 * 1024 * 1024;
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

const BOT_SCOPE = {
  bot: { type: "string" },
  cityBot: { type: "boolean", doc: "Select an active city bot instead of your personal bot." },
} as const;
const SKILL_ID = {
  slug: { type: "string", doc: "Stable skill identity. Empty to create." },
  revision: { type: "string", doc: "Version last read. Empty to create." },
} as const;
const SKILL_SHAPE = {
  type: "map",
  req: ["slug", "revision", "name", "summary", "steps", "learned", "canRestore"],
  fields: {
    ...SKILL_ID,
    ...SKILL_FIELDS,
    learned: { type: "boolean" },
    canRestore: { type: "boolean" },
  },
} as const satisfies FieldShape;
export type AgentSkill = Ret<typeof description, "skill-list">["skills"][number];
const SKILL_LIST = {
  type: "map",
  req: ["skills"],
  fields: { skills: { type: "list", items: SKILL_SHAPE } },
} as const satisfies FieldShape;

const MEMORY_SHAPE = {
  type: "map",
  req: ["id", "bot", "topic", "text", "updatedAt"],
  fields: {
    id: { type: "string", doc: "Stable memory entry identifier." },
    bot: { type: "string", doc: "Persistent bot identifier." },
    topic: { type: "string", doc: "Memory topic category." },
    text: { type: "string", doc: "Memory entry text." },
    origin: { type: "string", doc: "Server-recorded save channel (owner or agent). Omitted for unknown sources." },
    kind: { type: "string", doc: "Owner-selected use (general, profile, project or article)." },
    updatedAt: { type: "integer", doc: "Last update timestamp in epoch milliseconds." },
  },
} as const satisfies FieldShape;

const ROUTINE_SHAPE = {
  type: "map",
  req: ["id", "bot", "owner", "role", "name", "prompt", "enabled", "triggerKind", "createdAt", "updatedAt"],
  fields: {
    id: { type: "string", doc: "Stable routine identifier." },
    bot: { type: "string", doc: "Target persistent bot identifier." },
    owner: { type: "string", doc: "Owner DID of the routine." },
    role: { type: "string", doc: "Specialist role for routine turns." },
    name: { type: "string", doc: "Human-readable routine label." },
    prompt: { type: "string", doc: "Instruction prompt executed when triggered." },
    enabled: { type: "boolean", doc: "Whether automatic routine ticks are active." },
    triggerKind: { type: "string", doc: "Trigger kind: schedule or event." },
    schedule: { type: "string", doc: "Schedule specification (once:<epochMs>, daily:HH:MM, weekdays:HH:MM, weekly:<0-6>:HH:MM)." },
    timezone: { type: "string", doc: "IANA timezone identifier (defaults to UTC)." },
    eventType: { type: "string", doc: "City record type watched by an event routine." },
    plugins: { type: "list", items: { type: "string" }, doc: "Optional granted city plugin identifiers." },
    lastRunAt: { type: "integer", doc: "Timestamp of the most recent run or precheck in epoch milliseconds." },
    lastStatus: { type: "string", doc: "Most recent execution or precheck status." },
    lastJob: { type: "string", doc: "Job identifier of the most recent execution." },
    createdAt: { type: "integer", doc: "Creation timestamp in epoch milliseconds." },
    updatedAt: { type: "integer", doc: "Last update timestamp in epoch milliseconds." },
  },
} as const satisfies FieldShape;

const ROSTER_SHAPE = {
  type: "map",
  req: ["revision", "state", "conflict"],
  fields: { revision: { type: "string" }, state: { type: "string" }, conflict: { type: "boolean" } },
} as const satisfies FieldShape;

const STUDY_SHAPE = {
  type: "map",
  req: ["revision", "state", "learned", "pending", "conflict"],
  fields: {
    revision: { type: "string" },
    state: { type: "string" },
    learned: { type: "string" },
    pending: { type: "boolean" },
    conflict: { type: "boolean" },
  },
} as const satisfies FieldShape;

const BOT_STATUS_SHAPE = {
  type: "map",
  req: ["bot", "owner", "unread", "memoryCount", "routineCount", "updatedAt"],
  fields: {
    bot: { type: "string" },
    hasStudy: { type: "boolean", doc: "The owner has private projects or learning settings for this assistant." },
    owner: { type: "string" },
    job: { type: "string" },
    state: { type: "string" },
    unread: { type: "integer" },
    memoryCount: { type: "integer" },
    routineCount: { type: "integer" },
    lastSummary: { type: "string" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

const IM_CHANNEL_SHAPE = {
  type: "map",
  req: ["platform", "bot", "owner", "enabled", "status", "updatedAt"],
  fields: {
    platform: { type: "string", doc: "Messaging platform identifier (telegram)." },
    bot: { type: "string", doc: "Bound persistent Demos bot identifier (or city for city-owned channel)." },
    owner: { type: "string", doc: "Owner DID (caller DID for personal bots, city DID for city bots)." },
    enabled: { type: "boolean", doc: "Whether inbound wakeup and outbound notifications are active." },
    status: { type: "string", doc: "Channel status: pending_claim, connected, or error." },
    botUsername: { type: "string", doc: "Verified platform bot handle without leading @." },
    botDisplayName: { type: "string", doc: "Verified platform bot display name." },
    linkedAccountLabel: { type: "string", doc: "Bound owner handle or display label." },
    chatTitle: { type: "string", doc: "Bound chat or forum topic title." },
    claimUrl: { type: "string", doc: "One-time Telegram deep link while status is pending_claim." },
    claimExpiresAt: { type: "integer", doc: "Expiry timestamp of the active claim link in epoch milliseconds." },
    notify: { type: "string" },
    inlineApproval: { type: "boolean" },
    routedBots: { type: "list", items: { type: "string" } },
    managedCreateUrl: { type: "string", doc: "Optional Telegram Managed Bot creation URL when configured." },
    lastError: { type: "string", doc: "Redacted last delivery or webhook error summary." },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

const CHAT_ACCESS = {
  botGrants: {
    type: "map",
    doc: "Current device permissions for the owner's conversation with this Bot.",
    req: ["bot", "plugins", "uses"],
    fields: {
      bot: { type: "string" },
      plugins: { type: "list", items: { type: "string" } },
      uses: { type: "list", items: { type: "string" } },
    },
  },
  pluginSchemas: { type: "string", doc: "Optional refreshed device plugin command schemas." },
} as const;

const MAIL_SHAPE = {
  type: "map",
  req: ["id", "from", "to", "kind", "text", "state", "job", "bot", "answer", "reply", "createdAt", "updatedAt"],
  fields: {
    id: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    kind: { type: "string", doc: "notice, ask or handoff." },
    text: { type: "string" },
    state: {
      type: "string",
      doc: "draft, sent, pending, running, ready, replied, declined, withdrawn, check (verify billing before retrying) or failed.",
    },
    job: { type: "string", doc: "Private task reference for the recipient only." },
    bot: { type: "string" },
    answer: { type: "string", doc: "Private result, visible to the recipient only." },
    reply: { type: "string", doc: "Only the recipient's approved reply goes back to the sender." },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export type AgentMail = Ret<typeof description, "mail-act">["item"];

const TURN_CONTEXT = {
  selectedApps: {
    type: "list",
    items: { type: "string" },
    doc: "Optional connected app IDs selected for the primary personal assistant for this turn only. Never grants tool access or approves an action.",
  },
  collaborators: {
    type: "string",
    doc: "JSON list of up to three owner-selected personal assistants for this turn only. Each item has id, name and instructions. No private history, app grants or authority to act.",
  },
  replyMode: { type: "string", doc: "Reply style for a new personal chat turn (chat or messages). Steering keeps the current style." },
  interactionContext: {
    type: "string",
    doc: "Optional personal card feedback for this turn only. JSON with bot, job and entries. Never grants permission or confirms a write.",
  },
  articleStyles: { type: "list", items: { type: "string" }, doc: "Optional owner-selected writing styles for a personal article." },
  projectContext: { type: "string", doc: "Optional selected project summary for this request only, up to 4096 UTF-8 bytes." },
} as const;

const UI_LANG = { type: "string", doc: "Optional UI language tag for replies when no conversation language is available." } as const;

export type DemosThreadState = "idle" | "running" | "waiting_input" | "failed" | "stopped";

export type MessageBlock =
  | { readonly kind: "text"; readonly text: string; readonly interim?: boolean }
  | {
      readonly kind: "steps";
      readonly steps: readonly {
        readonly callId: string;
        readonly tool: string;
        readonly summary: string;
        readonly failed?: boolean;
      }[];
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
  | {
      readonly kind: "question";
      readonly questionId: string;
      readonly prompt: string;
      readonly options?: readonly string[];
      readonly multiSelect?: boolean;
      readonly status: "pending" | "answered";
      readonly answer?: string;
    }
  | {
      readonly kind: "device_work";
      readonly workId: string;
      readonly connector: string;
      readonly action: string;
      readonly summary: string;
      readonly payloadJson: string;
      readonly status: "pending" | "submitted" | "declined";
    }
  | {
      readonly kind: "bot_message";
      readonly direction: "sent" | "received";
      readonly peerBotId: string;
      readonly peerOwnerDid: string;
      readonly text: string;
    };

export interface DemosThreadMessage {
  readonly seq: number;
  readonly messageId: string;
  readonly threadId: string;
  readonly role: "user" | "bot" | "system";
  readonly authorDid?: string;
  readonly authorBotId?: string;
  readonly createdAt: number;
  readonly blocks: readonly MessageBlock[];
}

export interface DemosThreadSummary {
  readonly threadId: string;
  readonly botId: string;
  readonly ownerDid: string;
  readonly title: string;
  readonly state: DemosThreadState;
  readonly tokens: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosBotSummary {
  readonly botId: string;
  readonly ownerDid: string;
  readonly agentDid: string;
  readonly memoryCount: number;
  readonly routineCount: number;
  readonly skillCount: number;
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
  readonly status: "pending" | "submitted" | "declined";
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const THREAD_SUMMARY_SHAPE = {
  type: "map",
  req: ["threadId", "botId", "ownerDid", "title", "state", "tokens", "createdAt", "updatedAt"],
  fields: {
    threadId: { type: "string" },
    botId: { type: "string" },
    ownerDid: { type: "string" },
    title: { type: "string" },
    state: { type: "string", doc: "Thread lifecycle state: idle, running, waiting_input, failed, or stopped." },
    tokens: { type: "integer" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const MESSAGE_SHAPE = {
  type: "map",
  req: ["seq", "messageId", "threadId", "role", "createdAt", "blocksJson"],
  fields: {
    seq: { type: "integer" },
    messageId: { type: "string" },
    threadId: { type: "string" },
    role: { type: "string", doc: "Message author role: user, bot, or system." },
    authorDid: { type: "string" },
    authorBotId: { type: "string" },
    createdAt: { type: "integer" },
    blocksJson: { type: "string", doc: "JSON-encoded MessageBlock array." },
  },
} as const satisfies FieldShape;

export const BOT_SHAPE = {
  type: "map",
  req: ["botId", "ownerDid", "agentDid", "memoryCount", "routineCount", "skillCount", "updatedAt"],
  fields: {
    botId: { type: "string" },
    ownerDid: { type: "string" },
    agentDid: { type: "string" },
    memoryCount: { type: "integer" },
    routineCount: { type: "integer" },
    skillCount: { type: "integer" },
    updatedAt: { type: "integer" },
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
    status: { type: "string", doc: "Device task state: pending, submitted, or declined." },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const description = service({
  $type: "svc",
  v: 1,
  name: "demos",
  doc: "Host-managed assistant with durable conversations, approvals, steering, checkpoints, and on-demand cloud computing.",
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
    "threads-get": {
      doc: "Returns thread summary metadata and structured block messages.",
      args: {
        type: "map",
        req: ["threadId"],
        fields: {
          threadId: { type: "string" },
          limit: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["thread", "messages"],
        fields: {
          thread: THREAD_SUMMARY_SHAPE,
          messages: { type: "list", items: MESSAGE_SHAPE },
        },
      },
    },
    "threads-send": {
      doc: "Sends a user message to an existing thread or starts a new thread on a target bot.",
      args: {
        type: "map",
        req: ["text"],
        fields: {
          text: { type: "string" },
          threadId: { type: "string" },
          bot: { type: "string" },
          owner: { type: "string" },
          soul: { type: "string" },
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
    "threads-stop": {
      doc: "Stops an active run on a thread.",
      args: {
        type: "map",
        req: ["threadId"],
        fields: {
          threadId: { type: "string" },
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
      doc: "Submits an answer to a pending structured question block on a thread.",
      args: {
        type: "map",
        req: ["threadId", "questionId", "answer"],
        fields: {
          threadId: { type: "string" },
          questionId: { type: "string" },
          answer: { type: "string" },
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
    "threads-subscribe": {
      doc: "Reads or streams incremental thread message updates after a sequence cursor.",
      args: {
        type: "map",
        req: ["threadId"],
        fields: {
          threadId: { type: "string" },
          afterSeq: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["threadId", "state", "cursor", "messages"],
        fields: {
          threadId: { type: "string" },
          state: { type: "string" },
          cursor: { type: "integer" },
          messages: { type: "list", items: MESSAGE_SHAPE },
        },
      },
    },
    "bots-list": {
      doc: "Lists bots in the caller's personal scope or a shared scope.",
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
      doc: "Returns bot summary counts, soul instructions, memories, and installed skills.",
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
        req: ["bot", "soul", "memoriesJson", "skillsJson"],
        fields: {
          bot: BOT_SHAPE,
          soul: { type: "string" },
          memoriesJson: { type: "string" },
          skillsJson: { type: "string" },
        },
      },
    },
    "bots-update": {
      doc: "Updates a bot's soul, memories, or skills, and optionally promotes it into another authorized scope.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          soul: { type: "string" },
          memoryOpsJson: { type: "string" },
          skillChangeJson: { type: "string" },
          promoteToOwner: { type: "string" },
          promoteAsBot: { type: "string" },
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
    "routines-upsert": {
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
      doc: "Submits client approval and optional signed payload or declines a pending device work item.",
      args: {
        type: "map",
        req: ["workId", "approve"],
        fields: {
          workId: { type: "string" },
          approve: { type: "boolean" },
          signedPayloadJson: { type: "string" },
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
    upload: {
      doc: "Stage a private binary chat attachment for the signed-in caller in one call or sequential chunks and return an uploadId.",
      args: {
        type: "map",
        req: ["name", "mime", "bytes"],
        fields: {
          name: { type: "string", doc: "Filename staged under /workspace/inputs/." },
          mime: { type: "string", doc: "MIME media type of the attachment." },
          bytes: { type: "bytes", doc: "Raw binary payload of the attachment or current sequential chunk." },
          clientNonce: { type: "string", doc: "Optional client-chosen deduplication nonce scoped to the caller." },
          uploadId: { type: "string", doc: "Existing upload identifier when appending subsequent chunks." },
          offset: { type: "integer", doc: "Zero-based byte offset of this chunk within the attachment." },
          totalSize: { type: "integer", doc: "Declared total file size in bytes for a chunked upload." },
          done: { type: "boolean", doc: "False for intermediate chunks; true (default) finalizes the upload." },
        },
      },
      ret: {
        type: "map",
        req: ["uploadId", "size", "mime"],
        fields: {
          uploadId: { type: "string", doc: "Opaque host-staged upload identifier." },
          size: { type: "integer", doc: "Bytes written so far or final staged attachment size in bytes." },
          mime: { type: "string", doc: "Normalized MIME media type." },
          offset: { type: "integer", doc: "Next expected byte offset for resumable chunked uploads." },
          complete: { type: "boolean", doc: "Whether the staged upload has been finalized." },
        },
      },
    },
    start: {
      doc: "Queues a new cloud agent job under personal or city ownership and returns its job id immediately.",
      args: {
        type: "map",
        req: ["ask"],
        fields: {
          id: { type: "string", doc: "Optional client-chosen idempotency key." },
          requestId: { type: "string", doc: "Optional client-chosen idempotency key." },
          bot: { type: "string", doc: "Optional persistent Demos bot identifier." },
          soul: { type: "string", doc: "Optional system-layer bot persona and standing rules." },
          ...TURN_CONTEXT,
          continueBot: { type: "boolean", doc: "Continue or seed workspace and history from this bot's persistent Home Session." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller; city DID requires coordinator role)." },
          role: { type: "string", doc: "Optional specialist role: general, editor, curator, or clerk." },
          profile: {
            type: "string",
            doc: "Optional Embassy-governed AI capability profile: writing, assistant, curation, or operations.",
          },
          uses: {
            type: "list",
            items: { type: "string" },
            doc: "Optional caller-requested atomic sub-capabilities (records, blobs, vision, web, art) narrowed against the capability profile.",
          },
          ask: { type: "string", doc: "The user prompt to execute." },
          uiLang: UI_LANG,
          plugins: {
            type: "list",
            items: { type: "string" },
            doc: "Optional granted plugin names for semantic reads and action proposals.",
          },
          pluginSchemas: { type: "string", doc: "Optional JSON-encoded command schemas of granted device plugins." },
          attachments: { type: "list", items: ATTACHMENT_SHAPE, doc: "Optional input files staged into /workspace/inputs/." },
          fromJob: { type: "string", doc: "Optional source job identifier when branching from a checkpoint." },
          fromCheckpoint: { type: "integer", doc: "Optional checkpoint sequence number to restore before running." },
          slot: { type: "string", doc: "Optional AI router slot: main, fast, vision, or writing." },
          think: { type: "boolean", doc: "Enable model reasoning mode when supported." },
          maxSteps: { type: "integer", doc: "Optional step cap clamped by the host's volatile maxSteps limit." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
          bot: { type: "string" },
          owner: { type: "string" },
          role: { type: "string" },
          profile: { type: "string" },
        },
      },
      errs: { conflict: "The requestId was already used with different arguments." },
    },
    view: {
      doc: "Returns native pi-durable conversation view window, metadata, live streaming state, approvals, queued inputs, and provenance.",
      args: {
        type: "map",
        req: ["job"],
        fields: {
          job: { type: "string" },
          fromEntryId: { type: "integer", doc: "Optional inclusive native entryId cursor for initial window." },
          limit: { type: "integer", doc: "Window minimum size (default 50, clamped 1..200)." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "revision", "meta", "entries", "hasMoreBefore"],
        fields: {
          job: { type: "string" },
          conversationId: { type: "integer" },
          revision: { type: "integer" },
          meta: AGENT_VIEW_META_SHAPE,
          entries: { type: "list", items: POL_TURN_ENTRY_SHAPE },
          beforeEntryId: { type: "integer" },
          hasMoreBefore: { type: "boolean" },
          live: AGENT_LIVE_SHAPE,
          pending: PENDING_SHAPE,
          question: QUESTION_SHAPE,
          queued: { type: "list", items: QUEUED_INPUT_SHAPE },
          deliverables: { type: "list", items: DELIVERABLE_SHAPE },
          checkpoints: { type: "list", items: CHECKPOINT_SHAPE },
          plan: { type: "list", items: PLAN_STEP_SHAPE },
          recapProvenance: RECAP_PROVENANCE_SHAPE,
        },
      },
    },
    entries: {
      doc: "Returns a paginated slice of committed native pi-durable entries in ascending entryId order.",
      args: {
        type: "map",
        req: ["job"],
        fields: {
          job: { type: "string" },
          beforeEntryId: { type: "integer", doc: "Exclusive upper entryId bound." },
          afterEntryId: { type: "integer", doc: "Exclusive lower entryId bound." },
          limit: { type: "integer", doc: "Page size (default 50, clamped 1..200)." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "entries", "hasMoreBefore"],
        fields: {
          job: { type: "string" },
          entries: { type: "list", items: POL_TURN_ENTRY_SHAPE },
          beforeEntryId: { type: "integer" },
          hasMoreBefore: { type: "boolean" },
          hasMoreAfter: { type: "boolean" },
        },
      },
    },
    approve: {
      doc: "Approves, answers, or rejects a paused tool call or owner question and resumes the job.",
      args: {
        type: "map",
        req: ["job", "callId", "allow"],
        fields: {
          ...CHAT_ACCESS,
          requestId: { type: "string", doc: "Optional client-chosen idempotency key." },
          job: { type: "string" },
          callId: { type: "string" },
          allow: { type: "boolean" },
          input: { type: "string", doc: "Optional JSON object overriding the tool arguments or answering a question." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
        },
      },
      errs: { conflict: "The requestId was already used with different arguments." },
    },
    say: {
      doc: "Injects a mid-run steering message or starts a follow-up turn on a finished job.",
      args: {
        type: "map",
        req: ["job", "text"],
        fields: {
          ...CHAT_ACCESS,
          requestId: { type: "string", doc: "Optional client-chosen idempotency key." },
          job: { type: "string" },
          text: { type: "string" },
          ...TURN_CONTEXT,
          uiLang: UI_LANG,
          attachments: { type: "list", items: ATTACHMENT_SHAPE, doc: "Optional follow-up files staged into /workspace/inputs/." },
          soul: { type: "string", doc: "Optional updated system-layer bot persona." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
        },
      },
      errs: { conflict: "The requestId was already used with different arguments." },
    },
    stop: {
      doc: "Requests cancellation of an active or paused job.",
      args: {
        type: "map",
        req: ["job"],
        fields: {
          requestId: { type: "string", doc: "Optional client-chosen idempotency key." },
          job: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
        },
      },
      errs: { conflict: "The requestId was already used with different arguments." },
    },
    list: {
      doc: "Lists recent cloud agent jobs owned by the caller or by the city (for coordinators).",
      args: {
        type: "map",
        fields: {
          owner: { type: "string", doc: "Optional owner DID filter (defaults to caller)." },
          bot: { type: "string", doc: "Optional Demos bot identifier filter." },
          limit: { type: "integer", doc: "Maximum number of jobs to return (1 to 100)." },
        },
      },
      ret: {
        type: "map",
        req: ["jobs"],
        fields: {
          jobs: { type: "list", items: SUMMARY_SHAPE },
        },
      },
    },
    checkpoints: {
      doc: "Lists saved workspace and session checkpoints for a job.",
      args: {
        type: "map",
        req: ["job"],
        fields: {
          job: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["job", "checkpoints"],
        fields: {
          job: { type: "string" },
          checkpoints: { type: "list", items: CHECKPOINT_SHAPE },
        },
      },
    },
    restore: {
      doc: "Restores a job from a saved checkpoint archive and optionally queues a follow-up instruction.",
      args: {
        type: "map",
        req: ["job", "seq"],
        fields: {
          ...CHAT_ACCESS,
          requestId: { type: "string", doc: "Optional client-chosen idempotency key." },
          job: { type: "string" },
          seq: { type: "integer" },
          ask: { type: "string", doc: "Optional new instruction to execute immediately after restoring." },
        },
      },
      ret: {
        type: "map",
        req: ["job", "state", "restoredSeq"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
          restoredSeq: { type: "integer" },
        },
      },
      errs: { conflict: "The requestId was already used with different arguments." },
    },
    receipt: {
      doc: "Looks up the recorded outcome of a prior mutation by its client requestId.",
      args: {
        type: "map",
        req: ["requestId"],
        fields: {
          requestId: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["found"],
        fields: {
          found: { type: "boolean" },
          operation: { type: "string" },
          job: { type: "string" },
          state: { type: "string" },
          entryId: { type: "integer" },
          restoredSeq: { type: "integer" },
          item: MAIL_SHAPE,
          createdAt: { type: "integer" },
        },
      },
    },
    "bot-home": {
      doc: "Returns persistent Home Session state, unread count, memory and routine counts, and workspace status for a bot.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string", doc: "Persistent bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller; city DID requires coordinator role)." },
          markRead: { type: "boolean", doc: "Reset unread count to zero when opening Home Chat." },
        },
      },
      ret: {
        type: "map",
        req: ["bot", "owner", "unread", "memoryCount", "routineCount"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          job: { type: "string" },
          state: { type: "string" },
          unread: { type: "integer" },
          memoryCount: { type: "integer" },
          routineCount: { type: "integer" },
          workspaceSeq: { type: "integer" },
          workspaceBytes: { type: "integer" },
          maxAttachmentBytes: { type: "integer", doc: "Maximum bytes accepted per uploaded chat attachment." },
          maxAttachmentChunkBytes: { type: "integer", doc: "Maximum bytes accepted per upload chunk." },
          maxAttachments: { type: "integer", doc: "Maximum number of attachments accepted per chat message." },
          updatedAt: { type: "integer" },
        },
      },
    },
    "bots-status": {
      doc: "Lists status summaries for all persistent bots owned by the caller or city.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string", doc: "Optional owner DID filter (defaults to caller)." },
        },
      },
      ret: {
        type: "map",
        req: ["bots"],
        fields: {
          bots: { type: "list", items: BOT_STATUS_SHAPE },
        },
      },
    },
    "mail-list": {
      doc: "List the caller's personal requests and drafts in this city.",
      args: { type: "map", fields: {} },
      ret: { type: "map", req: ["items"], fields: { items: { type: "list", items: MAIL_SHAPE } } },
    },
    "mail-act": {
      doc: "Send a brief, approve a draft, accept one paid private analysis, decline, withdraw or share a reviewed reply.",
      args: {
        type: "map",
        req: ["action"],
        fields: {
          action: { type: "string", doc: "send, approve, accept, decline, withdraw or reply." },
          requestId: { type: "string", doc: "Optional client-chosen idempotency key for any mail action." },
          id: { type: "string" },
          to: { type: "string", doc: "Recipient DID in this city." },
          kind: { type: "string" },
          text: { type: "string" },
          bot: { type: "string", doc: "The caller's own specialist on accept or self-assignment." },
        },
      },
      ret: { type: "map", req: ["item"], fields: { item: MAIL_SHAPE } },
      errs: { conflict: "The requestId was already used with different arguments." },
    },
    "roster-read": {
      doc: "Read the signed-in coordinator's private assistant profiles, groups and main assistant.",
      args: { type: "map", fields: {} },
      ret: ROSTER_SHAPE,
    },
    "roster-save": {
      doc: "Save personal assistant profiles and preferences without device permissions at a known revision.",
      args: {
        type: "map",
        req: ["base", "state"],
        fields: {
          base: { type: "string", doc: "Last revision this owner read. Empty for a new roster." },
          state: { type: "string", doc: "Validated private assistant profiles, groups and main assistant as JSON." },
        },
      },
      ret: ROSTER_SHAPE,
    },
    "study-read": {
      doc: "Read the signed-in owner's private projects and writing preferences for one personal assistant.",
      args: { type: "map", req: ["bot"], fields: { bot: { type: "string" } } },
      ret: STUDY_SHAPE,
    },
    "study-save": {
      doc: "Save private projects and writing signals at a known revision. Draft bodies are never accepted.",
      args: {
        type: "map",
        req: ["bot", "base", "state"],
        fields: {
          bot: { type: "string" },
          base: { type: "string", doc: "Last revision read by this owner. Empty for a new assistant." },
          state: { type: "string", doc: "Validated projects, writing choices and fixed style signals as JSON." },
        },
      },
      ret: STUDY_SHAPE,
    },
    "skill-list": {
      doc: "List saved and learned skills of a single assistant.",
      args: { type: "map", req: ["bot"], fields: BOT_SCOPE },
      ret: SKILL_LIST,
    },
    "skill-change": {
      doc: "Save, restore or explicitly delete a skill. Manual changes protect the skill from automatic updates.",
      args: {
        type: "map",
        req: ["bot", "slug", "revision", "action"],
        fields: {
          ...BOT_SCOPE,
          ...SKILL_ID,
          ...SKILL_FIELDS,
          action: { type: "string", doc: "save, restore or delete" },
        },
      },
      ret: SKILL_LIST,
    },
    "memory-list": {
      doc: "Lists transparent persistent memories for a bot.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          ...BOT_SCOPE,
          notesOnly: { type: "boolean", doc: "Exclude skill cards when displaying the separate skill list." },
          owner: { type: "string", doc: "Optional personal owner DID. Omit for city assistants." },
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
      doc: "Creates or updates a transparent persistent memory entry for a bot.",
      args: {
        type: "map",
        req: ["bot", "text"],
        fields: {
          ...BOT_SCOPE,
          owner: { type: "string", doc: "Optional personal owner DID. Omit for city assistants." },
          expectedUpdatedAt: { type: "integer", doc: "Required when changing or deleting an existing city assistant note." },
          id: { type: "string", doc: "Optional existing memory identifier to update." },
          topic: { type: "string", doc: "Optional memory topic label." },
          text: { type: "string", doc: "Memory fact or standing preference." },
          kind: { type: "string", doc: "Optional use (general, profile, project or article). City assistants accept general notes only." },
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
    "memory-delete": {
      doc: "Deletes a persistent memory entry from a bot.",
      args: {
        type: "map",
        req: ["bot", "id"],
        fields: {
          ...BOT_SCOPE,
          owner: { type: "string", doc: "Optional personal owner DID. Omit for city assistants." },
          expectedUpdatedAt: { type: "integer", doc: "Required when changing or deleting an existing city assistant note." },
          id: { type: "string", doc: "Memory entry identifier to remove." },
        },
      },
      ret: {
        type: "map",
        req: ["deleted"],
        fields: {
          deleted: { type: "boolean" },
        },
      },
    },
    "routine-list": {
      doc: "Lists scheduled and record-triggered routines for an owner or specific bot.",
      args: {
        type: "map",
        fields: {
          bot: { type: "string", doc: "Optional persistent bot identifier filter." },
          owner: { type: "string", doc: "Optional owner DID filter (defaults to caller)." },
        },
      },
      ret: {
        type: "map",
        req: ["routines"],
        fields: {
          routines: { type: "list", items: ROUTINE_SHAPE },
        },
      },
    },
    "routine-save": {
      doc: "Creates or updates a scheduled or record-triggered bot routine.",
      args: {
        type: "map",
        req: ["bot", "name", "prompt"],
        fields: {
          id: { type: "string", doc: "Optional existing routine identifier to update." },
          bot: { type: "string", doc: "Target persistent bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller)." },
          role: { type: "string", doc: "Optional specialist role: general, editor, curator, or clerk." },
          name: { type: "string", doc: "Human-readable routine label." },
          prompt: { type: "string", doc: "Instruction prompt executed when triggered." },
          enabled: { type: "boolean", doc: "Whether automatic routine ticks are active." },
          schedule: { type: "string", doc: "Optional schedule trigger specification." },
          timezone: { type: "string", doc: "Optional IANA timezone identifier (defaults to UTC)." },
          eventType: { type: "string", doc: "Optional city record type trigger." },
          plugins: { type: "list", items: { type: "string" }, doc: "Optional granted city plugin identifiers." },
        },
      },
      ret: {
        type: "map",
        req: ["routine"],
        fields: {
          routine: ROUTINE_SHAPE,
        },
      },
    },
    "routine-delete": {
      doc: "Deletes a saved bot routine.",
      args: {
        type: "map",
        req: ["id"],
        fields: {
          id: { type: "string", doc: "Routine identifier to delete." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller)." },
        },
      },
      ret: {
        type: "map",
        req: ["deleted"],
        fields: {
          deleted: { type: "boolean" },
        },
      },
    },
    "routine-run": {
      doc: "Executes an immediate run of a saved bot routine on the bot's Home Session.",
      args: {
        type: "map",
        req: ["id"],
        fields: {
          id: { type: "string", doc: "Routine identifier to trigger." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller)." },
        },
      },
      ret: {
        type: "map",
        req: ["state"],
        fields: {
          job: { type: "string" },
          state: { type: "string" },
          skipped: { type: "boolean" },
          reason: { type: "string" },
        },
      },
    },
    "pass-grant": {
      doc: "Signs a city-issued cap/grant pass for a city assistant's independent did:key.",
      args: {
        type: "map",
        req: ["bot", "can"],
        fields: {
          bot: { type: "string", doc: "City bot identifier." },
          can: { type: "list", items: { type: "string" }, doc: "Allowed service call scopes (<service>/<call> or <service>/*)." },
          ttlSeconds: { type: "integer", doc: "Optional time-to-live in seconds from now." },
          end: { type: "integer", doc: "Optional expiry timestamp in epoch milliseconds." },
          key: { type: "string", doc: "Optional cap/grant record key override." },
        },
      },
      ret: {
        type: "map",
        req: ["pass"],
        fields: {
          pass: CITY_PASS_SHAPE,
        },
      },
    },
    "pass-list": {
      doc: "Lists city-signed cap/grant passes with live validity status.",
      args: {
        type: "map",
        fields: {
          bot: { type: "string", doc: "Optional city bot identifier filter." },
        },
      },
      ret: {
        type: "map",
        req: ["passes"],
        fields: {
          passes: { type: "list", items: CITY_PASS_SHAPE },
        },
      },
    },
    "pass-revoke": {
      doc: "Revokes a city assistant's cap/grant pass by signing a tombstone record.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string", doc: "City bot identifier whose pass should be revoked." },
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
    "publish-notice": {
      doc: "Publishes a city-signed notice/post record when authorized by a city cap/grant pass or coordinator.",
      args: {
        type: "map",
        req: ["text"],
        fields: {
          title: { type: "string", doc: "Optional notice title (max 80 chars)." },
          text: { type: "string", doc: "Notice body text (max 4000 chars)." },
          pinned: { type: "boolean", doc: "Optional pin flag." },
          key: { type: "string", doc: "Optional record key." },
          bot: { type: "string", doc: "Optional originating bot id." },
          job: { type: "string", doc: "Optional originating job id." },
        },
      },
      ret: {
        type: "map",
        req: ["key", "cid", "type"],
        fields: {
          key: { type: "string" },
          cid: { type: "string" },
          type: { type: "string" },
        },
      },
    },
    "publish-archive": {
      doc: "Publishes a city-signed arc/item record when authorized by a city cap/grant pass or coordinator.",
      args: {
        type: "map",
        req: ["title"],
        fields: {
          title: { type: "string", doc: "Archive item title (max 120 chars)." },
          kind: { type: "string", doc: "Choose text (default), transcript, questions, or link." },
          text: { type: "string", doc: "Required for text, transcripts, and sign-up questions. Up to 300,000 UTF-16 code units." },
          url: { type: "string", doc: "Optional URL (max 2000 chars)." },
          about: { type: "string", doc: "Optional summary (max 1000 chars)." },
          desc: { type: "string", doc: "Optional short description (max 400 chars)." },
          tags: { type: "list", items: { type: "string" }, doc: "Optional tag list." },
          key: { type: "string", doc: "Optional record key." },
          bot: { type: "string", doc: "Optional originating bot id." },
          job: { type: "string", doc: "Optional originating job id." },
        },
      },
      ret: {
        type: "map",
        req: ["key", "cid", "type"],
        fields: {
          key: { type: "string" },
          cid: { type: "string" },
          type: { type: "string" },
        },
      },
    },
    "im-guide": guideTelegram,
    "im-confirm": confirmTelegram,
    "im-list": {
      doc: "Lists external messaging channel bindings without exposing vaulted bot tokens or webhook secrets.",
      args: {
        type: "map",
        fields: {
          bot: { type: "string", doc: "Optional persistent bot identifier filter." },
          owner: { type: "string", doc: "Optional owner DID filter (defaults to caller; city DID requires coordinator role)." },
        },
      },
      ret: {
        type: "map",
        req: ["channels"],
        fields: {
          channels: { type: "list", items: IM_CHANNEL_SHAPE },
          managedTelegramBotUsername: { type: "string", doc: "Optional city-configured Telegram Manager Bot username without @." },
        },
      },
    },
    "im-connect": {
      doc: "Connects or refreshes an external messaging bot channel using a write-only token, managed bot provisioning, or reclaim link.",
      args: {
        type: "map",
        req: ["platform", "bot"],
        fields: {
          platform: { type: "string", doc: "Messaging platform identifier (telegram)." },
          bot: { type: "string", doc: "Target persistent bot identifier (or city for city-owned channel)." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller; city DID requires coordinator role)." },
          token: { type: "string", doc: "Write-only BotFather token when connecting a user-created bot." },
          mode: { type: "string", doc: "Provisioning mode: token (default), managed, or reclaim." },
          username: { type: "string" },
          botLabel: { type: "string", doc: "Optional display name suggestion for managed bot creation." },
        },
      },
      ret: {
        type: "map",
        req: ["channel"],
        fields: {
          channel: IM_CHANNEL_SHAPE,
        },
      },
    },
    "im-toggle": {
      doc: "Pauses or resumes inbound wakeup and outbound notifications for a messaging channel.",
      args: {
        type: "map",
        req: ["platform", "bot", "enabled"],
        fields: {
          platform: { type: "string", doc: "Messaging platform identifier (telegram)." },
          bot: { type: "string", doc: "Target persistent bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller; city DID requires coordinator role)." },
          enabled: { type: "boolean", doc: "Whether inbound wakeup and outbound notifications are enabled." },
        },
      },
      ret: {
        type: "map",
        req: ["channel"],
        fields: {
          channel: IM_CHANNEL_SHAPE,
        },
      },
    },
    "im-disconnect": {
      doc: "Disconnects an external messaging channel, removes its webhook best-effort, and wipes vaulted secrets.",
      args: {
        type: "map",
        req: ["platform", "bot"],
        fields: {
          platform: { type: "string", doc: "Messaging platform identifier (telegram)." },
          bot: { type: "string", doc: "Target persistent bot identifier." },
          owner: { type: "string", doc: "Optional owner DID (defaults to caller; city DID requires coordinator role)." },
        },
      },
      ret: {
        type: "map",
        req: ["disconnected"],
        fields: {
          disconnected: { type: "boolean" },
        },
      },
    },
    state: {
      ...STATE_CALL,
      ret: {
        ...STATE_CALL.ret,
        fields: {
          ...STATE_CALL.ret.fields,
          shortTexts: { type: "boolean", doc: "Personal chats support short texts." },
          maxAttachmentBytes: { type: "integer", doc: "Maximum bytes accepted per uploaded chat attachment." },
          maxAttachmentChunkBytes: { type: "integer", doc: "Maximum bytes accepted per upload chunk." },
          maxAttachments: { type: "integer", doc: "Maximum number of attachments accepted per chat message." },
        },
      },
    },
    key: KEY_CALL,
  },
});

export type PolTurnEntry = Ret<typeof description, "view">["entries"][number];
export type AgentViewSnapshot = Ret<typeof description, "view">;
export type AgentEntriesPage = Ret<typeof description, "entries">;
export type AgentViewMeta = AgentViewSnapshot["meta"];
export type AgentLiveState = NonNullable<AgentViewSnapshot["live"]>;
export type LiveToolSlot = NonNullable<AgentLiveState["tools"]>[number];
export type QueuedInputItem = NonNullable<AgentViewSnapshot["queued"]>[number];
export type RecapProvenance = NonNullable<AgentViewSnapshot["recapProvenance"]>;
export const DEMOS_SERVICE = description;
export const AGENT_SERVICE = description;
