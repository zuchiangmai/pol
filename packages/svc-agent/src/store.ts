import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  type ConversationId,
  type EntryId,
  type EntryRecord,
  type JsonObject,
  type Storage as PiStorage,
  ToolResultEntry,
} from "@earendil-works/pi-durable";
import { hashCommandInput, parseAssistantRoster, RECAP_BOT, recapDelay, recapSource } from "@pol/app-kit";
import type { AgentDeliverableKind, AgentJobState, AgentRoleId, AgentRoutineTriggerKind, RecapProvenance } from "@pol/contract/svc/agent";
import { type AiCapabilityProfileId, type AiSubCapability, asArray, asObject, SvcFailure } from "@pol/svc-kit";
import { RecapWait } from "@pol/svc-kit/archive-materials";
import { EXECUTION_LEASE_MS } from "rakazo-computer";
import { endDate, latestEndedDate, stampMemoryEntry, wallClock } from "rakazo-memory";
import { type BotSkill, readBotSkill } from "./bot-skills.ts";
import type { CheckpointRecord } from "./checkpoints.ts";
import { expiredReply } from "./city-work.ts";
import { draftEvidence, draftProgress } from "./draft-evidence.ts";
import { ImStore } from "./im-store.ts";
import { MailStore } from "./mail-store.ts";
import { collectDurableThreadsMigration, PI_THREADS_MIGRATION_V1, syncMigratedSessionEnvelopes } from "./migrate-threads.ts";
import {
  allocateSkillSlug,
  deterministicMemoryId,
  EMPTY_MEMORY_MARKDOWN,
  extractStepsFromSkillMarkdown,
  isEmptyMemoryMarkdown,
  isValidSkillSlug,
  MAX_BOT_MEMORIES,
  normalizeMemoryMarkdown,
  parseBotSkillMarkdown,
  parseMemoryMarkdown,
  renderBotSkillMarkdown,
  renderMemoryMarkdown,
} from "./muse-memory.ts";
import { PolSessionMetaDoc, type PolSessionMetaState } from "./pi-extensions.ts";
import { isSyntheticToolImageMessage } from "./pi-models.ts";
import { type ActiveThreadProbe, PiRuntime } from "./pi-runtime.ts";
import { AGENT_ROLE_IDS } from "./roles.ts";
import { RosterStore } from "./roster.ts";
import { SandboxLeases } from "./sandbox-leases.ts";
import { isRetiredGroupRoundClientId, taskProject } from "./turn-context.ts";
import { buildRecapProvenance, extractAssistantText, isPrivateMemoryTool, parseToolResult } from "./view-projection.ts";

export type TextRef = { readonly conversationId: number; readonly entryId: number };

export function isTextRef(value: unknown): value is { readonly conversationId: ConversationId; readonly entryId: EntryId } {
  const ref = asObject(value);
  return (
    !!ref &&
    typeof ref.conversationId === "number" &&
    Number.isSafeInteger(ref.conversationId) &&
    ref.conversationId > 0 &&
    typeof ref.entryId === "number" &&
    Number.isSafeInteger(ref.entryId) &&
    ref.entryId > 0
  );
}

export interface PendingApproval {
  readonly callId: string;
  readonly signalCallId?: string;
  readonly tool: string;
  readonly input: string;
  readonly targetKey?: string;
  readonly priorCid?: string | null;
}

export type PlanStepStatus = "pending" | "in_progress" | "done" | "skipped";

export interface PlanStepItem {
  readonly title: string;
  readonly status: PlanStepStatus;
}

export interface DeliverableBlobItem {
  readonly path: string;
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly alt?: string;
}

export interface DeliverableItem {
  readonly id: string;
  readonly kind: AgentDeliverableKind;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly createdAt: number;
  readonly blobs?: readonly DeliverableBlobItem[];
}

export interface OwnerQuestion {
  readonly callId: string;
  readonly prompt: string;
  readonly options: readonly string[];
}

export interface CheckpointStateSnapshot {
  readonly conversationId?: number;
  readonly entryId?: number;
  readonly plan: readonly PlanStepItem[];
  readonly deliverables: readonly DeliverableItem[];
  readonly text?: string;
  readonly textRef?: TextRef;
  readonly workspaceArchive: boolean;
  readonly workspaceSeq?: number | null;
  readonly workspaceUnavailable?: boolean;
}

type Dispatch =
  | { readonly kind: "editorial"; readonly initiator: string }
  | {
      readonly kind: "evidence";
      readonly local?: boolean;
      readonly review?: boolean;
      readonly feed?: boolean;
      readonly practice?: {
        readonly standalone?: boolean;
        readonly format: "record" | "report";
        readonly revision: number;
        readonly version: string;
      };
      readonly agentId: string;
      readonly room: boolean;
      readonly replyBot?: string;
      readonly budgetMicros?: number;
    };

export function isEditorialJob(job: AgentJobRow | undefined): job is AgentJobRow & { readonly bot: string } {
  return !!job?.bot && (job.dispatch ? job.dispatch.kind === "editorial" : !!job.clientId?.startsWith("city-recap-"));
}

export interface AgentJobRow {
  readonly dispatch?: Dispatch;
  readonly replyMode?: "chat" | "messages";
  readonly id: string;
  readonly city: string;
  readonly asker: string;
  readonly owner: string;
  readonly payer: string;
  readonly taskId?: string;
  readonly conversationId?: number;
  readonly pendingTaskId?: number;
  readonly uiLang?: string;
  readonly holder?: string;
  readonly cap?: string;
  readonly role: AgentRoleId;
  readonly profile?: AiCapabilityProfileId;
  readonly uses?: readonly AiSubCapability[];
  readonly bot?: string;
  readonly soul?: string;
  readonly plugins?: readonly string[];
  readonly pluginSchemas?: string;
  readonly clientId?: string;
  readonly clientDigest?: string;
  readonly ask: string;
  readonly state: AgentJobState;
  readonly slot: string;
  readonly think: boolean;
  readonly maxSteps?: number;
  readonly explicitMaxSteps?: boolean;
  readonly model?: string;
  readonly stepsUsed: number;
  readonly tokensUsed: number;
  readonly turnStartSteps: number;
  readonly turnStartTokens: number;
  readonly capacityAttempts: number;
  readonly retryAt: number;
  readonly queuedRoutine: boolean;
  readonly inputSeq: number;
  readonly admittedInputSeq: number;
  readonly text?: string;
  readonly textRef?: TextRef;
  readonly stopReason?: string;
  readonly error?: string;
  readonly pending?: PendingApproval;
  readonly question?: OwnerQuestion;
  readonly plan: readonly PlanStepItem[];
  readonly deliverables: readonly DeliverableItem[];
  readonly checkpoints: readonly CheckpointRecord[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PendingInputRecord {
  readonly seq: number;
  readonly kind: "user" | "steer" | "delegation";
  readonly text: string;
  readonly whenBusy?: "steer" | "followUp";
  readonly uiLang?: string;
  readonly requestId?: string;
  readonly resumeSeq?: number;
  readonly restoredSeq?: number;
  readonly bot?: string;
  readonly delegated?: boolean;
  readonly attachments?: readonly {
    readonly name: string;
    readonly mime: string;
    readonly size?: number;
    readonly cid?: string;
  }[];
  readonly localContext?: JsonObject;
  readonly inChat?: boolean;
  readonly at: number;
}

export interface ApprovalDecisionRecord {
  readonly callId: string;
  readonly tool?: string;
  readonly allow: boolean;
  readonly approver?: string;
  readonly decisionDigest?: string;
  readonly answer?: string;
  readonly ready?: JsonObject;
  readonly revised?: boolean;
  readonly delegated?: boolean;
  readonly skipped?: boolean;
  readonly requestId?: string;
  readonly seq: number;
  readonly at: number;
}

export interface ApprovalWakeRecord {
  readonly pending: PendingApproval;
  readonly approvalSeq: number;
  readonly requestedAt?: number;
  readonly decision?: ApprovalDecisionRecord;
  readonly overrideInput?: string;
  readonly stale?: boolean;
  readonly delegated?: boolean;
}

export interface PriorApprovalResolution {
  readonly callId: string;
  readonly tool?: string;
  readonly allow: boolean;
  readonly skipped?: boolean;
  readonly answer?: string;
  readonly decisionDigest?: string;
  readonly requestedAt?: number;
  readonly seq: number;
  readonly at: number;
}

export interface DraftAttemptRecord {
  readonly seq: number;
  readonly callId: string;
  readonly durableConversation?: number;
  readonly callEntryId?: number;
  readonly resultEntryId?: number;
  readonly inputKind?: string;
  readonly title?: string;
  readonly body?: unknown;
  readonly isError?: boolean;
  readonly resultError?: string;
  readonly at: number;
}

export interface ResolvedDraftAttempt {
  readonly seq: number;
  readonly callId: string;
  readonly inputKind?: string;
  readonly title?: string;
  readonly body?: unknown;
  readonly isError?: boolean;
  readonly resultError?: string;
}

export interface TurnPublicationRecord {
  readonly kind: "approval_res" | "tool_result";
  readonly callId: string;
  readonly tool: string;
  readonly allow?: boolean;
  readonly published?: boolean;
}

export interface LastTerminalRecord {
  readonly state: "done" | "stopped" | "failed";
  readonly seq: number;
  readonly entryId?: number;
  readonly lateEntryId?: number;
  readonly lateCheckpointSeq?: number;
  readonly reason?: string;
  readonly verified?: boolean;
  readonly resumable: boolean;
  readonly deliveredAfterStop?: boolean;
  readonly lateDraft?: boolean;
  readonly at: number;
}

export interface DelegationOriginRecord {
  readonly parentJob: string;
  readonly manual: boolean;
  readonly followUp: boolean;
  readonly article?: boolean;
  readonly waitingStatus?: string;
  readonly seq: number;
  readonly firstRoutineSeq: number;
  readonly peerWork?: JsonObject;
  readonly at: number;
}

export interface LinkedChildRecord {
  readonly child: string;
  readonly at: number;
  readonly turnSeq: number;
  readonly linkedTaskId?: string;
  readonly linkedWhileRunning?: boolean;
  readonly eventMaterialsSucceeded?: boolean;
  readonly answeredDraftWait?: boolean;
}

export interface ActiveDelegationRecord {
  readonly job: string;
  readonly seq: number;
  readonly peers?: JsonObject;
  readonly at: number;
}

export interface ThreadMeta {
  uses?: readonly AiSubCapability[];
  soul?: string;
  plugins?: readonly string[];
  pluginSchemas?: string;
  maxSteps?: number;
  explicitMaxSteps?: boolean;
  dispatch?: Dispatch;
  pending?: PendingApproval;
  question?: OwnerQuestion;
  plan?: readonly PlanStepItem[];
  deliverables?: readonly DeliverableItem[];
  checkpoints?: readonly CheckpointRecord[];
  checkpointStates?: Array<{ seq: number; recapRevision?: number; state: CheckpointStateSnapshot }>;
  pendingRestore?: { seq: number; sourceBot?: string };
  turnInputs?: PendingInputRecord[];
  turnStartSeq?: number;
  turnEpoch?: number;
  firstNonUserAction?: string;
  hasCompletedTurn?: boolean;
  hasUserAttachments?: boolean;
  hasUserInput?: boolean;
  approvalWake?: ApprovalWakeRecord;
  resolvedApprovals?: PriorApprovalResolution[];
  lastTerminal?: LastTerminalRecord;
  stoppedAtEpoch?: number;
  turnHistory?: Array<{ minSeq: number; maxSeq: number; state: "done" | "stopped" | "failed" }>;
  recapTrigger?: string;
  recapTriggerAt?: number;
  recapHistory?: Array<{ id: string; from: readonly string[]; at: number }>;
  recapEdits?: string[];
  draftAttempts?: DraftAttemptRecord[];
  draftAttemptSeq?: number;
  turnPublications?: TurnPublicationRecord[];
  delegationOrigin?: DelegationOriginRecord;
  activeDelegation?: ActiveDelegationRecord;
  linkedChildren?: LinkedChildRecord[];
  reportedDelegations?: Array<{ job: string; seq: number; at: number }>;
  peerAnswers?: JsonObject[];
  lastRoutineJson?: string;
  lastRoutineAt?: number;
  latestReply?: string;
  ownerRequestParts?: string[];
  ownerRequestEnded?: boolean;
  turnAsk?: string;
  turnDeliverableIds?: string[];
  mintedCids?: string[];
}

export interface ThreadRowExtras {
  parentJobId?: string;
  errorKind?: string;
  hasBackgroundOrigin: boolean;
  restoreSeq: number;
  recapRevision: number;
  recapVerified: boolean;
  stoppedByUserAt?: number;
}

export interface LoadedThread {
  job: AgentJobRow;
  extras: ThreadRowExtras;
  meta: ThreadMeta;
}

export type AgentReceiptOperation = "start" | "say" | "approve" | "stop" | "restore" | "mail-act";

export interface ReceiptPassScope {
  readonly holder?: string;
  readonly cap?: string;
}

export interface AgentReceiptRow {
  readonly city: string;
  readonly asker: string;
  readonly holder: string;
  readonly cap: string;
  readonly requestId: string;
  readonly operation: AgentReceiptOperation;
  readonly payloadHash: string;
  readonly jobId?: string;
  readonly inputSeq?: number;
  readonly entryId?: number;
  readonly restoredSeq?: number;
  readonly responseJson: string;
  readonly createdAt: number;
}

export interface SaveReceiptInput {
  readonly city: string;
  readonly asker: string;
  readonly holder?: string;
  readonly cap?: string;
  readonly requestId: string;
  readonly operation: AgentReceiptOperation;
  readonly payloadHash: string;
  readonly jobId?: string;
  readonly inputSeq?: number;
  readonly entryId?: number;
  readonly restoredSeq?: number;
  readonly response: unknown;
  readonly createdAt: number;
  readonly overwrite?: boolean;
}

function normalizePassScope(pass?: ReceiptPassScope): { readonly holder: string; readonly cap: string } {
  return {
    holder: pass?.holder?.trim() ?? "",
    cap: pass?.cap?.trim() ?? "",
  };
}

export function cleanRequestId(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") throw new SvcFailure("bad", "Invalid requestId.");
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 256 || trimmed.includes("\u0000")) {
    throw new SvcFailure("bad", "Invalid requestId.");
  }
  return trimmed;
}

export interface CreateJobInput {
  readonly dispatch?: Dispatch;
  readonly replyMode?: "chat" | "messages";
  readonly city: string;
  readonly uiLang?: string;
  readonly asker: string;
  readonly owner?: string;
  readonly digest?: string;
  readonly holder?: string;
  readonly cap?: string;
  readonly role?: AgentRoleId;
  readonly profile?: AiCapabilityProfileId;
  readonly uses?: readonly AiSubCapability[];
  readonly bot?: string;
  readonly soul?: string;
  readonly plugins?: readonly string[];
  readonly pluginSchemas?: string;
  readonly clientId?: string;
  readonly requestId?: string;
  readonly ask: string;
  readonly slot: string;
  readonly think: boolean;
  readonly maxSteps?: number;
  readonly explicitMaxSteps?: boolean;
  readonly plan?: readonly PlanStepItem[];
  readonly deliverables?: readonly DeliverableItem[];
  readonly initialAttachments?: readonly {
    readonly name: string;
    readonly mime: string;
    readonly size?: number;
    readonly cid?: string;
  }[];
  readonly conversationId?: number;
  readonly taskId?: string;
  readonly payer?: string;
  readonly now: number;
}

export interface UpdateJobPatch {
  readonly replyMode?: "chat" | "messages";
  readonly state?: AgentJobState;
  readonly payer?: string;
  readonly taskId?: string | null;
  readonly conversationId?: number | null;
  readonly pendingTaskId?: number | null;
  readonly uiLang?: string | null;
  readonly role?: AgentRoleId;
  readonly profile?: AiCapabilityProfileId;
  readonly uses?: readonly AiSubCapability[];
  readonly holder?: string | null;
  readonly cap?: string | null;
  readonly ask?: string;
  readonly soul?: string | null;
  readonly plugins?: readonly string[];
  readonly pluginSchemas?: string | null;
  readonly model?: string;
  readonly stepsUsed?: number;
  readonly tokensUsed?: number;
  readonly beginTurn?: boolean;
  readonly capacityAttempts?: number;
  readonly retryAt?: number;
  readonly queuedRoutine?: boolean;
  readonly admittedInputSeq?: number;
  readonly slot?: string;
  readonly think?: boolean;
  readonly maxSteps?: number | null;
  readonly explicitMaxSteps?: boolean;
  readonly text?: string | TextRef | null;
  readonly stopReason?: string | null;
  readonly error?: string | null;
  readonly pending?: PendingApproval | null;
  readonly question?: OwnerQuestion | null;
  readonly plan?: readonly PlanStepItem[];
  readonly deliverables?: readonly DeliverableItem[];
  readonly checkpoints?: readonly CheckpointRecord[];
  readonly updatedAt: number;
}

export { MAX_BOT_MEMORIES };
export const MAX_BOT_MEMORY_BYTES = 32_768;
export const MAX_RESIDENT_ROUTINES = 10;
export const MAX_CITY_ROUTINES = 25;

export interface AgentBotHeadRow {
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly homeJobId?: string;
  readonly soul?: string;
  readonly latestCkptJobId?: string;
  readonly latestCkptSeq?: number;
  readonly latestCkptBytes?: number;
  readonly unread: number;
  readonly lastSummary?: string;
  readonly updatedAt: number;
}

export interface UpsertBotHeadInput {
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly homeJobId?: string | null;
  readonly soul?: string | null;
  readonly latestCkptJobId?: string | null;
  readonly latestCkptSeq?: number | null;
  readonly latestCkptBytes?: number | null;
  readonly unreadDelta?: number;
  readonly markRead?: boolean;
  readonly lastSummary?: string | null;
  readonly updatedAt: number;
}

export type AgentComputerScope = "team" | "dedicated";

export type AgentComputerState = "booting" | "running" | "suspended" | "stopped" | "error" | "quarantined";

export interface AgentComputerRow {
  readonly computerKey: string;
  readonly city: string;
  readonly owner: string;
  readonly scope: AgentComputerScope;
  readonly state: AgentComputerState;
  readonly vmName?: string;
  readonly homeSeq: number;
  readonly restorePending: boolean;
  readonly updatedAt: number;
}

export interface UpsertComputerInput {
  readonly computerKey: string;
  readonly city: string;
  readonly owner: string;
  readonly scope: AgentComputerScope;
  readonly state: AgentComputerState;
  readonly vmName?: string | null;
  readonly homeSeq?: number;
  readonly restorePending?: boolean;
  readonly updatedAt: number;
}

export interface AgentComputerExecutionLeaseRow {
  readonly computerKey: string;
  readonly bot: string;
  readonly jobId: string;
  readonly runId: string;
  readonly fence: number;
  readonly expiresAt: number;
  readonly updatedAt: number;
}

export type AcquireComputerLeaseResult =
  | { readonly acquired: true; readonly lease: AgentComputerExecutionLeaseRow }
  | { readonly acquired: false; readonly holder: AgentComputerExecutionLeaseRow };

export function teamComputerKey(city: string, owner: string): string {
  return `team:${hashCommandInput({ city, owner })}`;
}

export type MemoryOrigin = "owner" | "agent" | "unknown";
export type MemoryKind = "general" | "profile" | "project" | "article";
export type SkillOrigin = "owner" | "agent" | "workspace";
export type MemoryDocScope = "bot" | "user" | "city";

interface MemorySource {
  readonly confirmedIn?: string;
  readonly origin?: MemoryOrigin;
  readonly kind?: MemoryKind;
}

export interface AgentMemoryRow extends MemorySource {
  readonly id: string;
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly topic: string;
  readonly text: string;
  readonly endsOn?: string;
  readonly updatedAt: number;
}

export interface SaveMemoryInput extends MemorySource {
  readonly appendOnly?: boolean;
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly id?: string;
  readonly topic?: string;
  readonly text: string;
  readonly until?: string;
  readonly endsOn?: string;
  readonly now: number;
}

export interface MemoryDocSnapshot {
  readonly markdown: string;
  readonly revision: number;
  readonly updatedAt: number;
  readonly empty: boolean;
}

export interface AgentBotSkillRow {
  readonly previous?: string;
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly origin: SkillOrigin;
  readonly steps: readonly string[];
  readonly updatedAt: number;
}

export interface SaveBotSkillInput {
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly slug?: string;
  readonly skill: BotSkill;
  readonly content?: string;
  readonly origin?: SkillOrigin;
  readonly now: number;
}

export interface SyncWorkspaceBotSkillsInput {
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly files: readonly { readonly slug: string; readonly content: string }[];
  readonly base?: ReadonlyMap<string, number>;
  readonly now: number;
}

export interface AgentRoutineRow {
  readonly id: string;
  readonly city: string;
  readonly owner: string;
  readonly asker: string;
  readonly bot: string;
  readonly role: AgentRoleId;
  readonly name: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly triggerKind: AgentRoutineTriggerKind;
  readonly schedule?: string;
  readonly timezone?: string;
  readonly eventType?: string;
  readonly plugins?: readonly string[];
  readonly lastCursor?: string;
  readonly lastRunAt?: number;
  readonly lastStatus?: string;
  readonly lastJob?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SaveRoutineInput {
  readonly id?: string;
  readonly city: string;
  readonly owner: string;
  readonly asker: string;
  readonly bot: string;
  readonly role: AgentRoleId;
  readonly name: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly triggerKind: AgentRoutineTriggerKind;
  readonly schedule?: string;
  readonly timezone?: string;
  readonly eventType?: string;
  readonly plugins?: readonly string[];
  readonly lastCursor?: string | null;
  readonly now: number;
}

export interface UpdateRoutineRunPatch {
  readonly enabled?: boolean;
  readonly lastCursor?: string | null;
  readonly lastRunAt?: number;
  readonly lastStatus?: string;
  readonly lastJob?: string | null;
  readonly updatedAt: number;
}

export interface AgentCityPassRow {
  readonly city: string;
  readonly bot: string;
  readonly key: string;
  readonly who: string;
  readonly secretHex: string;
  readonly cap: string;
  readonly can: readonly string[];
  readonly end?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface UpsertCityPassInput {
  readonly city: string;
  readonly bot: string;
  readonly key: string;
  readonly who: string;
  readonly secretHex?: string;
  readonly cap: string;
  readonly can: readonly string[];
  readonly end?: number;
  readonly now: number;
}

const SCHEMA = `
  create table if not exists agent_migrations (name text primary key, completed_at integer not null) strict;
  create table if not exists agent_editorial_managed (city text primary key) strict;
  create table if not exists agent_editorial_start (city text primary key, since integer not null) strict;
  create table if not exists agent_history_reset (city text primary key, exclude_event_decks integer not null) strict;

  create table if not exists agent_threads (
    id                    text primary key,
    city                  text not null,
    owner_did             text not null,
    asker_did             text not null,
    payer_did             text not null,
    bot_id                text,
    holder                text not null default '',
    cap                   text not null default '',
    client_id             text,
    client_digest         text,
    dispatch_kind         text,
    parent_job_id         text,
    state                 text not null,
    conversation_id       integer,
    task_id               text,
    pending_task_id       integer,
    role_id               text not null,
    profile_id            text,
    slot                  text not null,
    think                 integer not null default 0,
    reply_mode            text,
    ui_lang               text,
    model                 text,
    ask                   text not null,
    text                  text,
    text_conv_id          integer,
    text_entry_id         integer,
    stop_reason           text,
    error                 text,
    error_kind            text,
    steps_used            integer not null default 0,
    tokens_used           integer not null default 0,
    turn_start_steps      integer not null default 0,
    turn_start_tokens     integer not null default 0,
    capacity_attempts     integer not null default 0,
    retry_at              integer not null default 0,
    queued_routine        integer not null default 0,
    has_background_origin integer not null default 0,
    input_seq             integer not null default 0,
    admitted_input_seq    integer not null default 0,
    restore_seq           integer not null default 0,
    recap_revision        integer not null default 0,
    recap_verified        integer not null default 0,
    stopped_by_user_at    integer,
    created_at            integer not null,
    updated_at            integer not null,
    meta_json             text not null default '{}'
  ) strict;
  create index if not exists agent_threads_owner_list
    on agent_threads(city, owner_did, updated_at desc, id desc);
  create index if not exists agent_threads_active
    on agent_threads(city, state, updated_at asc)
    where state in ('queued', 'running', 'waiting_approval');
  create index if not exists agent_threads_city_created
    on agent_threads(city, created_at asc);
  create index if not exists agent_threads_parent
    on agent_threads(city, owner_did, bot_id, parent_job_id)
    where parent_job_id is not null;
  create index if not exists agent_threads_client
    on agent_threads(city, asker_did, holder, cap, client_id)
    where client_id is not null;

  create table if not exists agent_thread_clients (
    city       text not null,
    asker_did  text not null,
    holder     text not null default '',
    cap        text not null default '',
    client_id  text not null,
    job_id     text not null,
    digest     text not null,
    created_at integer not null,
    primary key (city, asker_did, holder, cap, client_id)
  ) strict;
  create index if not exists agent_thread_clients_job on agent_thread_clients(job_id);
  create table if not exists agent_bot_heads (
    city               text not null,
    owner_did          text not null,
    bot_id             text not null,
    has_head           integer not null default 1,
    memory_revision    integer not null default 0,
    home_job_id        text,
    soul_text          text,
    latest_ckpt_job_id text,
    latest_ckpt_seq    integer,
    latest_ckpt_bytes  integer,
    unread_count       integer not null default 0,
    last_summary       text,
    updated_at         integer not null,
    primary key (city, owner_did, bot_id)
  ) strict;
  create index if not exists agent_bot_heads_owner on agent_bot_heads(city, owner_did, updated_at desc);

  create table if not exists agent_memory_docs (
    city       text not null,
    owner_did  text not null,
    scope      text not null,
    bot_id     text not null,
    markdown   text not null,
    meta_json  text not null default '[]',
    revision   integer not null default 1,
    updated_at integer not null,
    primary key (city, owner_did, scope, bot_id)
  ) strict;

  create table if not exists agent_bot_skills (
    city        text not null,
    owner_did   text not null,
    bot_id      text not null,
    slug        text not null,
    name        text not null,
    description text not null,
    content     text not null,
    origin      text not null default 'owner',
    steps_json  text,
    updated_at  integer not null,
    previous    text,
    primary key (city, owner_did, bot_id, slug)
  ) strict;

  create table if not exists agent_routines (
    id           text primary key,
    city         text not null,
    owner_did    text not null,
    asker_did    text not null,
    bot_id       text not null,
    role_id      text not null,
    name         text not null,
    prompt       text not null,
    enabled      integer not null default 1,
    trigger_kind text not null,
    schedule     text,
    timezone     text,
    event_type   text,
    plugins_json text,
    last_cursor  text,
    last_run_at  integer,
    last_status  text,
    last_job_id  text,
    created_at   integer not null,
    updated_at   integer not null
  ) strict;
  create index if not exists agent_routines_owner on agent_routines(city, owner_did, updated_at desc);
  create index if not exists agent_routines_city_enabled on agent_routines(city, enabled);

  create table if not exists agent_city_passes (
    city        text not null,
    bot_id      text not null,
    record_key  text not null,
    who_did     text not null,
    secret_hex  text not null default '',
    cap_cid     text not null,
    can_json    text not null,
    end_ms      integer,
    created_at  integer not null,
    updated_at  integer not null,
    primary key (city, bot_id)
  ) strict;
  create index if not exists agent_city_passes_city on agent_city_passes(city, updated_at desc);

  create table if not exists agent_computers (
    computer_key    text primary key,
    city            text not null,
    owner_did       text not null,
    scope           text not null,
    state           text not null,
    vm_name         text,
    home_seq        integer not null default 0,
    restore_pending integer not null default 0,
    updated_at      integer not null
  ) strict;
  create index if not exists agent_computers_owner on agent_computers(city, owner_did, updated_at desc);

  create table if not exists agent_computer_execution_leases (
    computer_key text not null,
    bot_id       text not null,
    job_id       text not null,
    run_id       text not null,
    fence        integer not null default 1,
    expires_at   integer not null,
    updated_at   integer not null,
    primary key (computer_key, bot_id)
  ) strict;
  create index if not exists agent_computer_leases_exp on agent_computer_execution_leases(computer_key, expires_at);

  create table if not exists agent_bot_team_seeds (
    city          text not null,
    owner_did     text not null,
    bot_id        text not null,
    source_job_id text,
    seeded_at     integer not null,
    primary key (city, owner_did, bot_id)
  ) strict;

  create table if not exists agent_im_channels (
    channel_id                 text primary key,
    hook_id                    text not null unique,
    city                       text not null,
    owner                      text not null,
    bot                        text not null,
    platform                   text not null,
    enabled                    integer not null default 1,
    status                     text not null,
    inline_approval            integer not null default 1,
    notify                     text not null default 'review',
    routed_bots                text not null default '[]',
    bot_token                  text,
    webhook_secret             text not null,
    bot_user_id                text,
    bot_username               text,
    bot_display_name           text,
    linked_account_label       text,
    target_chat_id             text,
    target_thread_id           integer,
    chat_title                 text,
    managed_suggested_username text,
    last_error                 text,
    created_at                 integer not null,
    updated_at                 integer not null,
    unique(city, owner, bot, platform)
  ) strict;
  create index if not exists agent_im_channels_owner on agent_im_channels(city, owner, updated_at desc);
  create index if not exists agent_im_channels_managed on agent_im_channels(city, platform, managed_suggested_username);

  create table if not exists agent_im_allowed_users (
    channel_id       text not null,
    platform_user_id text not null,
    pol_did          text not null,
    account_label    text,
    created_at       integer not null,
    primary key (channel_id, platform_user_id)
  ) strict;

  create table if not exists agent_im_claims (
    claim_hash text primary key,
    channel_id text not null,
    claim_code text not null,
    pol_did    text not null,
    expires_at integer not null,
    used_at    integer,
    created_at integer not null
  ) strict;
  create index if not exists agent_im_claims_channel on agent_im_claims(channel_id, created_at desc);

  create table if not exists agent_im_updates (
    channel_id  text not null,
    update_id   text not null,
    received_at integer not null,
    primary key (channel_id, update_id)
  ) strict;

  create table if not exists agent_im_callbacks (
    token           text primary key,
    channel_id      text not null,
    job_id          text not null,
    call_id         text not null,
    chat_id         text not null,
    message_id      text not null,
    thread_id       integer,
    prompt_text     text not null,
    label           text not null,
    allow           integer not null,
    answer_json     text,
    settled_at      integer,
    settled_summary text,
    created_at      integer not null
  ) strict;
  create index if not exists agent_im_callbacks_job_call on agent_im_callbacks(job_id, call_id);
  create index if not exists agent_im_callbacks_channel on agent_im_callbacks(channel_id, created_at desc);

  create table if not exists agent_im_receipts (
    operation_id        text primary key,
    channel_id          text not null,
    job_id              text,
    status              text not null,
    platform_message_id text,
    error               text,
    updated_at          integer not null
  ) strict;

  create table if not exists agent_im_job_routes (
    job_id              text primary key,
    channel_id          text not null,
    chat_id             text not null,
    thread_id           integer,
    reply_to_message_id text,
    updated_at          integer not null
  ) strict;

  create table if not exists agent_receipts (
    city          text not null,
    asker         text not null,
    holder        text not null default '',
    cap           text not null default '',
    request_id    text not null,
    operation     text not null,
    payload_hash  text not null,
    job_id        text,
    event_seq     integer,
    entry_id      integer,
    restored_seq  integer,
    response_json text not null,
    created_at    integer not null,
    primary key (city, asker, holder, cap, request_id)
  ) strict;
  create index if not exists agent_receipts_created on agent_receipts(created_at);
  create index if not exists agent_receipts_job on agent_receipts(city, job_id);
`;

function isReceiptOperation(raw: unknown): raw is AgentReceiptOperation {
  return raw === "start" || raw === "say" || raw === "approve" || raw === "stop" || raw === "restore" || raw === "mail-act";
}

function rowToReceipt(row: Record<string, unknown>): AgentReceiptRow {
  const operation = isReceiptOperation(row.operation) ? row.operation : "start";
  return {
    city: String(row.city),
    asker: String(row.asker),
    holder: typeof row.holder === "string" ? row.holder : "",
    cap: typeof row.cap === "string" ? row.cap : "",
    requestId: String(row.request_id),
    operation,
    payloadHash: String(row.payload_hash),
    ...(typeof row.job_id === "string" && row.job_id !== "" ? { jobId: row.job_id } : {}),
    ...(typeof row.event_seq === "number" ? { inputSeq: row.event_seq } : {}),
    ...(typeof row.entry_id === "number" ? { entryId: row.entry_id } : {}),
    ...(typeof row.restored_seq === "number" ? { restoredSeq: row.restored_seq } : {}),
    responseJson: String(row.response_json),
    createdAt: Number(row.created_at),
  };
}

export function parsePending(raw: string | null): PendingApproval | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as PendingApproval;
    if (parsed && typeof parsed.callId === "string" && typeof parsed.tool === "string" && typeof parsed.input === "string") {
      return {
        callId: parsed.callId,
        ...(typeof parsed.signalCallId === "string" && parsed.signalCallId !== "" ? { signalCallId: parsed.signalCallId } : {}),
        tool: parsed.tool,
        input: parsed.input,
        ...(typeof parsed.targetKey === "string" && parsed.targetKey !== "" ? { targetKey: parsed.targetKey } : {}),
        ...(parsed.priorCid === null || typeof parsed.priorCid === "string" ? { priorCid: parsed.priorCid } : {}),
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function approvalDetails(pending: PendingApproval | undefined, legacy?: unknown): { question?: OwnerQuestion; draft?: unknown } {
  const raw = typeof legacy === "string" ? legacy : pending?.input;
  if (!raw || (!legacy && pending?.tool !== "ask_owner" && pending?.tool !== "propose_draft")) return {};
  try {
    const obj = asObject(JSON.parse(raw));
    if (pending?.tool === "propose_draft") return { draft: obj?.type && obj.key ? obj : obj?.draft };
    const callId = pending?.callId ?? obj?.callId;
    if (typeof callId !== "string" || typeof obj?.prompt !== "string") return {};
    const options = (asArray(obj.options) ?? []).filter((item): item is string => typeof item === "string");
    return { question: { callId, prompt: obj.prompt, options } };
  } catch {
    return {};
  }
}

function parseRoleOrGeneral(raw: unknown): AgentRoleId {
  if (typeof raw === "string" && (AGENT_ROLE_IDS as readonly string[]).includes(raw)) {
    return raw as AgentRoleId;
  }
  return "general";
}

function parsePlugins(raw: string | null): string[] | undefined {
  if (raw === null) return undefined;
  try {
    const arr = asArray(JSON.parse(raw));
    if (!arr) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of arr) {
      if (typeof item !== "string") continue;
      const clean = item.trim().toLowerCase();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    return out;
  } catch {
    return [];
  }
}

function jobFields(fields: Omit<CreateJobInput, "now"> | UpdateJobPatch) {
  const values: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (["uiLang", "holder", "cap", "soul", "pluginSchemas", "bot"].includes(key)) values[key] = value?.trim() || null;
    else if (key === "plugins") values[key] = [...new Set(fields.plugins?.map((item) => item.trim().toLowerCase()).filter(Boolean))];
    else if (key === "uses") values[key] = [...new Set(fields.uses)];
    else if (["capacityAttempts", "retryAt", "admittedInputSeq"].includes(key)) values[key] = Math.max(0, Math.trunc(value));
    else values[key] = value;
  }
  return values;
}

function parseThreadMeta(raw: unknown): ThreadMeta {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as ThreadMeta) : {};
  } catch {
    return {};
  }
}

function rowToThread(row: Record<string, unknown>): LoadedThread {
  const meta = parseThreadMeta(row.meta_json);
  const holder = typeof row.holder === "string" && row.holder !== "" ? row.holder : undefined;
  const cap = typeof row.cap === "string" && row.cap !== "" ? row.cap : undefined;
  const textConvId = typeof row.text_conv_id === "number" ? Math.trunc(row.text_conv_id) : undefined;
  const textEntryId = typeof row.text_entry_id === "number" ? Math.trunc(row.text_entry_id) : undefined;
  const textRef: TextRef | undefined =
    textConvId !== undefined && textEntryId !== undefined ? { conversationId: textConvId, entryId: textEntryId } : undefined;
  const job: AgentJobRow = {
    ...(meta.dispatch !== undefined ? { dispatch: meta.dispatch } : {}),
    ...(row.reply_mode === "chat" || row.reply_mode === "messages" ? { replyMode: row.reply_mode } : {}),
    id: String(row.id),
    city: String(row.city),
    asker: String(row.asker_did),
    owner: String(row.owner_did),
    payer: String(row.payer_did),
    ...(typeof row.task_id === "string" && row.task_id !== "" ? { taskId: row.task_id } : {}),
    ...(typeof row.conversation_id === "number" ? { conversationId: Math.trunc(row.conversation_id) } : {}),
    ...(typeof row.pending_task_id === "number" ? { pendingTaskId: Math.trunc(row.pending_task_id) } : {}),
    ...(typeof row.ui_lang === "string" && row.ui_lang !== "" ? { uiLang: row.ui_lang } : {}),
    ...(holder !== undefined ? { holder } : {}),
    ...(cap !== undefined ? { cap } : {}),
    role: parseRoleOrGeneral(row.role_id),
    ...(typeof row.profile_id === "string" && row.profile_id !== "" ? { profile: row.profile_id as AiCapabilityProfileId } : {}),
    ...(meta.uses !== undefined ? { uses: meta.uses } : {}),
    ...(typeof row.bot_id === "string" && row.bot_id !== "" ? { bot: row.bot_id } : {}),
    ...(meta.soul !== undefined ? { soul: meta.soul } : {}),
    ...(meta.plugins !== undefined ? { plugins: meta.plugins } : {}),
    ...(meta.pluginSchemas !== undefined ? { pluginSchemas: meta.pluginSchemas } : {}),
    ...(typeof row.client_id === "string" && row.client_id !== "" ? { clientId: row.client_id } : {}),
    ...(typeof row.client_digest === "string" && row.client_digest !== "" ? { clientDigest: row.client_digest } : {}),
    ask: String(row.ask),
    state: String(row.state) as AgentJobState,
    slot: String(row.slot),
    think: Number(row.think ?? 0) !== 0,
    ...(meta.maxSteps !== undefined ? { maxSteps: meta.maxSteps } : {}),
    ...(meta.explicitMaxSteps === true ? { explicitMaxSteps: true } : {}),
    ...(typeof row.model === "string" && row.model !== "" ? { model: row.model } : {}),
    stepsUsed: Math.max(0, Math.trunc(Number(row.steps_used ?? 0))),
    tokensUsed: Math.max(0, Math.trunc(Number(row.tokens_used ?? 0))),
    turnStartSteps: Math.max(0, Math.trunc(Number(row.turn_start_steps ?? 0))),
    turnStartTokens: Math.max(0, Math.trunc(Number(row.turn_start_tokens ?? 0))),
    capacityAttempts: Math.max(0, Math.trunc(Number(row.capacity_attempts ?? 0))),
    retryAt: Math.max(0, Math.trunc(Number(row.retry_at ?? 0))),
    queuedRoutine: Number(row.queued_routine ?? 0) !== 0,
    inputSeq: Math.max(0, Math.trunc(Number(row.input_seq ?? 0))),
    admittedInputSeq: Math.max(0, Math.trunc(Number(row.admitted_input_seq ?? 0))),
    ...(typeof row.text === "string" ? { text: row.text } : {}),
    ...(textRef !== undefined ? { textRef } : {}),
    ...(typeof row.stop_reason === "string" ? { stopReason: row.stop_reason } : {}),
    ...(typeof row.error === "string" ? { error: row.error } : {}),
    ...(meta.pending !== undefined ? { pending: meta.pending } : {}),
    ...(meta.question !== undefined ? { question: meta.question } : {}),
    plan: meta.plan ?? [],
    deliverables: meta.deliverables ?? [],
    checkpoints: meta.checkpoints ?? [],
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
  const extras: ThreadRowExtras = {
    ...(typeof row.parent_job_id === "string" && row.parent_job_id !== "" ? { parentJobId: row.parent_job_id } : {}),
    ...(typeof row.error_kind === "string" && row.error_kind !== "" ? { errorKind: row.error_kind } : {}),
    hasBackgroundOrigin: Number(row.has_background_origin ?? 0) !== 0,
    restoreSeq: Math.max(0, Math.trunc(Number(row.restore_seq ?? 0))),
    recapRevision: Math.max(0, Math.trunc(Number(row.recap_revision ?? 0))),
    recapVerified: Number(row.recap_verified ?? 0) !== 0,
    ...(typeof row.stopped_by_user_at === "number" ? { stoppedByUserAt: Math.trunc(row.stopped_by_user_at) } : {}),
  };
  return { job, extras, meta };
}

function readToolResultPayloadFromEntry(entry: EntryRecord): unknown {
  const msg = entry.model?.[0];
  if (!ToolResultEntry.is(entry) || msg?.role !== "toolResult") return undefined;
  if (isPrivateMemoryTool(msg.toolName)) return { ok: !msg.isError };
  const diagnostics = entry.data?.diagnostics ?? [];
  const output = diagnostics.length ? msg.content.slice(0, -1) : msg.content;
  const text = contentText(output);
  return parseToolResult(
    text ||
      diagnostics
        .map((d) => d.message)
        .filter(Boolean)
        .join("\n"),
    msg.isError,
  );
}

function rowToCityPass(row: Record<string, unknown>): AgentCityPassRow {
  let can: string[] = [];
  if (typeof row.can_json === "string") {
    try {
      const parsed: unknown = JSON.parse(row.can_json);
      if (Array.isArray(parsed)) {
        can = parsed.filter((item): item is string => typeof item === "string" && item.trim() !== "");
      }
    } catch {
      can = [];
    }
  }
  return {
    city: String(row.city),
    bot: String(row.bot_id),
    key: String(row.record_key),
    who: String(row.who_did),
    secretHex: "",
    cap: String(row.cap_cid),
    can,
    ...(typeof row.end_ms === "number" ? { end: row.end_ms } : {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function rowToBotHead(row: Record<string, unknown>): AgentBotHeadRow {
  return {
    city: String(row.city),
    owner: String(row.owner_did),
    bot: String(row.bot_id),
    ...(typeof row.home_job_id === "string" && row.home_job_id !== "" ? { homeJobId: row.home_job_id } : {}),
    ...(typeof row.soul_text === "string" && row.soul_text !== "" ? { soul: row.soul_text } : {}),
    ...(typeof row.latest_ckpt_job_id === "string" && row.latest_ckpt_job_id !== "" ? { latestCkptJobId: row.latest_ckpt_job_id } : {}),
    ...(typeof row.latest_ckpt_seq === "number" ? { latestCkptSeq: Math.trunc(row.latest_ckpt_seq) } : {}),
    ...(typeof row.latest_ckpt_bytes === "number" ? { latestCkptBytes: Math.trunc(row.latest_ckpt_bytes) } : {}),
    unread: Math.max(0, Math.trunc(Number(row.unread_count ?? 0))),
    ...(typeof row.last_summary === "string" && row.last_summary !== "" ? { lastSummary: row.last_summary } : {}),
    updatedAt: Number(row.updated_at),
  };
}

function readSkillSlug(row: Record<string, unknown>): string | undefined {
  if (typeof row.skill_json !== "string") return undefined;
  try {
    const obj = asObject(JSON.parse(row.skill_json));
    return typeof obj?.slug === "string" && isValidSkillSlug(obj.slug) ? obj.slug : undefined;
  } catch {
    return undefined;
  }
}

function parseSkillOrigin(raw: unknown): SkillOrigin {
  return raw === "agent" ? "agent" : raw === "workspace" ? "workspace" : "owner";
}

function parseSkillSteps(stepsJson: unknown, content: string, description: string): readonly string[] {
  if (typeof stepsJson === "string" && stepsJson.trim()) {
    try {
      const arr = asArray(JSON.parse(stepsJson));
      const steps = (arr ?? []).filter((item): item is string => typeof item === "string" && item.trim() !== "");
      if (steps.length > 0) return steps;
    } catch {}
  }
  return extractStepsFromSkillMarkdown(content, description);
}

function rowToBotSkill(row: Record<string, unknown>): AgentBotSkillRow {
  const description = String(row.description);
  const content = String(row.content);
  return {
    city: String(row.city),
    owner: String(row.owner_did),
    bot: String(row.bot_id),
    slug: String(row.slug),
    name: String(row.name),
    description,
    content,
    origin: parseSkillOrigin(row.origin),
    steps: parseSkillSteps(row.steps_json, content, description),
    ...(typeof row.previous === "string" && { previous: row.previous }),
    updatedAt: Number(row.updated_at),
  };
}

function memorySource(origin: unknown, kind: unknown, confirmedIn: unknown): MemorySource {
  if (origin === "agent") return { origin };
  if (origin !== "owner") return {};
  return {
    origin,
    ...(typeof confirmedIn === "string" && { confirmedIn }),
    kind: kind === "article" || kind === "profile" || kind === "project" ? kind : "general",
  };
}

function legacyRowToMemory(row: Record<string, unknown>, rowBot: string): AgentMemoryRow {
  const text = String(row.text);
  const endsOn = typeof row.ends_on === "string" && row.ends_on ? row.ends_on : endDate(text);
  return {
    ...memorySource(row.origin, row.kind, row.confirmed_in),
    id: String(row.id),
    city: String(row.city),
    owner: String(row.owner_did),
    bot: rowBot,
    topic: String(row.topic),
    text,
    ...(endsOn ? { endsOn } : {}),
    updatedAt: Number(row.updated_at),
  };
}

interface MemoryDocTarget {
  readonly scope: MemoryDocScope;
  readonly botId: string;
  readonly rowBot: string;
}

function resolveMemoryDocTarget(city: string, ownerDid: string, botId: string): MemoryDocTarget | undefined {
  const cleanBot = botId.trim();
  if (ownerDid === city) {
    if (!cleanBot) return undefined;
    return { scope: "city", botId: cleanBot, rowBot: cleanBot };
  }
  if (!cleanBot || cleanBot === "shared") {
    return { scope: "user", botId: "", rowBot: "shared" };
  }
  return { scope: "bot", botId: cleanBot, rowBot: cleanBot };
}

function parseDocMetaRows(metaJson: unknown, city: string, owner: string, rowBot: string): AgentMemoryRow[] {
  if (typeof metaJson !== "string" || !metaJson.trim()) return [];
  try {
    const raw = asArray(JSON.parse(metaJson));
    if (!raw) return [];
    const out: AgentMemoryRow[] = [];
    for (const item of raw) {
      const obj = asObject(item);
      if (!obj || typeof obj.id !== "string" || typeof obj.topic !== "string" || typeof obj.text !== "string") continue;
      const text = obj.text;
      const endsOn = endDate(text);
      out.push({
        id: obj.id,
        city,
        owner,
        bot: rowBot,
        topic: obj.topic,
        text,
        ...(endsOn ? { endsOn } : {}),
        ...memorySource(obj.origin, obj.kind, obj.confirmedIn),
        updatedAt: typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? Math.trunc(obj.updatedAt) : 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function serializeDocMetaRows(entries: readonly AgentMemoryRow[]): string {
  return JSON.stringify(
    entries.map((entry) => ({
      id: entry.id,
      topic: entry.topic,
      text: entry.text,
      updatedAt: entry.updatedAt,
      ...(entry.origin ? { origin: entry.origin } : {}),
      ...(entry.kind ? { kind: entry.kind } : {}),
      ...(entry.confirmedIn ? { confirmedIn: entry.confirmedIn } : {}),
    })),
  );
}

function isValidIsoDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

export function normalizeMemoryEndDate(value: string): string {
  const trimmed = value.trim();
  if (!isValidIsoDateString(trimmed)) throw new SvcFailure("bad", "Choose an end date in YYYY-MM-DD format.");
  return trimmed;
}

function resolveSaveTextAndExpiry(
  text: string,
  now: number,
  until?: string,
  endsOn?: string,
): { readonly text: string; readonly endsOn?: string } {
  const today = wallClock(new Date(Math.trunc(now)), "UTC").slice(0, 10);
  if (until !== undefined && until.trim() !== "") {
    const cleanEnd = normalizeMemoryEndDate(until);
    return { text: stampMemoryEntry(text, today, cleanEnd), endsOn: cleanEnd };
  }
  if (endsOn !== undefined && endsOn.trim() !== "") {
    const cleanEnd = normalizeMemoryEndDate(endsOn);
    const existingEnd = endDate(text);
    return { text: existingEnd === cleanEnd ? text : stampMemoryEntry(text, today, cleanEnd), endsOn: cleanEnd };
  }
  const extracted = endDate(text);
  return { text, ...(extracted ? { endsOn: extracted } : {}) };
}

const VALID_COMPUTER_STATES = new Set<string>(["booting", "running", "suspended", "stopped", "error", "quarantined"]);

function rowToComputer(row: Record<string, unknown>): AgentComputerRow {
  const scope: AgentComputerScope = row.scope === "dedicated" ? "dedicated" : "team";
  const rawState = typeof row.state === "string" ? row.state : "stopped";
  const state: AgentComputerState = VALID_COMPUTER_STATES.has(rawState) ? (rawState as AgentComputerState) : "error";
  return {
    computerKey: String(row.computer_key),
    city: String(row.city),
    owner: String(row.owner_did),
    scope,
    state,
    ...(typeof row.vm_name === "string" && row.vm_name !== "" ? { vmName: row.vm_name } : {}),
    homeSeq: Math.max(0, Math.trunc(Number(row.home_seq ?? 0))),
    restorePending: Number(row.restore_pending ?? 0) !== 0,
    updatedAt: Number(row.updated_at),
  };
}

function rowToComputerExecutionLease(row: Record<string, unknown>): AgentComputerExecutionLeaseRow {
  return {
    computerKey: String(row.computer_key),
    bot: String(row.bot_id),
    jobId: String(row.job_id),
    runId: String(row.run_id),
    fence: Math.trunc(Number(row.fence ?? 1)),
    expiresAt: Number(row.expires_at),
    updatedAt: Number(row.updated_at),
  };
}

function rowToRoutine(row: Record<string, unknown>): AgentRoutineRow {
  const plugins = parsePlugins(typeof row.plugins_json === "string" ? row.plugins_json : null);
  const triggerKind: AgentRoutineTriggerKind = row.trigger_kind === "event" ? "event" : "schedule";
  return {
    id: String(row.id),
    city: String(row.city),
    owner: String(row.owner_did),
    asker: String(row.asker_did),
    bot: String(row.bot_id),
    role: parseRoleOrGeneral(row.role_id),
    name: String(row.name),
    prompt: String(row.prompt),
    enabled: Number(row.enabled) !== 0,
    triggerKind,
    ...(typeof row.schedule === "string" && row.schedule !== "" ? { schedule: row.schedule } : {}),
    ...(typeof row.timezone === "string" && row.timezone !== "" ? { timezone: row.timezone } : {}),
    ...(typeof row.event_type === "string" && row.event_type !== "" ? { eventType: row.event_type } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
    ...(typeof row.last_cursor === "string" && row.last_cursor !== "" ? { lastCursor: row.last_cursor } : {}),
    ...(typeof row.last_run_at === "number" ? { lastRunAt: Math.trunc(row.last_run_at) } : {}),
    ...(typeof row.last_status === "string" && row.last_status !== "" ? { lastStatus: row.last_status } : {}),
    ...(typeof row.last_job_id === "string" && row.last_job_id !== "" ? { lastJob: row.last_job_id } : {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function agentDbPath(root: string): string {
  return join(root, "host.sqlite");
}

function readEnvelopesMap(raw: unknown): Record<string, string> | undefined {
  const obj = asObject(raw);
  if (!obj) return undefined;
  let out: Record<string, string> | undefined;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") {
      out ??= {};
      out[k] = v;
    }
  }
  return out;
}

export class AgentStore {
  readonly root: string | undefined;
  readonly mail: MailStore;
  readonly rosters: RosterStore;
  readonly im: ImStore;
  private readonly db: DatabaseSync;
  private readonly pi: PiRuntime;
  private readonly unsubAdmission: () => void;
  private readonly changes = new EventEmitter();
  private readonly changedJobs = new Set<string>();
  private readonly changedMetaJobs = new Set<string>();

  private loadThread(id: string): LoadedThread | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select * from agent_threads where id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? rowToThread(row) : undefined;
  }

  private loadCityThreads(city: string): LoadedThread[] {
    if (!this.db.isOpen) return [];
    const rows = this.db.prepare("select * from agent_threads where city = ? order by created_at asc").all(city) as Record<
      string,
      unknown
    >[];
    return rows.map(rowToThread);
  }

  private saveThread(loaded: LoadedThread): void {
    const { job, extras, meta } = loaded;
    const nextMeta: ThreadMeta = { ...meta };
    if (job.uses !== undefined) nextMeta.uses = job.uses;
    else delete nextMeta.uses;
    if (job.soul !== undefined) nextMeta.soul = job.soul;
    else delete nextMeta.soul;
    if (job.plugins !== undefined) nextMeta.plugins = job.plugins;
    else delete nextMeta.plugins;
    if (job.pluginSchemas !== undefined) nextMeta.pluginSchemas = job.pluginSchemas;
    else delete nextMeta.pluginSchemas;
    if (job.maxSteps !== undefined) nextMeta.maxSteps = job.maxSteps;
    else delete nextMeta.maxSteps;
    if (job.explicitMaxSteps === true) nextMeta.explicitMaxSteps = true;
    else delete nextMeta.explicitMaxSteps;
    if (job.dispatch !== undefined) nextMeta.dispatch = job.dispatch;
    else delete nextMeta.dispatch;
    if (job.pending !== undefined) nextMeta.pending = job.pending;
    else delete nextMeta.pending;
    if (job.question !== undefined) nextMeta.question = job.question;
    else delete nextMeta.question;
    if (job.plan.length > 0) nextMeta.plan = job.plan;
    else delete nextMeta.plan;
    if (job.deliverables.length > 0) nextMeta.deliverables = job.deliverables;
    else delete nextMeta.deliverables;
    if (job.checkpoints.length > 0) nextMeta.checkpoints = job.checkpoints;
    else delete nextMeta.checkpoints;

    this.db
      .prepare(`
        insert into agent_threads (
          id, city, owner_did, asker_did, payer_did, bot_id, holder, cap, client_id, client_digest,
          dispatch_kind, parent_job_id, state, conversation_id, task_id, pending_task_id,
          role_id, profile_id, slot, think, reply_mode, ui_lang, model, ask,
          text, text_conv_id, text_entry_id, stop_reason, error, error_kind,
          steps_used, tokens_used, turn_start_steps, turn_start_tokens,
          capacity_attempts, retry_at, queued_routine, has_background_origin,
          input_seq, admitted_input_seq, restore_seq, recap_revision, recap_verified,
          stopped_by_user_at, created_at, updated_at, meta_json
        ) values (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?
        )
        on conflict(id) do update set
          owner_did = excluded.owner_did,
          asker_did = excluded.asker_did,
          payer_did = excluded.payer_did,
          bot_id = excluded.bot_id,
          holder = excluded.holder,
          cap = excluded.cap,
          client_id = excluded.client_id,
          client_digest = excluded.client_digest,
          dispatch_kind = excluded.dispatch_kind,
          parent_job_id = excluded.parent_job_id,
          state = excluded.state,
          conversation_id = excluded.conversation_id,
          task_id = excluded.task_id,
          pending_task_id = excluded.pending_task_id,
          role_id = excluded.role_id,
          profile_id = excluded.profile_id,
          slot = excluded.slot,
          think = excluded.think,
          reply_mode = excluded.reply_mode,
          ui_lang = excluded.ui_lang,
          model = excluded.model,
          ask = excluded.ask,
          text = excluded.text,
          text_conv_id = excluded.text_conv_id,
          text_entry_id = excluded.text_entry_id,
          stop_reason = excluded.stop_reason,
          error = excluded.error,
          error_kind = excluded.error_kind,
          steps_used = excluded.steps_used,
          tokens_used = excluded.tokens_used,
          turn_start_steps = excluded.turn_start_steps,
          turn_start_tokens = excluded.turn_start_tokens,
          capacity_attempts = excluded.capacity_attempts,
          retry_at = excluded.retry_at,
          queued_routine = excluded.queued_routine,
          has_background_origin = excluded.has_background_origin,
          input_seq = excluded.input_seq,
          admitted_input_seq = excluded.admitted_input_seq,
          restore_seq = excluded.restore_seq,
          recap_revision = excluded.recap_revision,
          recap_verified = excluded.recap_verified,
          stopped_by_user_at = excluded.stopped_by_user_at,
          updated_at = excluded.updated_at,
          meta_json = excluded.meta_json
      `)
      .run(
        job.id,
        job.city,
        job.owner,
        job.asker,
        job.payer,
        job.bot ?? null,
        job.holder ?? "",
        job.cap ?? "",
        job.clientId ?? null,
        job.clientDigest ?? null,
        job.dispatch?.kind ?? null,
        extras.parentJobId ?? null,
        job.state,
        job.conversationId ?? null,
        job.taskId ?? null,
        job.pendingTaskId ?? null,
        job.role,
        job.profile ?? null,
        job.slot,
        job.think ? 1 : 0,
        job.replyMode ?? null,
        job.uiLang ?? null,
        job.model ?? null,
        job.ask,
        job.text ?? null,
        job.textRef?.conversationId ?? null,
        job.textRef?.entryId ?? null,
        job.stopReason ?? null,
        job.error ?? null,
        extras.errorKind ?? null,
        Math.max(0, Math.trunc(job.stepsUsed)),
        Math.max(0, Math.trunc(job.tokensUsed)),
        Math.max(0, Math.trunc(job.turnStartSteps)),
        Math.max(0, Math.trunc(job.turnStartTokens)),
        Math.max(0, Math.trunc(job.capacityAttempts)),
        Math.max(0, Math.trunc(job.retryAt)),
        job.queuedRoutine ? 1 : 0,
        extras.hasBackgroundOrigin ? 1 : 0,
        Math.max(0, Math.trunc(job.inputSeq)),
        Math.max(0, Math.trunc(job.admittedInputSeq)),
        Math.max(0, Math.trunc(extras.restoreSeq)),
        Math.max(0, Math.trunc(extras.recapRevision)),
        extras.recapVerified ? 1 : 0,
        extras.stoppedByUserAt ?? null,
        Math.trunc(job.createdAt),
        Math.trunc(job.updatedAt),
        JSON.stringify(nextMeta),
      );
    this.changedMetaJobs.add(job.id);
  }

  private projectAdmission(conversation: number, { jobId, admission, owner, city, asker }: PolSessionMetaState, at?: number): void {
    if (!this.db.isOpen || !jobId || !admission?.seq) return;
    const loaded = this.loadThread(jobId);
    if (!loaded) return;
    const { job } = loaded;
    if (
      job.conversationId !== conversation ||
      job.taskId !== admission.turn ||
      job.admittedInputSeq >= admission.seq ||
      job.owner !== owner ||
      job.city !== city ||
      job.asker !== asker
    ) {
      return;
    }
    const flipRunning = at !== undefined && job.state === "queued";
    const nextJob: AgentJobRow = {
      ...job,
      admittedInputSeq: admission.seq,
      ...(flipRunning
        ? {
            state: "running",
            capacityAttempts: 0,
            retryAt: 0,
            queuedRoutine: false,
            updatedAt: at,
          }
        : {}),
    };
    if (flipRunning) {
      Reflect.deleteProperty(nextJob, "error");
      Reflect.deleteProperty(nextJob, "stopReason");
    }
    this.transaction(() => {
      this.saveThread({ ...loaded, job: nextJob });
      if (flipRunning) this.changedJobs.add(job.id);
    });
  }

  jobIds(city: string): string[] {
    if (!this.db.isOpen) return [];
    const rows = this.db.prepare("select id from agent_threads where city = ? order by created_at asc").all(city) as Array<{
      id?: unknown;
    }>;
    return rows.map((row) => String(row.id));
  }

  onJobState(city: string, handler: (job: AgentJobRow) => void) {
    const key = "state:" + city;
    this.pi.events.on(key, handler);
    return () => this.pi.events.off(key, handler);
  }

  private readonly changedRoutines = new Set<string>();

  onRoutinesChanged(city: string, refresh: () => void) {
    const key = "routines:" + city;
    this.changes.on(key, refresh);
    return () => this.changes.off(key, refresh);
  }

  get runtime() {
    return this.pi.runtime;
  }

  async openDurableStorage(): Promise<PiStorage> {
    return this.pi.storage;
  }

  async persist(): Promise<void> {}

  async homeConversation(id: string): Promise<ConversationId | undefined> {
    const conv = this.peekJob(id)?.conversationId;
    return conv !== undefined ? (conv as ConversationId) : undefined;
  }

  async ensureHomeConversation(id: string, now = Date.now()): Promise<ConversationId | undefined> {
    const job = this.getJob(id);
    if (!job) return undefined;
    if (job.conversationId !== undefined) return job.conversationId as ConversationId;
    const conv = await this.runtime.harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        init: async (tx, convId) => {
          const meta = await tx.doc(PolSessionMetaDoc, convId);
          meta.jobId = job.id;
          meta.city = job.city;
          meta.asker = job.asker;
          meta.owner = job.owner;
          meta.payer = job.payer;
          if (job.bot !== undefined) meta.bot = job.bot;
          if (job.holder !== undefined) meta.holder = job.holder;
          if (job.cap !== undefined) meta.cap = job.cap;
        },
      },
      BACKGROUND_CONTEXT,
    );
    const convNum = Number(conv.id);
    this.bindConversation(job.id, convNum, now);
    return conv.id;
  }

  private async jobConversationId(jobId: string): Promise<ConversationId | undefined> {
    const job = this.getJob(jobId);
    if (!job) return undefined;
    const id = job.conversationId;
    return id !== undefined ? (id as ConversationId) : undefined;
  }

  private async readTurnEnvelopes(convId: ConversationId | undefined): Promise<Record<string, string> | undefined> {
    if (convId === undefined) return undefined;
    const meta = await this.runtime.harness.snapshot(PolSessionMetaDoc, convId, BACKGROUND_CONTEXT);
    return readEnvelopesMap(meta?.envelopes);
  }

  async getTurnEnvelope(jobId: string, userIndex: number): Promise<string | undefined> {
    const convId = await this.jobConversationId(jobId);
    const saved = await this.readTurnEnvelopes(convId);
    return saved?.[String(userIndex)];
  }

  async sealTurnEnvelope(jobId: string, userIndex: number, computeSuffix: () => string): Promise<string> {
    if (!Number.isSafeInteger(userIndex) || userIndex < 0) throw new RangeError("userIndex must be a non-negative safe integer.");
    const job = this.getJob(jobId);
    if (!job) return computeSuffix();
    const convNum = await this.ensureHomeConversation(jobId, job.updatedAt);
    const convId = convNum !== undefined ? (convNum as ConversationId) : undefined;
    const key = String(userIndex);
    const existing = (await this.readTurnEnvelopes(convId))?.[key];
    if (existing !== undefined) return existing;
    const suffix = computeSuffix();
    if (convId === undefined) return suffix;
    let sealed = suffix;
    await this.runtime.harness.commit(async (tx) => {
      const meta = await tx.doc(PolSessionMetaDoc, convId);
      if (!meta.jobId) {
        meta.jobId = job.id;
        meta.city = job.city;
        meta.asker = job.asker;
        meta.owner = job.owner;
      }
      meta.envelopes ??= {};
      meta.envelopes[key] ??= suffix;
      sealed = meta.envelopes[key];
    }, BACKGROUND_CONTEXT);
    return sealed;
  }

  async applyTurnEnvelopes<T extends { readonly role: string; readonly content: string }>(
    jobId: string,
    messages: readonly T[],
    computeCurrentSuffix: () => string,
  ): Promise<T[]> {
    const isUser = (message: T) => message.role === "user" && !isSyntheticToolImageMessage(message);
    const last = messages.findLastIndex(isUser);
    if (last < 0) return [...messages];
    const latest = await this.sealTurnEnvelope(jobId, last, computeCurrentSuffix);
    const convId = await this.jobConversationId(jobId);
    const saved = await this.readTurnEnvelopes(convId);
    return messages.map((message, index) => {
      if (!isUser(message)) return message;
      const suffix = index === last ? latest : saved?.[String(index)];
      return suffix ? { ...message, content: message.content + suffix } : message;
    });
  }

  async clearTurnEnvelopes(jobId: string): Promise<number> {
    const convId = await this.jobConversationId(jobId);
    if (convId === undefined) return 0;
    const cleared = new Set<string>();
    await this.runtime.harness.commit(async (tx) => {
      const meta = await tx.doc(PolSessionMetaDoc, convId);
      if (meta.envelopes) {
        for (const k of Object.keys(meta.envelopes)) cleared.add(k);
        delete meta.envelopes;
      }
    }, BACKGROUND_CONTEXT);
    return cleared.size;
  }

  async resolveJobText(job: Readonly<AgentJobRow>): Promise<string | undefined> {
    if (job.text !== undefined) return job.text;
    const ref = job.textRef;
    if (!ref) return undefined;
    const storage = await this.openDurableStorage();
    const convId = ref.conversationId as ConversationId;
    const record = await storage.findDocument(
      { kind: PolSessionMetaDoc.definition.kind, scope: { kind: "conversation", conversationId: convId } },
      "current",
      BACKGROUND_CONTEXT,
    );
    const meta = record && (await storage.document(record.id, "current", BACKGROUND_CONTEXT))?.value;
    if (!meta || meta.jobId !== job.id || meta.city !== job.city || meta.owner !== job.owner) {
      throw new SvcFailure("deny", "Conversation unavailable.");
    }
    const entry = (await storage.entry(convId, ref.entryId as EntryId, BACKGROUND_CONTEXT))?.entry;
    const message = entry?.model?.[0];
    if (!entry || !AssistantEntry.is(entry) || message?.role !== "assistant") {
      throw new SvcFailure("none", "Assistant reply unavailable.");
    }
    return extractAssistantText(message);
  }

  recordShownReply(jobId: string, text: string): void {
    if (!this.db.isOpen) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      loaded.meta.latestReply = trimmed.slice(0, 4000);
      this.saveThread(loaded);
    });
  }

  ownerRequest(jobId: string): string {
    const loaded = this.loadThread(jobId);
    if (!loaded) return "";
    const joined = loaded.meta.ownerRequestParts?.join("\n\n");
    return joined || loaded.job.ask;
  }

  currentTurnSummary(jobId: string): { readonly ask: string; readonly deliverableIds: readonly string[] } {
    const loaded = this.loadThread(jobId);
    if (!loaded) return { ask: "", deliverableIds: [] };
    return {
      ask: loaded.meta.turnAsk ?? loaded.job.ask,
      deliverableIds: loaded.meta.turnDeliverableIds ?? loaded.job.deliverables.map((d) => d.id),
    };
  }

  recordMintedCid(jobId: string, cid: string): void {
    if (!this.db.isOpen || !cid) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      const existing = loaded.meta.mintedCids ?? [];
      if (existing.includes(cid)) return;
      loaded.meta.mintedCids = [...existing.slice(-255), cid];
      this.saveThread(loaded);
    });
  }

  hasMintedCid(jobId: string, cid: string): boolean {
    if (!this.db.isOpen || !cid) return false;
    return this.loadThread(jobId)?.meta.mintedCids?.includes(cid) === true;
  }

  private async resolveDraftAttemptRecords(
    job: Readonly<AgentJobRow>,
    records: readonly DraftAttemptRecord[],
  ): Promise<ResolvedDraftAttempt[]> {
    if (records.length === 0) return [];
    const storage = await this.openDurableStorage();
    const verifiedConvs = new Set<number>();
    const verifyConv = async (convNum: number): Promise<void> => {
      if (verifiedConvs.has(convNum)) return;
      const convId = convNum as ConversationId;
      const record = await storage.findDocument(
        { kind: PolSessionMetaDoc.definition.kind, scope: { kind: "conversation", conversationId: convId } },
        "current",
        BACKGROUND_CONTEXT,
      );
      const meta = record && (await storage.document(record.id, "current", BACKGROUND_CONTEXT))?.value;
      if (!meta || meta.jobId !== job.id || meta.city !== job.city || meta.owner !== job.owner) {
        throw new SvcFailure("deny", "Conversation unavailable.");
      }
      verifiedConvs.add(convNum);
    };
    const out: ResolvedDraftAttempt[] = [];
    for (const rec of records) {
      let inputKind = rec.inputKind;
      let title = rec.title;
      let body = rec.body;
      let isError = rec.isError;
      let resultError = rec.resultError;
      if (rec.durableConversation !== undefined && rec.callEntryId !== undefined) {
        await verifyConv(rec.durableConversation);
        const entry = (await storage.entry(rec.durableConversation as ConversationId, rec.callEntryId as EntryId, BACKGROUND_CONTEXT))
          ?.entry;
        const msg = entry?.model?.[0];
        if (!entry || !AssistantEntry.is(entry) || msg?.role !== "assistant") continue;
        const call = msg.content.find(
          (part) =>
            part.type === "toolCall" && part.id === rec.callId && (part.name === "deliver_draft" || part.name === "pol_deliver_draft"),
        );
        if (call?.type !== "toolCall") continue;
        const args = asObject(call.arguments);
        if (typeof args?.kind === "string") inputKind = args.kind;
        if (typeof args?.title === "string") title = args.title;
        if (args?.body !== undefined) body = args.body;
      }
      if (rec.durableConversation !== undefined && rec.resultEntryId !== undefined) {
        await verifyConv(rec.durableConversation);
        const resEntry = (await storage.entry(rec.durableConversation as ConversationId, rec.resultEntryId as EntryId, BACKGROUND_CONTEXT))
          ?.entry;
        const resMsg = resEntry?.model?.[0];
        if (resEntry && ToolResultEntry.is(resEntry) && resMsg?.role === "toolResult" && resMsg.toolCallId === rec.callId) {
          isError = Boolean(resMsg.isError);
          const payload = asObject(readToolResultPayloadFromEntry(resEntry));
          if (typeof payload?.error === "string") resultError = payload.error;
        }
      }
      out.push({
        seq: rec.seq,
        callId: rec.callId,
        ...(inputKind !== undefined ? { inputKind } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(body !== undefined ? { body } : {}),
        ...(isError !== undefined ? { isError } : {}),
        ...(resultError !== undefined ? { resultError } : {}),
      });
    }
    return out;
  }

  async draftAttempts(jobId: string): Promise<ResolvedDraftAttempt[]> {
    const loaded = this.loadThread(jobId);
    if (!loaded || !loaded.meta.draftAttempts?.length) return [];
    return this.resolveDraftAttemptRecords(loaded.job, loaded.meta.draftAttempts);
  }

  recordDraftAttempt(jobId: string, attempt: Omit<DraftAttemptRecord, "seq"> & { readonly seq?: number }): DraftAttemptRecord | undefined {
    if (!this.db.isOpen) return undefined;
    return this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return undefined;
      const nextSeq = attempt.seq ?? (loaded.meta.draftAttemptSeq ?? 0) + 1;
      const record: DraftAttemptRecord = { ...attempt, seq: nextSeq };
      const existing = loaded.meta.draftAttempts ?? [];
      const filtered = existing.filter((item) => item.callId !== record.callId);
      loaded.meta.draftAttempts = [...filtered.slice(-31), record];
      loaded.meta.draftAttemptSeq = Math.max(loaded.meta.draftAttemptSeq ?? 0, nextSeq);
      this.saveThread(loaded);
      return record;
    });
  }

  recordDraftAttemptResult(
    jobId: string,
    callId: string,
    update: {
      readonly durableConversation?: number;
      readonly resultEntryId?: number;
      readonly isError?: boolean;
      readonly resultError?: string;
    },
  ): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded?.meta.draftAttempts?.length) return;
      const index = loaded.meta.draftAttempts.findLastIndex((item) => item.callId === callId);
      if (index < 0) return;
      const prev = loaded.meta.draftAttempts[index]!;
      loaded.meta.draftAttempts[index] = {
        ...prev,
        ...(update.durableConversation !== undefined ? { durableConversation: update.durableConversation } : {}),
        ...(update.resultEntryId !== undefined ? { resultEntryId: update.resultEntryId } : {}),
        ...(update.isError !== undefined ? { isError: update.isError } : {}),
        ...(update.resultError !== undefined ? { resultError: update.resultError } : {}),
      };
      this.saveThread(loaded);
    });
  }

  emitJobMetaChange(jobId: string): void {
    this.pi.events.emit("meta:" + jobId);
  }

  onJobMetaChange(jobId: string, fn: () => void): () => void {
    const key = "meta:" + jobId;
    const watch = this.runtime.harness.observeCommits({
      advance: ({ changes }) => {
        if (
          changes.some(
            (change) =>
              change.type === "document" &&
              change.kind === "change" &&
              change.record.kind === PolSessionMetaDoc.definition.kind &&
              change.value.jobId === jobId,
          )
        ) {
          fn();
        }
      },
      end: () => {},
    });
    this.pi.events.on(key, fn);
    return () => {
      watch.detach();
      this.pi.events.off(key, fn);
    };
  }

  private static readonly inFlightMigrations = new Map<string, Promise<void>>();

  static async open(dbPath: string): Promise<AgentStore> {
    const root = dbPath === ":memory:" ? undefined : dirname(dbPath);
    if (root) mkdirSync(root, { recursive: true });
    const db = new DatabaseSync(dbPath);
    let pool: PiRuntime | undefined;
    try {
      if (root) db.exec("pragma journal_mode = WAL;");
      db.exec("pragma busy_timeout = 5000;");
      db.exec(SCHEMA);
      const opened = await PiRuntime.open(root);
      pool = opened.pool;
      const store = new AgentStore(root, db, pool);
      await store.ensureDurableThreadsMigrated(dbPath);
      if (opened.freshlyOpened) {
        const activeRows = db
          .prepare(
            "select * from agent_threads where state in ('queued', 'running') and conversation_id is not null and task_id is not null order by updated_at asc",
          )
          .all() as Record<string, unknown>[];
        if (activeRows.length > 0) {
          const probes: ActiveThreadProbe[] = activeRows.map((row) => {
            const loaded = rowToThread(row);
            return {
              id: loaded.job.id,
              city: loaded.job.city,
              owner: loaded.job.owner,
              asker: loaded.job.asker,
              ...(loaded.job.holder !== undefined ? { holder: loaded.job.holder } : {}),
              ...(loaded.job.cap !== undefined ? { cap: loaded.job.cap } : {}),
              state: loaded.job.state,
              ...(loaded.job.taskId !== undefined ? { taskId: loaded.job.taskId } : {}),
              ...(loaded.job.conversationId !== undefined ? { conversationId: loaded.job.conversationId } : {}),
              retryAt: loaded.job.retryAt,
              capacityAttempts: loaded.job.capacityAttempts,
              turnInputs: (loaded.meta.turnInputs ?? []).map((item) => ({
                seq: item.seq,
                kind: item.kind,
                ...(item.requestId !== undefined ? { requestId: item.requestId } : {}),
              })),
            };
          });
          await pool.inspectActive(probes, (convId, meta, at) => store.projectAdmission(convId, meta, at));
        }
      }
      return store;
    } catch (error) {
      await pool?.release();
      db.close();
      throw error;
    }
  }

  private constructor(root: string | undefined, db: DatabaseSync, pi: PiRuntime) {
    this.root = root;
    this.db = db;
    this.pi = pi;
    this.unsubAdmission = pi.onAdmission((convId, meta, at) => this.projectAdmission(convId, meta, at));
    const imColumns = this.db.prepare("pragma table_info(agent_im_channels)").all();
    if (!imColumns.some((column) => column.name === "inline_approval")) {
      this.db.exec("alter table agent_im_channels add column inline_approval integer not null default 1");
    }
    if (!imColumns.some((column) => column.name === "notify")) {
      this.db.exec("alter table agent_im_channels add column notify text not null default 'review'");
    }
    if (!imColumns.some((column) => column.name === "routed_bots")) {
      this.db.exec("alter table agent_im_channels add column routed_bots text not null default '[]'");
    }
    const botHeadColumns = this.db.prepare("pragma table_info(agent_bot_heads)").all();
    if (!botHeadColumns.some((column) => column.name === "has_head")) {
      this.db.exec("alter table agent_bot_heads add column has_head integer not null default 1");
    }
    if (!botHeadColumns.some((column) => column.name === "memory_revision")) {
      this.db.exec("alter table agent_bot_heads add column memory_revision integer not null default 0");
    }
    const skillColumns = this.db.prepare("pragma table_info(agent_bot_skills)").all();
    if (!skillColumns.some((column) => column.name === "previous")) {
      this.db.exec("alter table agent_bot_skills add column previous text");
    }
    if (!skillColumns.some((column) => column.name === "origin")) {
      this.db.exec("alter table agent_bot_skills add column origin text not null default 'owner'");
    }
    if (!skillColumns.some((column) => column.name === "steps_json")) {
      this.db.exec("alter table agent_bot_skills add column steps_json text");
    }
    const docColumns = this.db.prepare("pragma table_info(agent_memory_docs)").all();
    if (!docColumns.some((column) => column.name === "scope")) {
      this.db.exec(`
        drop table if exists agent_memory_docs;
        create table agent_memory_docs (
          city       text not null,
          owner_did  text not null,
          scope      text not null,
          bot_id     text not null,
          markdown   text not null,
          meta_json  text not null default '[]',
          revision   integer not null default 1,
          updated_at integer not null,
          primary key (city, owner_did, scope, bot_id)
        ) strict;
      `);
    } else if (!docColumns.some((column) => column.name === "meta_json")) {
      this.db.exec("alter table agent_memory_docs add column meta_json text not null default '[]'");
    }
    const receiptColumns = this.db.prepare("pragma table_info(agent_receipts)").all();
    const hasHolderPk =
      receiptColumns.some((column) => column.name === "holder" && Number(column.pk ?? 0) > 0) &&
      receiptColumns.some((column) => column.name === "cap" && Number(column.pk ?? 0) > 0);
    if (!hasHolderPk) {
      const hasHolderCol = receiptColumns.some((column) => column.name === "holder");
      const hasCapCol = receiptColumns.some((column) => column.name === "cap");
      const holderExpr = hasHolderCol ? "coalesce(holder, '')" : "''";
      const capExpr = hasCapCol ? "coalesce(cap, '')" : "''";
      this.db.exec("begin immediate");
      try {
        this.db.exec(`
          create table agent_receipts_v2 (
            city          text not null,
            asker         text not null,
            holder        text not null default '',
            cap           text not null default '',
            request_id    text not null,
            operation     text not null,
            payload_hash  text not null,
            job_id        text,
            event_seq     integer,
            restored_seq  integer,
            response_json text not null,
            created_at    integer not null,
            primary key (city, asker, holder, cap, request_id)
          ) strict;
          insert into agent_receipts_v2 (
            city, asker, holder, cap, request_id, operation, payload_hash, job_id, event_seq, restored_seq, response_json, created_at
          )
          select
            city, asker, ${holderExpr}, ${capExpr}, request_id, operation, payload_hash, job_id, event_seq, restored_seq, response_json, created_at
          from agent_receipts;
          drop table agent_receipts;
          alter table agent_receipts_v2 rename to agent_receipts;
          create index if not exists agent_receipts_created on agent_receipts(created_at);
          create index if not exists agent_receipts_job on agent_receipts(city, job_id);
        `);
        this.db.exec("commit");
      } catch (err) {
        if (this.db.isTransaction) this.db.exec("rollback");
        throw err;
      }
    }
    const postReceiptColumns = this.db.prepare("pragma table_info(agent_receipts)").all();
    if (!postReceiptColumns.some((column) => column.name === "entry_id")) {
      this.db.exec("alter table agent_receipts add column entry_id integer");
    }
    this.db.exec("update agent_city_passes set secret_hex = '' where secret_hex != ''");
    this.db.exec(`
      drop trigger if exists agent_turn_taints_job_removed;
      drop trigger if exists agent_reflections_drop;
      drop trigger if exists agent_reflections_paused_on_insert;
      drop trigger if exists agent_reflections_pause;
      drop trigger if exists agent_reflections_owner_delete;
      drop trigger if exists agent_reflections_owner_update;
      drop trigger if exists agent_reflections_exclude_delete;
      drop trigger if exists agent_reflections_exclude_update;
      drop trigger if exists agent_observation_job_removed;
      drop trigger if exists agent_observation_evidence;
      drop trigger if exists agent_observation_projects_removed;
      drop trigger if exists agent_observation_projects;
      drop trigger if exists agent_observation_delete;
      drop trigger if exists agent_observation_update;
      drop table if exists agent_turn_taints;
      drop table if exists agent_handoffs;
      drop table if exists agent_manuscript_parts;
      drop table if exists agent_manuscript_writes;
      drop table if exists agent_manuscripts;
      drop table if exists agent_reflection_exclusions;
      drop table if exists agent_reflections;
      drop table if exists agent_review_clock;
      drop table if exists agent_observation_turns;
      drop table if exists agent_observation_revisions;
      drop table if exists agent_observations;
      drop table if exists agent_scratchpad_items;
      drop table if exists agent_memory_revisions;
      drop table if exists agent_memory_heads;
      drop table if exists agent_shared_memory_docs;
      drop table if exists agent_shared_memories;
      drop table if exists agent_memory_archives;
      drop index if exists agent_studies_pending;
      drop table if exists agent_studies;
    `);

    this.mail = new MailStore(this.db);
    this.rosters = new RosterStore(this.db, this);
    this.im = new ImStore(this.db, this);
    this.migratePersonalPrimaryBot();
    this.migrateLegacyMemories();
  }

  private hasMigration(name: string): boolean {
    if (!this.db.isOpen) return false;
    return Boolean(this.db.prepare("select 1 from agent_migrations where name = ?").get(name));
  }

  private async ensureDurableThreadsMigrated(migrationKey: string): Promise<void> {
    if (!this.root || this.hasMigration(PI_THREADS_MIGRATION_V1)) return;
    const inflight = AgentStore.inFlightMigrations.get(migrationKey);
    if (inflight) {
      await inflight;
      return;
    }
    const task = this.runDurableThreadsMigration();
    AgentStore.inFlightMigrations.set(migrationKey, task);
    try {
      await task;
    } finally {
      if (AgentStore.inFlightMigrations.get(migrationKey) === task) {
        AgentStore.inFlightMigrations.delete(migrationKey);
      }
    }
  }

  private async runDurableThreadsMigration(): Promise<void> {
    if (this.hasMigration(PI_THREADS_MIGRATION_V1)) return;
    const existingRows = this.db.prepare("select id from agent_threads").all() as Array<{ id?: unknown }>;
    const existingIds = new Set<string>(existingRows.map((row) => String(row.id ?? "")).filter(Boolean));
    const batch = await collectDurableThreadsMigration(this.pi.storage, existingIds);
    await syncMigratedSessionEnvelopes(this.pi.runtime.harness, batch.threads);
    if (batch.hasLegacyJobDocs && !batch.threads.some((t) => t.envelopes && t.loaded.job.conversationId !== undefined)) {
      for (const { record } of (await this.pi.runtime.harness.inspect(BACKGROUND_CONTEXT)).tasks) {
        if (record.kind === "pol.city-work") {
          await this.pi.runtime.harness.abortTask(record.id, BACKGROUND_CONTEXT).catch(() => undefined);
        }
      }
    }
    if (!this.db.isOpen || this.hasMigration(PI_THREADS_MIGRATION_V1)) return;
    const now = Date.now();
    this.transaction(() => {
      if (this.hasMigration(PI_THREADS_MIGRATION_V1)) return;
      const checkThread = this.db.prepare("select 1 from agent_threads where id = ?");
      const insertClient = this.db.prepare(
        `insert or ignore into agent_thread_clients (city, asker_did, holder, cap, client_id, job_id, digest, created_at)
         values (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertReset = this.db.prepare("insert or ignore into agent_history_reset (city, exclude_event_decks) values (?, 0)");
      for (const item of batch.threads) {
        if (checkThread.get(item.loaded.job.id)) continue;
        this.saveThread(item.loaded);
        for (const alias of item.clients) {
          insertClient.run(alias.city, alias.asker, alias.holder, alias.cap, alias.clientId, alias.jobId, alias.digest, alias.createdAt);
        }
        if (item.markHistoryResetCity) {
          insertReset.run(item.markHistoryResetCity);
        }
      }
      if (batch.threads.length > 0) {
        this.migratePersonalPrimaryBot();
      }
      this.db.prepare("insert or ignore into agent_migrations (name, completed_at) values (?, ?)").run(PI_THREADS_MIGRATION_V1, now);
    });
  }

  private migratePersonalPrimaryBot(): void {
    const mailBinding = (
      city: string,
      owner: string,
      state: string | undefined,
      builtinId: "pol" | "demos",
      builtinName: "Pol" | "Demos",
      bot?: string,
    ): string | undefined => {
      if (!state) return undefined;
      const roster = parseAssistantRoster(state);
      if (!roster?.main) return undefined;
      const profile = (id: string) => {
        const entry = roster.bots.find((item) => item.id === id);
        if (entry?.removed || (!entry && id !== builtinId)) return undefined;
        return { id, name: entry?.name ?? builtinName, prompt: entry?.prompt ?? "" };
      };
      const main = profile(roster.main);
      const assigned = bot ? profile(bot) : main;
      return main && assigned ? hashCommandInput({ city, owner, main, assigned }) : undefined;
    };

    this.transaction(() => {
      const oldRosterByScope = new Map<string, string>();
      const newRosterByScope = new Map<string, string>();
      const rosterRows = this.db
        .prepare("select city, owner_did, revision, state from agent_rosters where owner_did != city")
        .all() as Array<{ city: string; owner_did: string; revision: string; state: string }>;
      const updateRoster = this.db.prepare("update agent_rosters set revision = ?, state = ? where city = ? and owner_did = ?");
      for (const row of rosterRows) {
        if (!row.state) continue;
        const scopeKey = `${row.city}\0${row.owner_did}`;
        oldRosterByScope.set(scopeKey, row.state);
        newRosterByScope.set(scopeKey, row.state);
        const parsed = parseAssistantRoster(row.state);
        if (!parsed) continue;
        const polBot = parsed.bots.find((b) => b.id === "pol");
        const demosBot = parsed.bots.find((b) => b.id === "demos");
        const hasGroupPol = Object.hasOwn(parsed.groups, "pol");
        if (!polBot && parsed.main !== "pol" && !hasGroupPol) continue;

        let nextBots = [...parsed.bots];
        if (polBot && !demosBot) {
          nextBots = nextBots.map((b) => (b.id === "pol" ? { ...b, id: "demos", name: b.name === "Pol" ? "Demos" : b.name } : b));
        } else if (polBot && demosBot) {
          if (demosBot.removed && !polBot.removed) {
            nextBots = nextBots
              .filter((b) => b.id !== "pol")
              .map((b) => (b.id === "demos" ? { ...polBot, id: "demos", name: polBot.name === "Pol" ? "Demos" : polBot.name } : b));
          } else {
            nextBots = nextBots.filter((b) => b.id !== "pol");
          }
        }
        const nextGroups = { ...parsed.groups };
        if (hasGroupPol) {
          if (!Object.hasOwn(nextGroups, "demos") && nextGroups.pol) {
            nextGroups.demos = nextGroups.pol;
          }
          delete nextGroups.pol;
        }
        const nextMain = parsed.main === "pol" ? "demos" : parsed.main;
        const nextState = JSON.stringify({ bots: nextBots, main: nextMain, groups: nextGroups });
        if (nextState !== row.state && parseAssistantRoster(nextState)) {
          updateRoster.run(row.revision, nextState, row.city, row.owner_did);
          newRosterByScope.set(scopeKey, nextState);
        }
      }

      const polHeads = this.db.prepare("select * from agent_bot_heads where owner_did != city and bot_id = 'pol'").all() as Record<
        string,
        unknown
      >[];
      const findDemosHead = this.db.prepare("select * from agent_bot_heads where city = ? and owner_did = ? and bot_id = 'demos'");
      const renameHead = this.db.prepare("update agent_bot_heads set bot_id = 'demos' where city = ? and owner_did = ? and bot_id = 'pol'");
      const mergeHead = this.db.prepare(`
        update agent_bot_heads set
          has_head = ?,
          memory_revision = ?,
          home_job_id = ?,
          soul_text = ?,
          latest_ckpt_job_id = ?,
          latest_ckpt_seq = ?,
          latest_ckpt_bytes = ?,
          unread_count = ?,
          last_summary = ?,
          updated_at = ?
        where city = ? and owner_did = ? and bot_id = 'demos'
      `);
      const deletePolHead = this.db.prepare("delete from agent_bot_heads where city = ? and owner_did = ? and bot_id = 'pol'");
      for (const polHead of polHeads) {
        const city = String(polHead.city);
        const owner = String(polHead.owner_did);
        const demosHead = findDemosHead.get(city, owner) as Record<string, unknown> | undefined;
        if (!demosHead) {
          renameHead.run(city, owner);
          continue;
        }
        const preferDemos =
          Number(demosHead.has_head ?? 0) === 1 &&
          Number(demosHead.updated_at ?? 0) >= Number(polHead.updated_at ?? 0) &&
          (demosHead.home_job_id != null || polHead.home_job_id == null);
        const primary = preferDemos ? demosHead : polHead;
        const secondary = preferDemos ? polHead : demosHead;
        mergeHead.run(
          Math.max(Number(demosHead.has_head ?? 0), Number(polHead.has_head ?? 0)),
          Math.max(Number(demosHead.memory_revision ?? 0), Number(polHead.memory_revision ?? 0)),
          (primary.home_job_id ?? secondary.home_job_id ?? null) as string | null,
          (primary.soul_text ?? secondary.soul_text ?? null) as string | null,
          (primary.latest_ckpt_job_id ?? secondary.latest_ckpt_job_id ?? null) as string | null,
          (primary.latest_ckpt_seq ?? secondary.latest_ckpt_seq ?? null) as number | null,
          (primary.latest_ckpt_bytes ?? secondary.latest_ckpt_bytes ?? null) as number | null,
          Number(demosHead.unread_count ?? 0) + Number(polHead.unread_count ?? 0),
          (primary.last_summary ?? secondary.last_summary ?? null) as string | null,
          Math.max(Number(demosHead.updated_at ?? 0), Number(polHead.updated_at ?? 0)),
          city,
          owner,
        );
        deletePolHead.run(city, owner);
      }

      const hasLegacyMemories = Boolean(
        this.db.prepare("select 1 from sqlite_master where type = 'table' and name = 'agent_memories'").get(),
      );
      if (hasLegacyMemories) {
        const memoryColumns = this.db.prepare("pragma table_info(agent_memories)").all();
        for (const name of ["skill_json", "origin", "kind", "confirmed_in", "ends_on"]) {
          if (!memoryColumns.some((column) => column.name === name)) {
            this.db.exec(`alter table agent_memories add column ${name} text`);
          }
        }
        this.db.exec(`
          delete from agent_memories
          where owner_did != city and bot_id = 'pol'
            and exists (
              select 1 from agent_memories d
              where d.city = agent_memories.city
                and d.owner_did = agent_memories.owner_did
                and d.bot_id = 'demos'
                and d.id = agent_memories.id
                and d.updated_at >= agent_memories.updated_at
            );
          insert or replace into agent_memories (
            city, owner_did, bot_id, id, topic, text, ends_on, skill_json, confirmed_in, origin, kind, updated_at
          )
          select city, owner_did, 'demos', id, topic, text, ends_on, skill_json, confirmed_in, origin, kind, updated_at
          from agent_memories
          where owner_did != city and bot_id = 'pol';
          delete from agent_memories where owner_did != city and bot_id = 'pol';
        `);
      }

      const polMemoryDocs = this.db
        .prepare("select * from agent_memory_docs where owner_did != city and scope = 'bot' and bot_id = 'pol'")
        .all() as Record<string, unknown>[];
      for (const polDoc of polMemoryDocs) {
        const city = String(polDoc.city);
        const owner = String(polDoc.owner_did);
        const demosDoc = this.db
          .prepare("select * from agent_memory_docs where city = ? and owner_did = ? and scope = 'bot' and bot_id = 'demos'")
          .get(city, owner) as Record<string, unknown> | undefined;
        if (!demosDoc || isEmptyMemoryMarkdown(String(demosDoc.markdown ?? ""))) {
          this.db
            .prepare("delete from agent_memory_docs where city = ? and owner_did = ? and scope = 'bot' and bot_id = 'demos'")
            .run(city, owner);
          this.db
            .prepare("update agent_memory_docs set bot_id = 'demos' where city = ? and owner_did = ? and scope = 'bot' and bot_id = 'pol'")
            .run(city, owner);
          continue;
        }
        const polEntries = this.parseStoredDocEntries(polDoc, city, owner, "demos");
        const demosEntries = this.parseStoredDocEntries(demosDoc, city, owner, "demos");
        const merged = this.mergeMemoryEntryLists(polEntries, demosEntries);
        const markdown = renderMemoryMarkdown(merged, "# MEMORY.md", EMPTY_MEMORY_MARKDOWN);
        const revision = Math.max(Number(polDoc.revision ?? 1), Number(demosDoc.revision ?? 1)) + 1;
        const updatedAt = Math.max(Number(polDoc.updated_at ?? 0), Number(demosDoc.updated_at ?? 0));
        this.db
          .prepare(
            "update agent_memory_docs set markdown = ?, meta_json = ?, revision = ?, updated_at = ? where city = ? and owner_did = ? and scope = 'bot' and bot_id = 'demos'",
          )
          .run(markdown, serializeDocMetaRows(merged), revision, updatedAt, city, owner);
        this.db
          .prepare("delete from agent_memory_docs where city = ? and owner_did = ? and scope = 'bot' and bot_id = 'pol'")
          .run(city, owner);
      }

      this.db.exec(`
        delete from agent_bot_skills
        where owner_did != city and bot_id = 'pol'
          and exists (
            select 1 from agent_bot_skills d
            where d.city = agent_bot_skills.city
              and d.owner_did = agent_bot_skills.owner_did
              and d.bot_id = 'demos'
              and d.slug = agent_bot_skills.slug
              and d.updated_at >= agent_bot_skills.updated_at
          );
        insert or replace into agent_bot_skills (
          city, owner_did, bot_id, slug, name, description, content, origin, steps_json, updated_at, previous
        )
        select city, owner_did, 'demos', slug, name, description, content, origin, steps_json, updated_at, previous
        from agent_bot_skills
        where owner_did != city and bot_id = 'pol';
        delete from agent_bot_skills where owner_did != city and bot_id = 'pol';

        update agent_routines set bot_id = 'demos' where owner_did != city and bot_id = 'pol';

        delete from agent_computer_execution_leases
        where bot_id = 'pol'
          and exists (
            select 1 from agent_computer_execution_leases d
            where d.computer_key = agent_computer_execution_leases.computer_key and d.bot_id = 'demos'
          )
          and not exists (
            select 1 from agent_computers c
            where c.computer_key = agent_computer_execution_leases.computer_key and c.owner_did = c.city
          );
        update agent_computer_execution_leases set bot_id = 'demos'
        where bot_id = 'pol'
          and not exists (
            select 1 from agent_computers c
            where c.computer_key = agent_computer_execution_leases.computer_key and c.owner_did = c.city
          );

        delete from agent_bot_team_seeds
        where owner_did != city and bot_id = 'pol'
          and exists (
            select 1 from agent_bot_team_seeds d
            where d.city = agent_bot_team_seeds.city and d.owner_did = agent_bot_team_seeds.owner_did and d.bot_id = 'demos'
          );
        update agent_bot_team_seeds set bot_id = 'demos' where owner_did != city and bot_id = 'pol';
      `);

      this.im.migratePersonalPrimaryBot();

      const mailRows = this.db.prepare("select city, id, body from agent_mail").all() as Array<{ city: string; id: string; body: string }>;
      const updateMail = this.db.prepare("update agent_mail set body = ? where city = ? and id = ?");
      for (const row of mailRows) {
        try {
          const parsed = JSON.parse(row.body) as Record<string, unknown>;
          if (!parsed || typeof parsed !== "object") continue;
          const from = typeof parsed.from === "string" ? parsed.from : "";
          const to = typeof parsed.to === "string" ? parsed.to : "";
          const rawBot = typeof parsed.bot === "string" ? parsed.bot : "";
          const nextBot = rawBot === "pol" ? "demos" : rawBot;
          let nextOrigin = parsed.origin;
          const fromScope = `${row.city}\0${from}`;
          if (from && oldRosterByScope.get(fromScope) !== newRosterByScope.get(fromScope)) {
            const oldOrigin = mailBinding(row.city, from, oldRosterByScope.get(fromScope), "pol", "Pol");
            if (oldOrigin && parsed.origin === oldOrigin) {
              nextOrigin = mailBinding(row.city, from, newRosterByScope.get(fromScope), "demos", "Demos") ?? parsed.origin;
            }
          }
          let nextTarget = parsed.target;
          const toScope = `${row.city}\0${to}`;
          if (to && (oldRosterByScope.get(toScope) !== newRosterByScope.get(toScope) || rawBot === "pol")) {
            const oldTarget = mailBinding(row.city, to, oldRosterByScope.get(toScope), "pol", "Pol", rawBot || undefined);
            if (oldTarget && parsed.target === oldTarget) {
              nextTarget =
                mailBinding(row.city, to, newRosterByScope.get(toScope), "demos", "Demos", nextBot || undefined) ?? parsed.target;
            }
          }
          let nextDigest = parsed.digest;
          if (
            rawBot === "pol" &&
            typeof parsed.kind === "string" &&
            typeof parsed.text === "string" &&
            parsed.digest === hashCommandInput({ to, kind: parsed.kind, text: parsed.text, bot: "pol" })
          ) {
            nextDigest = hashCommandInput({ to, kind: parsed.kind, text: parsed.text, bot: "demos" });
          }
          if (nextBot !== rawBot || nextOrigin !== parsed.origin || nextTarget !== parsed.target || nextDigest !== parsed.digest) {
            updateMail.run(
              JSON.stringify({ ...parsed, bot: nextBot, origin: nextOrigin, target: nextTarget, digest: nextDigest }),
              row.city,
              row.id,
            );
          }
        } catch {}
      }

      const threadRows = this.db.prepare("select * from agent_threads where bot_id = 'pol' or dispatch_kind = 'evidence'").all() as Record<
        string,
        unknown
      >[];
      for (const row of threadRows) {
        const loaded = rowToThread(row);
        const job = loaded.job;
        if (job.owner !== job.city && job.bot === "pol") {
          const nextDispatch =
            job.dispatch?.kind === "evidence" && job.dispatch.agentId === "pol" ? { ...job.dispatch, agentId: "demos" } : job.dispatch;
          this.saveThread({
            ...loaded,
            job: {
              ...job,
              bot: "demos",
              ...(nextDispatch ? { dispatch: nextDispatch } : {}),
            },
          });
        } else if (job.owner === job.city && job.dispatch?.kind === "evidence" && job.dispatch.replyBot === "pol") {
          this.saveThread({
            ...loaded,
            job: {
              ...job,
              dispatch: { ...job.dispatch, replyBot: "demos" },
            },
          });
        }
      }
    });
  }

  createJob(input: CreateJobInput): { readonly job: AgentJobRow; readonly created: boolean } {
    return this.transaction(() => {
      const digest = input.digest ?? hashCommandInput({ ask: input.ask, bot: input.bot, owner: input.owner ?? input.asker });
      if (input.clientId !== undefined) {
        const existing = this.findJobByClientId(input.city, input.asker, input.clientId, digest, {
          ...(input.holder !== undefined ? { holder: input.holder } : {}),
          ...(input.cap !== undefined ? { cap: input.cap } : {}),
        });
        if (existing) return { job: existing, created: false };
      }
      const id = `ag_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const taskId = input.taskId ?? `tsk_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const ownerDid = input.owner?.trim() || input.asker;
      const payerDid = input.payer?.trim() || input.asker;
      const roleId: AgentRoleId = input.role ?? "general";
      const {
        digest: _,
        requestId,
        now,
        maxSteps: rawMaxSteps,
        explicitMaxSteps: rawExplicitMaxSteps,
        initialAttachments,
        ...fields
      } = input;
      const validMaxSteps = typeof rawMaxSteps === "number" && rawMaxSteps > 0 ? Math.trunc(rawMaxSteps) : undefined;
      const isExplicitMaxSteps = validMaxSteps !== undefined ? (rawExplicitMaxSteps ?? true) : false;
      const job: AgentJobRow = structuredClone({
        ...fields,
        ...jobFields(fields),
        ...(validMaxSteps !== undefined ? { maxSteps: validMaxSteps } : {}),
        ...(isExplicitMaxSteps ? { explicitMaxSteps: true } : {}),
        id,
        taskId,
        owner: ownerDid,
        payer: payerDid,
        role: roleId,
        ...(input.clientId !== undefined ? { clientDigest: digest } : {}),
        state: "queued",
        stepsUsed: 0,
        tokensUsed: 0,
        turnStartSteps: 0,
        turnStartTokens: 0,
        capacityAttempts: 0,
        retryAt: 0,
        queuedRoutine: false,
        inputSeq: 1,
        admittedInputSeq: 0,
        plan: input.plan ?? [],
        deliverables: input.deliverables ?? [],
        checkpoints: [],
        createdAt: now,
        updatedAt: now,
      });
      for (const [key, value] of Object.entries(job)) if (value == null) Reflect.deleteProperty(job, key);
      const initialInput: PendingInputRecord = {
        seq: 1,
        kind: "user",
        text: job.ask,
        ...(job.uiLang ? { uiLang: job.uiLang } : {}),
        ...(job.bot ? { bot: job.bot } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
        ...(initialAttachments && initialAttachments.length > 0 ? { attachments: [...initialAttachments] } : {}),
        at: now,
      };
      const meta: ThreadMeta = {
        turnInputs: [initialInput],
        turnStartSeq: 1,
        turnEpoch: 1,
        hasUserInput: true,
        ...(job.ask.trim() ? { ownerRequestParts: [job.ask.trim()] } : {}),
        ownerRequestEnded: false,
        turnAsk: job.ask,
        turnDeliverableIds: [],
        ...(initialAttachments && initialAttachments.length > 0 ? { hasUserAttachments: true } : {}),
      };
      const extras: ThreadRowExtras = {
        hasBackgroundOrigin: false,
        restoreSeq: 0,
        recapRevision: 0,
        recapVerified: false,
      };
      this.saveThread({ job, extras, meta });
      if (job.clientId !== undefined) {
        this.db
          .prepare(
            `insert or ignore into agent_thread_clients (city, asker_did, holder, cap, client_id, job_id, digest, created_at)
             values (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(job.city, job.asker, job.holder ?? "", job.cap ?? "", job.clientId, job.id, digest, Math.trunc(now));
      }
      return { job: structuredClone(job), created: true };
    });
  }

  recordClientRequest(
    city: string,
    asker: string,
    clientId: string,
    digest: string,
    jobId: string,
    now: number,
    pass?: ReceiptPassScope,
  ): void {
    if (!this.db.isOpen) return;
    const { holder, cap } = normalizePassScope(pass);
    this.transaction(() => {
      const job = this.getJobInCity(city, jobId);
      if (!job) throw new SvcFailure("none", "Task unavailable.");
      if (this.findJobByClientId(city, asker, clientId, digest, pass)) return;
      this.db
        .prepare(
          `insert into agent_thread_clients (city, asker_did, holder, cap, client_id, job_id, digest, created_at)
           values (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(city, asker, holder, cap, clientId, jobId, digest, Math.trunc(now));
    });
  }

  findJobByClientId(city: string, asker: string, clientId: string, digest?: string, pass?: ReceiptPassScope): AgentJobRow | undefined {
    if (!this.db.isOpen) return undefined;
    const { holder, cap } = normalizePassScope(pass);
    const req = this.db
      .prepare(
        "select job_id, digest, created_at from agent_thread_clients where city = ? and asker_did = ? and holder = ? and cap = ? and client_id = ?",
      )
      .get(city, asker, holder, cap, clientId) as { job_id?: unknown; digest?: unknown } | undefined;
    if (!req?.job_id) return undefined;
    const job = this.getJobInCity(city, String(req.job_id));
    if (!job || (job.holder ?? "") !== holder || (job.cap ?? "") !== cap) return undefined;
    const savedDigest = typeof req.digest === "string" ? req.digest : undefined;
    if (digest !== undefined && savedDigest !== undefined && savedDigest !== digest) {
      throw new SvcFailure("conflict", "Request ID conflict.");
    }
    return job;
  }

  findLegacyClientReceipt(
    city: string,
    asker: string,
    clientId: string,
    pass?: ReceiptPassScope,
  ): { readonly job: AgentJobRow; readonly createdAt: number } | undefined {
    if (!this.db.isOpen) return undefined;
    const { holder, cap } = normalizePassScope(pass);
    const req = this.db
      .prepare(
        "select job_id, created_at from agent_thread_clients where city = ? and asker_did = ? and holder = ? and cap = ? and client_id = ?",
      )
      .get(city, asker, holder, cap, clientId) as { job_id?: unknown; created_at?: unknown } | undefined;
    if (!req?.job_id) return undefined;
    const job = this.getJobInCity(city, String(req.job_id));
    if (!job || (job.holder ?? "") !== holder || (job.cap ?? "") !== cap) return undefined;
    return { job, createdAt: Number(req.created_at) };
  }

  getReceipt(city: string, asker: string, requestId: string, pass?: ReceiptPassScope): AgentReceiptRow | undefined {
    if (!this.db.isOpen) return undefined;
    const clean = cleanRequestId(requestId);
    if (!clean) return undefined;
    const { holder, cap } = normalizePassScope(pass);
    const row = this.db
      .prepare("select * from agent_receipts where city = ? and asker = ? and holder = ? and cap = ? and request_id = ?")
      .get(city, asker, holder, cap, clean) as Record<string, unknown> | undefined;
    return row ? rowToReceipt(row) : undefined;
  }

  deleteReceipt(city: string, asker: string, requestId: string, pass?: ReceiptPassScope): void {
    if (!this.db.isOpen) return;
    const clean = cleanRequestId(requestId);
    if (!clean) return;
    const { holder, cap } = normalizePassScope(pass);
    this.transaction(() => {
      this.db
        .prepare("delete from agent_receipts where city = ? and asker = ? and holder = ? and cap = ? and request_id = ?")
        .run(city, asker, holder, cap, clean);
    });
  }

  isReceiptCommitted(row: AgentReceiptRow): boolean {
    if (!this.db.isOpen) return false;
    if (row.operation === "mail-act") return true;
    if (!row.jobId) return false;
    const loaded = this.loadThread(row.jobId);
    if (!loaded || loaded.job.city !== row.city) return false;
    const { job, extras, meta } = loaded;
    if (row.inputSeq !== undefined) {
      if (row.inputSeq > job.inputSeq) return false;
      const matched = meta.turnInputs?.find((item) => item.seq === row.inputSeq);
      if (matched?.requestId !== undefined && matched.requestId !== row.requestId) return false;
    } else if (row.operation === "stop") {
      if (
        (job.state === "queued" || job.state === "running" || job.state === "waiting_approval") &&
        extras.stoppedByUserAt === undefined &&
        meta.lastTerminal?.state !== "stopped"
      ) {
        return false;
      }
    }
    return true;
  }

  settledReceiptState(row: AgentReceiptRow, liveJob: AgentJobRow, storedState?: string): AgentJobState {
    if (row.operation === "stop") {
      if (storedState === "done" || storedState === "stopped" || storedState === "failed") {
        return storedState;
      }
      return "stopped";
    }
    if (row.inputSeq === undefined) return liveJob.state;
    const loaded = this.loadThread(liveJob.id);
    const activeTurnStart = loaded?.meta.turnStartSeq;
    if (activeTurnStart !== undefined && row.inputSeq < activeTurnStart) {
      const history = loaded?.meta.turnHistory ?? [];
      for (let i = history.length - 1; i >= 0; i--) {
        const item = history[i];
        if (item && row.inputSeq >= item.minSeq && row.inputSeq <= item.maxSeq) return item.state;
      }
      if (row.operation === "restore" && (storedState === "done" || storedState === "stopped")) {
        return storedState;
      }
    }
    return liveJob.state;
  }

  saveReceipt(input: SaveReceiptInput): AgentReceiptRow {
    const clean = cleanRequestId(input.requestId);
    if (!clean) throw new SvcFailure("bad", "Invalid requestId.");
    const { holder, cap } = normalizePassScope(input);
    const responseJson = JSON.stringify(input.response);
    const createdAt = Math.trunc(input.createdAt);
    return this.transaction(() => {
      const existing = this.getReceipt(input.city, input.asker, clean, { holder, cap });
      if (existing) {
        if (!input.overwrite && this.isReceiptCommitted(existing)) {
          if (existing.operation !== input.operation || existing.payloadHash !== input.payloadHash) {
            throw new SvcFailure("conflict", "Request ID already used with different arguments.");
          }
          return existing;
        }
        this.db
          .prepare("delete from agent_receipts where city = ? and asker = ? and holder = ? and cap = ? and request_id = ?")
          .run(input.city, input.asker, holder, cap, clean);
      }
      this.db
        .prepare(
          `insert into agent_receipts (
            city, asker, holder, cap, request_id, operation, payload_hash, job_id, event_seq, entry_id, restored_seq, response_json, created_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.city,
          input.asker,
          holder,
          cap,
          clean,
          input.operation,
          input.payloadHash,
          input.jobId ?? null,
          input.inputSeq !== undefined ? Math.trunc(input.inputSeq) : null,
          input.entryId !== undefined ? Math.trunc(input.entryId) : null,
          input.restoredSeq !== undefined ? Math.trunc(input.restoredSeq) : null,
          responseJson,
          createdAt,
        );
      const saved = this.getReceipt(input.city, input.asker, clean, { holder, cap });
      if (!saved) throw new Error("failed to save agent receipt");
      return saved;
    });
  }

  updateReceiptEntryId(city: string, asker: string, requestId: string, entryId: number, pass?: ReceiptPassScope): void {
    if (!this.db.isOpen) return;
    const clean = cleanRequestId(requestId);
    if (!clean || !Number.isSafeInteger(entryId) || entryId < 1) return;
    const { holder, cap } = normalizePassScope(pass);
    this.db
      .prepare(
        "update agent_receipts set entry_id = ? where city = ? and asker = ? and holder = ? and cap = ? and request_id = ? and entry_id is null",
      )
      .run(Math.trunc(entryId), city, asker, holder, cap, clean);
  }

  peekJob(id: string): Readonly<AgentJobRow> | undefined {
    return this.loadThread(id)?.job;
  }

  peekJobInCity(city: string, id: string): Readonly<AgentJobRow> | undefined {
    const job = this.peekJob(id);
    return job?.city === city ? job : undefined;
  }

  getOwnedJob(city: string, ownerDid: string, id: string): AgentJobRow | undefined {
    const job = this.getJobInCity(city, id);
    return job?.owner === ownerDid ? job : undefined;
  }

  getJobInCity(city: string, id: string): AgentJobRow | undefined {
    const job = this.getJob(id);
    return job?.city === city ? job : undefined;
  }

  getJob(id: string): AgentJobRow | undefined {
    return this.loadThread(id)?.job;
  }

  listJobsForOwner(city: string, ownerDid: string, limit: number, bot?: string, includeBots = true): AgentJobRow[] {
    if (!this.db.isOpen) return [];
    const cleanBot = bot?.trim();
    const sql = cleanBot
      ? "select * from agent_threads where city = ? and owner_did = ? and bot_id = ? and (dispatch_kind is null or dispatch_kind != 'evidence') order by updated_at desc, id desc"
      : includeBots
        ? "select * from agent_threads where city = ? and owner_did = ? and (dispatch_kind is null or dispatch_kind != 'evidence') order by updated_at desc, id desc"
        : "select * from agent_threads where city = ? and owner_did = ? and bot_id is null and (dispatch_kind is null or dispatch_kind != 'evidence') order by updated_at desc, id desc";
    const rows = (cleanBot ? this.db.prepare(sql).all(city, ownerDid, cleanBot) : this.db.prepare(sql).all(city, ownerDid)) as Record<
      string,
      unknown
    >[];
    const jobs: AgentJobRow[] = [];
    for (const row of rows) {
      const { job } = rowToThread(row);
      if (isRetiredGroupRoundClientId(job.clientId)) continue;
      jobs.push(job);
      if (limit >= 0 && jobs.length >= limit) break;
    }
    return jobs;
  }

  recordTurnInput(
    jobId: string,
    input: {
      readonly kind: "user" | "steer" | "delegation";
      readonly text: string;
      readonly whenBusy?: "steer" | "followUp";
      readonly uiLang?: string;
      readonly requestId?: string;
      readonly resumeSeq?: number;
      readonly restoredSeq?: number;
      readonly bot?: string;
      readonly delegated?: boolean;
      readonly attachments?: readonly {
        readonly name: string;
        readonly mime: string;
        readonly size?: number;
        readonly cid?: string;
      }[];
      readonly localContext?: JsonObject;
      readonly inChat?: boolean;
      readonly resetTurn?: boolean;
      readonly at: number;
    },
  ): PendingInputRecord {
    return this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) throw new SvcFailure("none", "Task unavailable.");
      const seq = loaded.job.inputSeq + 1;
      const epoch = (loaded.meta.turnEpoch ?? 0) + 1;
      const record: PendingInputRecord = {
        seq,
        kind: input.kind,
        text: input.text,
        ...(input.whenBusy !== undefined ? { whenBusy: input.whenBusy } : {}),
        ...(input.uiLang !== undefined ? { uiLang: input.uiLang } : {}),
        ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
        ...(input.resumeSeq !== undefined ? { resumeSeq: input.resumeSeq } : {}),
        ...(input.restoredSeq !== undefined ? { restoredSeq: input.restoredSeq } : {}),
        ...(input.bot !== undefined ? { bot: input.bot } : {}),
        ...(input.delegated === true ? { delegated: true } : {}),
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
        ...(input.localContext !== undefined ? { localContext: input.localContext } : {}),
        ...(typeof input.inChat === "boolean" ? { inChat: input.inChat } : {}),
        at: input.at,
      };
      if (input.resetTurn) {
        loaded.meta.turnInputs = [record];
        loaded.meta.turnStartSeq = seq;
        loaded.meta.turnPublications = [];
        if (input.resumeSeq === undefined && input.text.trim()) {
          loaded.meta.turnAsk = input.text;
          loaded.meta.turnDeliverableIds = [];
        }
        delete loaded.meta.activeDelegation;
        if (loaded.meta.linkedChildren?.length) {
          loaded.meta.linkedChildren = loaded.meta.linkedChildren.map(({ linkedTaskId: _, ...rest }) => rest);
        }
      } else {
        const prev = loaded.meta.turnInputs ?? [];
        loaded.meta.turnInputs = [...prev.slice(-63), record];
        loaded.meta.turnStartSeq ??= seq;
      }
      loaded.meta.turnEpoch = epoch;
      if (input.kind === "user" || input.kind === "steer") {
        delete loaded.meta.latestReply;
        if (input.resumeSeq !== undefined) {
          loaded.meta.ownerRequestEnded = false;
        } else if (input.text.trim()) {
          const trimmed = input.text.trim();
          const prevParts = loaded.meta.ownerRequestParts ?? (loaded.job.ask.trim() ? [loaded.job.ask.trim()] : []);
          loaded.meta.ownerRequestParts = (loaded.meta.ownerRequestEnded ? [trimmed] : [...prevParts, trimmed]).slice(-32);
          loaded.meta.ownerRequestEnded = false;
        }
      }
      if (input.kind === "user") loaded.meta.hasUserInput = true;
      if (input.attachments?.length) loaded.meta.hasUserAttachments = true;
      if ((input.kind === "user" || input.kind === "steer") && input.resumeSeq === undefined && input.text.trim()) {
        loaded.meta.recapEdits = [...(loaded.meta.recapEdits ?? []), input.text].slice(-16);
      }
      if (loaded.meta.approvalWake && !loaded.meta.approvalWake.decision && (input.kind === "user" || input.kind === "steer")) {
        loaded.meta.approvalWake = {
          ...loaded.meta.approvalWake,
          stale: true,
          delegated: Boolean(loaded.meta.approvalWake.delegated || input.delegated),
        };
      }
      loaded.job = { ...loaded.job, inputSeq: seq, updatedAt: Math.max(loaded.job.updatedAt, input.at) };
      this.saveThread(loaded);
      return record;
    });
  }

  pendingTurnInputs(jobId: string, afterSeq?: number): PendingInputRecord[] {
    const loaded = this.loadThread(jobId);
    if (!loaded) return [];
    const floor = afterSeq ?? loaded.job.admittedInputSeq;
    return (loaded.meta.turnInputs ?? []).filter((item) => item.seq > floor);
  }

  hasPendingTurnInputs(jobId: string, afterSeq?: number): boolean {
    const loaded = this.loadThread(jobId);
    if (!loaded) return false;
    const floor = afterSeq ?? loaded.job.admittedInputSeq;
    return (loaded.meta.turnInputs ?? []).some((item) => item.seq > floor);
  }

  getTurnInput(jobId: string, seq: number): PendingInputRecord | undefined {
    const loaded = this.loadThread(jobId);
    return loaded?.meta.turnInputs?.find((item) => item.seq === seq);
  }

  inputRequestId(jobId: string, seq: number): string | undefined {
    return this.getTurnInput(jobId, seq)?.requestId;
  }

  bumpInputSeq(jobId: string, at: number): number {
    return this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return 0;
      const seq = loaded.job.inputSeq + 1;
      loaded.meta.turnEpoch = (loaded.meta.turnEpoch ?? 0) + 1;
      loaded.job = { ...loaded.job, inputSeq: seq, updatedAt: Math.max(loaded.job.updatedAt, at) };
      this.saveThread(loaded);
      return seq;
    });
  }

  finishJob(
    jobId: string,
    outcome:
      | { state: "done"; steps: number; tokens: number; verified: true }
      | { state: "stopped"; reason: string }
      | { state: "failed"; word: string; error: string; kind?: string },
    at: number,
    patch: Pick<UpdateJobPatch, "text" | "admittedInputSeq" | "capacityAttempts" | "retryAt" | "queuedRoutine"> & {
      readonly statusEntryId?: number;
      readonly nonResumable?: boolean;
    } = {},
  ): void {
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      const wasWaitingApproval = loaded.job.state === "waiting_approval" || loaded.job.pending !== undefined;
      const skippedApproval = loaded.meta.resolvedApprovals?.at(-1)?.skipped === true && outcome.state === "stopped";
      const epoch = (loaded.meta.turnEpoch ?? 0) + 1;
      loaded.meta.turnEpoch = epoch;
      loaded.meta.firstNonUserAction ??= outcome.state === "failed" ? "error" : outcome.state;
      if (outcome.state === "done") {
        loaded.meta.hasCompletedTurn = true;
        if (outcome.verified) {
          loaded.extras.recapVerified = true;
          if (loaded.meta.linkedChildren?.length && loaded.job.taskId) {
            loaded.meta.linkedChildren = loaded.meta.linkedChildren.map((child) => {
              if (child.linkedTaskId === loaded.job.taskId && child.eventMaterialsSucceeded) {
                const { linkedTaskId: _, ...rest } = child;
                return { ...rest, answeredDraftWait: true };
              }
              return child;
            });
          }
        }
      } else if (loaded.meta.linkedChildren?.length) {
        loaded.meta.linkedChildren = loaded.meta.linkedChildren.map(({ linkedTaskId: _, ...rest }) => rest);
      }
      if (outcome.state === "stopped" && outcome.reason === "stopped by user") {
        loaded.extras.stoppedByUserAt = at;
        loaded.meta.stoppedAtEpoch = epoch;
      }
      if (outcome.state === "failed") {
        if (outcome.kind) loaded.extras.errorKind = outcome.kind;
        else delete loaded.extras.errorKind;
      } else {
        delete loaded.extras.errorKind;
      }
      const terminalSeq = loaded.job.inputSeq + 1;
      const resumable = outcome.state !== "done" && !wasWaitingApproval && !skippedApproval && !patch.nonResumable;
      loaded.meta.lastTerminal = {
        state: outcome.state,
        seq: terminalSeq,
        ...(patch.statusEntryId !== undefined ? { entryId: patch.statusEntryId } : {}),
        ...(outcome.state === "stopped" ? { reason: outcome.reason } : outcome.state === "failed" ? { reason: outcome.error } : {}),
        ...(outcome.state === "done" && outcome.verified ? { verified: true } : {}),
        resumable,
        at,
      };
      const hist = loaded.meta.turnHistory ?? [];
      const minSeq = loaded.meta.turnStartSeq ?? loaded.job.inputSeq;
      loaded.meta.turnHistory = [...hist.slice(-31), { minSeq, maxSeq: loaded.job.inputSeq, state: outcome.state }];
      loaded.meta.ownerRequestEnded = true;
      delete loaded.meta.approvalWake;
      this.runtime.interrupted.delete(jobId);
      loaded.job = { ...loaded.job, inputSeq: terminalSeq };
      this.saveThread(loaded);
      const { statusEntryId: _s, nonResumable: _n, ...updatePatch } = patch;
      this.updateJob(jobId, {
        ...updatePatch,
        state: outcome.state,
        error: outcome.state === "failed" ? outcome.error : null,
        stopReason: outcome.state === "failed" ? outcome.error : outcome.state === "stopped" ? outcome.reason : null,
        pending: null,
        question: null,
        pendingTaskId: null,
        updatedAt: at,
      });
    });
  }

  recordStatusEntryId(jobId: string, entryId: number): void {
    if (!this.db.isOpen || !Number.isSafeInteger(entryId) || entryId < 1) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded?.meta.lastTerminal) return;
      loaded.meta.lastTerminal = { ...loaded.meta.lastTerminal, entryId };
      this.saveThread(loaded);
    });
  }

  getLastTerminal(jobId: string): LastTerminalRecord | undefined {
    return this.loadThread(jobId)?.meta.lastTerminal;
  }

  markLateCheckpoint(jobId: string, checkpointSeq: number, entryId?: number): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      const term = loaded.meta.lastTerminal;
      if (
        term &&
        loaded.job.state === "stopped" &&
        loaded.job.stopReason === "wall time limit reached" &&
        term.deliveredAfterStop === true &&
        loaded.job.checkpoints.some((c) => c.seq === checkpointSeq)
      ) {
        loaded.meta.lastTerminal = {
          ...term,
          lateDraft: true,
          lateCheckpointSeq: checkpointSeq,
          ...(entryId !== undefined ? { lateEntryId: entryId } : {}),
        };
        this.saveThread(loaded);
      }
    });
  }

  savePlan(jobId: string, steps: readonly PlanStepItem[], at: number): void {
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (loaded) {
        loaded.meta.firstNonUserAction ??= "plan";
        this.saveThread(loaded);
      }
      this.updateJob(jobId, { plan: steps, updatedAt: at });
    });
  }

  addDeliverable(jobId: string, item: DeliverableItem, at: number): void {
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      loaded.meta.firstNonUserAction ??= "deliverable";
      const ids = loaded.meta.turnDeliverableIds ?? [];
      if (!ids.includes(item.id)) loaded.meta.turnDeliverableIds = [...ids, item.id];
      if (loaded.job.state === "stopped" && loaded.job.stopReason === "wall time limit reached" && loaded.meta.lastTerminal) {
        loaded.meta.lastTerminal = { ...loaded.meta.lastTerminal, deliveredAfterStop: true, lateDraft: false };
      }
      this.saveThread(loaded);
      this.updateJob(jobId, { deliverables: [...loaded.job.deliverables, item], updatedAt: at });
    });
  }

  parkApproval(jobId: string, taskId: number, pending: PendingApproval, _publicInput: string | undefined, at: number): void {
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      const approvalSeq = loaded.job.inputSeq + 1;
      loaded.meta.firstNonUserAction ??= "approval_req";
      loaded.meta.turnEpoch = (loaded.meta.turnEpoch ?? 0) + 1;
      loaded.meta.approvalWake = {
        pending: structuredClone(pending),
        approvalSeq,
        requestedAt: at,
      };
      loaded.job = { ...loaded.job, inputSeq: approvalSeq };
      this.saveThread(loaded);
      this.updateJob(jobId, {
        state: "waiting_approval",
        pendingTaskId: taskId,
        pending,
        question: approvalDetails(pending).question ?? null,
        updatedAt: at,
      });
    });
  }

  setApprovalDecision(jobId: string, decision: Omit<ApprovalDecisionRecord, "seq">, patch: UpdateJobPatch, overrideInput?: string): number {
    return this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) throw new SvcFailure("none", "Task unavailable.");
      const seq = loaded.job.inputSeq + 1;
      const fullDecision: ApprovalDecisionRecord = { ...decision, seq };
      const existingWake = loaded.meta.approvalWake;
      const basePending = existingWake?.pending ?? loaded.job.pending;
      if (basePending) {
        const resolvedOverride =
          overrideInput ?? existingWake?.overrideInput ?? (isPrivateMemoryTool(basePending.tool) ? basePending.input : undefined);
        loaded.meta.approvalWake = {
          pending: basePending,
          approvalSeq: existingWake?.approvalSeq ?? seq,
          ...(existingWake?.requestedAt !== undefined ? { requestedAt: existingWake.requestedAt } : {}),
          decision: fullDecision,
          ...(resolvedOverride !== undefined ? { overrideInput: resolvedOverride } : {}),
          ...(existingWake?.stale ? { stale: true } : {}),
          ...(existingWake?.delegated ? { delegated: true } : {}),
        };
      }
      const resolved = loaded.meta.resolvedApprovals ?? [];
      if (decision.tool === "ask_owner" && typeof decision.answer === "string" && decision.answer.trim()) {
        const trimmed = decision.answer.trim();
        const prevParts = loaded.meta.ownerRequestParts ?? (loaded.job.ask.trim() ? [loaded.job.ask.trim()] : []);
        loaded.meta.ownerRequestParts = (loaded.meta.ownerRequestEnded ? [trimmed] : [...prevParts, trimmed]).slice(-32);
        loaded.meta.ownerRequestEnded = false;
      }
      loaded.meta.resolvedApprovals = [
        ...resolved.slice(-15),
        {
          callId: decision.callId,
          ...(decision.tool !== undefined ? { tool: decision.tool } : {}),
          allow: decision.allow,
          ...(decision.skipped === true ? { skipped: true } : {}),
          ...(decision.answer !== undefined ? { answer: decision.answer } : {}),
          ...(decision.decisionDigest !== undefined ? { decisionDigest: decision.decisionDigest } : {}),
          ...(existingWake?.requestedAt !== undefined ? { requestedAt: existingWake.requestedAt } : {}),
          seq,
          at: decision.at,
        },
      ];
      loaded.job = { ...loaded.job, inputSeq: seq };
      this.saveThread(loaded);
      this.updateJob(jobId, patch);
      return seq;
    });
  }

  recordSkippedApproval(
    jobId: string,
    info: { readonly callId: string; readonly tool: string; readonly decisionDigest: string; readonly at: number },
  ): number {
    return this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return 0;
      const seq = loaded.job.inputSeq + 1;
      const resolved = loaded.meta.resolvedApprovals ?? [];
      loaded.meta.resolvedApprovals = [
        ...resolved.slice(-15),
        {
          callId: info.callId,
          tool: info.tool,
          allow: false,
          skipped: true,
          decisionDigest: info.decisionDigest,
          seq,
          at: info.at,
        },
      ];
      loaded.job = { ...loaded.job, inputSeq: seq };
      this.saveThread(loaded);
      return seq;
    });
  }

  getApprovalWake(jobId: string):
    | {
        readonly pending: PendingApproval;
        readonly decision?: ApprovalDecisionRecord;
        readonly acceptedSeq?: number;
        readonly stale: boolean;
        readonly delegated: boolean;
      }
    | undefined {
    const loaded = this.loadThread(jobId);
    const wake = loaded?.meta.approvalWake;
    if (!wake) return undefined;
    const saved = wake.pending;
    const pending = loaded.job.pending;
    const input = wake.overrideInput ?? (pending?.callId === saved.callId ? pending.input : saved.input);
    return {
      pending: { ...saved, input },
      ...(wake.decision ? { decision: wake.decision, acceptedSeq: wake.decision.seq } : {}),
      stale: Boolean(wake.stale),
      delegated: Boolean(wake.delegated),
    };
  }

  findPriorApprovalResolution(jobId: string, callId: string): PriorApprovalResolution | undefined {
    const loaded = this.loadThread(jobId);
    if (!loaded || loaded.job.pending?.callId === callId) return undefined;
    const list = loaded.meta.resolvedApprovals ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]?.callId === callId) return list[i];
    }
    return undefined;
  }

  reopenPendingApproval(jobId: string, pending: PendingApproval, taskId: number | undefined, error: string, at: number): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      const minSeq = loaded.meta.approvalWake?.approvalSeq ?? 0;
      this.db
        .prepare("delete from agent_receipts where city = ? and job_id = ? and operation = 'approve' and event_seq > ?")
        .run(loaded.job.city, jobId, minSeq);
      loaded.meta.approvalWake = {
        pending: structuredClone(pending),
        approvalSeq: minSeq || loaded.job.inputSeq,
      };
      this.saveThread(loaded);
      this.updateJob(jobId, {
        state: "waiting_approval",
        ...(taskId !== undefined ? { pendingTaskId: taskId } : {}),
        pending,
        question: approvalDetails(pending).question ?? null,
        error,
        stopReason: null,
        updatedAt: at,
      });
    });
  }

  recordTurnPublication(jobId: string, record: TurnPublicationRecord): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      loaded.meta.turnPublications = [...(loaded.meta.turnPublications ?? []).slice(-31), record];
      this.saveThread(loaded);
    });
  }

  getTurnPublications(jobId: string): TurnPublicationRecord[] {
    return this.loadThread(jobId)?.meta.turnPublications ?? [];
  }

  recordRoutineTrigger(jobId: string, payload: Record<string, unknown>, at: number): { readonly seq: number } {
    return this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return { seq: 0 };
      const seq = loaded.job.inputSeq + 1;
      const epoch = (loaded.meta.turnEpoch ?? 0) + 1;
      loaded.meta.turnEpoch = epoch;
      delete loaded.meta.latestReply;
      if (loaded.meta.firstNonUserAction === undefined) {
        loaded.meta.firstNonUserAction = "routine";
        loaded.extras.hasBackgroundOrigin = true;
      }
      const json = JSON.stringify(payload);
      loaded.meta.lastRoutineJson = json;
      loaded.meta.lastRoutineAt = at;
      const hasRecap = asObject(payload.recap)?.id != null;
      const hasWait = !!asObject(payload.waitingFor);
      if (hasRecap || hasWait) {
        loaded.meta.recapTrigger = json;
        loaded.meta.recapTriggerAt = at;
        loaded.extras.recapVerified = false;
        loaded.meta.draftAttempts = [];
        if (hasRecap && payload.waitingFor === undefined) {
          loaded.extras.recapRevision += 1;
          const recapObj = asObject(payload.recap)!;
          const from = (asArray(recapObj.from) ?? []).filter((item): item is string => typeof item === "string");
          loaded.meta.recapHistory = [...(loaded.meta.recapHistory ?? []), { id: String(recapObj.id), from, at }];
        }
      }
      if (typeof payload.parentJob === "string" && payload.parentJob) {
        loaded.extras.parentJobId = payload.parentJob;
      }
      if (payload.manual === true && payload.followUp === true && typeof payload.parentJob === "string") {
        const waitingStatus =
          typeof asObject(payload.waitingFor)?.status === "string" ? String(asObject(payload.waitingFor)!.status) : undefined;
        const prev = loaded.meta.delegationOrigin;
        const sameWaiting = waitingStatus !== undefined && prev?.parentJob === payload.parentJob && prev.waitingStatus === waitingStatus;
        const originSeq = sameWaiting ? prev.seq : seq;
        const firstRoutineSeq = prev?.firstRoutineSeq ?? seq;
        const peerWork = asObject(payload.peerWork) as JsonObject | undefined;
        loaded.meta.delegationOrigin = {
          parentJob: payload.parentJob,
          manual: true,
          followUp: true,
          ...(payload.article ? { article: true } : {}),
          ...(waitingStatus !== undefined ? { waitingStatus } : {}),
          seq: originSeq,
          firstRoutineSeq,
          ...(peerWork ? { peerWork } : {}),
          at,
        };
      }
      loaded.job = { ...loaded.job, inputSeq: seq, updatedAt: Math.max(loaded.job.updatedAt, at) };
      this.saveThread(loaded);
      return { seq };
    });
  }

  getLastRoutine(jobId: string): { readonly json?: string; readonly at?: number } {
    const meta = this.loadThread(jobId)?.meta;
    return {
      ...(meta?.lastRoutineJson !== undefined ? { json: meta.lastRoutineJson } : {}),
      ...(meta?.lastRoutineAt !== undefined ? { at: meta.lastRoutineAt } : {}),
    };
  }

  getDelegationOrigin(jobId: string): DelegationOriginRecord | undefined {
    return this.loadThread(jobId)?.meta.delegationOrigin;
  }

  getActiveDelegation(jobId: string): ActiveDelegationRecord | undefined {
    return this.loadThread(jobId)?.meta.activeDelegation;
  }

  recordDelegationLink(parentId: string, childId: string, at: number): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      const loaded = this.loadThread(parentId);
      if (!loaded) return;
      const epoch = (loaded.meta.turnEpoch ?? 0) + 1;
      loaded.meta.turnEpoch = epoch;
      const existing = loaded.meta.linkedChildren ?? [];
      loaded.meta.linkedChildren = [
        ...existing,
        {
          child: childId,
          at,
          turnSeq: epoch,
          ...(loaded.job.taskId ? { linkedTaskId: loaded.job.taskId } : {}),
          ...(loaded.job.state === "running" ? { linkedWhileRunning: true } : {}),
        },
      ];
      this.saveThread(loaded);
    });
  }

  markEventMaterialsSucceeded(jobId: string, taskId: string | undefined): void {
    if (!this.db.isOpen || !taskId) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded?.meta.linkedChildren?.length) return;
      let changed = false;
      loaded.meta.linkedChildren = loaded.meta.linkedChildren.map((child) => {
        if (child.linkedTaskId === taskId && !child.eventMaterialsSucceeded) {
          changed = true;
          return { ...child, eventMaterialsSucceeded: true };
        }
        return child;
      });
      if (changed) this.saveThread(loaded);
    });
  }

  getLinkedChild(parentId: string, childId: string): LinkedChildRecord | undefined {
    return this.loadThread(parentId)?.meta.linkedChildren?.find((item) => item.child === childId);
  }

  hasReportedDelegation(parentId: string, childId: string, seq: number): boolean {
    return (this.loadThread(parentId)?.meta.reportedDelegations ?? []).some((item) => item.job === childId && item.seq >= seq);
  }

  getStoppedEpoch(jobId: string): { readonly stoppedAtEpoch?: number; readonly stoppedByUserAt?: number } {
    const loaded = this.loadThread(jobId);
    if (!loaded) return {};
    return {
      ...(loaded.meta.stoppedAtEpoch !== undefined ? { stoppedAtEpoch: loaded.meta.stoppedAtEpoch } : {}),
      ...(loaded.extras.stoppedByUserAt !== undefined ? { stoppedByUserAt: loaded.extras.stoppedByUserAt } : {}),
    };
  }

  recordDelegationReturn(
    parentId: string,
    ref: { readonly job: string; readonly seq: number },
    text: string,
    peers: JsonObject | undefined,
    at: number,
  ): { readonly seq: number } {
    return this.transaction(() => {
      const loaded = this.loadThread(parentId);
      if (!loaded) throw new SvcFailure("none", "Task unavailable.");
      const seq = loaded.job.inputSeq + 1;
      const epoch = (loaded.meta.turnEpoch ?? 0) + 1;
      loaded.meta.turnEpoch = epoch;
      loaded.meta.turnInputs = [{ seq, kind: "delegation", text, at }];
      loaded.meta.turnPublications = [];
      loaded.meta.activeDelegation = { job: ref.job, seq: ref.seq, ...(peers ? { peers } : {}), at };
      loaded.meta.reportedDelegations = [...(loaded.meta.reportedDelegations ?? []), { job: ref.job, seq: ref.seq, at }];
      if (loaded.meta.linkedChildren?.length) {
        loaded.meta.linkedChildren = loaded.meta.linkedChildren.map(({ linkedTaskId: _, ...rest }) => rest);
      }
      loaded.job = { ...loaded.job, inputSeq: seq };
      this.saveThread(loaded);
      this.updateJob(parentId, {
        state: "queued",
        taskId: `tsk_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
        beginTurn: true,
        queuedRoutine: true,
        retryAt: 0,
        capacityAttempts: 0,
        text: null,
        stopReason: null,
        error: null,
        updatedAt: at,
      });
      return { seq };
    });
  }

  recordPeerAnswer(jobId: string, answer: JsonObject): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      loaded.meta.peerAnswers = [...(loaded.meta.peerAnswers ?? []), answer];
      this.saveThread(loaded);
    });
  }

  getPeerAnswers(jobId: string): readonly JsonObject[] {
    return this.loadThread(jobId)?.meta.peerAnswers ?? [];
  }

  hasCompletedTurn(jobId: string): boolean {
    return this.loadThread(jobId)?.meta.hasCompletedTurn === true;
  }

  hasUserAttachments(jobId: string): boolean {
    return this.loadThread(jobId)?.meta.hasUserAttachments === true;
  }

  hasUserOrSteerSince(jobId: string, sinceSeq: number): boolean {
    const loaded = this.loadThread(jobId);
    if (!loaded) return false;
    return (loaded.meta.turnInputs ?? []).some((item) => item.seq > sinceSeq && (item.kind === "user" || item.kind === "steer"));
  }

  saveCheckpointState(jobId: string, seq: number, snapshot: CheckpointStateSnapshot): void {
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      const prev = loaded.meta.checkpointStates ?? [];
      loaded.meta.checkpointStates = [
        ...prev.filter((row) => row.seq !== seq),
        { seq, recapRevision: loaded.extras.recapRevision, state: structuredClone(snapshot) },
      ];
      this.saveThread(loaded);
    });
  }

  selectWorkspace(jobId: string, seq: number): void {
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      loaded.extras.restoreSeq = seq;
      this.saveThread(loaded);
    });
  }

  selectedWorkspace(jobId: string): number | undefined {
    return this.loadThread(jobId)?.extras.restoreSeq || undefined;
  }

  workspaceVersion(jobId: string, seq: number): number | null | undefined {
    const state = this.getCheckpointState(jobId, seq);
    if (!state || state.workspaceArchive) return seq;
    if (state.workspaceUnavailable) return undefined;
    return state.workspaceSeq;
  }

  pruneCheckpointStates(jobId: string, keptSeqs: readonly number[]): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded?.meta.checkpointStates) return;
      loaded.meta.checkpointStates = loaded.meta.checkpointStates.filter((row) => keptSeqs.includes(row.seq));
      this.saveThread(loaded);
    });
  }

  getCheckpointState(jobId: string, seq: number): CheckpointStateSnapshot | undefined {
    return structuredClone(this.loadThread(jobId)?.meta.checkpointStates?.find((row) => row.seq === seq)?.state);
  }

  recapsForChat(parent: AgentJobRow, id?: string) {
    if (
      !this.db.isOpen ||
      !parent.bot ||
      parent.holder ||
      parent.cap ||
      parent.owner !== parent.asker ||
      !parent.plugins?.includes("archive") ||
      !parent.plugins.includes("post")
    ) {
      return [];
    }
    const project = taskProject(parent.clientId).projectId;
    const rawRows = id
      ? ((this.db.prepare("select * from agent_threads where id = ?").all(id) as Record<string, unknown>[]) ?? [])
      : (this.db
          .prepare(
            "select * from agent_threads where city = ? and owner_did = ? and bot_id = ? and parent_job_id = ? order by updated_at desc",
          )
          .all(parent.city, parent.owner, parent.bot, parent.id) as Record<string, unknown>[]);
    const result = [];
    for (const row of rawRows) {
      const loaded = rowToThread(row);
      const { job, meta } = loaded;
      if (
        job.city !== parent.city ||
        job.createdAt < parent.createdAt ||
        job.owner !== parent.owner ||
        job.asker !== parent.asker ||
        job.bot !== parent.bot ||
        job.holder ||
        job.cap ||
        job.profile !== "writing" ||
        taskProject(job.clientId).projectId !== project
      ) {
        continue;
      }
      const trigger = asObject(JSON.parse(meta.recapTrigger ?? "null"));
      if (trigger?.parentJob !== parent.id || trigger.manual !== true || !trigger.article || (!trigger.recap && !trigger.waitingFor)) {
        continue;
      }
      result.push({
        ...draftProgress(job, Boolean(meta.draftAttempts?.length)),
        job: job.id,
        state: job.state,
        stepCount: job.stepsUsed,
        ...(job.state === "queued" && RecapWait.is(trigger.waitingFor) ? { waitingFor: trigger.waitingFor.status } : {}),
        articleCount: job.deliverables.filter((d) => d.kind === "post_article").length,
      });
      if (result.length === 6) break;
    }
    return result;
  }

  async readDraft(parent: AgentJobRow, jobId: string) {
    if (!this.recapsForChat(parent, jobId).length) return;
    const loaded = this.loadThread(jobId);
    if (!loaded) return;
    const { job, meta } = loaded;
    const startSeq = job.inputSeq;
    const recentRecords = (meta.draftAttempts ?? []).slice(-8);
    const resolvedAttempts =
      recentRecords.length > 0 && !job.deliverables.some((d) => d.kind === "post_article")
        ? await this.resolveDraftAttemptRecords(job, recentRecords).catch(() => [])
        : [];
    const current = this.getJob(parent.id);
    const status = current && this.recapsForChat(current, jobId)[0];
    const latest = this.peekJob(jobId);
    if (!status || !latest || latest.inputSeq !== startSeq) return;
    const details = draftEvidence(job, resolvedAttempts, meta.latestReply);
    return {
      status: {
        ...status,
        ...(details.reason ? { reason: details.reason } : {}),
        ...(details.candidate ? { candidate: details.candidate } : {}),
        ...(details.article ? { article: details.article } : {}),
      },
      text: details.text,
      reply: details.reply,
    };
  }

  async reviewStatus(parent: AgentJobRow, id: string) {
    return (await this.readDraft(parent, id))?.status;
  }

  hasWaitingRecap(city: string, owner: string, event: string, recording?: string, original?: string): boolean {
    if (!this.db.isOpen) return false;
    const rows = this.db
      .prepare("select * from agent_threads where city = ? and owner_did = ? and state in ('queued', 'running', 'waiting_approval')")
      .all(city, owner) as Record<string, unknown>[];
    return rows.some((row) => {
      const { meta } = rowToThread(row);
      if (!meta.recapTrigger) return false;
      const wait = asObject(JSON.parse(meta.recapTrigger))?.waitingFor;
      return (
        RecapWait.is(wait) &&
        wait.event === event &&
        (!wait.recordingRef || wait.recordingRef === recording || wait.recordingRef === original)
      );
    });
  }

  editorialAssignments(city: string, since: number) {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare(
        "select * from agent_threads where city = ? and created_at >= ? and payer_did = ? and owner_did != ? order by created_at asc",
      )
      .all(city, since, city, city) as Record<string, unknown>[];
    const result = [];
    for (const row of rows) {
      const { job, meta } = rowToThread(row);
      if (job.owner !== job.asker || !job.bot || !isEditorialJob(job)) continue;
      const trigger = asObject(JSON.parse(meta.recapTrigger ?? "null"));
      if (trigger?.cityEditorial !== true || trigger.manual !== false) continue;
      const wait = RecapWait.is(trigger.waitingFor) ? trigger.waitingFor : undefined;
      const source = asObject(trigger.recap);
      const event = source?.event ?? wait?.event;
      if (typeof event !== "string") continue;
      result.push({
        event,
        owner: job.owner,
        bot: job.bot,
        state: job.state,
        updatedAt: job.updatedAt,
        source: source?.id,
        wait: wait?.status,
        delivered: job.deliverables.some((item) => item.kind === "post_article"),
      });
    }
    return result;
  }

  editorialManaged(city: string) {
    return !!this.db.prepare("select 1 from agent_editorial_managed where city=?").get(city);
  }

  manageEditorial(city: string) {
    this.db.prepare("insert or ignore into agent_editorial_managed(city) values (?)").run(city);
  }

  editorialStart(city: string, now: number) {
    this.db.prepare("insert or ignore into agent_editorial_start(city,since) values (?,?)").run(city, now);
    return Number(this.db.prepare("select since from agent_editorial_start where city=?").get(city)?.since ?? now);
  }

  recapHistory(city: string, owner = city): { id: string; job: string; state: string; from: string[] }[] {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare("select * from agent_threads where city = ? and owner_did = ? and recap_revision > 0 order by created_at desc")
      .all(city, owner) as Record<string, unknown>[];
    const out: { id: string; job: string; state: string; from: string[] }[] = [];
    for (const row of rows) {
      const { job, meta } = rowToThread(row);
      for (const item of meta.recapHistory ?? []) {
        out.push({ id: item.id, job: job.id, state: job.state, from: [...item.from] });
      }
    }
    return out;
  }

  recapTrigger(jobId: string): string | undefined {
    if (!this.db.isOpen) return undefined;
    return this.loadThread(jobId)?.meta.recapTrigger;
  }

  recap(jobId: string) {
    const trigger = this.recapTrigger(jobId);
    return trigger ? recapSource(trigger) : undefined;
  }

  recapProvenanceForJob(jobId: string): RecapProvenance | undefined {
    if (!this.db.isOpen) return undefined;
    const loaded = this.loadThread(jobId);
    if (!loaded?.meta.recapTrigger) return undefined;
    return buildRecapProvenance(loaded.meta.recapTrigger, loaded.extras.recapVerified);
  }

  delegatedChildrenForJob(jobId: string): string[] {
    if (!this.db.isOpen) return [];
    const loaded = this.loadThread(jobId);
    const seen = new Set<string>();
    for (const item of loaded?.meta.linkedChildren ?? []) {
      if (item.child.trim()) seen.add(item.child.trim());
    }
    return [...seen];
  }

  latestErrorKind(jobId: string): string | undefined {
    if (!this.db.isOpen) return undefined;
    return this.loadThread(jobId)?.extras.errorKind;
  }

  supersededRecapCheckpoint(jobId: string, seq: number): boolean {
    const loaded = this.loadThread(jobId);
    if (!loaded) return false;
    const cp = loaded.meta.checkpointStates?.find((row) => row.seq === seq);
    return cp !== undefined && loaded.extras.recapRevision > (cp.recapRevision ?? 0);
  }

  recapPrompt(job: AgentJobRow): string {
    const edits = (this.loadThread(job.id)?.meta.recapEdits ?? []).slice(-16).join("\n").slice(-32000);
    return [job.ask, edits].filter(Boolean).join("\n\n");
  }

  hasBackgroundOrigin(jobId: string): boolean {
    return this.loadThread(jobId)?.extras.hasBackgroundOrigin === true;
  }

  bindConversation(id: string, conversationId: number, updatedAt: number): void {
    this.transaction(() => {
      this.updateJob(id, { conversationId, updatedAt });
    });
  }

  updateJob(id: string, patch: UpdateJobPatch): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      const loaded = this.loadThread(id);
      if (!loaded) return;
      const previous = loaded.job;
      const { beginTurn, ...fields } = patch;
      const values = jobFields(fields);
      if (patch.maxSteps === null || (typeof patch.maxSteps === "number" && patch.maxSteps <= 0)) {
        values.maxSteps = null;
        values.explicitMaxSteps = null;
      } else if (typeof patch.maxSteps === "number" && patch.maxSteps > 0) {
        values.maxSteps = Math.trunc(patch.maxSteps);
        values.explicitMaxSteps = (patch.explicitMaxSteps ?? true) ? true : null;
      } else if (patch.explicitMaxSteps === false) {
        values.explicitMaxSteps = null;
      }
      if (beginTurn) {
        values.turnStartSteps = previous.stepsUsed;
        values.turnStartTokens = previous.tokensUsed;
      }
      if (patch.text !== undefined) {
        values.text = typeof patch.text === "string" ? patch.text : null;
        values.textRef = isTextRef(patch.text) ? patch.text : null;
      }
      if (patch.state && patch.state !== previous.state) {
        values.error ??= null;
        values.stopReason ??= null;
      }
      if (
        patch.pendingTaskId === null ||
        (patch.pending === null && patch.state !== "queued") ||
        patch.state === "failed" ||
        patch.state === "done" ||
        patch.state === "stopped"
      ) {
        delete loaded.meta.approvalWake;
      }
      const job = structuredClone({ ...previous, ...values }) as AgentJobRow;
      for (const [key, value] of Object.entries(values)) if (value === null) Reflect.deleteProperty(job, key);
      loaded.job = job;
      this.saveThread(loaded);
      if (patch.state) this.changedJobs.add(id);
    });
  }

  expireReplies(city: string, now: number): void {
    if (!this.db.isOpen) return;
    for (const { job } of this.loadCityThreads(city)) {
      if (job.text && expiredReply(job, now)) this.updateJob(job.id, { text: null, updatedAt: job.updatedAt });
    }
  }

  recoverRunning(city: string, at: number): string[] {
    if (!this.db.isOpen) return [];
    return this.transaction(() => {
      const rawRows = this.db
        .prepare("select * from agent_threads where city = ? and state in ('queued', 'running') order by updated_at asc")
        .all(city) as Record<string, unknown>[];
      const candidates = rawRows.map(rowToThread).filter(({ job }) => {
        if (job.state === "running") return true;
        return this.runtime.interrupted.has(job.id);
      });
      const recovered: string[] = [];
      for (const { job, meta } of candidates) {
        this.db.prepare("update agent_computer_execution_leases set expires_at = 0 where job_id = ? and expires_at > 0").run(job.id);
        recovered.push(job.id);
        const admission = this.runtime.interrupted.get(job.id);
        const native = !!admission && admission.turn === job.taskId;
        if (native && admission.blocked) {
          this.finishJob(job.id, { state: "stopped", reason: "interrupted" }, at);
          continue;
        }
        if (native && admission.input.status === "done") {
          if (job.pending || job.question || job.pendingTaskId !== undefined) {
            this.updateJob(job.id, { pending: null, question: null, pendingTaskId: null, updatedAt: at });
          }
          continue;
        }
        if (job.pending || job.question) {
          this.updateJob(job.id, { state: "waiting_approval", updatedAt: at });
          continue;
        }
        if (native) continue;
        if (job.pendingTaskId !== undefined && meta.approvalWake?.decision) {
          this.updateJob(job.id, { state: "queued", updatedAt: at });
          continue;
        }
        if (meta.delegationOrigin?.peerWork !== undefined && job.clientId?.startsWith("personal-")) {
          this.updateJob(job.id, { state: "queued", updatedAt: at });
          continue;
        }
        if (job.conversationId === undefined && job.admittedInputSeq < job.inputSeq) {
          this.updateJob(job.id, { state: "queued", updatedAt: at });
          continue;
        }
        this.finishJob(job.id, { state: "stopped", reason: "interrupted" }, at);
      }
      return recovered;
    });
  }

  listQueuedJobs(city: string, includeInterrupted = false): AgentJobRow[] {
    if (!this.db.isOpen) return [];
    const sql = includeInterrupted
      ? "select * from agent_threads where city = ? and state in ('queued', 'running') order by updated_at asc"
      : "select * from agent_threads where city = ? and state = 'queued' order by updated_at asc";
    const rows = this.db.prepare(sql).all(city) as Record<string, unknown>[];
    const out: AgentJobRow[] = [];
    for (const row of rows) {
      const { job } = rowToThread(row);
      if (job.state === "queued" || (includeInterrupted && job.state === "running" && this.runtime.interrupted.has(job.id))) {
        out.push(job);
      }
    }
    return out;
  }

  getBotHead(city: string, ownerDid: string, botId: string): AgentBotHeadRow | undefined {
    if (!this.db.isOpen) return undefined;
    const cleanBot = botId.trim();
    if (!cleanBot) return undefined;
    const row = this.db
      .prepare("select * from agent_bot_heads where city = ? and owner_did = ? and bot_id = ? and has_head = 1")
      .get(city, ownerDid, cleanBot) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return rowToBotHead(row);
  }

  listKnownBotsForOwner(city: string, ownerDid: string): string[] {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare(`
        select bot_id, max(updated_at) as latest from (
          select bot_id, updated_at from agent_bot_heads where city = ? and owner_did = ? and has_head = 1
          union all
          select bot_id, updated_at from agent_memory_docs where city = ? and owner_did = ? and scope = 'bot' and trim(markdown) != '# MEMORY.md'
          union all
          select bot_id, updated_at from agent_bot_skills where city = ? and owner_did = ?
          union all
          select bot_id, updated_at from agent_routines where city = ? and owner_did = ?
          union all
          select bot_id, updated_at from agent_threads
          where city = ? and owner_did = ? and (dispatch_kind is null or dispatch_kind != 'evidence') and bot_id is not null and holder = '' and cap = ''
        )
        where bot_id is not null and bot_id != ''
        group by bot_id
        order by latest desc, bot_id asc
      `)
      .all(city, ownerDid, city, ownerDid, city, ownerDid, city, ownerDid, city, ownerDid) as Array<{ bot_id?: unknown }>;
    return rows.map((r) => (typeof r.bot_id === "string" ? r.bot_id : "")).filter((b) => b !== "");
  }

  upsertBotHead(input: UpsertBotHeadInput): AgentBotHeadRow {
    const cleanBot = input.bot.trim();
    if (!cleanBot) throw new SvcFailure("bad", "give a non-empty bot identifier");
    return this.transaction(() => {
      const existing = this.getBotHead(input.city, input.owner, cleanBot);
      const homeJobId = input.homeJobId === undefined ? (existing?.homeJobId ?? null) : input.homeJobId ? input.homeJobId.trim() : null;
      const soul = input.soul === undefined ? (existing?.soul ?? null) : input.soul && input.soul.trim() !== "" ? input.soul.trim() : null;
      const latestCkptJobId =
        input.latestCkptJobId === undefined
          ? (existing?.latestCkptJobId ?? null)
          : input.latestCkptJobId
            ? input.latestCkptJobId.trim()
            : null;
      const latestCkptSeq =
        input.latestCkptSeq === undefined
          ? (existing?.latestCkptSeq ?? null)
          : input.latestCkptSeq !== null
            ? Math.trunc(input.latestCkptSeq)
            : null;
      const latestCkptBytes =
        input.latestCkptBytes === undefined
          ? (existing?.latestCkptBytes ?? null)
          : input.latestCkptBytes !== null
            ? Math.trunc(input.latestCkptBytes)
            : null;
      const unread = input.markRead === true ? 0 : Math.max(0, (existing?.unread ?? 0) + Math.trunc(input.unreadDelta ?? 0));
      const lastSummary =
        input.lastSummary === undefined
          ? (existing?.lastSummary ?? null)
          : input.lastSummary && input.lastSummary.trim() !== ""
            ? input.lastSummary.trim()
            : null;
      const updatedAt = Math.trunc(input.updatedAt);

      this.db
        .prepare(`
          insert into agent_bot_heads (
            city, owner_did, bot_id, has_head, home_job_id, soul_text, latest_ckpt_job_id, latest_ckpt_seq, latest_ckpt_bytes,
            unread_count, last_summary, updated_at
          ) values (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(city, owner_did, bot_id) do update set
            has_head = 1,
            home_job_id = excluded.home_job_id,
            soul_text = excluded.soul_text,
            latest_ckpt_job_id = excluded.latest_ckpt_job_id,
            latest_ckpt_seq = excluded.latest_ckpt_seq,
            latest_ckpt_bytes = excluded.latest_ckpt_bytes,
            unread_count = excluded.unread_count,
            last_summary = excluded.last_summary,
            updated_at = excluded.updated_at
        `)
        .run(
          input.city,
          input.owner,
          cleanBot,
          homeJobId,
          soul,
          latestCkptJobId,
          latestCkptSeq,
          latestCkptBytes,
          unread,
          lastSummary,
          updatedAt,
        );

      const saved = this.getBotHead(input.city, input.owner, cleanBot);
      if (!saved) throw new Error("failed to persist agent_bot_heads entry");
      return saved;
    });
  }

  private parseStoredDocEntries(docRow: Record<string, unknown>, city: string, ownerDid: string, rowBot: string): AgentMemoryRow[] {
    const markdown = String(docRow.markdown ?? EMPTY_MEMORY_MARKDOWN);
    const updatedAt = Math.trunc(Number(docRow.updated_at ?? 0));
    const previous = parseDocMetaRows(docRow.meta_json, city, ownerDid, rowBot);
    return parseMemoryMarkdown(markdown, { city, owner: ownerDid, bot: rowBot, now: updatedAt, previous });
  }

  private mergeMemoryEntryLists(older: readonly AgentMemoryRow[], newer: readonly AgentMemoryRow[]): AgentMemoryRow[] {
    const byKey = new Map<string, AgentMemoryRow>();
    for (const entry of [...older, ...newer]) {
      const key = `${entry.topic.toLowerCase()}\0${entry.text}`;
      const prev = byKey.get(key);
      if (!prev || entry.updatedAt >= prev.updatedAt || (entry.origin === "owner" && prev.origin !== "owner")) {
        byKey.set(key, prev && entry.updatedAt < prev.updatedAt ? { ...entry, updatedAt: prev.updatedAt } : entry);
      }
    }
    const merged = [...byKey.values()];
    const latestArticle = merged
      .filter((row) => row.origin === "owner" && row.kind === "article")
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return latestArticle
      ? merged.filter((row) => !(row.origin === "owner" && row.kind === "article" && row.id !== latestArticle.id))
      : merged;
  }

  private migrateLegacyMemories(): void {
    const hasLegacy = Boolean(this.db.prepare("select 1 from sqlite_master where type = 'table' and name = 'agent_memories'").get());
    if (!hasLegacy) return;

    this.transaction(() => {
      const memoryColumns = this.db.prepare("pragma table_info(agent_memories)").all();
      for (const name of ["skill_json", "origin", "kind", "confirmed_in", "ends_on"]) {
        if (!memoryColumns.some((column) => column.name === name)) {
          this.db.exec(`alter table agent_memories add column ${name} text`);
        }
      }

      const allRows = this.db.prepare("select * from agent_memories order by updated_at asc, rowid asc").all() as Record<string, unknown>[];

      const skillsByScope = new Map<string, { city: string; owner: string; bot: string; rows: Record<string, unknown>[] }>();
      const docsByBucket = new Map<
        string,
        { city: string; owner: string; scope: MemoryDocScope; botId: string; rowBot: string; entries: AgentMemoryRow[] }
      >();

      for (const raw of allRows) {
        const city = String(raw.city ?? "");
        const owner = String(raw.owner_did ?? "");
        const rawBot = String(raw.bot_id ?? "").trim();
        if (!city || !owner) continue;

        if (raw.skill_json !== null && raw.skill_json !== undefined) {
          if (!rawBot) continue;
          const key = `${city}\0${owner}\0${rawBot}`;
          let group = skillsByScope.get(key);
          if (!group) {
            group = { city, owner, bot: rawBot, rows: [] };
            skillsByScope.set(key, group);
          }
          group.rows.push(raw);
          continue;
        }

        let scope: MemoryDocScope;
        let botId: string;
        let rowBot: string;
        if (owner === city) {
          if (!rawBot) continue;
          scope = "city";
          botId = rawBot;
          rowBot = rawBot;
        } else if (raw.kind === "profile" || raw.kind === "article") {
          scope = "user";
          botId = "";
          rowBot = "shared";
        } else {
          if (!rawBot) continue;
          scope = "bot";
          botId = rawBot;
          rowBot = rawBot;
        }

        const bucketKey = `${city}\0${owner}\0${scope}\0${botId}`;
        let bucket = docsByBucket.get(bucketKey);
        if (!bucket) {
          bucket = { city, owner, scope, botId, rowBot, entries: [] };
          docsByBucket.set(bucketKey, bucket);
        }
        bucket.entries.push(legacyRowToMemory(raw, rowBot));
      }

      const selectExistingSkills = this.db.prepare("select slug from agent_bot_skills where city = ? and owner_did = ? and bot_id = ?");
      const backfillSkillOriginStmt = this.db.prepare(
        "update agent_bot_skills set origin = ?, steps_json = coalesce(steps_json, ?) where city = ? and owner_did = ? and bot_id = ? and slug = ?",
      );
      const insertSkillStmt = this.db.prepare(`
        insert into agent_bot_skills (city, owner_did, bot_id, slug, name, description, content, origin, steps_json, updated_at)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(city, owner_did, bot_id, slug) do update set
          name = excluded.name,
          description = excluded.description,
          content = excluded.content,
          origin = excluded.origin,
          steps_json = excluded.steps_json,
          updated_at = excluded.updated_at
      `);

      for (const group of skillsByScope.values()) {
        const existingRows = selectExistingSkills.all(group.city, group.owner, group.bot) as Array<{ slug?: unknown }>;
        const existingSlugs = new Set<string>(existingRows.map((r) => String(r.slug ?? "")).filter(Boolean));
        const usedSlugs = new Set<string>(existingSlugs);

        for (const raw of group.rows) {
          const skill = readBotSkill(raw);
          if (!skill) continue;
          const origin: SkillOrigin = raw.origin === "agent" ? "agent" : raw.origin === "owner" ? "owner" : "workspace";
          const stepsJson = JSON.stringify(skill.steps);
          const storedSlug = readSkillSlug(raw);
          if (storedSlug && existingSlugs.has(storedSlug)) {
            backfillSkillOriginStmt.run(origin, stepsJson, group.city, group.owner, group.bot, storedSlug);
            continue;
          }
          const slug =
            storedSlug && !usedSlugs.has(storedSlug) ? storedSlug : allocateSkillSlug(skill.name, String(raw.id ?? skill.name), usedSlugs);
          usedSlugs.add(slug);
          existingSlugs.add(slug);
          const content = renderBotSkillMarkdown(slug, skill);
          insertSkillStmt.run(
            group.city,
            group.owner,
            group.bot,
            slug,
            skill.name,
            skill.summary,
            content,
            origin,
            stepsJson,
            Math.trunc(Number(raw.updated_at ?? 0)),
          );
        }
      }

      const selectExistingDoc = this.db.prepare(
        "select * from agent_memory_docs where city = ? and owner_did = ? and scope = ? and bot_id = ?",
      );
      const upsertDocStmt = this.db.prepare(`
        insert into agent_memory_docs (city, owner_did, scope, bot_id, markdown, meta_json, revision, updated_at)
        values (?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(city, owner_did, scope, bot_id) do update set
          markdown = excluded.markdown,
          meta_json = excluded.meta_json,
          revision = excluded.revision,
          updated_at = excluded.updated_at
      `);

      for (const bucket of docsByBucket.values()) {
        const existingDoc = selectExistingDoc.get(bucket.city, bucket.owner, bucket.scope, bucket.botId) as
          | Record<string, unknown>
          | undefined;
        const priorEntries = existingDoc ? this.parseStoredDocEntries(existingDoc, bucket.city, bucket.owner, bucket.rowBot) : [];
        const deduped = this.mergeMemoryEntryLists(priorEntries, bucket.entries);
        if (deduped.length === 0) continue;
        const markdown = renderMemoryMarkdown(deduped, "# MEMORY.md", EMPTY_MEMORY_MARKDOWN);
        const reconciled = parseMemoryMarkdown(markdown, {
          city: bucket.city,
          owner: bucket.owner,
          bot: bucket.rowBot,
          now: Math.max(...deduped.map((e) => e.updatedAt)),
          previous: deduped,
        });
        const updatedAt = Math.max(Number(existingDoc?.updated_at ?? 0), ...reconciled.map((entry) => entry.updatedAt));
        const revision = Math.max(1, Number(existingDoc?.revision ?? 0) + 1, reconciled.length);
        upsertDocStmt.run(
          bucket.city,
          bucket.owner,
          bucket.scope,
          bucket.botId,
          markdown,
          serializeDocMetaRows(reconciled),
          revision,
          updatedAt,
        );
      }

      this.db.exec("drop index if exists agent_memories_owner_bot; drop table agent_memories;");
    });
  }

  private readDocRow(city: string, ownerDid: string, target: MemoryDocTarget): Record<string, unknown> | undefined {
    if (!this.db.isOpen) return undefined;
    return this.db
      .prepare("select * from agent_memory_docs where city = ? and owner_did = ? and scope = ? and bot_id = ?")
      .get(city, ownerDid, target.scope, target.botId) as Record<string, unknown> | undefined;
  }

  private readDocEntriesChronological(city: string, ownerDid: string, target: MemoryDocTarget): AgentMemoryRow[] {
    const docRow = this.readDocRow(city, ownerDid, target);
    if (!docRow) return [];
    return this.parseStoredDocEntries(docRow, city, ownerDid, target.rowBot);
  }

  private writeDocEntries(city: string, ownerDid: string, target: MemoryDocTarget, entries: readonly AgentMemoryRow[], now: number): void {
    const markdown = renderMemoryMarkdown(entries, "# MEMORY.md", EMPTY_MEMORY_MARKDOWN);
    const reconciled = parseMemoryMarkdown(markdown, {
      city,
      owner: ownerDid,
      bot: target.rowBot,
      now,
      previous: entries,
    });
    const updatedAt = Math.max(Math.trunc(now), ...reconciled.map((e) => e.updatedAt));
    this.db
      .prepare(`
        insert into agent_memory_docs (city, owner_did, scope, bot_id, markdown, meta_json, revision, updated_at)
        values (?, ?, ?, ?, ?, ?, 1, ?)
        on conflict(city, owner_did, scope, bot_id) do update set
          markdown = excluded.markdown,
          meta_json = excluded.meta_json,
          revision = agent_memory_docs.revision + 1,
          updated_at = max(agent_memory_docs.updated_at, excluded.updated_at)
      `)
      .run(city, ownerDid, target.scope, target.botId, markdown, serializeDocMetaRows(reconciled), updatedAt);
  }

  memoryRevision(city: string, owner: string, bot: string): string {
    const target = resolveMemoryDocTarget(city, owner, bot);
    if (!target) throw new SvcFailure("bad", "give a non-empty bot identifier");
    if (!this.db.isOpen) return "doc:0";
    const docRow = this.readDocRow(city, owner, target);
    const rev = Math.max(0, Math.trunc(Number(docRow?.revision ?? 0)));
    const entries = docRow ? this.parseStoredDocEntries(docRow, city, owner, target.rowBot) : [];
    const markdown = normalizeMemoryMarkdown(String(docRow?.markdown ?? EMPTY_MEMORY_MARKDOWN));
    return `doc:${rev}:${hashCommandInput({ markdown, entries })}`;
  }

  getMemoryDoc(city: string, ownerDid: string, botId: string): MemoryDocSnapshot {
    if (!this.db.isOpen) {
      return { markdown: EMPTY_MEMORY_MARKDOWN, revision: 0, updatedAt: 0, empty: true };
    }
    const target = resolveMemoryDocTarget(city, ownerDid, botId);
    if (!target) {
      return { markdown: EMPTY_MEMORY_MARKDOWN, revision: 0, updatedAt: 0, empty: true };
    }
    const docRow = this.readDocRow(city, ownerDid, target);
    if (!docRow) {
      return { markdown: EMPTY_MEMORY_MARKDOWN, revision: 0, updatedAt: 0, empty: true };
    }
    const markdown = normalizeMemoryMarkdown(String(docRow.markdown ?? EMPTY_MEMORY_MARKDOWN));
    if (isEmptyMemoryMarkdown(markdown)) {
      return { markdown: EMPTY_MEMORY_MARKDOWN, revision: 0, updatedAt: 0, empty: true };
    }
    return {
      markdown,
      revision: Math.max(1, Math.trunc(Number(docRow.revision ?? 1))),
      updatedAt: Math.trunc(Number(docRow.updated_at ?? 0)),
      empty: false,
    };
  }

  getMemoryMarkdown(city: string, ownerDid: string, botId: string): string {
    return this.getMemoryDoc(city, ownerDid, botId).markdown;
  }

  getSharedMemoryDoc(city: string, ownerDid: string): MemoryDocSnapshot {
    if (ownerDid === city) {
      return { markdown: EMPTY_MEMORY_MARKDOWN, revision: 0, updatedAt: 0, empty: true };
    }
    return this.getMemoryDoc(city, ownerDid, "shared");
  }

  getSharedMemoryMarkdown(city: string, ownerDid: string): string {
    return this.getSharedMemoryDoc(city, ownerDid).markdown;
  }

  skillHeadings(city: string, owner: string, bot: string) {
    if (!this.db.isOpen || !bot.trim()) return [];
    const rows = this.db
      .prepare(
        "select slug, name, description, updated_at from agent_bot_skills where city=? and owner_did=? and bot_id=? order by updated_at desc, slug",
      )
      .all(city, owner, bot.trim());
    return rows.map((row) => ({
      slug: String(row.slug),
      name: String(row.name),
      description: String(row.description),
      updatedAt: Number(row.updated_at),
    }));
  }

  readBotSkill(city: string, owner: string, bot: string, slug: string) {
    if (!this.db.isOpen || !bot.trim() || !isValidSkillSlug(slug)) return;
    const row = this.db
      .prepare("select * from agent_bot_skills where city=? and owner_did=? and bot_id=? and slug=?")
      .get(city, owner, bot.trim(), slug);
    return row && rowToBotSkill(row);
  }

  listBotSkillFiles(city: string, ownerDid: string, botId: string): AgentBotSkillRow[] {
    if (!this.db.isOpen) return [];
    const cleanBot = botId.trim();
    if (!cleanBot) return [];
    const rows = this.db
      .prepare("select * from agent_bot_skills where city = ? and owner_did = ? and bot_id = ? order by slug asc")
      .all(city, ownerDid, cleanBot) as Record<string, unknown>[];
    return rows.map(rowToBotSkill);
  }

  saveBotSkill(input: SaveBotSkillInput): AgentBotSkillRow {
    const cleanBot = input.bot.trim();
    if (!cleanBot) throw new SvcFailure("bad", "give a non-empty bot identifier");
    const now = Math.trunc(input.now);
    const origin: SkillOrigin = input.origin ?? "owner";
    return this.transaction(() => {
      const existing = this.listBotSkillFiles(input.city, input.owner, cleanBot);
      const usedSlugs = new Set(existing.map((item) => item.slug));
      const slug = input.slug?.trim() || allocateSkillSlug(input.skill.name, input.skill.name, usedSlugs);
      if (!isValidSkillSlug(slug)) throw new SvcFailure("bad", "Invalid skill slug.");
      const content = input.content ?? renderBotSkillMarkdown(slug, input.skill);
      if (Buffer.byteLength(content, "utf8") > MAX_BOT_MEMORY_BYTES) {
        throw new SvcFailure("big", `SKILL.md exceeds ${MAX_BOT_MEMORY_BYTES} byte limit`);
      }
      const stepsJson = JSON.stringify(input.skill.steps);
      this.db
        .prepare(`
          insert into agent_bot_skills (city, owner_did, bot_id, slug, name, description, content, origin, steps_json, updated_at)
          values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(city, owner_did, bot_id, slug) do update set
            previous = json_object('name', name, 'summary', description, 'content', content, 'steps_json', steps_json),
            name = excluded.name,
            description = excluded.description,
            content = excluded.content,
            origin = excluded.origin,
            steps_json = excluded.steps_json,
            updated_at = max(updated_at + 1, excluded.updated_at)
        `)
        .run(input.city, input.owner, cleanBot, slug, input.skill.name, input.skill.summary, content, origin, stepsJson, now);
      const saved = this.readBotSkill(input.city, input.owner, cleanBot, slug);
      if (!saved) throw new Error("failed to save bot skill");
      return saved;
    });
  }

  deleteBotSkill(city: string, ownerDid: string, botId: string, slug: string): boolean {
    if (!this.db.isOpen) return false;
    const cleanBot = botId.trim();
    const cleanSlug = slug.trim();
    if (!cleanBot || !isValidSkillSlug(cleanSlug)) return false;
    const res = this.db
      .prepare("delete from agent_bot_skills where city = ? and owner_did = ? and bot_id = ? and slug = ?")
      .run(city, ownerDid, cleanBot, cleanSlug);
    return Number(res.changes ?? 0) > 0;
  }

  syncWorkspaceBotSkills(input: SyncWorkspaceBotSkillsInput): AgentBotSkillRow[] {
    const cleanBot = input.bot.trim();
    if (!cleanBot) throw new SvcFailure("bad", "give a non-empty bot identifier");
    const now = Math.trunc(input.now);
    const bySlug = new Map<string, ReturnType<typeof parseBotSkillMarkdown>>();
    for (const file of input.files) {
      if (Buffer.byteLength(file.content, "utf8") > MAX_BOT_MEMORY_BYTES) {
        throw new SvcFailure("big", `SKILL.md exceeds ${MAX_BOT_MEMORY_BYTES} byte limit`);
      }
      let parsed: ReturnType<typeof parseBotSkillMarkdown>;
      try {
        parsed = parseBotSkillMarkdown(file.content, file.slug);
      } catch (err) {
        throw new SvcFailure("bad", err instanceof Error ? err.message : "Invalid SKILL.md");
      }
      bySlug.set(parsed.slug, parsed);
    }

    return this.transaction(() => {
      const existing = new Map(this.listBotSkillFiles(input.city, input.owner, cleanBot).map((row) => [row.slug, row]));
      for (const parsed of bySlug.values()) {
        const { slug, content, skill } = parsed;
        const file = existing.get(slug);
        if (file?.content === content) continue;
        if (input.base && input.base.get(slug) !== file?.updatedAt)
          throw new SvcFailure("conflict", "This skill changed. Read the latest version first.");
        if (file?.origin === "owner" || (input.base && file?.origin === "agent"))
          throw new SvcFailure("deny", "Edit this skill in the assistant’s skill list.");
        this.saveBotSkill({
          city: input.city,
          owner: input.owner,
          bot: cleanBot,
          slug,
          skill,
          content,
          origin: "workspace",
          now,
        });
      }
      return this.listBotSkillFiles(input.city, input.owner, cleanBot);
    });
  }

  listMemories(city: string, ownerDid: string, botId: string): AgentMemoryRow[] {
    if (!this.db.isOpen) return [];
    const target = resolveMemoryDocTarget(city, ownerDid, botId);
    if (!target) return [];
    return [...this.readDocEntriesChronological(city, ownerDid, target)].sort(
      (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
    );
  }

  listSharedMemories(city: string, ownerDid: string): AgentMemoryRow[] {
    if (ownerDid === city) return [];
    return this.listMemories(city, ownerDid, "shared");
  }

  countMemories(city: string, ownerDid: string, botId: string): number {
    if (!this.db.isOpen) return 0;
    const target = resolveMemoryDocTarget(city, ownerDid, botId);
    if (!target) return 0;
    return this.readDocEntriesChronological(city, ownerDid, target).length;
  }

  saveMemory(input: SaveMemoryInput): AgentMemoryRow {
    const target = resolveMemoryDocTarget(input.city, input.owner, input.bot);
    if (!target) throw new SvcFailure("bad", "give a non-empty bot identifier");
    const rawText = input.text
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .trim();
    if (!rawText) throw new SvcFailure("bad", "give non-empty memory text");
    const now = Math.trunc(input.now);
    const resolved = resolveSaveTextAndExpiry(rawText, now, input.until, input.endsOn);
    const cleanText = resolved.text;
    const endsOn = resolved.endsOn;
    const byteLen = Buffer.byteLength(cleanText, "utf8");
    if (byteLen > MAX_BOT_MEMORY_BYTES) {
      throw new SvcFailure("big", `memory text exceeds ${MAX_BOT_MEMORY_BYTES} byte limit`);
    }
    const cleanTopic = input.topic?.trim() || "General";
    const requestedId = input.id?.trim() || undefined;
    if (requestedId?.startsWith("obs_")) throw new SvcFailure("bad", "Choose an existing observation.");

    return this.transaction(() => {
      const factRows = this.readDocEntriesChronological(input.city, input.owner, target);
      const article = input.origin === "owner" && input.kind === "article";
      const pinned = new Map(
        factRows.filter((row) => input.appendOnly || (row.origin === "owner" && row.kind !== "general")).map((row) => [row.id, row.kind]),
      );
      const current = article ? factRows.find((row) => pinned.get(row.id) === "article") : undefined;
      if (current && requestedId && current.id !== requestedId) {
        throw new SvcFailure("conflict", "The article preference has changed.");
      }
      const explicitId = requestedId ?? current?.id;
      const canMatch = (id: string) => !pinned.has(id) || (input.origin === "owner" && pinned.get(id) === input.kind);
      const conflict = factRows.some((row) => {
        if (row.id === explicitId || row.topic.toLowerCase() !== cleanTopic.toLowerCase() || row.text !== cleanText) return false;
        if (article) return row.origin === "owner";
        return pinned.has(row.id) && (explicitId !== undefined || !canMatch(row.id));
      });
      if (conflict) throw new SvcFailure("conflict", "A personal memory already contains this preference.");

      const source = memorySource(input.origin, input.kind, input.confirmedIn);
      let entries: AgentMemoryRow[] = [...factRows];
      let targetId: string;
      const byExplicitIdx = explicitId ? entries.findIndex((e) => e.id === explicitId) : -1;
      if (byExplicitIdx >= 0) {
        const currentEntry = entries[byExplicitIdx]!;
        targetId = currentEntry.id;
        entries[byExplicitIdx] = {
          id: targetId,
          city: currentEntry.city,
          owner: currentEntry.owner,
          bot: target.rowBot,
          topic: cleanTopic,
          text: cleanText,
          ...(endsOn ? { endsOn } : {}),
          ...source,
          updatedAt: now,
        };
      } else if (explicitId) {
        targetId = explicitId;
        entries.push({
          id: targetId,
          city: input.city,
          owner: input.owner,
          bot: target.rowBot,
          topic: cleanTopic,
          text: cleanText,
          ...(endsOn ? { endsOn } : {}),
          ...source,
          updatedAt: now,
        });
      } else {
        const exactIdx = entries.findIndex((e) => e.topic.toLowerCase() === cleanTopic.toLowerCase() && e.text === cleanText);
        if (exactIdx >= 0) {
          const currentEntry = entries[exactIdx]!;
          targetId = currentEntry.id;
          entries[exactIdx] = {
            id: targetId,
            city: currentEntry.city,
            owner: currentEntry.owner,
            bot: target.rowBot,
            topic: cleanTopic,
            text: cleanText,
            ...(endsOn ? { endsOn } : {}),
            ...source,
            updatedAt: now,
          };
        } else {
          const field = !article && /^[\p{L}][\p{L} _-]{0,31}:/u.exec(cleanText)?.[0].toLowerCase();
          const fieldMatches = field
            ? entries
                .map((e, idx) => ({ e, idx }))
                .filter(
                  ({ e }) => canMatch(e.id) && e.topic.toLowerCase() === cleanTopic.toLowerCase() && e.text.toLowerCase().startsWith(field),
                )
            : [];
          if (fieldMatches.length === 1 && fieldMatches[0]) {
            const matchIdx = fieldMatches[0].idx;
            const currentEntry = fieldMatches[0].e;
            targetId = currentEntry.id;
            entries[matchIdx] = {
              id: targetId,
              city: currentEntry.city,
              owner: currentEntry.owner,
              bot: target.rowBot,
              topic: cleanTopic,
              text: cleanText,
              ...(endsOn ? { endsOn } : {}),
              ...source,
              updatedAt: now,
            };
          } else {
            const base = deterministicMemoryId(cleanTopic, cleanText);
            const reserved = new Set(factRows.map((row) => row.id));
            targetId = base;
            for (let n = 1; reserved.has(targetId); n++) targetId = `${base}_${n}`;
            entries.push({
              id: targetId,
              city: input.city,
              owner: input.owner,
              bot: target.rowBot,
              topic: cleanTopic,
              text: cleanText,
              ...(endsOn ? { endsOn } : {}),
              ...source,
              updatedAt: now,
            });
          }
        }
      }

      entries = entries.filter(
        (row) => row.id === targetId || row.topic.toLowerCase() !== cleanTopic.toLowerCase() || row.text !== cleanText,
      );

      const saved = entries.find((e) => e.id === targetId);
      if (!saved) throw new SvcFailure("bad", "Use plain text for this memory.");
      const singleRendered = renderMemoryMarkdown([saved], "# MEMORY.md", EMPTY_MEMORY_MARKDOWN);
      const singleParsed = parseMemoryMarkdown(singleRendered, {
        city: input.city,
        owner: input.owner,
        bot: target.rowBot,
        now,
        previous: [saved],
      });
      if (singleParsed.length !== 1 || singleParsed[0]?.topic !== cleanTopic || singleParsed[0]?.text !== cleanText) {
        throw new SvcFailure("bad", "Use plain text for this memory.");
      }

      while (
        entries.length > MAX_BOT_MEMORIES ||
        Buffer.byteLength(renderMemoryMarkdown(entries, "# MEMORY.md", EMPTY_MEMORY_MARKDOWN), "utf8") > MAX_BOT_MEMORY_BYTES
      ) {
        let evictIdx = -1;
        for (let i = 0; i < entries.length; i++) {
          const candidate = entries[i]!;
          if (candidate.id === targetId || pinned.has(candidate.id)) continue;
          if (evictIdx < 0 || candidate.updatedAt < entries[evictIdx]!.updatedAt) {
            evictIdx = i;
          }
        }
        if (evictIdx < 0) {
          throw new SvcFailure("big", "Memory is full. Update or remove a saved entry first.");
        }
        entries.splice(evictIdx, 1);
      }

      this.writeDocEntries(input.city, input.owner, target, entries, now);
      return saved;
    });
  }

  deleteMemory(city: string, ownerDid: string, botId: string, id: string): boolean {
    if (!this.db.isOpen) return false;
    const cleanId = id.trim();
    const target = resolveMemoryDocTarget(city, ownerDid, botId);
    if (!cleanId || !target) return false;

    return this.transaction(() => {
      const entries = this.readDocEntriesChronological(city, ownerDid, target);
      const remaining = entries.filter((entry) => entry.id !== cleanId);
      if (remaining.length === entries.length) return false;
      const docRow = this.readDocRow(city, ownerDid, target);
      const nextAt = Math.trunc(Number(docRow?.updated_at ?? 0));
      this.writeDocEntries(city, ownerDid, target, remaining, nextAt);
      return true;
    });
  }

  pruneEndedMemories(city: string, ownerDid: string, botId: string, now: number): boolean {
    if (!this.db.isOpen) return false;
    const target = resolveMemoryDocTarget(city, ownerDid, botId);
    if (!target) return false;
    const today = latestEndedDate(new Date(Math.trunc(now)));
    return this.transaction(() => {
      const entries = this.readDocEntriesChronological(city, ownerDid, target);
      if (entries.length === 0) return false;
      const remaining = entries.filter((row) => {
        const end = row.endsOn ?? endDate(row.text);
        return end === null || end >= today;
      });
      if (remaining.length === entries.length) return false;
      this.writeDocEntries(city, ownerDid, target, remaining, Math.trunc(now));
      return true;
    });
  }

  getRoutine(city: string, id: string): AgentRoutineRow | undefined {
    if (!this.db.isOpen) return undefined;
    const cleanId = id.trim();
    if (!cleanId) return undefined;
    const row = this.db.prepare("select * from agent_routines where city = ? and id = ?").get(city, cleanId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToRoutine(row) : undefined;
  }

  listRoutines(city: string, ownerDid: string, botId?: string): AgentRoutineRow[] {
    if (!this.db.isOpen) return [];
    const cleanBot = botId?.trim();
    if (cleanBot) {
      const rows = this.db
        .prepare("select * from agent_routines where city = ? and owner_did = ? and bot_id = ? order by updated_at desc, id asc")
        .all(city, ownerDid, cleanBot) as Record<string, unknown>[];
      return rows.map(rowToRoutine);
    }
    const rows = this.db
      .prepare("select * from agent_routines where city = ? and owner_did = ? order by updated_at desc, id asc")
      .all(city, ownerDid) as Record<string, unknown>[];
    return rows.map(rowToRoutine);
  }

  listEnabledRoutinesInCity(city: string): AgentRoutineRow[] {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare("select * from agent_routines where city = ? and enabled = 1 order by created_at asc, id asc")
      .all(city) as Record<string, unknown>[];
    return rows.map(rowToRoutine);
  }

  countRoutines(city: string, ownerDid: string, botId?: string): number {
    if (!this.db.isOpen) return 0;
    const cleanBot = botId?.trim();
    if (cleanBot) {
      const row = this.db
        .prepare("select count(*) as c from agent_routines where city = ? and owner_did = ? and bot_id = ?")
        .get(city, ownerDid, cleanBot) as { c?: unknown } | undefined;
      return Math.trunc(Number(row?.c ?? 0));
    }
    const row = this.db.prepare("select count(*) as c from agent_routines where city = ? and owner_did = ?").get(city, ownerDid) as
      | { c?: unknown }
      | undefined;
    return Math.trunc(Number(row?.c ?? 0));
  }

  saveRoutine(input: SaveRoutineInput): AgentRoutineRow {
    const cleanBot = input.bot.trim();
    const cleanName = input.name.trim();
    const cleanPrompt = input.prompt.trim();
    if (!cleanBot) throw new SvcFailure("bad", "give a non-empty bot identifier");
    if (!cleanName) throw new SvcFailure("bad", "give a non-empty routine name");
    if (!cleanPrompt) throw new SvcFailure("bad", "give a non-empty routine prompt");
    const explicitId = input.id?.trim() || undefined;
    const now = Math.trunc(input.now);
    const serializedPlugins =
      input.plugins !== undefined
        ? JSON.stringify([...new Set(input.plugins.map((p) => p.trim().toLowerCase()).filter((p) => p !== ""))])
        : null;

    return this.transaction(() => {
      let existing: AgentRoutineRow | undefined;
      if (explicitId) {
        const anyExisting = this.db.prepare("select * from agent_routines where id = ?").get(explicitId) as
          | Record<string, unknown>
          | undefined;
        if (anyExisting) {
          const parsed = rowToRoutine(anyExisting);
          if (parsed.city !== input.city || parsed.owner !== input.owner) {
            throw new SvcFailure("deny", "routine belongs to another owner");
          }
          existing = parsed;
        }
      }

      let lastCursor = input.lastCursor === undefined ? (existing?.lastCursor ?? null) : input.lastCursor;
      if (recapDelay(input.schedule) !== undefined) {
        if (input.owner !== input.city || cleanBot !== RECAP_BOT || input.triggerKind !== "schedule")
          throw new SvcFailure("deny", "Only the city’s Pol assistant can prepare event recaps.");
        if (
          this.listRoutines(input.city, input.owner, cleanBot).some((r) => r.id !== existing?.id && recapDelay(r.schedule) !== undefined)
        ) {
          throw new SvcFailure("bad", "Edit the existing event recap routine.");
        }
        if (existing && recapDelay(existing.schedule) !== undefined) {
          lastCursor = !existing.enabled && input.enabled ? String(now) : (existing.lastCursor ?? null);
        }
      }
      if (!existing) {
        const cap = input.owner === input.city ? MAX_CITY_ROUTINES : MAX_RESIDENT_ROUTINES;
        const currentCount = this.countRoutines(input.city, input.owner);
        if (currentCount >= cap) {
          throw new SvcFailure("big", `routine limit of ${cap} reached`);
        }
      }

      const id = explicitId ?? `rtn_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const createdAt = existing?.createdAt ?? now;

      this.db
        .prepare(`
          insert into agent_routines (
            id, city, owner_did, asker_did, bot_id, role_id, name, prompt, enabled, trigger_kind,
            schedule, timezone, event_type, plugins_json, last_cursor, last_run_at, last_status, last_job_id,
            created_at, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(id) do update set
            asker_did = excluded.asker_did,
            bot_id = excluded.bot_id,
            role_id = excluded.role_id,
            name = excluded.name,
            prompt = excluded.prompt,
            enabled = excluded.enabled,
            trigger_kind = excluded.trigger_kind,
            schedule = excluded.schedule,
            timezone = excluded.timezone,
            event_type = excluded.event_type,
            plugins_json = excluded.plugins_json,
            last_cursor = excluded.last_cursor,
            updated_at = excluded.updated_at
        `)
        .run(
          id,
          input.city,
          input.owner,
          input.asker,
          cleanBot,
          input.role,
          cleanName,
          cleanPrompt,
          input.enabled ? 1 : 0,
          input.triggerKind,
          input.schedule ?? null,
          input.timezone ?? null,
          input.eventType ?? null,
          serializedPlugins,
          lastCursor,
          existing?.lastRunAt ?? null,
          existing?.lastStatus ?? null,
          existing?.lastJob ?? null,
          createdAt,
          now,
        );

      const saved = this.getRoutine(input.city, id);
      if (!saved) throw new Error("failed to save routine");
      this.changedRoutines.add(input.city);
      return saved;
    });
  }

  updateRoutineRun(city: string, id: string, patch: UpdateRoutineRunPatch): void {
    if (!this.db.isOpen) return;
    const sets: string[] = ["updated_at = ?"];
    const args: Array<string | number | null> = [Math.trunc(patch.updatedAt)];
    if (patch.enabled !== undefined) {
      sets.push("enabled = ?");
      args.push(patch.enabled ? 1 : 0);
    }
    if (patch.lastCursor !== undefined) {
      sets.push("last_cursor = ?");
      args.push(patch.lastCursor);
    }
    if (patch.lastRunAt !== undefined) {
      sets.push("last_run_at = ?");
      args.push(Math.trunc(patch.lastRunAt));
    }
    if (patch.lastStatus !== undefined) {
      sets.push("last_status = ?");
      args.push(patch.lastStatus);
    }
    if (patch.lastJob !== undefined) {
      sets.push("last_job_id = ?");
      args.push(patch.lastJob);
    }
    args.push(city, id.trim());
    this.db.prepare(`update agent_routines set ${sets.join(", ")} where city = ? and id = ?`).run(...args);
  }

  deleteRoutine(city: string, ownerDid: string, id: string): boolean {
    if (!this.db.isOpen) return false;
    const cleanId = id.trim();
    if (!cleanId) return false;
    return this.transaction(() => {
      const res = this.db.prepare("delete from agent_routines where city = ? and owner_did = ? and id = ?").run(city, ownerDid, cleanId);
      if (res.changes) this.changedRoutines.add(city);
      return Boolean(res.changes);
    });
  }

  upsertCityPass(input: UpsertCityPassInput): AgentCityPassRow {
    const cleanBot = input.bot.trim().toLowerCase();
    const now = Math.trunc(input.now);
    const canJson = JSON.stringify([...input.can]);
    const endMs = input.end !== undefined ? Math.trunc(input.end) : null;
    return this.transaction(() => {
      const existing = this.getCityPass(input.city, cleanBot);
      const createdAt = existing ? existing.createdAt : now;
      this.db
        .prepare(
          `insert into agent_city_passes (
            city, bot_id, record_key, who_did, secret_hex, cap_cid, can_json, end_ms, created_at, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(city, bot_id) do update set
            record_key = excluded.record_key,
            who_did = excluded.who_did,
            secret_hex = '',
            cap_cid = excluded.cap_cid,
            can_json = excluded.can_json,
            end_ms = excluded.end_ms,
            updated_at = excluded.updated_at`,
        )
        .run(input.city, cleanBot, input.key, input.who, "", input.cap, canJson, endMs, createdAt, now);
      const saved = this.getCityPass(input.city, cleanBot);
      if (!saved) throw new Error("failed to save city pass");
      return saved;
    });
  }

  getCityPass(city: string, bot: string): AgentCityPassRow | undefined {
    if (!this.db.isOpen) return undefined;
    const cleanBot = bot.trim().toLowerCase();
    if (!cleanBot) return undefined;
    const row = this.db.prepare("select * from agent_city_passes where city = ? and bot_id = ?").get(city, cleanBot) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToCityPass(row) : undefined;
  }

  listCityPasses(city: string, bot?: string): AgentCityPassRow[] {
    if (!this.db.isOpen) return [];
    const cleanBot = bot?.trim().toLowerCase();
    if (cleanBot) {
      const single = this.getCityPass(city, cleanBot);
      return single ? [single] : [];
    }
    const rows = this.db.prepare("select * from agent_city_passes where city = ? order by updated_at desc, bot_id asc").all(city) as Record<
      string,
      unknown
    >[];
    return rows.map(rowToCityPass);
  }

  deleteCityPass(city: string, bot: string): boolean {
    if (!this.db.isOpen) return false;
    const cleanBot = bot.trim().toLowerCase();
    if (!cleanBot) return false;
    const res = this.db.prepare("delete from agent_city_passes where city = ? and bot_id = ?").run(city, cleanBot);
    return Number(res.changes ?? 0) > 0;
  }

  sandboxLeases(city: string): SandboxLeases {
    return new SandboxLeases(this.db, city);
  }

  getComputer(computerKey: string): AgentComputerRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select * from agent_computers where computer_key = ?").get(computerKey) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToComputer(row) : undefined;
  }

  upsertComputer(input: UpsertComputerInput): AgentComputerRow {
    return this.transaction(() => {
      const existing = this.getComputer(input.computerKey);
      if (existing && (existing.city !== input.city || existing.owner !== input.owner || existing.scope !== input.scope)) {
        throw new SvcFailure("deny", "This computer belongs to another workspace.");
      }
      const vmName = input.vmName === undefined ? (existing?.vmName ?? null) : input.vmName || null;
      const homeSeq = input.homeSeq === undefined ? (existing?.homeSeq ?? 0) : Math.max(0, Math.trunc(input.homeSeq));
      const restorePending = input.restorePending === undefined ? (existing?.restorePending ?? false) : input.restorePending;
      this.db
        .prepare(
          `insert into agent_computers (
            computer_key, city, owner_did, scope, state, vm_name, home_seq, restore_pending, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(computer_key) do update set
            state = excluded.state,
            vm_name = excluded.vm_name,
            home_seq = excluded.home_seq,
            restore_pending = excluded.restore_pending,
            updated_at = excluded.updated_at`,
        )
        .run(
          input.computerKey,
          input.city,
          input.owner,
          input.scope,
          input.state,
          vmName,
          homeSeq,
          restorePending ? 1 : 0,
          input.updatedAt,
        );
      const saved = this.getComputer(input.computerKey);
      if (!saved) throw new Error("failed to save computer row");
      return saved;
    });
  }

  setComputerState(
    computerKey: string,
    patch: {
      readonly state?: AgentComputerState;
      readonly vmName?: string | null;
      readonly homeSeq?: number;
      readonly restorePending?: boolean;
      readonly updatedAt: number;
    },
  ): AgentComputerRow | undefined {
    return this.transaction(() => {
      const existing = this.getComputer(computerKey);
      if (!existing) return undefined;
      return this.upsertComputer({
        computerKey,
        city: existing.city,
        owner: existing.owner,
        scope: existing.scope,
        state: patch.state ?? existing.state,
        vmName: patch.vmName === undefined ? (existing.vmName ?? null) : patch.vmName,
        homeSeq: patch.homeSeq === undefined ? existing.homeSeq : patch.homeSeq,
        restorePending: patch.restorePending === undefined ? existing.restorePending : patch.restorePending,
        updatedAt: patch.updatedAt,
      });
    });
  }

  legacyComputer(city: string, owner: string, bot?: string): AgentComputerRow | undefined {
    const row =
      this.getComputer(bot ? `dedicated:${owner}:${bot}` : `team:${owner}`) ??
      (bot === "demos" ? this.getComputer(`dedicated:${owner}:pol`) : undefined);
    return row?.city === city && row.owner === owner && row.scope === (bot ? "dedicated" : "team") && row.homeSeq > 0 ? row : undefined;
  }

  hasTeamBotSeed(city: string, owner: string, bot: string): boolean {
    if (!this.db.isOpen) return false;
    const row = this.db
      .prepare("select 1 from agent_bot_team_seeds where city = ? and owner_did = ? and bot_id = ? limit 1")
      .get(city, owner, bot.trim().toLowerCase());
    return row !== undefined;
  }

  markTeamBotSeeded(city: string, owner: string, bot: string, sourceJobId?: string | null, now = Date.now()): void {
    this.db
      .prepare(
        `insert into agent_bot_team_seeds (city, owner_did, bot_id, source_job_id, seeded_at)
         values (?, ?, ?, ?, ?)
         on conflict(city, owner_did, bot_id) do update set
           source_job_id = coalesce(excluded.source_job_id, agent_bot_team_seeds.source_job_id),
           seeded_at = excluded.seeded_at`,
      )
      .run(city, owner, bot.trim().toLowerCase(), sourceJobId ?? null, now);
  }

  findLatestLegacyBotCheckpointJob(
    city: string,
    owner: string,
    bot: string,
    eligible: (job: AgentJobRow) => boolean,
  ): { readonly jobId: string; readonly seq: number } | undefined {
    if (!this.db.isOpen) return undefined;
    const cleanBot = bot.trim().toLowerCase();
    const resolveArchiveSeq = (jobId: string, candidates: readonly number[]): number | undefined => {
      for (const seq of candidates) {
        if (!Number.isSafeInteger(seq) || seq <= 0) continue;
        const ref = this.workspaceVersion(jobId, seq);
        if (typeof ref === "number" && ref > 0 && this.getCheckpointState(jobId, ref)?.workspaceArchive !== false) {
          return ref;
        }
      }
      return undefined;
    };
    const head = this.getBotHead(city, owner, cleanBot);
    if (head?.latestCkptJobId && !head.latestCkptJobId.startsWith("team:")) {
      const headJob = this.getOwnedJob(city, owner, head.latestCkptJobId);
      const headSeqs = [
        ...(head.latestCkptSeq ? [head.latestCkptSeq] : []),
        ...(headJob ? [...headJob.checkpoints].map((c) => c.seq).reverse() : []),
      ];
      const resolvedHeadSeq = resolveArchiveSeq(head.latestCkptJobId, headSeqs);
      if (resolvedHeadSeq !== undefined && (!headJob || (headJob.bot?.toLowerCase() === cleanBot && eligible(headJob)))) {
        return { jobId: head.latestCkptJobId, seq: resolvedHeadSeq };
      }
    }
    const rawRows = this.db
      .prepare("select * from agent_threads where city = ? and owner_did = ? and lower(bot_id) = ? order by updated_at desc limit 50")
      .all(city, owner, cleanBot) as Record<string, unknown>[];
    const rows = rawRows
      .map((r) => rowToThread(r).job)
      .filter((j) => j.checkpoints.length && eligible(j))
      .slice(0, 10);
    for (const { id, checkpoints } of rows) {
      if (id.startsWith("team:")) continue;
      const ckpts = checkpoints.map((c) => c.seq).reverse();
      const resolved = resolveArchiveSeq(id, ckpts);
      if (resolved !== undefined) return { jobId: id, seq: resolved };
    }
    return undefined;
  }

  acquireComputerExecutionLease(input: {
    readonly computerKey: string;
    readonly bot: string;
    readonly jobId: string;
    readonly runId: string;
    readonly ttlMs?: number;
    readonly now: number;
  }): AcquireComputerLeaseResult {
    const cleanBot = input.bot.trim().toLowerCase();
    const expiresAt = input.now + (input.ttlMs ?? EXECUTION_LEASE_MS);
    return this.transaction(() => {
      const existingRow = this.db
        .prepare("select * from agent_computer_execution_leases where computer_key = ? and bot_id = ?")
        .get(input.computerKey, cleanBot) as Record<string, unknown> | undefined;
      const existing = existingRow ? rowToComputerExecutionLease(existingRow) : undefined;
      if (existing && existing.expiresAt > input.now && existing.runId !== input.runId) {
        return { acquired: false, holder: existing };
      }
      const nextFence = existing ? existing.fence + 1 : 1;
      this.db
        .prepare(
          `insert into agent_computer_execution_leases (
            computer_key, bot_id, job_id, run_id, fence, expires_at, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?)
          on conflict(computer_key, bot_id) do update set
            job_id = excluded.job_id,
            run_id = excluded.run_id,
            fence = excluded.fence,
            expires_at = excluded.expires_at,
            updated_at = excluded.updated_at`,
        )
        .run(input.computerKey, cleanBot, input.jobId, input.runId, nextFence, expiresAt, input.now);
      const saved = this.db
        .prepare("select * from agent_computer_execution_leases where computer_key = ? and bot_id = ?")
        .get(input.computerKey, cleanBot) as Record<string, unknown>;
      return { acquired: true, lease: rowToComputerExecutionLease(saved) };
    });
  }

  renewComputerExecutionLease(input: {
    readonly computerKey: string;
    readonly bot: string;
    readonly runId: string;
    readonly fence: number;
    readonly ttlMs?: number;
    readonly now: number;
  }): boolean {
    if (!this.db.isOpen) return false;
    const cleanBot = input.bot.trim().toLowerCase();
    const expiresAt = input.now + (input.ttlMs ?? EXECUTION_LEASE_MS);
    const res = this.db
      .prepare(
        `update agent_computer_execution_leases
         set expires_at = ?, updated_at = ?
         where computer_key = ? and bot_id = ? and run_id = ? and fence = ? and expires_at > ?`,
      )
      .run(expiresAt, input.now, input.computerKey, cleanBot, input.runId, input.fence, input.now);
    return Number(res.changes) === 1;
  }

  releaseComputerExecutionLease(input: {
    readonly computerKey: string;
    readonly bot: string;
    readonly runId?: string;
    readonly fence?: number;
  }): boolean {
    if (!this.db.isOpen) return false;
    const cleanBot = input.bot.trim().toLowerCase();
    if (input.runId !== undefined && input.fence !== undefined) {
      const res = this.db
        .prepare(
          `update agent_computer_execution_leases
           set expires_at = 0
           where computer_key = ? and bot_id = ? and run_id = ? and fence = ? and expires_at > 0`,
        )
        .run(input.computerKey, cleanBot, input.runId, input.fence);
      return Number(res.changes ?? 0) > 0;
    }
    const res = this.db
      .prepare("update agent_computer_execution_leases set expires_at = 0 where computer_key = ? and bot_id = ? and expires_at > 0")
      .run(input.computerKey, cleanBot);
    return Number(res.changes ?? 0) > 0;
  }

  hasOtherLiveComputerLeases(computerKey: string, exceptBot: string, now = Date.now()): boolean {
    if (!this.db.isOpen) return false;
    const cleanBot = exceptBot.trim().toLowerCase();
    const row = this.db
      .prepare("select 1 from agent_computer_execution_leases where computer_key = ? and bot_id != ? and expires_at > ? limit 1")
      .get(computerKey, cleanBot, now);
    return row !== undefined;
  }

  hasAnyLiveComputerLease(computerKey: string, now = Date.now()): boolean {
    if (!this.db.isOpen) return false;
    const row = this.db
      .prepare("select 1 from agent_computer_execution_leases where computer_key = ? and expires_at > ? limit 1")
      .get(computerKey, now);
    return row !== undefined;
  }

  setPendingBotRestore(jobId: string, seq: number, sourceBot?: string | null, _now = Date.now()): void {
    if (!Number.isSafeInteger(seq) || seq <= 0) return;
    const clean = sourceBot?.trim().toLowerCase();
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded) return;
      loaded.meta.pendingRestore = { seq, ...(clean ? { sourceBot: clean } : {}) };
      this.saveThread(loaded);
    });
  }

  getPendingBotRestore(jobId: string) {
    return this.db.isOpen ? structuredClone(this.loadThread(jobId)?.meta.pendingRestore) : undefined;
  }

  clearPendingBotRestore(jobId: string): void {
    if (!this.db.isOpen) return;
    this.transaction(() => {
      const loaded = this.loadThread(jobId);
      if (!loaded?.meta.pendingRestore) return;
      delete loaded.meta.pendingRestore;
      this.saveThread(loaded);
    });
  }

  async close(): Promise<void> {
    if (!this.db.isOpen) return;
    this.unsubAdmission();
    this.changes.removeAllListeners();
    this.db.close();
    await this.pi.release();
  }

  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec("begin immediate");
    let out: T;
    try {
      out = work();
      this.db.exec("commit");
    } catch (err) {
      this.changedJobs.clear();
      this.changedMetaJobs.clear();
      this.changedRoutines.clear();
      if (this.db.isTransaction) this.db.exec("rollback");
      throw err;
    }
    if (this.changedJobs.size) {
      const ids = [...this.changedJobs];
      this.changedJobs.clear();
      for (const id of ids) {
        const job = this.peekJob(id);
        if (job) this.pi.events.emit("state:" + job.city, job);
      }
    }
    if (this.changedMetaJobs.size) {
      const ids = [...this.changedMetaJobs];
      this.changedMetaJobs.clear();
      for (const id of ids) {
        this.pi.events.emit("meta:" + id);
      }
    }
    if (this.changedRoutines.size) {
      const cities = [...this.changedRoutines];
      this.changedRoutines.clear();
      for (const city of cities) this.changes.emit("routines:" + city);
    }
    return out;
  }
}
