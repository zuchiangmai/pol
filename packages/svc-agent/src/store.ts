import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { hashCommandInput, RECAP_BOT, recapDelay, recapSource } from "@pol/app-kit";
import type { AgentDeliverableKind, AgentEventKind, AgentJobState, AgentRoleId, AgentRoutineTriggerKind } from "@pol/contract/svc/agent";
import {
  AI_SUB_CAPABILITIES,
  type AiCapabilityProfileId,
  type AiSubCapability,
  asArray,
  asObject,
  isAiCapabilityProfileId,
  SvcFailure,
} from "@pol/svc-kit";
import { EXECUTION_LEASE_MS } from "rakazo-computer";
import { appendMemoryFact, endDate, latestEndedDate, splitEndedEntries, stampMemoryEntry, wallClock } from "rakazo-memory";
import { type BotSkill, readBotSkill, skillCard } from "./bot-skills.ts";
import type { CheckpointRecord } from "./checkpoints.ts";
import { AgentHandoffs } from "./handoffs.ts";
import { ManuscriptStore } from "./manuscript-store.ts";
import { MemoryRevisionStore, TurnEnvelopeStore, TurnTaintTracker } from "./memory-revisions.ts";
import {
  allocateSkillSlug,
  deterministicMemoryId,
  EMPTY_MEMORY_MARKDOWN,
  EMPTY_SHARED_MEMORY_MARKDOWN,
  isValidSkillSlug,
  normalizeMemoryMarkdown,
  parseBotSkillMarkdown,
  parseMemoryMarkdown,
  renderBotSkillMarkdown,
  renderMemoryMarkdown,
} from "./muse-memory.ts";
import { ObservationStore } from "./observations.ts";
import { ReflectionQueue } from "./reflection.ts";
import { removeAgentJobs } from "./reset-agent-history.ts";
import { AGENT_ROLE_IDS } from "./roles.ts";
import { RosterStore } from "./roster.ts";
import { SandboxLeases } from "./sandbox-leases.ts";
import { ScratchpadStore } from "./scratchpad.ts";
import { StudyStore } from "./study.ts";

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
  readonly workspaceArchive: boolean;
  readonly workspaceSeq?: number | null;
  readonly workspaceUnavailable?: boolean;
}

export interface AgentJobRow {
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
  readonly model?: string;
  readonly stepsUsed: number;
  readonly tokensUsed: number;
  readonly turnStartSteps: number;
  readonly turnStartTokens: number;
  readonly turnElapsedMs: number;
  readonly capacityAttempts: number;
  readonly retryAt: number;
  readonly queuedRoutine: boolean;
  readonly submittedEventSeq: number;
  readonly text?: string;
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

export interface AgentEventRow {
  readonly seq: number;
  readonly kind: AgentEventKind;
  readonly data: string;
  readonly at: number;
}

export interface CreateJobInput {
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
  readonly ask: string;
  readonly slot: string;
  readonly think: boolean;
  readonly maxSteps?: number;
  readonly plan?: readonly PlanStepItem[];
  readonly deliverables?: readonly DeliverableItem[];
  readonly conversationId?: number;
  readonly taskId?: string;
  readonly payer?: string;
  readonly now: number;
}

export interface UpdateJobPatch {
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
  readonly turnElapsedMs?: number;
  readonly capacityAttempts?: number;
  readonly retryAt?: number;
  readonly queuedRoutine?: boolean;
  readonly submittedEventSeq?: number;
  readonly slot?: string;
  readonly think?: boolean;
  readonly maxSteps?: number;
  readonly text?: string | null;
  readonly stopReason?: string | null;
  readonly error?: string | null;
  readonly pending?: PendingApproval | null;
  readonly question?: OwnerQuestion | null;
  readonly plan?: readonly PlanStepItem[];
  readonly deliverables?: readonly DeliverableItem[];
  readonly checkpoints?: readonly CheckpointRecord[];
  readonly updatedAt: number;
}

export const MAX_BOT_MEMORIES = 64;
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

export function teamComputerKey(ownerDid: string): string {
  return `team:${ownerDid}`;
}

export function dedicatedComputerKey(ownerDid: string, botId: string): string {
  return `dedicated:${ownerDid}:${botId}`;
}

export type MemoryOrigin = "owner" | "agent" | "unknown";
export type MemoryKind = "general" | "profile" | "project" | "article";
export type MemoryScopeKind = "bot" | "shared";

interface MemorySource {
  readonly confirmedIn?: string;
  readonly origin?: MemoryOrigin;
  readonly kind?: MemoryKind;
}

export interface AgentMemoryRow extends MemorySource {
  readonly skill?: BotSkill;
  readonly id: string;
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly topic: string;
  readonly text: string;
  readonly endsOn?: string;
  readonly tainted: boolean;
  readonly updatedAt: number;
}

export interface SaveMemoryInput extends MemorySource {
  readonly scope?: MemoryScopeKind;
  readonly skill?: BotSkill;
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly id?: string;
  readonly topic?: string;
  readonly text: string;
  readonly until?: string;
  readonly endsOn?: string;
  readonly tainted?: boolean;
  readonly now: number;
}

export interface AgentMemoryArchiveRow {
  readonly city: string;
  readonly owner: string;
  readonly scope: MemoryScopeKind;
  readonly bot: string;
  readonly content: string;
  readonly revision: number;
  readonly updatedAt: number;
}

export interface MemoryDocSnapshot {
  readonly markdown: string;
  readonly revision: number;
  readonly updatedAt: number;
  readonly empty: boolean;
}

export interface AgentBotSkillRow {
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly updatedAt: number;
}

export interface SetMemoryMarkdownInput {
  readonly scope?: MemoryScopeKind;
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly markdown: string;
  readonly now: number;
}

export interface SyncWorkspaceBotSkillsInput {
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly files: readonly { readonly slug: string; readonly content: string }[];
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
  readonly secretHex: string;
  readonly cap: string;
  readonly can: readonly string[];
  readonly end?: number;
  readonly now: number;
}

const SCHEMA = `
  create table if not exists agent_history_reset (city text primary key, exclude_event_decks integer not null) strict;

  create table if not exists agent_jobs (
    id                text primary key,
    city              text not null,
    asker             text not null,
    owner_did         text,
    payer_did         text,
    task_id           text,
    conversation_id   integer,
    pending_task_id   integer,
    ui_lang           text,
    holder_did        text,
    cap_cid           text,
    role_id           text,
    profile_id        text,
    uses_json         text,
    bot_id            text,
    soul_text         text,
    plugins_json      text,
    plugin_schemas_json text,
    client_id         text,
    client_digest     text,
    ask               text not null,
    state             text not null,
    slot              text not null,
    think             integer not null default 0,
    max_steps         integer,
    model             text,
    steps_used        integer not null default 0,
    tokens_used       integer not null default 0,
    turn_start_steps  integer not null default 0,
    turn_start_tokens integer not null default 0,
    turn_elapsed_ms   integer not null default 0,
    capacity_attempts integer not null default 0,
    retry_at          integer not null default 0,
    queued_routine    integer not null default 0,
    restore_seq       integer not null default 0,
    submitted_event_seq integer not null default 0,
    text              text,
    stop_reason       text,
    error             text,
    pending_json      text,
    question_json     text,
    plan_json         text,
    deliverables_json text,
    checkpoints_json  text,
    messages_json     text not null default '[]',
    created_at        integer not null,
    updated_at        integer not null
  ) strict;
  create index if not exists agent_jobs_owner on agent_jobs(city, asker, updated_at desc);
  create unique index if not exists agent_jobs_client on agent_jobs(city, asker, client_id) where client_id is not null;

  create table if not exists agent_client_requests (
    city          text not null,
    asker         text not null,
    client_id     text not null,
    client_digest text not null,
    job_id        text not null,
    created_at    integer not null,
    primary key (city, asker, client_id)
  ) strict;

  create table if not exists agent_events (
    job_id       text not null,
    seq          integer not null,
    kind         text not null,
    payload_json text not null,
    at           integer not null,
    primary key (job_id, seq)
  ) strict;

  create table if not exists agent_checkpoint_states (
    job_id        text not null,
    seq           integer not null,
    snapshot_json text not null,
    primary key (job_id, seq)
  ) strict;

  create table if not exists agent_bot_heads (
    city               text not null,
    owner_did          text not null,
    bot_id             text not null,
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

  create table if not exists agent_memories (
    city       text not null,
    owner_did  text not null,
    bot_id     text not null,
    id         text not null,
    topic      text not null,
    text       text not null,
    ends_on    text,
    skill_json text,
    confirmed_in text,
    origin     text,
    kind       text,
    tainted    integer not null default 0,
    updated_at integer not null,
    primary key (city, owner_did, bot_id, id)
  ) strict;
  create index if not exists agent_memories_owner_bot on agent_memories(city, owner_did, bot_id, updated_at desc);

  create table if not exists agent_memory_docs (
    city       text not null,
    owner_did  text not null,
    bot_id     text not null,
    markdown   text not null,
    revision   integer not null default 1,
    updated_at integer not null,
    primary key (city, owner_did, bot_id)
  ) strict;

  create table if not exists agent_shared_memories (
    city         text not null,
    owner_did    text not null,
    id           text not null,
    topic        text not null,
    text         text not null,
    ends_on      text,
    confirmed_in text,
    origin       text,
    kind         text,
    tainted      integer not null default 0,
    updated_at   integer not null,
    primary key (city, owner_did, id)
  ) strict;
  create index if not exists agent_shared_memories_owner on agent_shared_memories(city, owner_did, updated_at desc);

  create table if not exists agent_shared_memory_docs (
    city       text not null,
    owner_did  text not null,
    markdown   text not null,
    revision   integer not null default 1,
    updated_at integer not null,
    primary key (city, owner_did)
  ) strict;

  create table if not exists agent_memory_archives (
    city       text not null,
    owner_did  text not null,
    scope      text not null,
    bot_id     text not null,
    content    text not null default '',
    revision   integer not null default 0,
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
    updated_at  integer not null,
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
    secret_hex  text not null,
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

  create table if not exists agent_bot_computer_scopes (
    city       text not null,
    owner_did  text not null,
    bot_id     text not null,
    scope      text not null,
    updated_at integer not null,
    primary key (city, owner_did, bot_id)
  ) strict;

  create table if not exists agent_bot_team_seeds (
    city          text not null,
    owner_did     text not null,
    bot_id        text not null,
    source_job_id text,
    seeded_at     integer not null,
    primary key (city, owner_did, bot_id)
  ) strict;

  create table if not exists agent_pending_team_copies (
    job_id     text primary key,
    from_bot   text not null,
    updated_at integer not null
  ) strict;

  create table if not exists agent_pending_bot_restores (
    job_id     text primary key,
    seq        integer not null,
    source_bot text,
    updated_at integer not null
  ) strict;
`;

const MIGRATION_COLUMNS = [
  "owner_did",
  "payer_did",
  "task_id",
  "ui_lang",
  "client_digest",
  "holder_did",
  "cap_cid",
  "role_id",
  "plan_json",
  "deliverables_json",
  "question_json",
  "checkpoints_json",
  "bot_id",
  "soul_text",
  "stop_reason",
  "plugins_json",
  "plugin_schemas_json",
  "profile_id",
  "uses_json",
] as const;

const VALID_PLAN_STATUSES = new Set<string>(["pending", "in_progress", "done", "skipped"]);
const VALID_DELIVERABLE_KINDS = new Set<string>(["post_article", "archive_batch", "bulletin_notice", "report", "plugin_actions"]);

function parsePending(raw: string | null): PendingApproval | undefined {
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

function parseQuestion(raw: string | null): OwnerQuestion | undefined {
  if (!raw) return undefined;
  try {
    const obj = asObject(JSON.parse(raw));
    if (!obj || typeof obj.callId !== "string" || typeof obj.prompt !== "string") return undefined;
    const rawOpts = asArray(obj.options) ?? [];
    const options = rawOpts.filter((item): item is string => typeof item === "string");
    return { callId: obj.callId, prompt: obj.prompt, options };
  } catch {
    return undefined;
  }
}

function parsePlan(raw: string | null): PlanStepItem[] {
  if (!raw) return [];
  try {
    const arr = asArray(JSON.parse(raw));
    if (!arr) return [];
    const out: PlanStepItem[] = [];
    for (const item of arr) {
      const obj = asObject(item);
      if (!obj || typeof obj.title !== "string" || typeof obj.status !== "string" || !VALID_PLAN_STATUSES.has(obj.status)) continue;
      out.push({ title: obj.title, status: obj.status as PlanStepStatus });
    }
    return out;
  } catch {
    return [];
  }
}

function parseDeliverables(raw: string | null): DeliverableItem[] {
  if (!raw) return [];
  try {
    const arr = asArray(JSON.parse(raw));
    if (!arr) return [];
    const out: DeliverableItem[] = [];
    for (const item of arr) {
      const obj = asObject(item);
      if (
        !obj ||
        typeof obj.id !== "string" ||
        typeof obj.kind !== "string" ||
        !VALID_DELIVERABLE_KINDS.has(obj.kind) ||
        typeof obj.title !== "string" ||
        typeof obj.summary !== "string" ||
        typeof obj.body !== "string" ||
        typeof obj.createdAt !== "number"
      ) {
        continue;
      }
      const rawBlobs = asArray(obj.blobs);
      const blobs: DeliverableBlobItem[] = [];
      if (rawBlobs) {
        for (const rawBlob of rawBlobs) {
          const b = asObject(rawBlob);
          if (!b || typeof b.path !== "string" || typeof b.cid !== "string" || typeof b.mime !== "string" || typeof b.size !== "number") {
            continue;
          }
          blobs.push({
            path: b.path,
            cid: b.cid,
            mime: b.mime,
            size: Math.trunc(b.size),
            ...(typeof b.alt === "string" ? { alt: b.alt } : {}),
          });
        }
      }
      out.push({
        id: obj.id,
        kind: obj.kind as AgentDeliverableKind,
        title: obj.title,
        summary: obj.summary,
        body: obj.body,
        createdAt: Math.trunc(obj.createdAt),
        ...(blobs.length > 0 ? { blobs } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseCheckpoints(raw: string | null): CheckpointRecord[] {
  if (!raw) return [];
  try {
    const arr = asArray(JSON.parse(raw));
    if (!arr) return [];
    const out: CheckpointRecord[] = [];
    for (const item of arr) {
      const obj = asObject(item);
      if (
        !obj ||
        typeof obj.seq !== "number" ||
        typeof obj.label !== "string" ||
        typeof obj.createdAt !== "number" ||
        typeof obj.bytes !== "number"
      ) {
        continue;
      }
      out.push({
        seq: Math.trunc(obj.seq),
        label: obj.label,
        createdAt: Math.trunc(obj.createdAt),
        bytes: Math.trunc(obj.bytes),
        sha256: typeof obj.sha256 === "string" ? obj.sha256 : "",
      });
    }
    return out;
  } catch {
    return [];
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

function parseUses(raw: string | null): AiSubCapability[] | undefined {
  if (raw === null) return undefined;
  try {
    const arr = asArray(JSON.parse(raw));
    if (!arr) return [];
    const allowed = new Set<string>(AI_SUB_CAPABILITIES);
    const out: AiSubCapability[] = [];
    for (const item of arr) {
      if (typeof item !== "string") continue;
      const clean = item.trim().toLowerCase();
      if (allowed.has(clean) && !out.includes(clean as AiSubCapability)) {
        out.push(clean as AiSubCapability);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function rowToJob(row: Record<string, unknown>): AgentJobRow {
  const pending = parsePending(typeof row.pending_json === "string" ? row.pending_json : null);
  const question = parseQuestion(typeof row.question_json === "string" ? row.question_json : null);
  const asker = String(row.asker);
  const owner = typeof row.owner_did === "string" && row.owner_did.trim() !== "" ? row.owner_did : asker;
  const holder = typeof row.holder_did === "string" && row.holder_did.trim() !== "" ? row.holder_did : undefined;
  const cap = typeof row.cap_cid === "string" && row.cap_cid.trim() !== "" ? row.cap_cid : undefined;
  const profile = isAiCapabilityProfileId(row.profile_id) ? row.profile_id : undefined;
  const uses = parseUses(typeof row.uses_json === "string" ? row.uses_json : null);
  const bot = typeof row.bot_id === "string" && row.bot_id.trim() !== "" ? row.bot_id : undefined;
  const soul = typeof row.soul_text === "string" && row.soul_text.trim() !== "" ? row.soul_text : undefined;
  const stopReason = typeof row.stop_reason === "string" && row.stop_reason.trim() !== "" ? row.stop_reason : undefined;
  const plugins = parsePlugins(typeof row.plugins_json === "string" ? row.plugins_json : null);
  const pluginSchemas =
    typeof row.plugin_schemas_json === "string" && row.plugin_schemas_json.trim() !== "" ? row.plugin_schemas_json : undefined;
  return {
    id: String(row.id),
    city: String(row.city),
    asker,
    owner,
    payer: typeof row.payer_did === "string" && row.payer_did.trim() !== "" ? row.payer_did : asker,
    ...(typeof row.task_id === "string" && row.task_id !== "" ? { taskId: row.task_id } : {}),
    ...(typeof row.conversation_id === "number" ? { conversationId: Math.trunc(row.conversation_id) } : {}),
    ...(typeof row.pending_task_id === "number" ? { pendingTaskId: Math.trunc(row.pending_task_id) } : {}),
    ...(typeof row.ui_lang === "string" && row.ui_lang !== "" ? { uiLang: row.ui_lang } : {}),
    ...(holder !== undefined ? { holder } : {}),
    ...(cap !== undefined ? { cap } : {}),
    role: parseRoleOrGeneral(row.role_id),
    ...(profile !== undefined ? { profile } : {}),
    ...(uses !== undefined ? { uses } : {}),
    ...(bot !== undefined ? { bot } : {}),
    ...(soul !== undefined ? { soul } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
    ...(pluginSchemas !== undefined ? { pluginSchemas } : {}),
    ...(typeof row.client_id === "string" ? { clientId: row.client_id } : {}),
    ...(typeof row.client_digest === "string" ? { clientDigest: row.client_digest } : {}),
    ask: String(row.ask),
    state: String(row.state) as AgentJobState,
    slot: String(row.slot),
    think: Number(row.think) !== 0,
    ...(typeof row.max_steps === "number" ? { maxSteps: row.max_steps } : {}),
    ...(typeof row.model === "string" ? { model: row.model } : {}),
    stepsUsed: Number(row.steps_used),
    tokensUsed: Number(row.tokens_used),
    turnStartSteps: Number(row.turn_start_steps),
    turnStartTokens: Number(row.turn_start_tokens),
    turnElapsedMs: Number(row.turn_elapsed_ms),
    capacityAttempts: Number(row.capacity_attempts ?? 0),
    retryAt: Number(row.retry_at ?? 0),
    queuedRoutine: Number(row.queued_routine ?? 0) !== 0,
    submittedEventSeq: Number(row.submitted_event_seq ?? 0),
    ...(typeof row.text === "string" ? { text: row.text } : {}),
    ...(stopReason !== undefined ? { stopReason } : {}),
    ...(typeof row.error === "string" ? { error: row.error } : {}),
    ...(pending ? { pending } : {}),
    ...(question ? { question } : {}),
    plan: parsePlan(typeof row.plan_json === "string" ? row.plan_json : null),
    deliverables: parseDeliverables(typeof row.deliverables_json === "string" ? row.deliverables_json : null),
    checkpoints: parseCheckpoints(typeof row.checkpoints_json === "string" ? row.checkpoints_json : null),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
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
    secretHex: String(row.secret_hex),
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

function rowToBotSkill(row: Record<string, unknown>): AgentBotSkillRow {
  return {
    city: String(row.city),
    owner: String(row.owner_did),
    bot: String(row.bot_id),
    slug: String(row.slug),
    name: String(row.name),
    description: String(row.description),
    content: String(row.content),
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

function rowToMemory(row: Record<string, unknown>): AgentMemoryRow {
  const skill = readBotSkill(row);
  const text = String(row.text);
  const endsOn = typeof row.ends_on === "string" && row.ends_on ? row.ends_on : endDate(text);
  return {
    ...(skill ? { skill } : memorySource(row.origin, row.kind, row.confirmed_in)),
    id: String(row.id),
    city: String(row.city),
    owner: String(row.owner_did),
    bot: typeof row.bot_id === "string" ? row.bot_id : "",
    topic: String(row.topic),
    text,
    ...(endsOn ? { endsOn } : {}),
    tainted: false,
    updatedAt: Number(row.updated_at),
  };
}

interface MemoryScopeSpec {
  readonly scope: MemoryScopeKind;
  readonly bot: string;
  readonly memTable: "agent_memories" | "agent_shared_memories";
  readonly docTable: "agent_memory_docs" | "agent_shared_memory_docs";
  readonly whereKey: string;
  readonly keyCols: string;
  readonly keyPlaceholders: string;
  readonly keyConflict: string;
  readonly archiveBot: string;
  readonly factFilter: string;
  readonly heading: string;
  readonly emptyMarkdown: string;
}

function memoryScopeSpec(scope: MemoryScopeKind, botId: string): MemoryScopeSpec {
  if (scope === "shared") {
    return {
      scope: "shared",
      bot: "",
      memTable: "agent_shared_memories",
      docTable: "agent_shared_memory_docs",
      whereKey: "city = ? and owner_did = ?",
      keyCols: "city, owner_did",
      keyPlaceholders: "?, ?",
      keyConflict: "city, owner_did",
      archiveBot: "",
      factFilter: "",
      heading: "# SHARED_MEMORY.md",
      emptyMarkdown: EMPTY_SHARED_MEMORY_MARKDOWN,
    };
  }
  const cleanBot = botId.trim();
  if (!cleanBot) throw new SvcFailure("bad", "give a non-empty bot identifier");
  return {
    scope: "bot",
    bot: cleanBot,
    memTable: "agent_memories",
    docTable: "agent_memory_docs",
    whereKey: "city = ? and owner_did = ? and bot_id = ?",
    keyCols: "city, owner_did, bot_id",
    keyPlaceholders: "?, ?, ?",
    keyConflict: "city, owner_did, bot_id",
    archiveBot: cleanBot,
    factFilter: " and skill_json is null",
    heading: "# MEMORY.md",
    emptyMarkdown: EMPTY_MEMORY_MARKDOWN,
  };
}

function scopeKeyArgs(city: string, ownerDid: string, spec: MemoryScopeSpec): readonly string[] {
  return spec.scope === "bot" ? [city, ownerDid, spec.bot] : [city, ownerDid];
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

function lastMarkdownHeading(content: string): string {
  let heading = "";
  for (const rawLine of content.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#{1,6}\s/.test(line)) heading = line;
  }
  return heading;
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

const restartableTools = new Set(["read", "ls", "list_services", "search_records", "get_record", "update_plan"]);

function canRestartTurn(events: readonly AgentEventRow[], assigned: boolean): boolean {
  const unsettled = new Map<string, string>();
  const signals = new Map<string, string>();
  let requested = false;
  for (const event of events) {
    if (event.kind === "user" || event.kind === "steer") requested = true;
    if (event.kind !== "tool_call" && event.kind !== "tool_result" && event.kind !== "approval_req" && event.kind !== "approval_res")
      continue;
    const data = asObject(JSON.parse(event.data));
    if (!data) return false;
    const { callId, tool, signalCallId } = data;
    if (typeof callId !== "string" || !callId || typeof tool !== "string" || !tool) return false;
    if (event.kind === "approval_req" && typeof signalCallId === "string" && signalCallId) signals.set(callId, signalCallId);
    const id = signals.get(callId) ?? callId;
    if (event.kind === "tool_result") {
      if (unsettled.get(id) === tool) unsettled.delete(id);
    } else if (event.kind !== "tool_call" || !(restartableTools.has(tool) || (assigned && tool === "handoff_to_bot"))) {
      unsettled.set(id, tool);
    }
  }
  return (requested || assigned) && !unsettled.size;
}

export function agentDbPath(root: string): string {
  return join(root, "host.sqlite");
}

export class AgentStore {
  readonly root: string | undefined;
  readonly manuscripts: ManuscriptStore;
  readonly rosters: RosterStore;
  readonly studies: StudyStore;
  readonly observations: ObservationStore;
  readonly reflections: ReflectionQueue;
  readonly scratchpad: ScratchpadStore;
  readonly memoryRevisions: MemoryRevisionStore;
  readonly turnEnvelopes: TurnEnvelopeStore;
  readonly turnTaints: TurnTaintTracker;
  private readonly db: DatabaseSync;
  private readonly getByClientStmt: StatementSync;
  private readonly getClientReqStmt: StatementSync;
  private readonly insertClientReqStmt: StatementSync;
  private readonly getByOwnerStmt: StatementSync;
  private readonly getByCityIdStmt: StatementSync;
  private readonly getByIdStmt: StatementSync;
  private readonly insertJobStmt: StatementSync;
  private readonly listOwnerStmt: StatementSync;
  private readonly listOwnerBotStmt: StatementSync;
  private readonly maxSeqStmt: StatementSync;
  private readonly insertEventStmt: StatementSync;
  private readonly eventsAfterStmt: StatementSync;
  readonly handoffs: AgentHandoffs;
  private readonly saveCkptStateStmt: StatementSync;
  private readonly getCkptStateStmt: StatementSync;

  readonly workspaceReferences: boolean;

  constructor(dbPath: string, mode: "preserve" | "initialize" | "upgrade" = "upgrade") {
    this.root = dbPath === ":memory:" ? undefined : dirname(dbPath);
    if (this.root) mkdirSync(this.root, { recursive: true });
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") this.db.exec("pragma journal_mode = WAL;");
    this.db.exec("pragma busy_timeout = 5000;");
    const existing =
      mode === "initialize" && this.db.prepare("select 1 from sqlite_master where type='table' and name='agent_checkpoint_states'").get();
    this.db.exec(SCHEMA);
    this.workspaceReferences = this.transaction(() => {
      const columns = this.db.prepare("pragma table_info(agent_checkpoint_states)").all();
      if (columns.some((column) => column.name === "snapshot_v2_json")) return true;
      if (mode === "preserve" || existing) return false;
      this.db.exec("alter table agent_checkpoint_states rename column snapshot_json to snapshot_v2_json");
      return true;
    });
    this.manuscripts = new ManuscriptStore(this.db);
    const memoryColumns = this.db.prepare("pragma table_info(agent_memories)").all();
    for (const name of ["skill_json", "origin", "kind", "confirmed_in", "ends_on"]) {
      if (!memoryColumns.some((column) => column.name === name)) {
        this.db.exec(`alter table agent_memories add column ${name} text`);
      }
    }
    const memoryDocColumns = this.db.prepare("pragma table_info(agent_memory_docs)").all();
    if (!memoryDocColumns.some((column) => column.name === "revision")) {
      this.db.exec("alter table agent_memory_docs add column revision integer not null default 1");
    }
    const cols = this.db.prepare("pragma table_info(agent_jobs)").all() as Array<{ name?: unknown }>;
    const existingCols = new Set(cols.map((c) => (typeof c.name === "string" ? c.name : "")));
    for (const col of MIGRATION_COLUMNS) {
      if (!existingCols.has(col)) {
        this.db.exec(`alter table agent_jobs add column ${col} text`);
      }
    }
    for (const col of [
      "turn_start_steps",
      "turn_start_tokens",
      "turn_elapsed_ms",
      "capacity_attempts",
      "retry_at",
      "queued_routine",
      "restore_seq",
      "submitted_event_seq",
    ]) {
      if (!existingCols.has(col)) {
        this.db.exec(`alter table agent_jobs add column ${col} integer not null default 0`);
      }
    }
    for (const col of ["conversation_id", "pending_task_id"]) {
      if (!existingCols.has(col)) {
        this.db.exec(`alter table agent_jobs add column ${col} integer`);
      }
    }
    this.db.exec("create index if not exists agent_jobs_owner_did on agent_jobs(city, owner_did, updated_at desc)");
    this.db.exec("create index if not exists agent_jobs_bot on agent_jobs(city, bot_id, updated_at desc)");

    this.getByClientStmt = this.db.prepare("select * from agent_jobs where city = ? and asker = ? and client_id = ?");
    this.getClientReqStmt = this.db.prepare(
      "select job_id, client_digest from agent_client_requests where city = ? and asker = ? and client_id = ?",
    );
    this.insertClientReqStmt = this.db.prepare(
      "insert or replace into agent_client_requests (city, asker, client_id, client_digest, job_id, created_at) values (?, ?, ?, ?, ?, ?)",
    );
    this.getByOwnerStmt = this.db.prepare("select * from agent_jobs where id = ? and city = ? and coalesce(owner_did, asker) = ?");
    this.getByCityIdStmt = this.db.prepare("select * from agent_jobs where id = ? and city = ?");
    this.getByIdStmt = this.db.prepare("select * from agent_jobs where id = ?");
    this.insertJobStmt = this.db.prepare(`
      insert into agent_jobs (
        id, city, asker, owner_did, payer_did, task_id, conversation_id, ui_lang, holder_did, cap_cid, role_id, profile_id, uses_json,
        bot_id, soul_text, plugins_json, plugin_schemas_json, client_id, client_digest, ask, state, slot,
        think, max_steps, model, steps_used, tokens_used, text, stop_reason, error, pending_json, question_json,
        plan_json, deliverables_json, checkpoints_json, messages_json, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null, 0, 0, null, null, null, null, null, ?, ?, null, '[]', ?, ?)
    `);
    this.listOwnerStmt = this.db.prepare(
      "select * from agent_jobs where city = ? and coalesce(owner_did, asker) = ? and (? or bot_id is null) and coalesce(client_id,'') not glob 'dmr_*' order by updated_at desc, id desc limit ?",
    );
    this.listOwnerBotStmt = this.db.prepare(
      "select * from agent_jobs where city = ? and coalesce(owner_did, asker) = ? and bot_id = ? and coalesce(client_id,'') not glob 'dmr_*' order by updated_at desc, id desc limit ?",
    );
    this.maxSeqStmt = this.db.prepare("select coalesce(max(seq), 0) as m from agent_events where job_id = ?");
    this.insertEventStmt = this.db.prepare("insert into agent_events (job_id, seq, kind, payload_json, at) values (?, ?, ?, ?, ?)");
    this.eventsAfterStmt = this.db.prepare(
      "select seq, kind, payload_json, at from agent_events where job_id = ? and seq > ? order by seq asc",
    );
    this.handoffs = new AgentHandoffs(this.db, this);
    this.rosters = new RosterStore(this.db, this);
    this.studies = new StudyStore(this.db, this);
    this.observations = new ObservationStore(this.db, this);
    this.reflections = new ReflectionQueue(this.db, this);
    this.scratchpad = new ScratchpadStore(this.db);
    this.memoryRevisions = new MemoryRevisionStore(this.db);
    this.turnEnvelopes = new TurnEnvelopeStore(this.db);
    this.turnEnvelopes.attachJobCleanupTrigger();
    this.turnTaints = new TurnTaintTracker(this.db);
    this.turnTaints.attachJobCleanupTrigger();
    this.saveCkptStateStmt = this.db.prepare(
      this.workspaceReferences
        ? "insert or replace into agent_checkpoint_states (job_id, seq, snapshot_v2_json) values (?, ?, ?)"
        : "insert or replace into agent_checkpoint_states (job_id, seq, snapshot_json) values (?, ?, ?)",
    );
    this.getCkptStateStmt = this.db.prepare(
      this.workspaceReferences
        ? "select snapshot_v2_json as snapshot_json from agent_checkpoint_states where job_id = ? and seq = ?"
        : "select snapshot_json from agent_checkpoint_states where job_id = ? and seq = ?",
    );
  }

  createJob(input: CreateJobInput): { readonly job: AgentJobRow; readonly created: boolean } {
    return this.transaction(() => {
      const digest = input.digest ?? hashCommandInput({ ask: input.ask, bot: input.bot, owner: input.owner ?? input.asker });
      if (input.clientId !== undefined) {
        const existing = this.findJobByClientId(input.city, input.asker, input.clientId, digest);
        if (existing) return { job: existing, created: false };
      }
      const id = `ag_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const taskId = input.taskId ?? `tsk_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const ownerDid = input.owner?.trim() || input.asker;
      const payerDid = input.payer?.trim() || input.asker;
      const roleId: AgentRoleId = input.role ?? "general";
      const profileId = input.profile ?? null;
      const serializedUses = input.uses !== undefined ? JSON.stringify([...new Set(input.uses)]) : null;
      const botId = input.bot?.trim() || null;
      const soulText = input.soul?.trim() || null;
      const serializedPlugins =
        input.plugins !== undefined
          ? JSON.stringify([...new Set(input.plugins.map((p) => p.trim().toLowerCase()).filter((p) => p !== ""))])
          : null;
      const serializedSchemas = input.pluginSchemas?.trim() ? input.pluginSchemas.trim() : null;
      const serializedPlan = input.plan && input.plan.length > 0 ? JSON.stringify(input.plan) : null;
      const serializedDeliverables = input.deliverables && input.deliverables.length > 0 ? JSON.stringify(input.deliverables) : null;
      this.insertJobStmt.run(
        id,
        input.city,
        input.asker,
        ownerDid,
        payerDid,
        taskId,
        input.conversationId ?? null,
        input.uiLang?.trim() || null,
        input.holder?.trim() || null,
        input.cap?.trim() || null,
        roleId,
        profileId,
        serializedUses,
        botId,
        soulText,
        serializedPlugins,
        serializedSchemas,
        input.clientId ?? null,
        input.clientId !== undefined ? digest : null,
        input.ask,
        "queued",
        input.slot,
        input.think ? 1 : 0,
        input.maxSteps ?? null,
        serializedPlan,
        serializedDeliverables,
        input.now,
        input.now,
      );
      if (input.clientId !== undefined) {
        this.insertClientReqStmt.run(input.city, input.asker, input.clientId, digest, id, input.now);
      }
      this.insertEventStmt.run(
        id,
        1,
        "user",
        JSON.stringify({
          text: input.ask,
          owner: ownerDid,
          role: roleId,
          ...(profileId ? { profile: profileId } : {}),
          ...(botId ? { bot: botId } : {}),
        }),
        input.now,
      );
      const created = this.getByIdStmt.get(id) as Record<string, unknown>;
      return { job: rowToJob(created), created: true };
    });
  }

  recordClientRequest(city: string, asker: string, clientId: string, digest: string, jobId: string, now: number): void {
    if (!this.db.isOpen) return;
    this.insertClientReqStmt.run(city, asker, clientId, digest, jobId, Math.trunc(now));
  }

  findJobByClientId(city: string, asker: string, clientId: string, digest?: string): AgentJobRow | undefined {
    if (!this.db.isOpen) return undefined;
    const reqRow = this.getClientReqStmt.get(city, asker, clientId) as { job_id?: unknown; client_digest?: unknown } | undefined;
    if (reqRow && typeof reqRow.job_id === "string") {
      if (digest !== undefined && typeof reqRow.client_digest === "string" && reqRow.client_digest !== digest) {
        throw new SvcFailure("conflict", "Request ID conflict.");
      }
      return this.getJobInCity(city, reqRow.job_id);
    }
    const row = this.getByClientStmt.get(city, asker, clientId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const job = rowToJob(row);
    if (digest !== undefined && job.clientDigest !== undefined && job.clientDigest !== digest) {
      throw new SvcFailure("conflict", "Request ID conflict.");
    }
    return job;
  }

  maxEventSeq(jobId: string): number {
    if (!this.db.isOpen) return 0;
    return Number((this.maxSeqStmt.get(jobId) as { m?: number } | undefined)?.m ?? 0);
  }

  getOwnedJob(city: string, ownerDid: string, id: string): AgentJobRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.getByOwnerStmt.get(id, city, ownerDid) as Record<string, unknown> | undefined;
    return row ? rowToJob(row) : undefined;
  }

  getJobInCity(city: string, id: string): AgentJobRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.getByCityIdStmt.get(id, city) as Record<string, unknown> | undefined;
    return row ? rowToJob(row) : undefined;
  }

  getJob(id: string): AgentJobRow | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.getByIdStmt.get(id) as Record<string, unknown> | undefined;
    return row ? rowToJob(row) : undefined;
  }

  listJobsForOwner(city: string, ownerDid: string, limit: number, bot?: string, includeBots = true): AgentJobRow[] {
    const cleanBot = bot?.trim();
    if (cleanBot) {
      if (!includeBots) return [];
      const rows = this.listOwnerBotStmt.all(city, ownerDid, cleanBot, limit) as Record<string, unknown>[];
      return rows.map(rowToJob);
    }
    const rows = this.listOwnerStmt.all(city, ownerDid, includeBots ? 1 : 0, limit) as Record<string, unknown>[];
    return rows.map(rowToJob);
  }

  listOwnedJobs(city: string, ownerDid: string, limit: number, bot?: string): AgentJobRow[] {
    return this.listJobsForOwner(city, ownerDid, limit, bot);
  }

  saveCheckpointState(jobId: string, seq: number, snapshot: CheckpointStateSnapshot): void {
    if (!this.workspaceReferences && snapshot.workspaceSeq !== undefined)
      throw new Error("Upgrade the checkpoint store before saving a workspace reference.");
    const payload = {
      ...(snapshot.conversationId !== undefined ? { conversationId: snapshot.conversationId } : {}),
      ...(snapshot.entryId !== undefined ? { entryId: snapshot.entryId } : {}),
      plan: snapshot.plan,
      deliverables: snapshot.deliverables,
      ...(snapshot.text !== undefined ? { text: snapshot.text } : {}),
      workspaceArchive: snapshot.workspaceArchive,
      ...(snapshot.workspaceSeq !== undefined ? { workspaceSeq: snapshot.workspaceSeq } : {}),
      ...(snapshot.workspaceUnavailable === true ? { workspaceUnavailable: true } : {}),
    };
    this.saveCkptStateStmt.run(jobId, seq, JSON.stringify(payload));
  }

  selectWorkspace(jobId: string, seq: number): void {
    this.db.prepare("update agent_jobs set restore_seq=? where id=?").run(seq, jobId);
  }

  selectedWorkspace(jobId: string): number | undefined {
    const row = this.db.prepare("select restore_seq from agent_jobs where id=?").get(jobId);
    const seq = Number(row?.restore_seq);
    return seq > 0 ? seq : undefined;
  }

  workspaceVersion(jobId: string, seq: number): number | null | undefined {
    const state = this.getCheckpointState(jobId, seq);
    if (!state || state.workspaceArchive) return seq;
    if (state.workspaceUnavailable) return undefined;
    return state.workspaceSeq;
  }

  pruneCheckpointStates(jobId: string, keptSeqs: readonly number[]): void {
    if (!this.db.isOpen) return;
    if (keptSeqs.length === 0) {
      this.db.prepare("delete from agent_checkpoint_states where job_id = ?").run(jobId);
      return;
    }
    const placeholders = keptSeqs.map(() => "?").join(", ");
    this.db
      .prepare(`delete from agent_checkpoint_states where job_id = ? and seq not in (${placeholders})`)
      .run(jobId, ...keptSeqs.map((s) => Math.trunc(s)));
  }

  getCheckpointState(jobId: string, seq: number): CheckpointStateSnapshot | undefined {
    const row = this.getCkptStateStmt.get(jobId, seq) as { snapshot_json?: unknown } | undefined;
    if (!row || typeof row.snapshot_json !== "string") return undefined;
    try {
      const obj = asObject(JSON.parse(row.snapshot_json));
      if (!obj) return undefined;
      return {
        ...(typeof obj.conversationId === "number" ? { conversationId: Math.trunc(obj.conversationId) } : {}),
        ...(typeof obj.entryId === "number" ? { entryId: Math.trunc(obj.entryId) } : {}),
        plan: parsePlan(JSON.stringify(obj.plan ?? [])),
        deliverables: parseDeliverables(JSON.stringify(obj.deliverables ?? [])),
        ...(typeof obj.text === "string" ? { text: obj.text } : {}),
        workspaceArchive: obj.workspaceArchive === true,
        ...(obj.workspaceSeq === null ||
        (typeof obj.workspaceSeq === "number" && Number.isSafeInteger(obj.workspaceSeq) && obj.workspaceSeq > 0 && obj.workspaceSeq < seq)
          ? { workspaceSeq: obj.workspaceSeq }
          : {}),
        ...(obj.workspaceUnavailable === true ? { workspaceUnavailable: true } : {}),
      };
    } catch {
      return undefined;
    }
  }

  appendEvent(jobId: string, kind: AgentEventKind, payload: unknown, at: number): AgentEventRow {
    if (!this.db.isOpen) return { seq: 0, kind, data: JSON.stringify(payload), at };
    return this.transaction(() => {
      const seq = Number((this.maxSeqStmt.get(jobId) as { m?: number } | undefined)?.m ?? 0) + 1;
      const data = JSON.stringify(payload);
      this.insertEventStmt.run(jobId, seq, kind, data, at);
      if (kind === "done") {
        const result = asObject(payload);
        if (result?.verified === true) {
          const summary = typeof result.text === "string" ? result.text : (this.getJob(jobId)?.text ?? "");
          this.handoffs.report(jobId, "done", at, summary);
        }
      }
      return { seq, kind, data, at };
    });
  }

  recapHistory(city: string, owner = city): { id: string; job: string; state: string; from: string[] }[] {
    return this.db
      .prepare(
        `select json_extract(e.payload_json, '$.recap.id') as id, j.id as job, j.state as state,
         case when json_type(e.payload_json, '$.recap.from') = 'array' then json_extract(e.payload_json, '$.recap.from') else '[]' end as refs
         from agent_jobs j join agent_events e on e.job_id = j.id
         where j.city = ? and j.owner_did = ? and e.kind = 'routine' and json_extract(e.payload_json, '$.recap.id') is not null
         and json_type(e.payload_json, '$.waitingFor') is null
         order by j.created_at desc`,
      )
      .all(city, owner)
      .map((row) => ({
        id: String(row.id),
        job: String(row.job),
        state: String(row.state),
        from: (asArray(JSON.parse(String(row.refs))) ?? []).filter((ref): ref is string => typeof ref === "string"),
      }));
  }

  recapTrigger(jobId: string) {
    const row = this.db
      .prepare(`select payload_json from agent_events where job_id = ? and kind = 'routine'
        and (json_extract(payload_json, '$.recap.id') is not null or json_type(payload_json, '$.waitingFor') = 'object') order by seq desc limit 1`)
      .get(jobId);
    return typeof row?.payload_json === "string" ? row.payload_json : undefined;
  }

  recap(jobId: string) {
    const trigger = this.recapTrigger(jobId);
    return trigger ? recapSource(trigger) : undefined;
  }

  supersededRecapCheckpoint(jobId: string, seq: number) {
    return !!this.db
      .prepare(`select 1 from agent_events where job_id = ? and kind = 'routine' and json_extract(payload_json, '$.recap.id') is not null
        and seq > (select seq from agent_events where job_id = ? and kind = 'checkpoint' and json_extract(payload_json, '$.seq') = ? limit 1)
        limit 1`)
      .get(jobId, jobId, seq);
  }

  recapPrompt(job: AgentJobRow) {
    const edits = this.db
      .prepare(
        `select json_extract(payload_json, '$.text') as prompt from agent_events
         where job_id = ? and kind in ('user', 'steer') and seq > 1
         and json_extract(payload_json, '$.resumeSeq') is null
         order by seq desc limit 16`,
      )
      .all(job.id)
      .reverse()
      .map((row) => (typeof row.prompt === "string" ? row.prompt : ""))
      .filter(Boolean)
      .join("\n")
      .slice(-32_000);
    return [job.ask, edits].filter(Boolean).join("\n\n");
  }

  hasBackgroundOrigin(jobId: string): boolean {
    const first = this.db
      .prepare(
        `select kind, json_extract(payload_json, '$.phase') as phase, json_extract(payload_json, '$.toJob') as target
         from agent_events where job_id = ? and kind not in ('user', 'steer', 'checkpoint')
         order by seq limit 1`,
      )
      .get(jobId);
    return first?.kind === "routine" || (first?.kind === "handoff" && first.phase === null && first.target === null);
  }

  eventsAfter(jobId: string, after: number): AgentEventRow[] {
    const rows = this.eventsAfterStmt.all(jobId, after) as Record<string, unknown>[];
    return rows.map((row) => ({
      seq: Number(row.seq),
      kind: String(row.kind) as AgentEventKind,
      data: String(row.payload_json),
      at: Number(row.at),
    }));
  }

  updateJob(id: string, patch: UpdateJobPatch): void {
    if (!this.db.isOpen) return;
    const sets: string[] = ["updated_at = ?"];
    const args: Array<string | number | null> = [patch.updatedAt];
    if (patch.state !== undefined) {
      sets.push("state = ?");
      args.push(patch.state);
    }
    if (patch.payer !== undefined) {
      sets.push("payer_did = ?");
      args.push(patch.payer);
    }
    if (patch.taskId !== undefined) {
      sets.push("task_id = ?");
      args.push(patch.taskId);
    }
    if (patch.conversationId !== undefined) {
      sets.push("conversation_id = ?");
      args.push(patch.conversationId === null ? null : Math.trunc(patch.conversationId));
    }
    if (patch.pendingTaskId !== undefined) {
      sets.push("pending_task_id = ?");
      args.push(patch.pendingTaskId === null ? null : Math.trunc(patch.pendingTaskId));
    }
    if (patch.uiLang !== undefined) {
      sets.push("ui_lang = ?");
      args.push(patch.uiLang && patch.uiLang.trim() !== "" ? patch.uiLang.trim() : null);
    }
    if (patch.role !== undefined) {
      sets.push("role_id = ?");
      args.push(patch.role);
    }
    if (patch.profile !== undefined) {
      sets.push("profile_id = ?");
      args.push(patch.profile);
    }
    if (patch.uses !== undefined) {
      sets.push("uses_json = ?");
      args.push(JSON.stringify([...new Set(patch.uses)]));
    }
    if (patch.holder !== undefined) {
      sets.push("holder_did = ?");
      args.push(patch.holder && patch.holder.trim() !== "" ? patch.holder.trim() : null);
    }
    if (patch.cap !== undefined) {
      sets.push("cap_cid = ?");
      args.push(patch.cap && patch.cap.trim() !== "" ? patch.cap.trim() : null);
    }
    if (patch.ask !== undefined) {
      sets.push("ask = ?");
      args.push(patch.ask);
    }
    if (patch.soul !== undefined) {
      sets.push("soul_text = ?");
      args.push(patch.soul && patch.soul.trim() !== "" ? patch.soul.trim() : null);
    }
    if (patch.plugins !== undefined) {
      sets.push("plugins_json = ?");
      args.push(JSON.stringify([...new Set(patch.plugins.map((p) => p.trim().toLowerCase()).filter((p) => p !== ""))]));
    }
    if (patch.pluginSchemas !== undefined) {
      sets.push("plugin_schemas_json = ?");
      args.push(patch.pluginSchemas && patch.pluginSchemas.trim() !== "" ? patch.pluginSchemas.trim() : null);
    }
    if (patch.model !== undefined) {
      sets.push("model = ?");
      args.push(patch.model);
    }
    if (patch.beginTurn) {
      sets.push("turn_start_steps = steps_used", "turn_start_tokens = tokens_used", "turn_elapsed_ms = 0");
    } else if (patch.turnElapsedMs !== undefined) {
      sets.push("turn_elapsed_ms = ?");
      args.push(patch.turnElapsedMs);
    }
    if (patch.capacityAttempts !== undefined) {
      sets.push("capacity_attempts = ?");
      args.push(Math.max(0, Math.trunc(patch.capacityAttempts)));
    }
    if (patch.retryAt !== undefined) {
      sets.push("retry_at = ?");
      args.push(Math.max(0, Math.trunc(patch.retryAt)));
    }
    if (patch.queuedRoutine !== undefined) {
      sets.push("queued_routine = ?");
      args.push(patch.queuedRoutine ? 1 : 0);
    }
    if (patch.submittedEventSeq !== undefined) {
      sets.push("submitted_event_seq = ?");
      args.push(Math.max(0, Math.trunc(patch.submittedEventSeq)));
    }
    if (patch.slot !== undefined) {
      sets.push("slot = ?");
      args.push(patch.slot);
    }
    if (patch.think !== undefined) {
      sets.push("think = ?");
      args.push(patch.think ? 1 : 0);
    }
    if (patch.maxSteps !== undefined) {
      sets.push("max_steps = ?");
      args.push(patch.maxSteps);
    }
    if (patch.stepsUsed !== undefined) {
      sets.push("steps_used = ?");
      args.push(patch.stepsUsed);
    }
    if (patch.tokensUsed !== undefined) {
      sets.push("tokens_used = ?");
      args.push(patch.tokensUsed);
    }
    if (patch.text !== undefined) {
      sets.push("text = ?");
      args.push(patch.text);
    }
    if (patch.stopReason !== undefined) {
      sets.push("stop_reason = ?");
      args.push(patch.stopReason);
    }
    if (patch.error !== undefined) {
      sets.push("error = ?");
      args.push(patch.error);
    }
    if (patch.pending !== undefined) {
      sets.push("pending_json = ?");
      args.push(patch.pending === null ? null : JSON.stringify(patch.pending));
    }
    if (patch.question !== undefined) {
      sets.push("question_json = ?");
      args.push(patch.question === null ? null : JSON.stringify(patch.question));
    }
    if (patch.plan !== undefined) {
      sets.push("plan_json = ?");
      args.push(patch.plan.length === 0 ? null : JSON.stringify(patch.plan));
    }
    if (patch.deliverables !== undefined) {
      sets.push("deliverables_json = ?");
      args.push(patch.deliverables.length === 0 ? null : JSON.stringify(patch.deliverables));
    }
    if (patch.checkpoints !== undefined) {
      sets.push("checkpoints_json = ?");
      args.push(patch.checkpoints.length === 0 ? null : JSON.stringify(patch.checkpoints));
    }
    args.push(id);
    this.transaction(() => {
      this.db.prepare(`update agent_jobs set ${sets.join(", ")} where id = ?`).run(...args);
      if (patch.state && patch.state !== "done") this.handoffs.report(id, patch.state, patch.updatedAt);
    });
  }

  resetAgentHistory(city: string, removeFiles: (job: string, owner: string) => void): void {
    this.transaction(() => {
      if (this.db.prepare("select 1 from agent_history_reset where city=?").get(city)) return;
      const exclude = this.listRoutines(city, city).some((r) => r.enabled && recapDelay(r.schedule) !== undefined);
      this.db.prepare("delete from agent_routines where city=?").run(city);
      for (const table of [
        "agent_bot_heads",
        "agent_memories",
        "agent_memory_docs",
        "agent_shared_memories",
        "agent_shared_memory_docs",
        "agent_memory_archives",
        "agent_bot_skills",
      ]) {
        this.db.prepare(`delete from ${table} where city=? and owner_did=?`).run(city, city);
      }
      this.db
        .prepare(`update agent_bot_heads set home_job_id=null,latest_ckpt_job_id=null,
        latest_ckpt_seq=null,latest_ckpt_bytes=null,last_summary=null,unread_count=0 where city=?`)
        .run(city);
      removeAgentJobs(this.db, this.root, city, removeFiles);
      this.db.prepare("insert into agent_history_reset(city,exclude_event_decks) values (?,?)").run(city, Number(exclude));
    });
  }

  excludesEventDecks(city: string): boolean {
    return Boolean(this.db.prepare("select 1 from agent_history_reset where city=? and exclude_event_decks=1").get(city));
  }

  recoverRunning(city: string, at: number): string[] {
    if (!this.db.isOpen) return [];
    return this.transaction(() => {
      const rows = this.db
        .prepare("select id from agent_jobs where city = ? and state = 'running' order by updated_at asc")
        .all(city) as Array<{ id?: unknown }>;
      const recovered: string[] = [];
      for (const row of rows) {
        if (typeof row.id !== "string") continue;
        this.db.prepare("update agent_computer_execution_leases set expires_at = 0 where job_id = ? and expires_at > 0").run(row.id);
        const job = this.getJob(row.id);
        if (!job) continue;
        recovered.push(row.id);
        if (job.pending || job.question) {
          this.updateJob(job.id, { state: "waiting_approval", updatedAt: at });
          continue;
        }
        const events = this.eventsAfter(job.id, 0);
        const last = events.findLastIndex((e) => e.kind === "done" || e.kind === "stopped" || e.kind === "error");
        const turn = events.slice(last + 1);
        if (!turn.length && events[last]?.kind === "done") {
          this.updateJob(job.id, { state: "done", updatedAt: at });
          continue;
        }
        if (canRestartTurn(turn, this.handoffs.assignments(job).length > 0)) {
          this.updateJob(job.id, {
            state: "queued",
            queuedRoutine: job.queuedRoutine || turn.some((e) => e.kind === "routine"),
            updatedAt: at,
          });
          continue;
        }
        this.updateJob(row.id, {
          state: "stopped",
          stopReason: "interrupted",
          pending: null,
          question: null,
          pendingTaskId: null,
          updatedAt: at,
        });
        this.appendEvent(row.id, "stopped", { reason: "interrupted" }, at);
      }
      return recovered;
    });
  }

  listQueuedJobs(city: string): AgentJobRow[] {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare("select * from agent_jobs where city = ? and state = 'queued' order by updated_at asc")
      .all(city) as Record<string, unknown>[];
    return rows.map(rowToJob);
  }

  getBotHead(city: string, ownerDid: string, botId: string): AgentBotHeadRow | undefined {
    if (!this.db.isOpen) return undefined;
    const cleanBot = botId.trim();
    if (!cleanBot) return undefined;
    const row = this.db
      .prepare("select * from agent_bot_heads where city = ? and owner_did = ? and bot_id = ?")
      .get(city, ownerDid, cleanBot) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return rowToBotHead(row);
  }

  listBotHeads(city: string, ownerDid: string): AgentBotHeadRow[] {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare("select * from agent_bot_heads where city = ? and owner_did = ? order by updated_at desc, bot_id asc")
      .all(city, ownerDid) as Record<string, unknown>[];
    return rows.map(rowToBotHead);
  }

  listKnownBotsForOwner(city: string, ownerDid: string): string[] {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare(`
        select bot_id, max(updated_at) as latest from (
          select bot_id, updated_at from agent_bot_heads where city = ? and owner_did = ?
          union all
          select bot_id, updated_at from agent_memories where city = ? and owner_did = ?
          union all
          select bot_id, updated_at from agent_memory_docs where city = ? and owner_did = ?
          union all
          select bot_id, updated_at from agent_bot_skills where city = ? and owner_did = ?
          union all
          select bot_id, updated_at from agent_routines where city = ? and owner_did = ?
          union all
          select bot_id, updated_at from agent_jobs where city = ? and coalesce(owner_did, asker) = ? and bot_id is not null
        )
        where bot_id is not null and bot_id != ''
        group by bot_id
        order by latest desc, bot_id asc
      `)
      .all(city, ownerDid, city, ownerDid, city, ownerDid, city, ownerDid, city, ownerDid, city, ownerDid) as Array<{ bot_id?: unknown }>;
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
            city, owner_did, bot_id, home_job_id, soul_text, latest_ckpt_job_id, latest_ckpt_seq, latest_ckpt_bytes,
            unread_count, last_summary, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(city, owner_did, bot_id) do update set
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

  private ensureMemoryMigrated(city: string, ownerDid: string, cleanBot: string): void {
    if (!this.db.isOpen || !cleanBot) return;
    const hasDoc = this.db
      .prepare("select 1 from agent_memory_docs where city = ? and owner_did = ? and bot_id = ?")
      .get(city, ownerDid, cleanBot);
    if (hasDoc) return;
    const legacy = this.db
      .prepare("select * from agent_memories where city = ? and owner_did = ? and bot_id = ? order by updated_at asc, rowid asc")
      .all(city, ownerDid, cleanBot) as Record<string, unknown>[];
    if (legacy.length === 0) return;

    this.transaction(() => {
      const recheck = this.db
        .prepare("select 1 from agent_memory_docs where city = ? and owner_did = ? and bot_id = ?")
        .get(city, ownerDid, cleanBot);
      if (recheck) return;

      const existingSkillSlugs = this.db
        .prepare("select slug from agent_bot_skills where city = ? and owner_did = ? and bot_id = ?")
        .all(city, ownerDid, cleanBot) as Array<{ slug?: unknown }>;
      const usedSlugs = new Set<string>(existingSkillSlugs.map((r) => String(r.slug ?? "")).filter(Boolean));

      const upsertSkillStmt = this.db.prepare(`
        insert into agent_bot_skills (city, owner_did, bot_id, slug, name, description, content, updated_at)
        values (?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(city, owner_did, bot_id, slug) do update set
          name = excluded.name,
          description = excluded.description,
          content = excluded.content,
          updated_at = excluded.updated_at
      `);
      const updateSkillMemStmt = this.db.prepare(
        "update agent_memories set skill_json = ?, tainted = 0 where city = ? and owner_did = ? and bot_id = ? and id = ?",
      );

      const factRows: AgentMemoryRow[] = [];
      let latestAt = 0;

      for (const raw of legacy) {
        const rowAt = Number(raw.updated_at);
        if (rowAt > latestAt) latestAt = rowAt;
        const skill = readBotSkill(raw);
        if (skill) {
          const id = String(raw.id);
          const storedSlug = readSkillSlug(raw);
          if (storedSlug && usedSlugs.has(storedSlug)) {
            continue;
          }
          const slug = storedSlug ? storedSlug : allocateSkillSlug(skill.name, id, usedSlugs);
          usedSlugs.add(slug);
          const content = renderBotSkillMarkdown(slug, skill);
          upsertSkillStmt.run(city, ownerDid, cleanBot, slug, skill.name, skill.summary, content, rowAt);
          updateSkillMemStmt.run(JSON.stringify({ ...skill, slug }), city, ownerDid, cleanBot, id);
        } else {
          factRows.push(rowToMemory(raw));
        }
      }

      const rendered = renderMemoryMarkdown(factRows);
      this.persistMemoryDoc(city, ownerDid, cleanBot, rendered, latestAt, factRows, "rebuild");
    });
  }

  private persistScopedMemoryDoc(
    city: string,
    ownerDid: string,
    spec: MemoryScopeSpec,
    markdown: string,
    now: number,
    previousFacts: readonly AgentMemoryRow[],
    change:
      | "workspace"
      | "rebuild"
      | {
          entries: readonly AgentMemoryRow[];
          target: MemorySource & { id: string; topic: string; text: string; endsOn?: string };
        },
  ): AgentMemoryRow[] {
    const enforceBounds = change !== "rebuild";
    const normalized = normalizeMemoryMarkdown(markdown, spec.emptyMarkdown);
    if (enforceBounds && Buffer.byteLength(normalized, "utf8") > MAX_BOT_MEMORY_BYTES) {
      throw new SvcFailure("big", `MEMORY.md exceeds ${MAX_BOT_MEMORY_BYTES} byte limit`);
    }
    const parsed = parseMemoryMarkdown(normalized, {
      city,
      owner: ownerDid,
      bot: spec.bot,
      now,
      previous: typeof change === "object" ? change.entries : previousFacts,
    });
    if (enforceBounds && parsed.length > MAX_BOT_MEMORIES) {
      throw new SvcFailure("big", `MEMORY.md exceeds ${MAX_BOT_MEMORIES} entries`);
    }

    const args = scopeKeyArgs(city, ownerDid, spec);
    const skillIdRows =
      spec.scope === "bot"
        ? (this.db
            .prepare("select id from agent_memories where city = ? and owner_did = ? and bot_id = ? and skill_json is not null")
            .all(...args) as Array<{ id?: unknown }>)
        : [];
    const skillIds = new Set<string>(skillIdRows.map((r) => String(r.id ?? "")).filter(Boolean));
    const previousById = new Map(previousFacts.map((row) => [row.id, row]));
    const entries = parsed.map((entry, idx): AgentMemoryRow => {
      const id = skillIds.has(entry.id) ? `${deterministicMemoryId(entry.topic, entry.text)}_${idx}` : entry.id;
      const source = typeof change === "object" && change.target.id === id ? change.target : previousById.get(id);
      const rowEndsOn = source?.endsOn ?? entry.endsOn ?? endDate(entry.text);
      if (source && source.topic === entry.topic && source.text === entry.text) {
        return {
          ...entry,
          id,
          ...(rowEndsOn ? { endsOn: rowEndsOn } : {}),
          ...memorySource(source.origin, source.kind, source.confirmedIn),
        };
      }
      return change === "workspace"
        ? { ...entry, id, ...(rowEndsOn ? { endsOn: rowEndsOn } : {}), origin: "agent" }
        : { ...entry, id, ...(rowEndsOn ? { endsOn: rowEndsOn } : {}) };
    });

    this.db
      .prepare(`
        insert into ${spec.docTable} (${spec.keyCols}, markdown, revision, updated_at)
        values (${spec.keyPlaceholders}, ?, 1, ?)
        on conflict(${spec.keyConflict}) do update set
          markdown = excluded.markdown,
          revision = ${spec.docTable}.revision + 1,
          updated_at = max(${spec.docTable}.updated_at + 1, excluded.updated_at)
      `)
      .run(...args, normalized, Math.trunc(now));

    this.db.prepare(`delete from ${spec.memTable} where ${spec.whereKey}${spec.factFilter}`).run(...args);

    const insertFactStmt =
      spec.scope === "bot"
        ? this.db.prepare(`
            insert into agent_memories (city, owner_did, bot_id, id, topic, text, ends_on, skill_json, tainted, updated_at, origin, kind, confirmed_in)
            values (?, ?, ?, ?, ?, ?, ?, null, 0, ?, ?, ?, ?)
          `)
        : this.db.prepare(`
            insert into agent_shared_memories (city, owner_did, id, topic, text, ends_on, tainted, updated_at, origin, kind, confirmed_in)
            values (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
          `);
    for (const entry of entries) {
      insertFactStmt.run(
        ...args,
        entry.id,
        entry.topic,
        entry.text,
        entry.endsOn ?? null,
        entry.updatedAt,
        entry.origin ?? null,
        entry.kind ?? null,
        entry.confirmedIn ?? null,
      );
    }
    return entries;
  }

  private persistMemoryDoc(
    city: string,
    ownerDid: string,
    cleanBot: string,
    markdown: string,
    now: number,
    previousFacts: readonly AgentMemoryRow[],
    change:
      | "workspace"
      | "rebuild"
      | { entries: readonly AgentMemoryRow[]; target: MemorySource & { id: string; topic: string; text: string; endsOn?: string } },
  ): AgentMemoryRow[] {
    return this.persistScopedMemoryDoc(city, ownerDid, memoryScopeSpec("bot", cleanBot), markdown, now, previousFacts, change);
  }

  memoryRevision(city: string, owner: string, bot: string, scope: MemoryScopeKind = "bot"): string {
    const spec = memoryScopeSpec(scope, bot);
    const doc = this.db
      .prepare(`select revision, updated_at from ${spec.docTable} where ${spec.whereKey}`)
      .get(...scopeKeyArgs(city, owner, spec));
    return `new:${String(doc?.revision ?? 0)}:${String(doc?.updated_at ?? 0)}`;
  }

  getMemoryDoc(city: string, ownerDid: string, botId: string, scope: MemoryScopeKind = "bot"): MemoryDocSnapshot {
    const spec = scope === "shared" ? memoryScopeSpec("shared", "") : botId.trim() ? memoryScopeSpec("bot", botId) : undefined;
    if (!this.db.isOpen || !spec) {
      return {
        markdown: scope === "shared" ? EMPTY_SHARED_MEMORY_MARKDOWN : EMPTY_MEMORY_MARKDOWN,
        revision: 0,
        updatedAt: 0,
        empty: true,
      };
    }
    if (spec.scope === "bot") this.ensureMemoryMigrated(city, ownerDid, spec.bot);
    const args = scopeKeyArgs(city, ownerDid, spec);
    const row = this.db.prepare(`select markdown, revision, updated_at from ${spec.docTable} where ${spec.whereKey}`).get(...args) as
      | { markdown?: unknown; revision?: unknown; updated_at?: unknown }
      | undefined;
    const markdown = typeof row?.markdown === "string" ? row.markdown : spec.emptyMarkdown;
    const revision = Math.max(0, Math.trunc(Number(row?.revision ?? 0)));
    const updatedAt = Math.max(0, Math.trunc(Number(row?.updated_at ?? 0)));
    const factCountRow = this.db
      .prepare(`select count(*) as c from ${spec.memTable} where ${spec.whereKey}${spec.factFilter}`)
      .get(...args) as { c?: unknown } | undefined;
    const empty = Math.trunc(Number(factCountRow?.c ?? 0)) === 0;
    return { markdown, revision, updatedAt, empty };
  }

  getMemoryMarkdown(city: string, ownerDid: string, botId: string, scope: MemoryScopeKind = "bot"): string {
    return this.getMemoryDoc(city, ownerDid, botId, scope).markdown;
  }

  getSharedMemoryMarkdown(city: string, ownerDid: string): string {
    return this.getMemoryMarkdown(city, ownerDid, "", "shared");
  }

  setMemoryMarkdown(input: SetMemoryMarkdownInput): AgentMemoryRow[] {
    const scope = input.scope ?? "bot";
    const spec = memoryScopeSpec(scope, input.bot);
    const now = Math.trunc(input.now);
    const args = scopeKeyArgs(input.city, input.owner, spec);
    return this.transaction(() => {
      if (spec.scope === "bot") this.ensureMemoryMigrated(input.city, input.owner, spec.bot);
      const factRows = (
        this.db
          .prepare(`select * from ${spec.memTable} where ${spec.whereKey}${spec.factFilter} order by updated_at asc, rowid asc`)
          .all(...args) as Record<string, unknown>[]
      ).map(rowToMemory);
      return this.persistScopedMemoryDoc(input.city, input.owner, spec, input.markdown, now, factRows, "workspace");
    });
  }

  listBotSkillFiles(city: string, ownerDid: string, botId: string): AgentBotSkillRow[] {
    if (!this.db.isOpen) return [];
    const cleanBot = botId.trim();
    if (!cleanBot) return [];
    this.ensureMemoryMigrated(city, ownerDid, cleanBot);
    const rows = this.db
      .prepare("select * from agent_bot_skills where city = ? and owner_did = ? and bot_id = ? order by slug asc")
      .all(city, ownerDid, cleanBot) as Record<string, unknown>[];
    return rows.map(rowToBotSkill);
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
      this.ensureMemoryMigrated(input.city, input.owner, cleanBot);
      const factCountRow = this.db
        .prepare("select count(*) as c from agent_memories where city = ? and owner_did = ? and bot_id = ? and skill_json is null")
        .get(input.city, input.owner, cleanBot) as { c?: unknown } | undefined;
      const factCount = Math.trunc(Number(factCountRow?.c ?? 0));
      if (factCount + bySlug.size > MAX_BOT_MEMORIES) {
        throw new SvcFailure("big", `Bot memory and skills exceed ${MAX_BOT_MEMORIES} entries`);
      }

      const existingSkills = this.listBotSkillFiles(input.city, input.owner, cleanBot);
      const existingBySlug = new Map(existingSkills.map((row) => [row.slug, row]));

      const rawSkillMemRows = this.db
        .prepare("select * from agent_memories where city = ? and owner_did = ? and bot_id = ? and skill_json is not null")
        .all(input.city, input.owner, cleanBot) as Record<string, unknown>[];
      const memIdBySlug = new Map<string, string>();
      for (const raw of rawSkillMemRows) {
        const slug = readSkillSlug(raw);
        const id = String(raw.id);
        if (slug && bySlug.has(slug)) {
          memIdBySlug.set(slug, id);
        } else {
          this.db
            .prepare("delete from agent_memories where city = ? and owner_did = ? and bot_id = ? and id = ?")
            .run(input.city, input.owner, cleanBot, id);
        }
      }

      for (const old of existingSkills) {
        if (!bySlug.has(old.slug)) {
          this.db
            .prepare("delete from agent_bot_skills where city = ? and owner_did = ? and bot_id = ? and slug = ?")
            .run(input.city, input.owner, cleanBot, old.slug);
        }
      }

      const upsertSkillStmt = this.db.prepare(`
        insert into agent_bot_skills (city, owner_did, bot_id, slug, name, description, content, updated_at)
        values (?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(city, owner_did, bot_id, slug) do update set
          name = excluded.name,
          description = excluded.description,
          content = excluded.content,
          updated_at = excluded.updated_at
      `);
      const upsertMemStmt = this.db.prepare(`
        insert into agent_memories (city, owner_did, bot_id, id, topic, text, skill_json, tainted, updated_at)
        values (?, ?, ?, ?, ?, ?, ?, 0, ?)
        on conflict(city, owner_did, bot_id, id) do update set
          topic = excluded.topic,
          text = excluded.text,
          skill_json = excluded.skill_json,
          origin = null,
          kind = null,
          tainted = 0,
          updated_at = excluded.updated_at
      `);

      for (const parsed of bySlug.values()) {
        const prev = existingBySlug.get(parsed.slug);
        const updatedAt = prev && prev.content === parsed.content ? prev.updatedAt : now;
        upsertSkillStmt.run(input.city, input.owner, cleanBot, parsed.slug, parsed.name, parsed.description, parsed.content, updatedAt);
        const targetId = memIdBySlug.get(parsed.slug) ?? `skill:${parsed.slug}`;
        const card = skillCard(parsed.skill);
        upsertMemStmt.run(
          input.city,
          input.owner,
          cleanBot,
          targetId,
          card.topic,
          card.text,
          JSON.stringify({ ...parsed.skill, slug: parsed.slug }),
          updatedAt,
        );
      }

      this.db
        .prepare("insert or ignore into agent_memory_docs (city, owner_did, bot_id, markdown, updated_at) values (?, ?, ?, ?, ?)")
        .run(input.city, input.owner, cleanBot, EMPTY_MEMORY_MARKDOWN, now);

      return this.listBotSkillFiles(input.city, input.owner, cleanBot);
    });
  }

  listMemories(city: string, ownerDid: string, botId: string, scope: MemoryScopeKind = "bot"): AgentMemoryRow[] {
    if (!this.db.isOpen) return [];
    if (scope === "bot" && !botId.trim()) return [];
    const spec = memoryScopeSpec(scope, botId);
    if (spec.scope === "bot") this.ensureMemoryMigrated(city, ownerDid, spec.bot);
    const rows = this.db
      .prepare(`select * from ${spec.memTable} where ${spec.whereKey} order by updated_at desc, id asc`)
      .all(...scopeKeyArgs(city, ownerDid, spec)) as Record<string, unknown>[];
    return rows.map(rowToMemory);
  }

  listSharedMemories(city: string, ownerDid: string): AgentMemoryRow[] {
    return this.listMemories(city, ownerDid, "", "shared");
  }

  countMemories(city: string, ownerDid: string, botId: string, scope: MemoryScopeKind = "bot"): number {
    if (!this.db.isOpen) return 0;
    if (scope === "bot" && !botId.trim()) return 0;
    const spec = memoryScopeSpec(scope, botId);
    if (spec.scope === "bot") this.ensureMemoryMigrated(city, ownerDid, spec.bot);
    const row = this.db
      .prepare(`select count(*) as c from ${spec.memTable} where ${spec.whereKey}`)
      .get(...scopeKeyArgs(city, ownerDid, spec)) as { c?: unknown } | undefined;
    return Math.trunc(Number(row?.c ?? 0));
  }

  saveMemory(input: SaveMemoryInput): AgentMemoryRow {
    const scope = input.scope ?? "bot";
    const spec = memoryScopeSpec(scope, input.bot);
    if (scope === "shared" && input.skill) {
      throw new SvcFailure("bad", "Bot skills belong to a specific bot.");
    }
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
    const args = scopeKeyArgs(input.city, input.owner, spec);

    return this.transaction(() => {
      if (spec.scope === "bot") this.ensureMemoryMigrated(input.city, input.owner, spec.bot);
      const rawExisting = this.db
        .prepare(`select * from ${spec.memTable} where ${spec.whereKey} order by updated_at asc, rowid asc`)
        .all(...args) as Record<string, unknown>[];

      const skillMemRows: Array<{ readonly raw: Record<string, unknown>; readonly row: AgentMemoryRow; readonly slug?: string }> = [];
      const factRows: AgentMemoryRow[] = [];
      for (const raw of rawExisting) {
        const parsedRow = rowToMemory(raw);
        if (parsedRow.skill) {
          const slug = readSkillSlug(raw);
          skillMemRows.push({ raw, row: parsedRow, ...(slug ? { slug } : {}) });
        } else {
          factRows.push(parsedRow);
        }
      }

      const currentDoc = this.getMemoryMarkdown(input.city, input.owner, spec.bot, scope);
      let entries = parseMemoryMarkdown(currentDoc, {
        city: input.city,
        owner: input.owner,
        bot: spec.bot,
        now,
        previous: factRows,
      });

      const article = scope === "bot" && !input.skill && input.origin === "owner" && input.kind === "article";
      const pinned = new Map(factRows.filter((row) => row.origin === "owner" && row.kind !== "general").map((row) => [row.id, row.kind]));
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

      if (input.skill) {
        const cleanBot = spec.bot;
        const matchedSkill = explicitId
          ? skillMemRows.find((s) => s.row.id === explicitId)
          : skillMemRows.find((s) => s.row.skill?.name === input.skill?.name);

        if (explicitId && entries.some((e) => e.id === explicitId)) {
          entries = entries.filter((e) => e.id !== explicitId);
          this.persistMemoryDoc(input.city, input.owner, cleanBot, renderMemoryMarkdown(entries), now, factRows, "rebuild");
        }

        const otherSlugs = new Set<string>(
          skillMemRows
            .filter((s) => s.row.id !== matchedSkill?.row.id)
            .map((s) => s.slug ?? "")
            .filter(Boolean),
        );
        const slug = allocateSkillSlug(input.skill.name, explicitId ?? input.skill.name, otherSlugs);

        if (matchedSkill?.slug && matchedSkill.slug !== slug) {
          this.db
            .prepare("delete from agent_bot_skills where city = ? and owner_did = ? and bot_id = ? and slug = ?")
            .run(input.city, input.owner, cleanBot, matchedSkill.slug);
        }

        const otherSkillCount = skillMemRows.filter((s) => s.row.id !== matchedSkill?.row.id).length;
        while (entries.length + otherSkillCount + 1 > MAX_BOT_MEMORIES && entries.length > 0) {
          let oldestIdx = 0;
          for (let i = 1; i < entries.length; i++) {
            if ((entries[i]?.updatedAt ?? 0) < (entries[oldestIdx]?.updatedAt ?? 0)) oldestIdx = i;
          }
          entries.splice(oldestIdx, 1);
          this.persistMemoryDoc(input.city, input.owner, cleanBot, renderMemoryMarkdown(entries), now, factRows, "rebuild");
        }
        if (entries.length + otherSkillCount + 1 > MAX_BOT_MEMORIES) {
          throw new SvcFailure("big", "Memory is full. Update or remove a saved entry first.");
        }

        const targetId = explicitId ?? matchedSkill?.row.id ?? `skill:${slug}`;
        const content = renderBotSkillMarkdown(slug, input.skill);
        const card = skillCard(input.skill);

        this.db
          .prepare(`
            insert into agent_bot_skills (city, owner_did, bot_id, slug, name, description, content, updated_at)
            values (?, ?, ?, ?, ?, ?, ?, ?)
            on conflict(city, owner_did, bot_id, slug) do update set
              name = excluded.name,
              description = excluded.description,
              content = excluded.content,
              updated_at = excluded.updated_at
          `)
          .run(input.city, input.owner, cleanBot, slug, input.skill.name, input.skill.summary, content, now);

        this.db
          .prepare(`
            insert into agent_memories (city, owner_did, bot_id, id, topic, text, skill_json, tainted, updated_at)
            values (?, ?, ?, ?, ?, ?, ?, 0, ?)
            on conflict(city, owner_did, bot_id, id) do update set
              topic = excluded.topic,
              text = excluded.text,
              skill_json = excluded.skill_json,
              origin = null,
              kind = null,
              tainted = 0,
              updated_at = excluded.updated_at
          `)
          .run(input.city, input.owner, cleanBot, targetId, card.topic, card.text, JSON.stringify({ ...input.skill, slug }), now);

        this.db
          .prepare("insert or ignore into agent_memory_docs (city, owner_did, bot_id, markdown, updated_at) values (?, ?, ?, ?, ?)")
          .run(input.city, input.owner, cleanBot, EMPTY_MEMORY_MARKDOWN, now);

        const savedRow = this.db
          .prepare("select * from agent_memories where city = ? and owner_did = ? and bot_id = ? and id = ?")
          .get(input.city, input.owner, cleanBot, targetId) as Record<string, unknown> | undefined;
        if (!savedRow) throw new Error("failed to save bot skill");
        return rowToMemory(savedRow);
      }

      if (explicitId && spec.scope === "bot") {
        const prevSkill = skillMemRows.find((s) => s.row.id === explicitId);
        if (prevSkill) {
          if (prevSkill.slug) {
            this.db
              .prepare("delete from agent_bot_skills where city = ? and owner_did = ? and bot_id = ? and slug = ?")
              .run(input.city, input.owner, spec.bot, prevSkill.slug);
          }
          this.db
            .prepare("delete from agent_memories where city = ? and owner_did = ? and bot_id = ? and id = ?")
            .run(input.city, input.owner, spec.bot, explicitId);
        }
      }

      let targetId: string;
      const byExplicitIdx = explicitId ? entries.findIndex((e) => e.id === explicitId) : -1;
      if (byExplicitIdx >= 0) {
        const currentEntry = entries[byExplicitIdx]!;
        targetId = currentEntry.id;
        entries[byExplicitIdx] = {
          id: currentEntry.id,
          city: currentEntry.city,
          owner: currentEntry.owner,
          bot: currentEntry.bot,
          topic: cleanTopic,
          text: cleanText,
          ...(endsOn ? { endsOn } : {}),
          tainted: false,
          updatedAt: now,
        };
      } else if (explicitId) {
        targetId = explicitId;
        entries.push({
          id: targetId,
          city: input.city,
          owner: input.owner,
          bot: spec.bot,
          topic: cleanTopic,
          text: cleanText,
          ...(endsOn ? { endsOn } : {}),
          tainted: false,
          updatedAt: now,
        });
      } else {
        const exactIdx = entries.findIndex((e) => e.topic.toLowerCase() === cleanTopic.toLowerCase() && e.text === cleanText);
        if (exactIdx >= 0) {
          const currentEntry = entries[exactIdx]!;
          targetId = currentEntry.id;
          entries[exactIdx] = {
            ...currentEntry,
            topic: cleanTopic,
            ...(endsOn ? { endsOn } : {}),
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
              id: currentEntry.id,
              city: currentEntry.city,
              owner: currentEntry.owner,
              bot: currentEntry.bot,
              topic: cleanTopic,
              text: cleanText,
              ...(endsOn ? { endsOn } : {}),
              tainted: false,
              updatedAt: now,
            };
          } else {
            const base = deterministicMemoryId(cleanTopic, cleanText);
            const reserved = new Set(rawExisting.map((row) => row.id));
            targetId = base;
            for (let n = 1; reserved.has(targetId); n++) targetId = `${base}_${n}`;
            entries.push({
              id: targetId,
              city: input.city,
              owner: input.owner,
              bot: spec.bot,
              topic: cleanTopic,
              text: cleanText,
              ...(endsOn ? { endsOn } : {}),
              tainted: false,
              updatedAt: now,
            });
          }
        }
      }

      entries = entries.filter((row) => row.id === targetId || row.topic !== cleanTopic || row.text !== cleanText);

      const remainingSkillCount = skillMemRows.filter((s) => s.row.id !== explicitId).length;
      while (
        entries.length + remainingSkillCount > MAX_BOT_MEMORIES ||
        Buffer.byteLength(renderMemoryMarkdown(entries, spec.heading, spec.emptyMarkdown), "utf8") > MAX_BOT_MEMORY_BYTES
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

      const persisted = this.persistScopedMemoryDoc(
        input.city,
        input.owner,
        spec,
        renderMemoryMarkdown(entries, spec.heading, spec.emptyMarkdown),
        now,
        factRows,
        {
          entries,
          target: {
            id: targetId,
            topic: cleanTopic,
            text: cleanText,
            ...(endsOn ? { endsOn } : {}),
            ...memorySource(input.origin, input.kind, input.confirmedIn),
          },
        },
      );
      const saved = persisted.find((e) => e.id === targetId && e.topic === cleanTopic && e.text === cleanText);
      if (!saved || persisted.length !== entries.length) throw new SvcFailure("bad", "Use plain text for this memory.");
      return saved;
    });
  }

  deleteMemory(city: string, ownerDid: string, botId: string, id: string, scope: MemoryScopeKind = "bot"): boolean {
    if (!this.db.isOpen) return false;
    const cleanId = id.trim();
    if (!cleanId) return false;
    if (scope === "bot" && !botId.trim()) return false;
    const spec = memoryScopeSpec(scope, botId);
    const args = scopeKeyArgs(city, ownerDid, spec);

    return this.transaction(() => {
      if (spec.scope === "bot") this.ensureMemoryMigrated(city, ownerDid, spec.bot);
      const existing = this.db.prepare(`select * from ${spec.memTable} where ${spec.whereKey} and id = ?`).get(...args, cleanId) as
        | Record<string, unknown>
        | undefined;

      if (!existing) {
        if (spec.scope === "bot" && cleanId.startsWith("skill:")) {
          const slug = cleanId.slice(6);
          const delSkill = this.db
            .prepare("delete from agent_bot_skills where city = ? and owner_did = ? and bot_id = ? and slug = ?")
            .run(city, ownerDid, spec.bot, slug);
          return Number(delSkill.changes ?? 0) > 0;
        }
        return false;
      }

      if (spec.scope === "bot" && existing.skill_json !== null && existing.skill_json !== undefined) {
        const slug = readSkillSlug(existing) ?? (cleanId.startsWith("skill:") ? cleanId.slice(6) : undefined);
        if (slug) {
          this.db
            .prepare("delete from agent_bot_skills where city = ? and owner_did = ? and bot_id = ? and slug = ?")
            .run(city, ownerDid, spec.bot, slug);
        }
        this.db
          .prepare("delete from agent_memories where city = ? and owner_did = ? and bot_id = ? and id = ?")
          .run(city, ownerDid, spec.bot, cleanId);
        return true;
      }

      const factRows = (
        this.db
          .prepare(`select * from ${spec.memTable} where ${spec.whereKey}${spec.factFilter} order by updated_at asc, rowid asc`)
          .all(...args) as Record<string, unknown>[]
      ).map(rowToMemory);

      const currentDoc = this.getMemoryMarkdown(city, ownerDid, spec.bot, scope);
      const entries = parseMemoryMarkdown(currentDoc, {
        city,
        owner: ownerDid,
        bot: spec.bot,
        now: Number(existing.updated_at),
        previous: factRows,
      });
      const remaining = entries.filter((e) => e.id !== cleanId);
      const docRow = this.db.prepare(`select updated_at from ${spec.docTable} where ${spec.whereKey}`).get(...args) as
        | { updated_at?: unknown }
        | undefined;
      const docAt = typeof docRow?.updated_at === "number" ? Math.trunc(docRow.updated_at) : Number(existing.updated_at);
      this.persistScopedMemoryDoc(
        city,
        ownerDid,
        spec,
        renderMemoryMarkdown(remaining, spec.heading, spec.emptyMarkdown),
        docAt,
        factRows,
        "rebuild",
      );
      return true;
    });
  }

  getMemoryArchive(city: string, ownerDid: string, scope: MemoryScopeKind, botId = ""): AgentMemoryArchiveRow {
    const cleanBot = scope === "shared" ? "" : botId.trim();
    if (!this.db.isOpen || (scope === "bot" && !cleanBot)) {
      return { city, owner: ownerDid, scope, bot: cleanBot, content: "", revision: 0, updatedAt: 0 };
    }
    const row = this.db
      .prepare(
        "select content, revision, updated_at from agent_memory_archives where city = ? and owner_did = ? and scope = ? and bot_id = ?",
      )
      .get(city, ownerDid, scope, cleanBot) as { content?: unknown; revision?: unknown; updated_at?: unknown } | undefined;
    return {
      city,
      owner: ownerDid,
      scope,
      bot: cleanBot,
      content: typeof row?.content === "string" ? row.content : "",
      revision: Math.max(0, Math.trunc(Number(row?.revision ?? 0))),
      updatedAt: Math.max(0, Math.trunc(Number(row?.updated_at ?? 0))),
    };
  }

  appendMemoryArchive(
    city: string,
    ownerDid: string,
    scope: MemoryScopeKind,
    botId: string,
    entries: ReadonlyArray<{ readonly topic: string; readonly text: string }>,
    now: number,
  ): boolean {
    if (!this.db.isOpen || entries.length === 0) return false;
    const spec = memoryScopeSpec(scope, botId);
    const cleanNow = Math.trunc(now);
    return this.transaction(() => {
      const prev = this.getMemoryArchive(city, ownerDid, scope, spec.archiveBot);
      let nextContent = prev.content;
      for (const entry of entries) {
        const cleanText = entry.text.replace(/\r\n?/g, "\n").trim();
        if (!cleanText) continue;
        const line = cleanText.startsWith("- ") ? cleanText : `- ${cleanText.replace(/\n+/g, " ")}`;
        if (appendMemoryFact(nextContent, line) === nextContent) continue;
        const topic = entry.topic.replace(/[\r\n]+/g, " ").trim();
        if (topic && topic !== "General") {
          const heading = `## ${topic}`;
          if (lastMarkdownHeading(nextContent) !== heading) {
            const base = nextContent.trimEnd();
            nextContent = base ? `${base}\n\n${heading}\n` : `${heading}\n`;
          }
        }
        nextContent = appendMemoryFact(nextContent, line);
      }
      if (nextContent === prev.content) return false;
      this.db
        .prepare(`
          insert into agent_memory_archives (city, owner_did, scope, bot_id, content, revision, updated_at)
          values (?, ?, ?, ?, ?, 1, ?)
          on conflict(city, owner_did, scope, bot_id) do update set
            content = excluded.content,
            revision = agent_memory_archives.revision + 1,
            updated_at = max(agent_memory_archives.updated_at + 1, excluded.updated_at)
        `)
        .run(city, ownerDid, scope, spec.archiveBot, nextContent, cleanNow);
      return true;
    });
  }

  archiveEndedMemories(
    city: string,
    ownerDid: string,
    scope: MemoryScopeKind,
    botId: string,
    now: number,
    hooks?: { readonly afterArchiveWrite?: () => void },
  ): { readonly archived: boolean; readonly count: number } {
    if (!this.db.isOpen) return { archived: false, count: 0 };
    if (scope === "bot" && !botId.trim()) return { archived: false, count: 0 };
    const spec = memoryScopeSpec(scope, botId);
    const cleanNow = Math.trunc(now);
    const today = latestEndedDate(new Date(cleanNow));
    const factRows = this.listMemories(city, ownerDid, spec.bot, scope).filter((r) => !r.skill);
    const currentDoc = this.getMemoryMarkdown(city, ownerDid, spec.bot, scope);
    const isEndedEntry = (row: Pick<AgentMemoryRow, "endsOn" | "text">) => {
      const end = row.endsOn ?? endDate(row.text);
      return end !== null && end < today;
    };
    const endedRows = factRows.filter(isEndedEntry);
    const rawSplit = splitEndedEntries(currentDoc, today);
    const seenEndedText = new Set(endedRows.map((row) => row.text));
    const extraEnded = rawSplit.ended
      .map((line) => line.replace(/^[-*]\s+/, "").trim())
      .filter((line) => line !== "" && !seenEndedText.has(line))
      .map((text) => ({ topic: "General", text }));
    const toArchive = [...endedRows.map((row) => ({ topic: row.topic, text: row.text })), ...extraEnded];
    if (toArchive.length === 0) return { archived: false, count: 0 };

    this.appendMemoryArchive(city, ownerDid, scope, spec.archiveBot, toArchive, cleanNow);
    hooks?.afterArchiveWrite?.();

    const args = scopeKeyArgs(city, ownerDid, spec);
    const pruned = this.transaction(() => {
      if (spec.scope === "bot") this.ensureMemoryMigrated(city, ownerDid, spec.bot);
      const latestFacts = (
        this.db
          .prepare(`select * from ${spec.memTable} where ${spec.whereKey}${spec.factFilter} order by updated_at asc, rowid asc`)
          .all(...args) as Record<string, unknown>[]
      ).map(rowToMemory);
      const remaining = latestFacts.filter((row) => !isEndedEntry(row));
      if (
        remaining.length === latestFacts.length &&
        splitEndedEntries(this.getMemoryMarkdown(city, ownerDid, spec.bot, scope), today).ended.length === 0
      ) {
        return false;
      }
      const docRow = this.db.prepare(`select updated_at from ${spec.docTable} where ${spec.whereKey}`).get(...args) as
        | { updated_at?: unknown }
        | undefined;
      const docAt = typeof docRow?.updated_at === "number" ? Math.max(Math.trunc(docRow.updated_at), cleanNow) : cleanNow;
      this.persistScopedMemoryDoc(
        city,
        ownerDid,
        spec,
        renderMemoryMarkdown(remaining, spec.heading, spec.emptyMarkdown),
        docAt,
        latestFacts,
        "rebuild",
      );
      return true;
    });
    return { archived: pruned, count: toArchive.length };
  }

  archiveAllEndedMemories(
    city: string,
    ownerDid: string,
    botId: string,
    now: number,
    hooks?: { readonly afterArchiveWrite?: () => void },
  ): { readonly botArchived: boolean; readonly sharedArchived: boolean } {
    const botArchived = botId.trim() ? this.archiveEndedMemories(city, ownerDid, "bot", botId, now, hooks).archived : false;
    const sharedArchived = this.archiveEndedMemories(city, ownerDid, "shared", "", now, hooks).archived;
    return { botArchived, sharedArchived };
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
    const res = this.db.prepare("delete from agent_routines where city = ? and owner_did = ? and id = ?").run(city, ownerDid, cleanId);
    return Number(res.changes ?? 0) > 0;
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
            secret_hex = excluded.secret_hex,
            cap_cid = excluded.cap_cid,
            can_json = excluded.can_json,
            end_ms = excluded.end_ms,
            updated_at = excluded.updated_at`,
        )
        .run(input.city, cleanBot, input.key, input.who, input.secretHex, input.cap, canJson, endMs, createdAt, now);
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

  listComputersForOwner(city: string, owner: string): AgentComputerRow[] {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare("select * from agent_computers where city = ? and owner_did = ? order by updated_at desc")
      .all(city, owner) as Record<string, unknown>[];
    return rows.map(rowToComputer);
  }

  upsertComputer(input: UpsertComputerInput): AgentComputerRow {
    return this.transaction(() => {
      const existing = this.getComputer(input.computerKey);
      const vmName = input.vmName === undefined ? (existing?.vmName ?? null) : input.vmName || null;
      const homeSeq = input.homeSeq === undefined ? (existing?.homeSeq ?? 0) : Math.max(0, Math.trunc(input.homeSeq));
      const restorePending = input.restorePending === undefined ? (existing?.restorePending ?? false) : input.restorePending;
      this.db
        .prepare(
          `insert into agent_computers (
            computer_key, city, owner_did, scope, state, vm_name, home_seq, restore_pending, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(computer_key) do update set
            city = excluded.city,
            owner_did = excluded.owner_did,
            scope = excluded.scope,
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

  getBotComputerScope(city: string, owner: string, bot: string): AgentComputerScope {
    if (!this.db.isOpen) return "team";
    const row = this.db
      .prepare("select scope from agent_bot_computer_scopes where city = ? and owner_did = ? and bot_id = ?")
      .get(city, owner, bot.trim().toLowerCase()) as { scope?: unknown } | undefined;
    return row?.scope === "dedicated" ? "dedicated" : "team";
  }

  setBotComputerScope(city: string, owner: string, bot: string, scope: AgentComputerScope, now = Date.now()): AgentComputerScope {
    const cleanBot = bot.trim().toLowerCase();
    this.db
      .prepare(
        `insert into agent_bot_computer_scopes (city, owner_did, bot_id, scope, updated_at)
         values (?, ?, ?, ?, ?)
         on conflict(city, owner_did, bot_id) do update set
           scope = excluded.scope,
           updated_at = excluded.updated_at`,
      )
      .run(city, owner, cleanBot, scope, now);
    return scope;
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
    excludeJobIds: readonly string[] = [],
  ): { readonly jobId: string; readonly seq: number } | undefined {
    if (!this.db.isOpen) return undefined;
    const excluded = new Set(excludeJobIds);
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
    if (head?.latestCkptJobId && !excluded.has(head.latestCkptJobId) && !head.latestCkptJobId.startsWith("team:")) {
      const headJob = this.getOwnedJob(city, owner, head.latestCkptJobId);
      const headSeqs = [
        ...(head.latestCkptSeq ? [head.latestCkptSeq] : []),
        ...(headJob ? [...headJob.checkpoints].map((c) => c.seq).reverse() : []),
      ];
      const resolvedHeadSeq = resolveArchiveSeq(head.latestCkptJobId, headSeqs);
      if (resolvedHeadSeq !== undefined) {
        return { jobId: head.latestCkptJobId, seq: resolvedHeadSeq };
      }
    }
    const rows = this.db
      .prepare(
        `select id, checkpoints_json from agent_jobs
         where city = ? and owner_did = ? and lower(bot_id) = ?
           and checkpoints_json is not null and checkpoints_json != '[]'
         order by updated_at desc limit 10`,
      )
      .all(city, owner, cleanBot) as Array<{ id?: unknown; checkpoints_json?: unknown }>;
    for (const row of rows) {
      const id = typeof row.id === "string" ? row.id : "";
      if (!id || excluded.has(id) || id.startsWith("team:")) continue;
      const ckpts = parseCheckpoints(typeof row.checkpoints_json === "string" ? row.checkpoints_json : null)
        .map((c) => c.seq)
        .reverse();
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
         where computer_key = ? and bot_id = ? and run_id = ? and fence = ?`,
      )
      .run(expiresAt, input.now, input.computerKey, cleanBot, input.runId, input.fence);
    return Number(res.changes ?? 0) > 0;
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

  listLiveComputerExecutionLeases(computerKey: string, now = Date.now()): AgentComputerExecutionLeaseRow[] {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare("select * from agent_computer_execution_leases where computer_key = ? and expires_at > ? order by updated_at asc")
      .all(computerKey, now) as Record<string, unknown>[];
    return rows.map(rowToComputerExecutionLease);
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

  setPendingTeamCopy(jobId: string, fromBot: string, now = Date.now()): void {
    const cleanBot = fromBot.trim().toLowerCase();
    if (!cleanBot) return;
    this.db
      .prepare(
        `insert into agent_pending_team_copies (job_id, from_bot, updated_at)
         values (?, ?, ?)
         on conflict(job_id) do update set
           from_bot = excluded.from_bot,
           updated_at = excluded.updated_at`,
      )
      .run(jobId, cleanBot, now);
  }

  getPendingTeamCopy(jobId: string): string | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select from_bot from agent_pending_team_copies where job_id = ? limit 1").get(jobId) as
      | { readonly from_bot?: unknown }
      | undefined;
    return typeof row?.from_bot === "string" && row.from_bot ? row.from_bot : undefined;
  }

  clearPendingTeamCopy(jobId: string): void {
    if (!this.db.isOpen) return;
    this.db.prepare("delete from agent_pending_team_copies where job_id = ?").run(jobId);
  }

  setPendingBotRestore(jobId: string, seq: number, sourceBot?: string | null, now = Date.now()): void {
    if (!Number.isSafeInteger(seq) || seq <= 0) return;
    const cleanBot = typeof sourceBot === "string" && sourceBot.trim() ? sourceBot.trim().toLowerCase() : null;
    this.db
      .prepare(
        `insert into agent_pending_bot_restores (job_id, seq, source_bot, updated_at)
         values (?, ?, ?, ?)
         on conflict(job_id) do update set
           seq = excluded.seq,
           source_bot = excluded.source_bot,
           updated_at = excluded.updated_at`,
      )
      .run(jobId, seq, cleanBot, now);
  }

  getPendingBotRestore(jobId: string): { readonly seq: number; readonly sourceBot?: string } | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select seq, source_bot from agent_pending_bot_restores where job_id = ? limit 1").get(jobId) as
      | { readonly seq?: unknown; readonly source_bot?: unknown }
      | undefined;
    const seq = Number(row?.seq);
    if (!Number.isSafeInteger(seq) || seq <= 0) return undefined;
    const sourceBot = typeof row?.source_bot === "string" && row.source_bot ? row.source_bot : undefined;
    return { seq, ...(sourceBot ? { sourceBot } : {}) };
  }

  clearPendingBotRestore(jobId: string): void {
    if (!this.db.isOpen) return;
    this.db.prepare("delete from agent_pending_bot_restores where job_id = ?").run(jobId);
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec("begin immediate");
    try {
      const out = work();
      this.db.exec("commit");
      return out;
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }
}
