import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { AgentDeliverableKind, AgentEventKind, AgentJobState, AgentRoleId } from "@pol/contract/svc/agent";
import {
  AI_SUB_CAPABILITIES,
  type AiCapabilityProfileId,
  type AiSubCapability,
  asArray,
  asObject,
  isAiCapabilityProfileId,
} from "@pol/svc-kit";
import type { CheckpointRecord } from "./checkpoints.ts";
import { AGENT_ROLE_IDS } from "./roles.ts";
import { deserializeReaderScope, intersectReaderScopes, PUBLIC_SCOPE, type ReaderScope, serializeReaderScope } from "./taint.ts";

export interface StoredMessage {
  readonly role: string;
  readonly content: string;
  readonly tool_calls?: unknown;
  readonly tool_call_id?: string;
}

export interface ToolCallItem {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
}

export interface PendingApproval {
  readonly callId: string;
  readonly tool: string;
  readonly input: string;
  readonly remainingCalls: readonly ToolCallItem[];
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
}

export interface AgentJobRow {
  readonly id: string;
  readonly city: string;
  readonly asker: string;
  readonly owner: string;
  readonly role: AgentRoleId;
  readonly profile?: AiCapabilityProfileId;
  readonly uses?: readonly AiSubCapability[];
  readonly bot?: string;
  readonly plugins?: readonly string[];
  readonly pluginSchemas?: string;
  readonly clientId?: string;
  readonly ask: string;
  readonly state: AgentJobState;
  readonly slot: string;
  readonly think: boolean;
  readonly sandboxAllowed: boolean;
  readonly maxSteps?: number;
  readonly model?: string;
  readonly stepsUsed: number;
  readonly tokensUsed: number;
  readonly text?: string;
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
  readonly asker: string;
  readonly owner?: string;
  readonly role?: AgentRoleId;
  readonly profile?: AiCapabilityProfileId;
  readonly uses?: readonly AiSubCapability[];
  readonly bot?: string;
  readonly plugins?: readonly string[];
  readonly pluginSchemas?: string;
  readonly clientId?: string;
  readonly ask: string;
  readonly slot: string;
  readonly think: boolean;
  readonly sandboxAllowed: boolean;
  readonly maxSteps?: number;
  readonly taint?: ReaderScope;
  readonly plan?: readonly PlanStepItem[];
  readonly deliverables?: readonly DeliverableItem[];
  readonly messages: readonly StoredMessage[];
  readonly now: number;
}

export interface UpdateJobPatch {
  readonly state?: AgentJobState;
  readonly model?: string;
  readonly stepsUsed?: number;
  readonly tokensUsed?: number;
  readonly text?: string | null;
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

const SCHEMA = `
  create table if not exists agent_jobs (
    id                text primary key,
    city              text not null,
    asker             text not null,
    owner_did         text,
    role_id           text,
    profile_id        text,
    uses_json         text,
    bot_id            text,
    plugins_json      text,
    plugin_schemas_json text,
    client_id         text,
    ask               text not null,
    state             text not null,
    slot              text not null,
    think             integer not null default 0,
    sandbox_allowed   integer not null default 0,
    max_steps         integer,
    model             text,
    steps_used        integer not null default 0,
    tokens_used       integer not null default 0,
    text              text,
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
`;

const MIGRATION_COLUMNS = [
  "taint_json",
  "owner_did",
  "role_id",
  "plan_json",
  "deliverables_json",
  "question_json",
  "checkpoints_json",
  "bot_id",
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
        remainingCalls: Array.isArray(parsed.remainingCalls) ? parsed.remainingCalls : [],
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
  const profile = isAiCapabilityProfileId(row.profile_id) ? row.profile_id : undefined;
  const uses = parseUses(typeof row.uses_json === "string" ? row.uses_json : null);
  const bot = typeof row.bot_id === "string" && row.bot_id.trim() !== "" ? row.bot_id : undefined;
  const plugins = parsePlugins(typeof row.plugins_json === "string" ? row.plugins_json : null);
  const pluginSchemas =
    typeof row.plugin_schemas_json === "string" && row.plugin_schemas_json.trim() !== "" ? row.plugin_schemas_json : undefined;
  return {
    id: String(row.id),
    city: String(row.city),
    asker,
    owner,
    role: parseRoleOrGeneral(row.role_id),
    ...(profile !== undefined ? { profile } : {}),
    ...(uses !== undefined ? { uses } : {}),
    ...(bot !== undefined ? { bot } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
    ...(pluginSchemas !== undefined ? { pluginSchemas } : {}),
    ...(typeof row.client_id === "string" ? { clientId: row.client_id } : {}),
    ask: String(row.ask),
    state: String(row.state) as AgentJobState,
    slot: String(row.slot),
    think: Number(row.think) !== 0,
    sandboxAllowed: Number(row.sandbox_allowed) !== 0,
    ...(typeof row.max_steps === "number" ? { maxSteps: row.max_steps } : {}),
    ...(typeof row.model === "string" ? { model: row.model } : {}),
    stepsUsed: Number(row.steps_used),
    tokensUsed: Number(row.tokens_used),
    ...(typeof row.text === "string" ? { text: row.text } : {}),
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

export function agentDbPath(root: string): string {
  return join(root, "host.sqlite");
}

export class AgentStore {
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
  private readonly recoverStmt: StatementSync;
  private readonly saveCkptStateStmt: StatementSync;
  private readonly getCkptStateStmt: StatementSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") this.db.exec("pragma journal_mode = WAL;");
    this.db.exec("pragma busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    const cols = this.db.prepare("pragma table_info(agent_jobs)").all() as Array<{ name?: unknown }>;
    const existingCols = new Set(cols.map((c) => (typeof c.name === "string" ? c.name : "")));
    for (const col of MIGRATION_COLUMNS) {
      if (!existingCols.has(col)) {
        this.db.exec(`alter table agent_jobs add column ${col} text`);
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
        id, city, asker, owner_did, role_id, profile_id, uses_json, bot_id, plugins_json, plugin_schemas_json, client_id, ask, state, slot,
        think, sandbox_allowed, max_steps, model, steps_used, tokens_used, text, error, pending_json, question_json,
        plan_json, deliverables_json, checkpoints_json, taint_json, messages_json, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null, 0, 0, null, null, null, null, ?, ?, null, ?, ?, ?, ?)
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
    this.recoverStmt = this.db.prepare("select id from agent_jobs where city = ? and state in ('queued', 'running')");
    this.saveCkptStateStmt = this.db.prepare(
      "insert or replace into agent_checkpoint_states (job_id, seq, snapshot_json) values (?, ?, ?)",
    );
    this.getCkptStateStmt = this.db.prepare("select snapshot_json from agent_checkpoint_states where job_id = ? and seq = ?");
  }

  createJob(input: CreateJobInput): { readonly job: AgentJobRow; readonly created: boolean } {
    return this.tx(() => {
      if (input.clientId !== undefined) {
        const existing = this.getByClientStmt.get(input.city, input.asker, input.clientId) as Record<string, unknown> | undefined;
        if (existing) return { job: rowToJob(existing), created: false };
      }
      const id = `ag_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const ownerDid = input.owner?.trim() || input.asker;
      const roleId: AgentRoleId = input.role ?? "general";
      const profileId = input.profile ?? null;
      const serializedUses = input.uses !== undefined ? JSON.stringify([...new Set(input.uses)]) : null;
      const botId = input.bot?.trim() || null;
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
        roleId,
        profileId,
        serializedUses,
        botId,
        serializedPlugins,
        serializedSchemas,
        input.clientId ?? null,
        input.ask,
        "queued",
        input.slot,
        input.think ? 1 : 0,
        input.sandboxAllowed ? 1 : 0,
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
      const created = this.getByIdStmt.get(id) as Record<string, unknown>;
      return { job: rowToJob(created), created: true };
    });
  }

  findJobByClientId(city: string, asker: string, clientId: string): AgentJobRow | undefined {
    if (!this.db.isOpen) return undefined;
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
    return this.tx(() => {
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
      };
    } catch {
      return undefined;
    }
  }

  appendEvent(jobId: string, kind: AgentEventKind, payload: unknown, at: number): AgentEventRow {
    if (!this.db.isOpen) return { seq: 0, kind, data: JSON.stringify(payload), at };
    return this.tx(() => {
      const seq = Number((this.maxSeqStmt.get(jobId) as { m?: number } | undefined)?.m ?? 0) + 1;
      const data = JSON.stringify(payload);
      this.insertEventStmt.run(jobId, seq, kind, data, at);
      return { seq, kind, data, at };
    });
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
    if (patch.model !== undefined) {
      sets.push("model = ?");
      args.push(patch.model);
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
    this.db.prepare(`update agent_jobs set ${sets.join(", ")} where id = ?`).run(...args);
  }

  recoverRunning(city: string, at: number): string[] {
    return this.tx(() => {
      const rows = this.recoverStmt.all(city) as Array<{ id: string }>;
      const recovered: string[] = [];
      for (const row of rows) {
        const id = String(row.id);
        this.updateJob(id, { state: "failed", error: "host restarted", updatedAt: at });
        const seq = Number((this.maxSeqStmt.get(id) as { m?: number } | undefined)?.m ?? 0) + 1;
        this.insertEventStmt.run(id, seq, "error", JSON.stringify({ error: "host restarted" }), at);
        recovered.push(id);
      }
      return recovered;
    });
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  private tx<T>(work: () => T): T {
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
