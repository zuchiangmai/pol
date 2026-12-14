import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { RECAP_BOT, recapDelay, recapSource } from "@pol/app-kit";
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
import { type BotSkill, readBotSkill } from "./bot-skills.ts";
import type { CheckpointRecord } from "./checkpoints.ts";
import { AgentHandoffs } from "./handoffs.ts";
import { AgentInbox, inputDigest, type RunLease } from "./inbox.ts";
import { ManuscriptStore } from "./manuscript-store.ts";
import { AgentReceipts } from "./receipts.ts";
import { AGENT_ROLE_IDS } from "./roles.ts";
import { SandboxLeases } from "./sandbox-leases.ts";
import { deserializeReaderScope, intersectReaderScopes, PUBLIC_SCOPE, type ReaderScope, serializeReaderScope } from "./taint.ts";

export interface StoredMessage {
  readonly role: string;
  readonly content: string;
  readonly tool_calls?: unknown;
  readonly tool_call_id?: string;
}

export interface PendingApproval {
  readonly callId: string;
  readonly tool: string;
  readonly input: string;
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
  readonly messages: readonly StoredMessage[];
  readonly plan: readonly PlanStepItem[];
  readonly deliverables: readonly DeliverableItem[];
  readonly text?: string;
  readonly workspaceArchive: boolean;
  readonly workspaceUnavailable?: boolean;
}

export interface AgentJobRow {
  readonly id: string;
  readonly city: string;
  readonly asker: string;
  readonly owner: string;
  readonly payer: string;
  readonly taskId?: string;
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
  readonly text?: string;
  readonly stopReason?: string;
  readonly error?: string;
  readonly pending?: PendingApproval;
  readonly question?: OwnerQuestion;
  readonly plan: readonly PlanStepItem[];
  readonly deliverables: readonly DeliverableItem[];
  readonly checkpoints: readonly CheckpointRecord[];
  readonly taint: ReaderScope;
  readonly messages: readonly StoredMessage[];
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
  readonly goalPrompt?: string;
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
  readonly taint?: ReaderScope;
  readonly plan?: readonly PlanStepItem[];
  readonly deliverables?: readonly DeliverableItem[];
  readonly messages: readonly StoredMessage[];
  readonly now: number;
}

export interface UpdateJobPatch {
  readonly state?: AgentJobState;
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
  readonly taint?: ReaderScope;
  readonly messages?: readonly StoredMessage[];
  readonly updatedAt: number;
}

export const MAX_BOT_MEMORIES = 100;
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
  readonly taint: ReaderScope;
  readonly unread: number;
  readonly lastSummary?: string;
  readonly updatedAt: number;
}

export interface UpsertBotHeadInput {
  readonly city: string;
  readonly asker?: string;
  readonly owner: string;
  readonly bot: string;
  readonly homeJobId?: string | null;
  readonly soul?: string | null;
  readonly latestCkptJobId?: string | null;
  readonly latestCkptSeq?: number | null;
  readonly latestCkptBytes?: number | null;
  readonly taint?: ReaderScope;
  readonly unreadDelta?: number;
  readonly markRead?: boolean;
  readonly lastSummary?: string | null;
  readonly updatedAt: number;
}

export interface AgentMemoryRow {
  readonly skill?: BotSkill;
  readonly id: string;
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly topic: string;
  readonly text: string;
  readonly tainted: boolean;
  readonly updatedAt: number;
}

export interface SaveMemoryInput {
  readonly skill?: BotSkill;
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly id?: string;
  readonly topic?: string;
  readonly text: string;
  readonly tainted?: boolean;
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
  create table if not exists agent_jobs (
    id                text primary key,
    city              text not null,
    asker             text not null,
    owner_did         text,
    payer_did         text,
    task_id           text,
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
    text              text,
    stop_reason       text,
    error             text,
    pending_json      text,
    question_json     text,
    plan_json         text,
    deliverables_json text,
    checkpoints_json  text,
    taint_json        text,
    messages_json     text not null,
    created_at        integer not null,
    updated_at        integer not null
  ) strict;
  create index if not exists agent_jobs_owner on agent_jobs(city, asker, updated_at desc);
  create unique index if not exists agent_jobs_client on agent_jobs(city, asker, client_id) where client_id is not null;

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

  create table if not exists agent_pi_sessions (
    job_id          text primary key,
    conversation_id integer not null
  ) strict;

  create table if not exists agent_pi_checkpoints (
    job_id          text not null,
    seq             integer not null,
    conversation_id integer not null,
    entry_id        integer not null,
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
    taint_json         text,
    unread_count       integer not null default 0,
    last_summary       text,
    updated_at         integer not null,
    primary key (city, owner_did, bot_id)
  ) strict;
  create index if not exists agent_bot_heads_owner on agent_bot_heads(city, owner_did, updated_at desc);

  create table if not exists agent_bot_sessions (
    city text not null,
    asker text not null,
    bot_id text not null,
    home_job_id text,
    latest_ckpt_job_id text,
    latest_ckpt_seq integer,
    latest_ckpt_bytes integer,
    unread_count integer not null default 0,
    primary key(city, asker, bot_id)
  ) strict;

  create table if not exists agent_memories (
    city       text not null,
    owner_did  text not null,
    bot_id     text not null,
    id         text not null,
    topic      text not null,
    text       text not null,
    skill_json text,
    tainted    integer not null default 0,
    updated_at integer not null,
    primary key (city, owner_did, bot_id, id)
  ) strict;
  create index if not exists agent_memories_owner_bot on agent_memories(city, owner_did, bot_id, updated_at desc);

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
`;

const MIGRATION_COLUMNS = [
  "taint_json",
  "owner_did",
  "payer_did",
  "task_id",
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

function parseMessages(raw: string): StoredMessage[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredMessage[]) : [];
  } catch {
    return [];
  }
}

function parsePending(raw: string | null): PendingApproval | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as PendingApproval;
    if (parsed && typeof parsed.callId === "string" && typeof parsed.tool === "string" && typeof parsed.input === "string") {
      return {
        callId: parsed.callId,
        tool: parsed.tool,
        input: parsed.input,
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
    payer: typeof row.payer_did === "string" ? row.payer_did : asker,
    ...(typeof row.task_id === "string" ? { taskId: row.task_id } : {}),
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
    ...(typeof row.text === "string" ? { text: row.text } : {}),
    ...(stopReason !== undefined ? { stopReason } : {}),
    ...(typeof row.error === "string" ? { error: row.error } : {}),
    ...(pending ? { pending } : {}),
    ...(question ? { question } : {}),
    plan: parsePlan(typeof row.plan_json === "string" ? row.plan_json : null),
    deliverables: parseDeliverables(typeof row.deliverables_json === "string" ? row.deliverables_json : null),
    checkpoints: parseCheckpoints(typeof row.checkpoints_json === "string" ? row.checkpoints_json : null),
    taint: deserializeReaderScope(typeof row.taint_json === "string" ? row.taint_json : null),
    messages: parseMessages(String(row.messages_json)),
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
    taint: deserializeReaderScope(typeof row.taint_json === "string" ? row.taint_json : null),
    unread: Math.max(0, Math.trunc(Number(row.unread_count ?? 0))),
    ...(typeof row.last_summary === "string" && row.last_summary !== "" ? { lastSummary: row.last_summary } : {}),
    updatedAt: Number(row.updated_at),
  };
}

function rowToMemory(row: Record<string, unknown>): AgentMemoryRow {
  const skill = readBotSkill(row);
  return {
    ...(skill ? { skill } : {}),
    id: String(row.id),
    city: String(row.city),
    owner: String(row.owner_did),
    bot: String(row.bot_id),
    topic: String(row.topic),
    text: String(row.text),
    tainted: Number(row.tainted) !== 0,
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

export class AgentStore {
  readonly root: string | undefined;
  private readonly workflows: string | undefined;

  workflowPath(job: string, task: string, batch: unknown, lease?: RunLease): string {
    if (!this.workflows) return ":memory:";
    mkdirSync(this.workflows, { recursive: true, mode: 0o700 });
    const key = inputDigest({ job, task, batch });
    if (lease) {
      this.inbox.assertCurrent(lease);
      this.db
        .prepare("update agent_runs set workflow_key = ? where generation = ? and job_id = ? and task_id = ? and finished_at is null")
        .run(key, lease.generation, job, task);
    }
    return join(this.workflows, `${key}.sqlite`);
  }

  previousWorkflow(lease: RunLease, asker: string): string | undefined {
    this.inbox.assertCurrent(lease);
    if (!this.workflows) return;
    const prior = this.db
      .prepare(`select workflow_key,payer,result from agent_runs
      where job_id = ? and generation < ? and result is not 'capacity' order by generation desc limit 1`)
      .get(lease.jobId, lease.generation);
    if (
      prior?.payer !== asker ||
      prior.result !== "interrupted" ||
      typeof prior.workflow_key !== "string" ||
      !/^[0-9a-f]{64}$/.test(prior.workflow_key)
    )
      return;
    const path = join(this.workflows, `${prior.workflow_key}.sqlite`);
    return existsSync(path) ? path : undefined;
  }

  readonly manuscripts: ManuscriptStore;
  private readonly db: DatabaseSync;
  private readonly getByClientStmt: StatementSync;
  private readonly getByOwnerStmt: StatementSync;
  private readonly getByCityIdStmt: StatementSync;
  private readonly getByIdStmt: StatementSync;
  private readonly getTaintStmt: StatementSync;
  private readonly setTaintStmt: StatementSync;
  private readonly insertJobStmt: StatementSync;
  private readonly listOwnerStmt: StatementSync;
  private readonly listOwnerBotStmt: StatementSync;
  private readonly maxSeqStmt: StatementSync;
  private readonly insertEventStmt: StatementSync;
  private readonly eventsAfterStmt: StatementSync;
  readonly inbox: AgentInbox;
  readonly handoffs: AgentHandoffs;
  readonly receipts: AgentReceipts;
  private readonly saveCkptStateStmt: StatementSync;
  private readonly getCkptStateStmt: StatementSync;

  constructor(dbPath: string) {
    this.root = dbPath === ":memory:" ? undefined : dirname(dbPath);
    this.workflows = this.root ? join(this.root, "agent", "workflows") : undefined;
    if (this.root) mkdirSync(this.root, { recursive: true });
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") this.db.exec("pragma journal_mode = WAL;");
    this.db.exec("pragma busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    this.manuscripts = new ManuscriptStore(this.db);
    if (
      !this.db
        .prepare("pragma table_info(agent_bot_sessions)")
        .all()
        .some((col) => col.name === "unread_count")
    ) {
      this.db.exec("alter table agent_bot_sessions add column unread_count integer not null default 0");
      this.db.exec(`update agent_bot_sessions as s set unread_count = h.unread_count
        from agent_bot_heads as h where h.city = s.city and h.owner_did = s.city and h.bot_id = s.bot_id and h.home_job_id = s.home_job_id`);
    }
    if (
      !this.db
        .prepare("pragma table_info(agent_memories)")
        .all()
        .some((column) => column.name === "skill_json")
    ) {
      this.db.exec("alter table agent_memories add column skill_json text");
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
    ]) {
      if (!existingCols.has(col)) {
        this.db.exec(`alter table agent_jobs add column ${col} integer not null default 0`);
      }
    }
    this.db.exec("create index if not exists agent_jobs_owner_did on agent_jobs(city, owner_did, updated_at desc)");
    this.db.exec("create index if not exists agent_jobs_bot on agent_jobs(city, bot_id, updated_at desc)");

    this.getByClientStmt = this.db.prepare("select * from agent_jobs where city = ? and asker = ? and client_id = ?");
    this.getByOwnerStmt = this.db.prepare("select * from agent_jobs where id = ? and city = ? and coalesce(owner_did, asker) = ?");
    this.getByCityIdStmt = this.db.prepare("select * from agent_jobs where id = ? and city = ?");
    this.getByIdStmt = this.db.prepare("select * from agent_jobs where id = ?");
    this.getTaintStmt = this.db.prepare("select taint_json from agent_jobs where id = ?");
    this.setTaintStmt = this.db.prepare("update agent_jobs set taint_json = ? where id = ?");
    this.insertJobStmt = this.db.prepare(`
      insert into agent_jobs (
        id, city, asker, owner_did, holder_did, cap_cid, role_id, profile_id, uses_json, bot_id, soul_text, plugins_json, plugin_schemas_json, client_id, ask, state, slot,
        think, max_steps, model, steps_used, tokens_used, text, stop_reason, error, pending_json, question_json,
        plan_json, deliverables_json, checkpoints_json, taint_json, messages_json, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null, 0, 0, null, null, null, null, null, ?, ?, null, ?, ?, ?, ?)
    `);
    this.listOwnerStmt = this.db.prepare(
      "select * from agent_jobs where city = ? and coalesce(owner_did, asker) = ? order by updated_at desc, id desc limit ?",
    );
    this.listOwnerBotStmt = this.db.prepare(
      "select * from agent_jobs where city = ? and coalesce(owner_did, asker) = ? and bot_id = ? order by updated_at desc, id desc limit ?",
    );
    this.maxSeqStmt = this.db.prepare("select coalesce(max(seq), 0) as m from agent_events where job_id = ?");
    this.insertEventStmt = this.db.prepare("insert into agent_events (job_id, seq, kind, payload_json, at) values (?, ?, ?, ?, ?)");
    this.eventsAfterStmt = this.db.prepare(
      "select seq, kind, payload_json, at from agent_events where job_id = ? and seq > ? order by seq asc",
    );
    this.inbox = new AgentInbox(this.db, this);
    this.handoffs = new AgentHandoffs(this.db, this);
    this.receipts = new AgentReceipts(this.db, this);
    this.saveCkptStateStmt = this.db.prepare(
      "insert or replace into agent_checkpoint_states (job_id, seq, snapshot_json) values (?, ?, ?)",
    );
    this.getCkptStateStmt = this.db.prepare("select snapshot_json from agent_checkpoint_states where job_id = ? and seq = ?");
  }

  createJob(input: CreateJobInput): { readonly job: AgentJobRow; readonly created: boolean } {
    return this.transaction(() => {
      const digest = input.digest ?? inputDigest({ ask: input.ask, bot: input.bot, owner: input.owner ?? input.asker });
      if (input.clientId !== undefined) {
        const existing = this.findJobByClientId(input.city, input.asker, input.clientId, digest);
        if (existing) return { job: existing, created: false };
      }
      const id = `ag_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const ownerDid = input.owner?.trim() || input.asker;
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
      const serializedTaint = input.taint && input.taint.kind === "readers" ? serializeReaderScope(input.taint) : null;
      const serializedPlan = input.plan && input.plan.length > 0 ? JSON.stringify(input.plan) : null;
      const serializedDeliverables = input.deliverables && input.deliverables.length > 0 ? JSON.stringify(input.deliverables) : null;
      this.insertJobStmt.run(
        id,
        input.city,
        input.asker,
        ownerDid,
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
        input.ask,
        "queued",
        input.slot,
        input.think ? 1 : 0,
        input.maxSteps ?? null,
        serializedPlan,
        serializedDeliverables,
        serializedTaint,
        JSON.stringify(input.messages),
        input.now,
        input.now,
      );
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
      this.inbox.enqueue(
        {
          jobId: id,
          asker: input.asker,
          prompt: input.ask,
          ...(input.uiLang && { uiLang: input.uiLang }),
          ...(input.goalPrompt !== undefined ? { goalPrompt: input.goalPrompt } : {}),
          at: input.now,
          digest,
          ...(input.clientId !== undefined ? { clientId: input.clientId } : {}),
        },
        "start",
      );
      const created = this.getByIdStmt.get(id) as Record<string, unknown>;
      return { job: rowToJob(created), created: true };
    });
  }

  findJobByClientId(city: string, asker: string, clientId: string, digest?: string): AgentJobRow | undefined {
    if (!this.db.isOpen) return undefined;
    const jobId = this.inbox.receipt(city, asker, clientId, digest);
    if (jobId) return this.getJobInCity(city, jobId);
    const row = this.getByClientStmt.get(city, asker, clientId) as Record<string, unknown> | undefined;
    return row ? rowToJob(row) : undefined;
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

  getJobTaint(id: string): ReaderScope {
    if (!this.db.isOpen) return PUBLIC_SCOPE;
    const row = this.getTaintStmt.get(id) as Record<string, unknown> | undefined;
    if (!row) return PUBLIC_SCOPE;
    return deserializeReaderScope(typeof row.taint_json === "string" ? row.taint_json : null);
  }

  setJobTaint(id: string, scope: ReaderScope): ReaderScope {
    if (!this.db.isOpen) return scope;
    return this.transaction(() => {
      const existing = this.getJobTaint(id);
      const merged = intersectReaderScopes(existing, scope);
      const serialized = merged.kind === "public" ? null : serializeReaderScope(merged);
      this.setTaintStmt.run(serialized, id);
      return merged;
    });
  }

  listJobsForOwner(city: string, ownerDid: string, limit: number, bot?: string): AgentJobRow[] {
    const cleanBot = bot?.trim();
    if (cleanBot) {
      const rows = this.listOwnerBotStmt.all(city, ownerDid, cleanBot, limit) as Record<string, unknown>[];
      return rows.map(rowToJob);
    }
    const rows = this.listOwnerStmt.all(city, ownerDid, limit) as Record<string, unknown>[];
    return rows.map(rowToJob);
  }

  listOwnedJobs(city: string, ownerDid: string, limit: number, bot?: string): AgentJobRow[] {
    return this.listJobsForOwner(city, ownerDid, limit, bot);
  }

  saveCheckpointState(jobId: string, seq: number, snapshot: CheckpointStateSnapshot): void {
    this.saveCkptStateStmt.run(jobId, seq, JSON.stringify(snapshot));
  }

  selectWorkspace(jobId: string, seq: number): void {
    this.db.prepare("update agent_jobs set restore_seq=? where id=?").run(seq, jobId);
  }

  selectedWorkspace(jobId: string): number | undefined {
    const row = this.db.prepare("select restore_seq from agent_jobs where id=?").get(jobId);
    const seq = Number(row?.restore_seq);
    return seq > 0 ? seq : undefined;
  }

  pruneCheckpointStates(jobId: string, keptSeqs: readonly number[]): void {
    if (!this.db.isOpen) return;
    if (keptSeqs.length === 0) {
      this.db.prepare("delete from agent_checkpoint_states where job_id = ?").run(jobId);
      this.db.prepare("delete from agent_pi_checkpoints where job_id = ?").run(jobId);
      return;
    }
    const placeholders = keptSeqs.map(() => "?").join(", ");
    const cleanSeqs = keptSeqs.map((s) => Math.trunc(s));
    this.db.prepare(`delete from agent_checkpoint_states where job_id = ? and seq not in (${placeholders})`).run(jobId, ...cleanSeqs);
    this.db.prepare(`delete from agent_pi_checkpoints where job_id = ? and seq not in (${placeholders})`).run(jobId, ...cleanSeqs);
  }

  getPiConversation(jobId: string): number | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db.prepare("select conversation_id from agent_pi_sessions where job_id = ?").get(jobId);
    return typeof row?.conversation_id === "number" ? Math.trunc(row.conversation_id) : undefined;
  }

  setPiConversation(jobId: string, conversationId: number): void {
    if (!this.db.isOpen) return;
    this.db
      .prepare(
        "insert into agent_pi_sessions(job_id, conversation_id) values (?, ?) on conflict(job_id) do update set conversation_id = excluded.conversation_id",
      )
      .run(jobId, Math.trunc(conversationId));
  }

  clearPiConversation(jobId: string): void {
    if (!this.db.isOpen) return;
    this.db.prepare("delete from agent_pi_sessions where job_id = ?").run(jobId);
  }

  savePiCheckpoint(jobId: string, seq: number, conversationId: number, entryId: number): void {
    if (!this.db.isOpen) return;
    this.db
      .prepare(
        "insert into agent_pi_checkpoints(job_id, seq, conversation_id, entry_id) values (?, ?, ?, ?) on conflict(job_id, seq) do update set conversation_id = excluded.conversation_id, entry_id = excluded.entry_id",
      )
      .run(jobId, Math.trunc(seq), Math.trunc(conversationId), Math.trunc(entryId));
  }

  getPiCheckpoint(jobId: string, seq: number): { readonly conversationId: number; readonly entryId: number } | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db
      .prepare("select conversation_id, entry_id from agent_pi_checkpoints where job_id = ? and seq = ?")
      .get(jobId, Math.trunc(seq));
    if (typeof row?.conversation_id !== "number" || typeof row?.entry_id !== "number") return undefined;
    return {
      conversationId: Math.trunc(row.conversation_id),
      entryId: Math.trunc(row.entry_id),
    };
  }

  getCheckpointState(jobId: string, seq: number): CheckpointStateSnapshot | undefined {
    const row = this.getCkptStateStmt.get(jobId, seq) as { snapshot_json?: unknown } | undefined;
    if (!row || typeof row.snapshot_json !== "string") return undefined;
    try {
      const obj = asObject(JSON.parse(row.snapshot_json));
      if (!obj) return undefined;
      return {
        messages: parseMessages(JSON.stringify(obj.messages ?? [])),
        plan: parsePlan(JSON.stringify(obj.plan ?? [])),
        deliverables: parseDeliverables(JSON.stringify(obj.deliverables ?? [])),
        ...(typeof obj.text === "string" ? { text: obj.text } : {}),
        workspaceArchive: obj.workspaceArchive === true,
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
        and json_extract(payload_json, '$.recap.id') is not null order by seq desc limit 1`)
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
      .prepare(`select case when kind = 'resume' then goal_prompt else prompt end as prompt from agent_inputs
        where job_id = ? and (kind in ('say','steer') or (kind = 'resume' and goal_prompt is not null))
        and state in ('consumed','delivering','interrupted') order by seq desc limit 16`)
      .all(job.id)
      .reverse()
      .map((row) => row.prompt)
      .join("\n")
      .slice(-32_000);
    return [job.ask, edits].filter(Boolean).join("\n\n");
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
    if (patch.taint !== undefined) {
      const merged = intersectReaderScopes(this.getJobTaint(id), patch.taint);
      sets.push("taint_json = ?");
      args.push(merged.kind === "public" ? null : serializeReaderScope(merged));
    }
    if (patch.messages !== undefined) {
      sets.push("messages_json = ?");
      args.push(JSON.stringify(patch.messages));
    }
    args.push(id);
    this.transaction(() => {
      this.db.prepare(`update agent_jobs set ${sets.join(", ")} where id = ?`).run(...args);
      if (patch.state && patch.state !== "done") this.handoffs.report(id, patch.state, patch.updatedAt);
    });
  }

  recoverRunning(city: string, at: number): string[] {
    return this.transaction(() => this.inbox.recover(city, at));
  }

  getBotHead(city: string, ownerDid: string, botId: string, asker?: string): AgentBotHeadRow | undefined {
    if (!this.db.isOpen) return undefined;
    const cleanBot = botId.trim();
    if (!cleanBot) return undefined;
    const row = this.db
      .prepare("select * from agent_bot_heads where city = ? and owner_did = ? and bot_id = ?")
      .get(city, ownerDid, cleanBot) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    if (ownerDid === city && asker !== undefined) {
      const session = this.db
        .prepare(`select s.*, j.soul_text, j.taint_json, substr(j.text, 1, 280) as last_summary, j.updated_at
          from agent_bot_sessions s join agent_jobs j on j.id = s.home_job_id and s.asker = j.asker
          where s.city = ? and s.asker = ? and s.bot_id = ?`)
        .get(city, asker, cleanBot);
      if (session) return rowToBotHead({ ...row, ...session });
      const home = typeof row.home_job_id === "string" ? this.getJob(row.home_job_id) : undefined;
      if (home?.asker !== asker) return undefined;
      row.last_summary = home.text?.slice(0, 280);
      row.soul_text = home.soul;
      row.taint_json = home.taint.kind === "readers" ? serializeReaderScope(home.taint) : null;
      if (row.latest_ckpt_job_id !== row.home_job_id) {
        return rowToBotHead({ ...row, latest_ckpt_job_id: null, latest_ckpt_seq: null, latest_ckpt_bytes: null });
      }
    }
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
          select bot_id, updated_at from agent_routines where city = ? and owner_did = ?
          union all
          select bot_id, updated_at from agent_jobs where city = ? and coalesce(owner_did, asker) = ? and bot_id is not null
        )
        where bot_id is not null and bot_id != ''
        group by bot_id
        order by latest desc, bot_id asc
      `)
      .all(city, ownerDid, city, ownerDid, city, ownerDid, city, ownerDid) as Array<{ bot_id?: unknown }>;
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
      const mergedTaint = input.taint
        ? intersectReaderScopes(existing?.taint ?? PUBLIC_SCOPE, input.taint)
        : (existing?.taint ?? PUBLIC_SCOPE);
      const taintJson = mergedTaint.kind === "public" ? null : serializeReaderScope(mergedTaint);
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
            taint_json, unread_count, last_summary, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(city, owner_did, bot_id) do update set
            home_job_id = excluded.home_job_id,
            soul_text = excluded.soul_text,
            latest_ckpt_job_id = excluded.latest_ckpt_job_id,
            latest_ckpt_seq = excluded.latest_ckpt_seq,
            latest_ckpt_bytes = excluded.latest_ckpt_bytes,
            taint_json = excluded.taint_json,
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
          taintJson,
          unread,
          lastSummary,
          updatedAt,
        );

      if (input.owner === input.city && (input.homeJobId || input.latestCkptJobId)) {
        const job = this.getJob(input.homeJobId || input.latestCkptJobId || "");
        if (job) {
          this.db
            .prepare(`insert into agent_bot_sessions(city, asker, bot_id, home_job_id, latest_ckpt_job_id, latest_ckpt_seq, latest_ckpt_bytes)
            values (?, ?, ?, ?, ?, ?, ?)
            on conflict(city, asker, bot_id) do update set
              home_job_id = coalesce(excluded.home_job_id, agent_bot_sessions.home_job_id),
              latest_ckpt_job_id = coalesce(excluded.latest_ckpt_job_id, agent_bot_sessions.latest_ckpt_job_id),
              latest_ckpt_seq = coalesce(excluded.latest_ckpt_seq, agent_bot_sessions.latest_ckpt_seq),
              latest_ckpt_bytes = coalesce(excluded.latest_ckpt_bytes, agent_bot_sessions.latest_ckpt_bytes)`)
            .run(
              input.city,
              job.asker,
              cleanBot,
              input.homeJobId ?? null,
              input.latestCkptJobId ?? null,
              input.latestCkptSeq ?? null,
              input.latestCkptBytes ?? null,
            );
        }
      }
      if (input.owner === input.city && input.asker && (input.markRead || input.unreadDelta)) {
        this.db
          .prepare(`update agent_bot_sessions set unread_count =
            case when ? then 0 else max(0, unread_count + ?) end
            where city = ? and asker = ? and bot_id = ?`)
          .run(input.markRead ? 1 : 0, Math.trunc(input.unreadDelta ?? 0), input.city, input.asker, cleanBot);
      }
      const saved = this.getBotHead(input.city, input.owner, cleanBot);
      if (!saved) throw new Error("failed to persist agent_bot_heads entry");
      return saved;
    });
  }

  listMemories(city: string, ownerDid: string, botId: string): AgentMemoryRow[] {
    if (!this.db.isOpen) return [];
    const cleanBot = botId.trim();
    if (!cleanBot) return [];
    const rows = this.db
      .prepare("select * from agent_memories where city = ? and owner_did = ? and bot_id = ? order by updated_at desc, id asc")
      .all(city, ownerDid, cleanBot) as Record<string, unknown>[];
    return rows.map(rowToMemory);
  }

  countMemories(city: string, ownerDid: string, botId: string): number {
    if (!this.db.isOpen) return 0;
    const cleanBot = botId.trim();
    if (!cleanBot) return 0;
    const row = this.db
      .prepare("select count(*) as c from agent_memories where city = ? and owner_did = ? and bot_id = ?")
      .get(city, ownerDid, cleanBot) as { c?: unknown } | undefined;
    return Math.trunc(Number(row?.c ?? 0));
  }

  saveMemory(input: SaveMemoryInput, intent?: "fact" | "distinct"): AgentMemoryRow {
    const cleanBot = input.bot.trim();
    if (!cleanBot) throw new SvcFailure("bad", "give a non-empty bot identifier");
    const cleanText = input.text.trim();
    if (!cleanText) throw new SvcFailure("bad", "give non-empty memory text");
    const byteLen = Buffer.byteLength(cleanText, "utf8");
    if (byteLen > MAX_BOT_MEMORY_BYTES) {
      throw new SvcFailure("big", `memory text exceeds ${MAX_BOT_MEMORY_BYTES} byte limit`);
    }
    const cleanTopic = input.topic?.trim() || "general";
    const explicitId = input.id?.trim() || undefined;
    const now = Math.trunc(input.now);

    return this.transaction(() => {
      const existingRows = this.db
        .prepare("select * from agent_memories where city = ? and owner_did = ? and bot_id = ? order by updated_at asc, rowid asc")
        .all(input.city, input.owner, cleanBot) as Record<string, unknown>[];
      const existing = existingRows.map(rowToMemory);

      const related = existing.filter((m) => m.topic.toLowerCase() === cleanTopic.toLowerCase());
      let matched = explicitId ? existing.find((m) => m.id === explicitId) : related.find((m) => m.text === cleanText);
      if (!intent && !matched && !explicitId && !input.skill) {
        const field = /^[\p{L}][\p{L} _-]{0,31}:/u.exec(cleanText)?.[0].toLowerCase();
        const prior = field && related.filter((m) => !m.skill && m.text.toLowerCase().startsWith(field));
        if (prior && prior.length === 1) matched = prior[0];
      }
      if (intent) {
        if (explicitId && !matched) throw new SvcFailure("bad", "This memory no longer exists.");
        if (input.skill || matched?.skill || /^skill:/i.test(cleanTopic) || /^skill:/i.test(matched?.topic ?? "")) {
          throw new SvcFailure("bad", "Use skill_save for a reusable procedure.");
        }
        if (!matched && intent === "fact") {
          const candidates = related.length
            ? related
            : existing.filter(
                (m) => m.text === cleanText && m.tainted === (input.tainted === true) && !m.skill && !/^skill:/i.test(m.topic),
              );
          if (!related.length && candidates.length === 1 && candidates[0]) return candidates[0];
          if (candidates.length) {
            throw new SvcFailure(
              "bad",
              `Use the matching memory id (${candidates.map((m) => m.id).join(", ")}) to correct it, or distinct:true for an independent fact.`,
            );
          }
        }
      }

      const targetId = explicitId ?? matched?.id ?? `mem_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const taintedFlag = input.tainted === true || matched?.tainted === true ? 1 : 0;

      this.db
        .prepare(`
          insert into agent_memories (city, owner_did, bot_id, id, topic, text, skill_json, tainted, updated_at)
          values (?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(city, owner_did, bot_id, id) do update set
            topic = excluded.topic,
            text = excluded.text,
            skill_json = excluded.skill_json,
            tainted = excluded.tainted,
            updated_at = excluded.updated_at
        `)
        .run(
          input.city,
          input.owner,
          cleanBot,
          targetId,
          cleanTopic,
          cleanText,
          input.skill ? JSON.stringify(input.skill) : null,
          taintedFlag,
          now,
        );

      const allAfter = (
        this.db
          .prepare("select * from agent_memories where city = ? and owner_did = ? and bot_id = ? order by updated_at asc, rowid asc")
          .all(input.city, input.owner, cleanBot) as Record<string, unknown>[]
      ).map(rowToMemory);

      let totalBytes = allAfter.reduce((sum, item) => sum + Buffer.byteLength(item.text, "utf8"), 0);
      let totalCount = allAfter.length;
      const deleteStmt = this.db.prepare("delete from agent_memories where city = ? and owner_did = ? and bot_id = ? and id = ?");
      for (const candidate of allAfter) {
        if (totalCount <= MAX_BOT_MEMORIES && totalBytes <= MAX_BOT_MEMORY_BYTES) break;
        if (intent || candidate.id === targetId || candidate.skill || /^skill:/i.test(candidate.topic)) continue;
        deleteStmt.run(input.city, input.owner, cleanBot, candidate.id);
        totalCount -= 1;
        totalBytes -= Buffer.byteLength(candidate.text, "utf8");
      }

      if (totalCount > MAX_BOT_MEMORIES || totalBytes > MAX_BOT_MEMORY_BYTES) {
        throw new SvcFailure("big", "Memory is full. Keep approved skills and revise an existing fact instead.");
      }
      const savedRow = this.db
        .prepare("select * from agent_memories where city = ? and owner_did = ? and bot_id = ? and id = ?")
        .get(input.city, input.owner, cleanBot, targetId) as Record<string, unknown> | undefined;
      if (!savedRow) throw new Error("failed to save bot memory");
      return rowToMemory(savedRow);
    });
  }

  deleteMemory(city: string, ownerDid: string, botId: string, id: string): boolean {
    if (!this.db.isOpen) return false;
    const cleanBot = botId.trim();
    const cleanId = id.trim();
    if (!cleanBot || !cleanId) return false;
    const res = this.db
      .prepare("delete from agent_memories where city = ? and owner_did = ? and bot_id = ? and id = ?")
      .run(city, ownerDid, cleanBot, cleanId);
    return Number(res.changes ?? 0) > 0;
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

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec("begin immediate");
    try {
      this.inbox.assertCurrent();
      const out = work();
      this.db.exec("commit");
      return out;
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }
}
