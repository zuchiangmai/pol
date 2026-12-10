import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { AgentEventKind, AgentJobState } from "@pol/contract/svc/agent";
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

export interface AgentJobRow {
  readonly id: string;
  readonly city: string;
  readonly asker: string;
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
  readonly clientId?: string;
  readonly ask: string;
  readonly slot: string;
  readonly think: boolean;
  readonly sandboxAllowed: boolean;
  readonly maxSteps?: number;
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
  readonly taint?: ReaderScope;
  readonly messages?: readonly StoredMessage[];
  readonly updatedAt: number;
}

const SCHEMA = `
  create table if not exists agent_jobs (
    id              text primary key,
    city            text not null,
    asker           text not null,
    client_id       text,
    ask             text not null,
    state           text not null,
    slot            text not null,
    think           integer not null default 0,
    sandbox_allowed integer not null default 0,
    max_steps       integer,
    model           text,
    steps_used      integer not null default 0,
    tokens_used     integer not null default 0,
    text            text,
    error           text,
    pending_json    text,
    taint_json      text,
    messages_json   text not null,
    created_at      integer not null,
    updated_at      integer not null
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
`;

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

function rowToJob(row: Record<string, unknown>): AgentJobRow {
  const pending = parsePending(typeof row.pending_json === "string" ? row.pending_json : null);
  return {
    id: String(row.id),
    city: String(row.city),
    asker: String(row.asker),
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
  private readonly getByIdStmt: StatementSync;
  private readonly getTaintStmt: StatementSync;
  private readonly setTaintStmt: StatementSync;
  private readonly insertJobStmt: StatementSync;
  private readonly listOwnerStmt: StatementSync;
  private readonly maxSeqStmt: StatementSync;
  private readonly insertEventStmt: StatementSync;
  private readonly eventsAfterStmt: StatementSync;
  private readonly recoverStmt: StatementSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") this.db.exec("pragma journal_mode = WAL;");
    this.db.exec("pragma busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    const cols = this.db.prepare("pragma table_info(agent_jobs)").all() as Array<{ name?: unknown }>;
    if (!cols.some((c) => c.name === "taint_json")) {
      this.db.exec("alter table agent_jobs add column taint_json text");
    }
    this.getByClientStmt = this.db.prepare("select * from agent_jobs where city = ? and asker = ? and client_id = ?");
    this.getByOwnerStmt = this.db.prepare("select * from agent_jobs where id = ? and city = ? and asker = ?");
    this.getByIdStmt = this.db.prepare("select * from agent_jobs where id = ?");
    this.getTaintStmt = this.db.prepare("select taint_json from agent_jobs where id = ?");
    this.setTaintStmt = this.db.prepare("update agent_jobs set taint_json = ? where id = ?");
    this.insertJobStmt = this.db.prepare(`
      insert into agent_jobs (
        id, city, asker, client_id, ask, state, slot, think, sandbox_allowed, max_steps,
        model, steps_used, tokens_used, text, error, pending_json, taint_json, messages_json, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null, 0, 0, null, null, null, null, ?, ?, ?)
    `);
    this.listOwnerStmt = this.db.prepare("select * from agent_jobs where city = ? and asker = ? order by updated_at desc, id desc limit ?");
    this.maxSeqStmt = this.db.prepare("select coalesce(max(seq), 0) as m from agent_events where job_id = ?");
    this.insertEventStmt = this.db.prepare("insert into agent_events (job_id, seq, kind, payload_json, at) values (?, ?, ?, ?, ?)");
    this.eventsAfterStmt = this.db.prepare(
      "select seq, kind, payload_json, at from agent_events where job_id = ? and seq > ? order by seq asc",
    );
    this.recoverStmt = this.db.prepare("select id from agent_jobs where city = ? and state in ('queued', 'running')");
  }

  createJob(input: CreateJobInput): { readonly job: AgentJobRow; readonly created: boolean } {
    return this.tx(() => {
      if (input.clientId !== undefined) {
        const existing = this.getByClientStmt.get(input.city, input.asker, input.clientId) as Record<string, unknown> | undefined;
        if (existing) return { job: rowToJob(existing), created: false };
      }
      const id = `ag_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      this.insertJobStmt.run(
        id,
        input.city,
        input.asker,
        input.clientId ?? null,
        input.ask,
        "queued",
        input.slot,
        input.think ? 1 : 0,
        input.sandboxAllowed ? 1 : 0,
        input.maxSteps ?? null,
        JSON.stringify(input.messages),
        input.now,
        input.now,
      );
      this.insertEventStmt.run(id, 1, "user", JSON.stringify({ text: input.ask }), input.now);
      const created = this.getByIdStmt.get(id) as Record<string, unknown>;
      return { job: rowToJob(created), created: true };
    });
  }

  getOwnedJob(city: string, asker: string, id: string): AgentJobRow | undefined {
    const row = this.getByOwnerStmt.get(id, city, asker) as Record<string, unknown> | undefined;
    return row ? rowToJob(row) : undefined;
  }

  getJob(id: string): AgentJobRow | undefined {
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

  listOwnedJobs(city: string, asker: string, limit: number): AgentJobRow[] {
    const rows = this.listOwnerStmt.all(city, asker, limit) as Record<string, unknown>[];
    return rows.map(rowToJob);
  }

  appendEvent(jobId: string, kind: AgentEventKind, payload: unknown, at: number): AgentEventRow {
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
