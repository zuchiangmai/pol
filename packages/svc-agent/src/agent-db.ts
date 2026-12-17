import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import {
  type AgentJobState,
  type AgentSayMode,
  type AgentScope,
  type CityMemoryKind,
  memoryChars,
  type RoutineCheckStatus,
  type WorkItemAction,
  type WorkItemKind,
  type WorkItemState,
} from "@pol/contract/svc/agent";
import { asArray, asObject } from "@pol/svc-kit";
import type { ColdHit, MemoryScope } from "./modules.ts";

export const PERSONAL_JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const FTS_MIN_CHARS = 3;

const SCHEMA = `
create table if not exists jobs (
  id text primary key,
  parent_job_id text references jobs(id) on delete cascade,
  batch_id text,
  city text not null,
  owner_did text not null,
  asker_did text not null,
  payer_did text not null,
  scope text not null check (scope in ('city','self')),
  bot_id text not null,
  item_id text,
  state text not null check (state in ('queued','running','waiting_approval','needs_reconcile','done','stopped','failed')),
  pending_json text,
  reconcile_json text,
  checkpoint_seq integer not null default 0,
  vm_used_ms integer not null default 0,
  expires_at integer,
  created_at integer not null,
  updated_at integer not null
) strict;
create index if not exists jobs_owner on jobs(city, owner_did, updated_at desc);
create index if not exists jobs_expiry on jobs(expires_at) where expires_at is not null;
create index if not exists jobs_parent on jobs(parent_job_id) where parent_job_id is not null;

create table if not exists job_events (
  job_id text not null references jobs(id) on delete cascade,
  seq integer not null,
  kind text not null,
  payload_json text not null,
  at integer not null,
  primary key (job_id, seq)
) strict;

create table if not exists job_inbox (
  id integer primary key autoincrement,
  job_id text not null references jobs(id) on delete cascade,
  mode text not null check (mode in ('steer','followup')),
  asker_did text not null,
  payload_json text not null,
  consumed_at integer,
  created_at integer not null
) strict;
create index if not exists job_inbox_open on job_inbox(job_id, mode, id) where consumed_at is null;

create table if not exists job_step_writes (
  job_id text not null references jobs(id) on delete cascade,
  call_id text not null,
  idempotency_key text not null,
  tool_name text not null,
  phase text not null check (phase in ('pending','executing','committed','aborted')),
  result_json text,
  updated_at integer not null,
  primary key (job_id, call_id)
) strict;
create index if not exists job_step_writes_inflight on job_step_writes(phase) where phase = 'executing';

create table if not exists work_items (
  id text primary key,
  city text not null,
  owner_did text not null,
  kind text not null,
  dedupe_key text not null,
  title text not null,
  about_json text not null,
  state text not null check (state in ('new','doing','review','snoozed','done','dismissed')),
  assignee_did text,
  job_id text,
  outputs_json text not null,
  source_hash text not null,
  remind_at integer,
  version integer not null default 1,
  created_at integer not null,
  updated_at integer not null,
  unique (city, owner_did, dedupe_key)
) strict;
create index if not exists work_items_owner on work_items(city, owner_did, updated_at desc);

create table if not exists routines (
  id text primary key,
  city text not null,
  owner_did text not null,
  creator_did text not null,
  name text not null,
  prompt text not null,
  schedule text not null,
  timezone text not null,
  enabled integer not null check (enabled in (0, 1)),
  quiet_json text,
  notify_channel text not null check (notify_channel in ('in_app','webhook')),
  cursor text,
  last_run_at integer,
  last_status text,
  last_check_status text check (last_check_status in ('acted','waited','silent')),
  last_job text,
  created_at integer not null,
  updated_at integer not null
) strict;
create index if not exists routines_owner on routines(city, owner_did, updated_at desc);

create table if not exists notice_outbox (
  id integer primary key autoincrement,
  city text not null,
  item_id text not null,
  payload_json text not null,
  due_at integer not null,
  attempts integer not null default 0,
  sent_at integer,
  created_at integer not null
) strict;
create index if not exists notice_outbox_due on notice_outbox(due_at) where sent_at is null;

create table if not exists memories (
  id text primary key,
  city text not null,
  owner_did text not null,
  kind text not null check (kind in ('preference','rule','fact')),
  text text not null check (length(text) between 1 and 240),
  source_ref text not null,
  confirmed_by text,
  version integer not null default 1,
  updated_at integer not null
) strict;
create index if not exists memories_owner on memories(city, owner_did, updated_at desc);

create virtual table if not exists memories_fts using fts5(
  text, content='memories', content_rowid='rowid', tokenize='trigram'
);
create trigger if not exists memories_fts_insert after insert on memories begin
  insert into memories_fts(rowid, text) values (new.rowid, new.text);
end;
create trigger if not exists memories_fts_delete after delete on memories begin
  insert into memories_fts(memories_fts, rowid, text) values ('delete', old.rowid, old.text);
end;
create trigger if not exists memories_fts_update after update of text on memories begin
  insert into memories_fts(memories_fts, rowid, text) values ('delete', old.rowid, old.text);
  insert into memories_fts(rowid, text) values (new.rowid, new.text);
end;

create virtual table if not exists history_fts using fts5(
  text, job_id unindexed, city unindexed, owner_did unindexed, at unindexed, tokenize='trigram'
);
create trigger if not exists history_fts_job_delete after delete on jobs begin
  delete from history_fts where job_id = old.id;
end;
`;

type Row = Record<string, SQLOutputValue>;

type Versioned<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: "conflict" | "missing" | "invalid" };

interface JobRow {
  readonly id: string;
  readonly parentJobId?: string;
  readonly batchId?: string;
  readonly city: string;
  readonly ownerDid: string;
  readonly askerDid: string;
  readonly payerDid: string;
  readonly scope: AgentScope;
  readonly botId: string;
  readonly itemId?: string;
  readonly state: AgentJobState;
  readonly pendingJson?: string;
  readonly reconcileJson?: string;
  readonly checkpointSeq: number;
  readonly vmUsedMs: number;
  readonly expiresAt?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface NewJob {
  readonly id?: string;
  readonly parentJobId?: string;
  readonly batchId?: string;
  readonly city: string;
  readonly ownerDid: string;
  readonly askerDid: string;
  readonly payerDid: string;
  readonly scope: AgentScope;
  readonly botId: string;
  readonly itemId?: string;
}

interface JobPatch {
  readonly pendingJson?: string | null;
  readonly reconcileJson?: string | null;
  readonly checkpointSeq?: number;
  readonly vmUsedMs?: number;
}

interface InboxRow {
  readonly id: number;
  readonly jobId: string;
  readonly mode: AgentSayMode;
  readonly askerDid: string;
  readonly payloadJson: string;
  readonly createdAt: number;
}

interface JobEventRow {
  readonly seq: number;
  readonly kind: string;
  readonly payloadJson: string;
  readonly at: number;
}

interface StepWriteRow {
  readonly jobId: string;
  readonly callId: string;
  readonly idempotencyKey: string;
  readonly toolName: string;
  readonly phase: "pending" | "executing" | "committed" | "aborted";
  readonly resultJson?: string;
  readonly updatedAt: number;
}

export interface WorkItemRow {
  readonly id: string;
  readonly city: string;
  readonly ownerDid: string;
  readonly kind: WorkItemKind;
  readonly dedupeKey: string;
  readonly title: string;
  readonly aboutJson: string;
  readonly state: WorkItemState;
  readonly assigneeDid?: string;
  readonly jobId?: string;
  readonly outputsJson: string;
  readonly sourceHash: string;
  readonly remindAt?: number;
  readonly version: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface NewWorkItem {
  readonly city: string;
  readonly ownerDid: string;
  readonly kind: WorkItemKind;
  readonly dedupeKey: string;
  readonly title: string;
  readonly aboutJson: string;
  readonly sourceHash: string;
}

interface WorkItemPatch {
  readonly jobId?: string;
  readonly state?: WorkItemState;
  readonly output?: Readonly<Record<string, unknown>>;
}

export interface QuietHours {
  readonly start: string;
  readonly end: string;
}

export interface RoutineRow {
  readonly id: string;
  readonly city: string;
  readonly ownerDid: string;
  readonly creatorDid: string;
  readonly name: string;
  readonly prompt: string;
  readonly schedule: string;
  readonly timezone: string;
  readonly enabled: boolean;
  readonly quietHours?: QuietHours;
  readonly notifyChannel: "in_app" | "webhook";
  readonly cursor?: string;
  readonly lastRunAt?: number;
  readonly lastStatus?: string;
  readonly lastCheckStatus?: RoutineCheckStatus;
  readonly lastJob?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface NewRoutine {
  readonly id?: string;
  readonly city: string;
  readonly ownerDid: string;
  readonly creatorDid: string;
  readonly name: string;
  readonly prompt: string;
  readonly schedule: string;
  readonly timezone: string;
  readonly enabled: boolean;
  readonly quietHours?: QuietHours;
  readonly notifyChannel: "in_app" | "webhook";
}

interface RoutineRun {
  readonly cursor?: string;
  readonly lastStatus: string;
  readonly lastCheckStatus?: RoutineCheckStatus;
  readonly lastJob?: string;
  readonly enabled?: boolean;
}

interface NoticeRow {
  readonly id: number;
  readonly city: string;
  readonly itemId: string;
  readonly payloadJson: string;
  readonly dueAt: number;
  readonly attempts: number;
}

interface MemoryRow {
  readonly id: string;
  readonly city: string;
  readonly ownerDid: string;
  readonly kind: CityMemoryKind;
  readonly text: string;
  readonly sourceRef: string;
  readonly confirmedBy?: string;
  readonly version: number;
  readonly updatedAt: number;
}

interface NewMemory {
  readonly kind: CityMemoryKind;
  readonly text: string;
  readonly sourceRef: string;
  readonly confirmedBy?: string;
}

interface MemoryPatch {
  readonly kind?: CityMemoryKind;
  readonly text?: string;
  readonly confirmedBy?: string | null;
}

const HISTORY_KINDS = new Set(["user", "steer", "assistant"]);

const ITEM_MOVES: { readonly [A in WorkItemAction]: { readonly from: readonly WorkItemState[]; readonly to: WorkItemState } } = {
  claim: { from: ["new", "snoozed", "review"], to: "doing" },
  snooze: { from: ["new", "doing", "review"], to: "snoozed" },
  dismiss: { from: ["new", "doing", "review", "snoozed"], to: "dismissed" },
  reopen: { from: ["snoozed", "done", "dismissed"], to: "new" },
};

const text = (value: SQLOutputValue | undefined): string | undefined => (typeof value === "string" ? value : undefined);
const int = (value: SQLOutputValue | undefined): number | undefined =>
  typeof value === "number" || typeof value === "bigint" ? Number(value) : undefined;
const optional = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };

function jobOf(row: Row): JobRow {
  return {
    id: String(row.id),
    ...optional("parentJobId", text(row.parent_job_id)),
    ...optional("batchId", text(row.batch_id)),
    city: String(row.city),
    ownerDid: String(row.owner_did),
    askerDid: String(row.asker_did),
    payerDid: String(row.payer_did),
    scope: row.scope === "city" ? "city" : "self",
    botId: String(row.bot_id),
    ...optional("itemId", text(row.item_id)),
    state: String(row.state) as AgentJobState,
    ...optional("pendingJson", text(row.pending_json)),
    ...optional("reconcileJson", text(row.reconcile_json)),
    checkpointSeq: Number(row.checkpoint_seq),
    vmUsedMs: Number(row.vm_used_ms),
    ...optional("expiresAt", int(row.expires_at)),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function writeOf(row: Row): StepWriteRow {
  return {
    jobId: String(row.job_id),
    callId: String(row.call_id),
    idempotencyKey: String(row.idempotency_key),
    toolName: String(row.tool_name),
    phase: String(row.phase) as StepWriteRow["phase"],
    ...optional("resultJson", text(row.result_json)),
    updatedAt: Number(row.updated_at),
  };
}

function itemOf(row: Row): WorkItemRow {
  return {
    id: String(row.id),
    city: String(row.city),
    ownerDid: String(row.owner_did),
    kind: String(row.kind) as WorkItemKind,
    dedupeKey: String(row.dedupe_key),
    title: String(row.title),
    aboutJson: String(row.about_json),
    state: String(row.state) as WorkItemState,
    ...optional("assigneeDid", text(row.assignee_did)),
    ...optional("jobId", text(row.job_id)),
    outputsJson: String(row.outputs_json),
    sourceHash: String(row.source_hash),
    ...optional("remindAt", int(row.remind_at)),
    version: Number(row.version),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function memoryOf(row: Row): MemoryRow {
  return {
    id: String(row.id),
    city: String(row.city),
    ownerDid: String(row.owner_did),
    kind: String(row.kind) as CityMemoryKind,
    text: String(row.text),
    sourceRef: String(row.source_ref),
    ...optional("confirmedBy", text(row.confirmed_by)),
    version: Number(row.version),
    updatedAt: Number(row.updated_at),
  };
}

function quietOf(raw: string | undefined): QuietHours | undefined {
  const parsed = raw ? asObject(JSON.parse(raw)) : undefined;
  return typeof parsed?.start === "string" && typeof parsed.end === "string" ? { start: parsed.start, end: parsed.end } : undefined;
}

function routineOf(row: Row): RoutineRow {
  const check = text(row.last_check_status);
  return {
    id: String(row.id),
    city: String(row.city),
    ownerDid: String(row.owner_did),
    creatorDid: String(row.creator_did),
    name: String(row.name),
    prompt: String(row.prompt),
    schedule: String(row.schedule),
    timezone: String(row.timezone),
    enabled: Number(row.enabled) === 1,
    ...optional("quietHours", quietOf(text(row.quiet_json))),
    notifyChannel: row.notify_channel === "webhook" ? "webhook" : "in_app",
    ...optional("cursor", text(row.cursor)),
    ...optional("lastRunAt", int(row.last_run_at)),
    ...optional("lastStatus", text(row.last_status)),
    ...optional("lastCheckStatus", check as RoutineCheckStatus | undefined),
    ...optional("lastJob", text(row.last_job)),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

const ACTIVE_ITEM_STATES: readonly WorkItemState[] = ["new", "doing", "review", "snoozed"];

const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString("hex")}`;

const phrase = (term: string) => `"${term.replaceAll('"', '""')}"`;

const likeTerm = (term: string) => `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function agentSqlitePath(root: string): string {
  return join(root, "agent.sqlite");
}

export class AgentDb {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(path: string, now: () => number = Date.now) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.now = now;
    if (path !== ":memory:") this.db.exec("pragma journal_mode = WAL;");
    this.db.exec("pragma busy_timeout = 5000; pragma foreign_keys = on; pragma secure_delete = on;");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  pragma(name: "journal_mode" | "busy_timeout" | "foreign_keys"): string {
    const row = this.db.prepare(`pragma ${name}`).get();
    return row ? String(Object.values(row)[0]) : "";
  }

  private transaction<T>(apply: () => T): T {
    this.db.exec("begin immediate");
    try {
      const out = apply();
      this.db.exec("commit");
      return out;
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }

  private expiry(scope: AgentScope, at: number): number | null {
    return scope === "self" ? at + PERSONAL_JOB_RETENTION_MS : null;
  }

  createJob(job: NewJob): JobRow {
    const at = this.now();
    const id = job.id ?? newId("job");
    this.db
      .prepare(
        `insert into jobs (id, parent_job_id, batch_id, city, owner_did, asker_did, payer_did, scope, bot_id, item_id, state, expires_at, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
      )
      .run(
        id,
        job.parentJobId ?? null,
        job.batchId ?? null,
        job.city,
        job.ownerDid,
        job.askerDid,
        job.payerDid,
        job.scope,
        job.botId,
        job.itemId ?? null,
        this.expiry(job.scope, at),
        at,
        at,
      );
    return this.mustJob(id);
  }

  getJob(id: string): JobRow | undefined {
    const row = this.db.prepare("select * from jobs where id = ?").get(id);
    return row ? jobOf(row) : undefined;
  }

  jobsIn(states: readonly AgentJobState[]): JobRow[] {
    return this.db
      .prepare("select * from jobs where parent_job_id is null and state in (select value from json_each(?)) order by updated_at, id")
      .all(JSON.stringify(states))
      .map(jobOf);
  }

  listJobs(city: string, ownerDid: string, limit: number, botId?: string): JobRow[] {
    if (botId !== undefined) {
      return this.db
        .prepare(
          "select * from jobs where city = ? and owner_did = ? and bot_id = ? and parent_job_id is null order by updated_at desc, id limit ?",
        )
        .all(city, ownerDid, botId, limit)
        .map(jobOf);
    }
    return this.db
      .prepare("select * from jobs where city = ? and owner_did = ? and parent_job_id is null order by updated_at desc, id limit ?")
      .all(city, ownerDid, limit)
      .map(jobOf);
  }

  childJobs(parentJobId: string, batchId: string): JobRow[] {
    return this.db.prepare("select * from jobs where parent_job_id = ? and batch_id = ? order by id").all(parentJobId, batchId).map(jobOf);
  }

  private mustJob(id: string): JobRow {
    const job = this.getJob(id);
    if (!job) throw new Error(`agent job ${id} vanished`);
    return job;
  }

  moveJob(id: string, from: readonly AgentJobState[], to: AgentJobState, patch: JobPatch = {}): Versioned<JobRow> {
    const at = this.now();
    const sets = ["state = ?", "updated_at = ?", "expires_at = case when scope = 'self' then ? else expires_at end"];
    const values: (string | number | null)[] = [to, at, at + PERSONAL_JOB_RETENTION_MS];
    const columns: readonly [keyof JobPatch, string][] = [
      ["pendingJson", "pending_json"],
      ["reconcileJson", "reconcile_json"],
      ["checkpointSeq", "checkpoint_seq"],
      ["vmUsedMs", "vm_used_ms"],
    ];
    for (const [key, column] of columns) {
      if (!(key in patch)) continue;
      sets.push(`${column} = ?`);
      values.push(patch[key] ?? null);
    }
    const changed = this.db
      .prepare(`update jobs set ${sets.join(", ")} where id = ? and state in (select value from json_each(?))`)
      .run(...values, id, JSON.stringify(from)).changes;
    if (Number(changed) === 1) return { ok: true, value: this.mustJob(id) };
    return { ok: false, reason: this.getJob(id) ? "conflict" : "missing" };
  }

  appendEvent(jobId: string, kind: string, payloadJson: string): number {
    return this.transaction(() => {
      const row = this.db.prepare("select coalesce(max(seq), 0) + 1 as next from job_events where job_id = ?").get(jobId);
      const seq = Number(row?.next ?? 1);
      const at = this.now();
      this.db
        .prepare("insert into job_events (job_id, seq, kind, payload_json, at) values (?, ?, ?, ?, ?)")
        .run(jobId, seq, kind, payloadJson, at);
      if (HISTORY_KINDS.has(kind)) this.indexHistory(jobId, payloadJson, at);
      return seq;
    });
  }

  private indexHistory(jobId: string, payloadJson: string, at: number) {
    const job = this.db.prepare("select city, owner_did from jobs where id = ? and scope = 'city'").get(jobId);
    if (!job) return;
    const body = asObject(JSON.parse(payloadJson));
    const said = typeof body?.text === "string" ? body.text.trim() : "";
    if (!said) return;
    this.db
      .prepare("insert into history_fts (text, job_id, city, owner_did, at) values (?, ?, ?, ?, ?)")
      .run(said, jobId, String(job.city), String(job.owner_did), at);
  }

  eventsAfter(jobId: string, after = 0): JobEventRow[] {
    return this.db
      .prepare("select seq, kind, payload_json, at from job_events where job_id = ? and seq > ? order by seq")
      .all(jobId, after)
      .map((row) => ({ seq: Number(row.seq), kind: String(row.kind), payloadJson: String(row.payload_json), at: Number(row.at) }));
  }

  pushInbox(jobId: string, mode: AgentSayMode, askerDid: string, payloadJson: string): InboxRow {
    const at = this.now();
    const result = this.db
      .prepare("insert into job_inbox (job_id, mode, asker_did, payload_json, created_at) values (?, ?, ?, ?, ?)")
      .run(jobId, mode, askerDid, payloadJson, at);
    return { id: Number(result.lastInsertRowid), jobId, mode, askerDid, payloadJson, createdAt: at };
  }

  takeInbox(jobId: string, mode: AgentSayMode): InboxRow[] {
    return this.transaction(() => {
      const rows = this.db
        .prepare("select * from job_inbox where job_id = ? and mode = ? and consumed_at is null order by id")
        .all(jobId, mode)
        .map((row) => ({
          id: Number(row.id),
          jobId: String(row.job_id),
          mode,
          askerDid: String(row.asker_did),
          payloadJson: String(row.payload_json),
          createdAt: Number(row.created_at),
        }));
      if (rows.length > 0) {
        this.db
          .prepare("update job_inbox set consumed_at = ? where id in (select value from json_each(?))")
          .run(this.now(), JSON.stringify(rows.map((row) => row.id)));
      }
      return rows;
    });
  }

  beginWrite(
    jobId: string,
    callId: string,
    idempotencyKey: string,
    toolName: string,
  ): { readonly row: StepWriteRow; readonly fresh: boolean } {
    return this.transaction(() => {
      const existing = this.db.prepare("select * from job_step_writes where job_id = ? and call_id = ?").get(jobId, callId);
      if (existing) return { row: writeOf(existing), fresh: false };
      this.db
        .prepare(
          "insert into job_step_writes (job_id, call_id, idempotency_key, tool_name, phase, updated_at) values (?, ?, ?, ?, 'executing', ?)",
        )
        .run(jobId, callId, idempotencyKey, toolName, this.now());
      const row = this.db.prepare("select * from job_step_writes where job_id = ? and call_id = ?").get(jobId, callId);
      if (!row) throw new Error("the write step was not recorded");
      return { row: writeOf(row), fresh: true };
    });
  }

  finishWrite(jobId: string, callId: string, phase: "committed" | "aborted", resultJson?: string): boolean {
    const changed = this.db
      .prepare(
        "update job_step_writes set phase = ?, result_json = ?, updated_at = ? where job_id = ? and call_id = ? and phase = 'executing'",
      )
      .run(phase, resultJson ?? null, this.now(), jobId, callId).changes;
    return Number(changed) === 1;
  }

  listInflightWrites(): StepWriteRow[] {
    return this.db
      .prepare("select * from job_step_writes where phase = 'executing' order by updated_at, job_id, call_id")
      .all()
      .map(writeOf);
  }

  purgeExpiredJobs(onExpired?: (job: { readonly id: string; readonly city: string; readonly ownerDid: string }) => void): number {
    return this.transaction(() => {
      const count = () => Number(this.db.prepare("select count(*) as n from jobs").get()?.n ?? 0);
      const before = count();
      if (onExpired) {
        const rows = this.db
          .prepare("select id, city, owner_did from jobs where scope = 'self' and expires_at is not null and expires_at < ?")
          .all(this.now());
        for (const row of rows) onExpired({ id: String(row.id), city: String(row.city), ownerDid: String(row.owner_did) });
      }
      this.db.prepare("delete from jobs where scope = 'self' and expires_at is not null and expires_at < ?").run(this.now());
      return before - count();
    });
  }

  ensureWorkItem(item: NewWorkItem): { readonly item: WorkItemRow; readonly created: boolean } {
    return this.transaction(() => {
      const found = this.db
        .prepare("select * from work_items where city = ? and owner_did = ? and dedupe_key = ?")
        .get(item.city, item.ownerDid, item.dedupeKey);
      if (found) return { item: itemOf(found), created: false };
      return { item: this.insertWorkItem(item), created: true };
    });
  }

  private insertWorkItem(item: NewWorkItem): WorkItemRow {
    const at = this.now();
    const id = newId("wi");
    this.db
      .prepare(
        `insert into work_items (id, city, owner_did, kind, dedupe_key, title, about_json, state, outputs_json, source_hash, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?, 'new', '[]', ?, ?, ?)`,
      )
      .run(id, item.city, item.ownerDid, item.kind, item.dedupeKey, item.title, item.aboutJson, item.sourceHash, at, at);
    const row = this.db.prepare("select * from work_items where id = ?").get(id);
    if (!row) throw new Error("the work item was not recorded");
    return itemOf(row);
  }

  getWorkItem(id: string): WorkItemRow | undefined {
    const row = this.db.prepare("select * from work_items where id = ?").get(id);
    return row ? itemOf(row) : undefined;
  }

  listWorkItems(city: string, ownerDid: string, states: readonly WorkItemState[] | undefined, limit: number): WorkItemRow[] {
    return this.db
      .prepare(
        `select * from work_items where city = ? and owner_did = ? and (? is null or state in (select value from json_each(?)))
         order by updated_at desc, id desc limit ?`,
      )
      .all(city, ownerDid, states ? 1 : null, JSON.stringify(states ?? []), limit)
      .map(itemOf);
  }

  actOnWorkItem(
    id: string,
    action: WorkItemAction,
    opts: { readonly actor: string; readonly expectedVersion: number; readonly remindAt?: number },
  ): Versioned<WorkItemRow> {
    return this.transaction(() => {
      const current = this.getWorkItem(id);
      if (!current) return { ok: false, reason: "missing" };
      if (current.version !== opts.expectedVersion) return { ok: false, reason: "conflict" };
      const move = ITEM_MOVES[action];
      if (!move.from.includes(current.state)) return { ok: false, reason: "invalid" };
      const assignee = action === "claim" ? opts.actor : action === "reopen" ? null : (current.assigneeDid ?? null);
      const remindAt = action === "snooze" ? (opts.remindAt ?? null) : null;
      const changed = this.db
        .prepare(
          "update work_items set state = ?, assignee_did = ?, remind_at = ?, version = version + 1, updated_at = ? where id = ? and version = ?",
        )
        .run(move.to, assignee, remindAt, this.now(), id, opts.expectedVersion).changes;
      if (Number(changed) !== 1) return { ok: false, reason: "conflict" };
      const next = this.getWorkItem(id);
      return next ? { ok: true, value: next } : { ok: false, reason: "missing" };
    });
  }

  upsertWorkItem(item: NewWorkItem): {
    readonly item: WorkItemRow;
    readonly change: "created" | "reopened" | "updated" | "same";
  } {
    return this.transaction(() => {
      const found = this.db
        .prepare("select * from work_items where city = ? and owner_did = ? and dedupe_key = ?")
        .get(item.city, item.ownerDid, item.dedupeKey);
      if (!found) return { item: this.insertWorkItem(item), change: "created" as const };
      const current = itemOf(found);
      if (current.sourceHash === item.sourceHash) return { item: current, change: "same" as const };
      const closed = current.state === "dismissed" || current.state === "done";
      this.db
        .prepare(
          `update work_items set title = ?, about_json = ?, source_hash = ?, state = ?, assignee_did = ?, job_id = ?, remind_at = ?,
           version = version + 1, updated_at = ? where id = ?`,
        )
        .run(
          item.title,
          item.aboutJson,
          item.sourceHash,
          closed ? "new" : current.state,
          closed ? null : (current.assigneeDid ?? null),
          closed ? null : (current.jobId ?? null),
          closed ? null : (current.remindAt ?? null),
          this.now(),
          current.id,
        );
      const next = this.getWorkItem(current.id);
      if (!next) throw new Error("the work item vanished");
      return { item: next, change: closed ? ("reopened" as const) : ("updated" as const) };
    });
  }

  settleWorkItems(city: string, ownerDid: string, kind: WorkItemKind, liveKeys: readonly string[]): WorkItemRow[] {
    return this.transaction(() => {
      const gone = this.db
        .prepare(
          `select * from work_items where city = ? and owner_did = ? and kind = ? and state in (select value from json_each(?))
           and dedupe_key not in (select value from json_each(?))`,
        )
        .all(city, ownerDid, kind, JSON.stringify(ACTIVE_ITEM_STATES), JSON.stringify(liveKeys))
        .map(itemOf);
      const at = this.now();
      for (const item of gone) {
        this.db
          .prepare("update work_items set state = 'done', remind_at = null, version = version + 1, updated_at = ? where id = ?")
          .run(at, item.id);
      }
      return gone.flatMap((item) => this.getWorkItem(item.id) ?? []);
    });
  }

  wakeSnoozed(city: string, now: number): WorkItemRow[] {
    return this.transaction(() => {
      const due = this.db
        .prepare("select id from work_items where city = ? and state = 'snoozed' and remind_at is not null and remind_at <= ?")
        .all(city, now)
        .map((row) => String(row.id));
      for (const id of due) {
        this.db
          .prepare(
            "update work_items set state = 'new', assignee_did = null, remind_at = null, version = version + 1, updated_at = ? where id = ?",
          )
          .run(this.now(), id);
      }
      return due.flatMap((id) => this.getWorkItem(id) ?? []);
    });
  }

  updateWorkItem(id: string, patch: WorkItemPatch): WorkItemRow | undefined {
    return this.transaction(() => {
      const current = this.getWorkItem(id);
      if (!current) return undefined;
      const outputs: unknown[] = [...(asArray(JSON.parse(current.outputsJson)) ?? [])];
      if (patch.output) outputs.push({ ...patch.output, at: this.now() });
      this.db
        .prepare("update work_items set job_id = ?, state = ?, outputs_json = ?, version = version + 1, updated_at = ? where id = ?")
        .run(patch.jobId ?? current.jobId ?? null, patch.state ?? current.state, JSON.stringify(outputs), this.now(), id);
      return this.getWorkItem(id);
    });
  }

  cityJobsNeedingPeople(city: string, failedSince: number): JobRow[] {
    return this.db
      .prepare(
        `select * from jobs where city = ? and owner_did = ? and scope = 'city' and item_id is null and parent_job_id is null
         and (state in ('waiting_approval', 'needs_reconcile') or (state = 'failed' and updated_at >= ?))
         order by updated_at desc, id`,
      )
      .all(city, city, failedSince)
      .map(jobOf);
  }

  saveRoutine(routine: NewRoutine): RoutineRow {
    const at = this.now();
    const id = routine.id ?? newId("rtc");
    this.db
      .prepare(
        `insert into routines (id, city, owner_did, creator_did, name, prompt, schedule, timezone, enabled, quiet_json, notify_channel, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set name = excluded.name, prompt = excluded.prompt, schedule = excluded.schedule,
           timezone = excluded.timezone, enabled = excluded.enabled, quiet_json = excluded.quiet_json,
           notify_channel = excluded.notify_channel, cursor = case when routines.schedule = excluded.schedule then routines.cursor end,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        routine.city,
        routine.ownerDid,
        routine.creatorDid,
        routine.name,
        routine.prompt,
        routine.schedule,
        routine.timezone,
        routine.enabled ? 1 : 0,
        routine.quietHours ? JSON.stringify(routine.quietHours) : null,
        routine.notifyChannel,
        at,
        at,
      );
    const saved = this.getRoutine(id);
    if (!saved) throw new Error("the routine was not recorded");
    return saved;
  }

  getRoutine(id: string): RoutineRow | undefined {
    const row = this.db.prepare("select * from routines where id = ?").get(id);
    return row ? routineOf(row) : undefined;
  }

  listRoutines(city: string, ownerDid?: string): RoutineRow[] {
    return this.db
      .prepare("select * from routines where city = ? and (? is null or owner_did = ?) order by updated_at desc, id")
      .all(city, ownerDid ?? null, ownerDid ?? null)
      .map(routineOf);
  }

  deleteRoutine(id: string): boolean {
    return Number(this.db.prepare("delete from routines where id = ?").run(id).changes) === 1;
  }

  recordRoutineRun(id: string, run: RoutineRun): RoutineRow | undefined {
    const at = this.now();
    this.db
      .prepare(
        `update routines set cursor = coalesce(?, cursor), last_run_at = ?, last_status = ?, last_check_status = coalesce(?, last_check_status),
         last_job = coalesce(?, last_job), enabled = coalesce(?, enabled), updated_at = ? where id = ?`,
      )
      .run(
        run.cursor ?? null,
        at,
        run.lastStatus,
        run.lastCheckStatus ?? null,
        run.lastJob ?? null,
        run.enabled === undefined ? null : run.enabled ? 1 : 0,
        at,
        id,
      );
    return this.getRoutine(id);
  }

  queueNotice(city: string, itemId: string, payloadJson: string, dueAt: number): void {
    this.db
      .prepare("insert into notice_outbox (city, item_id, payload_json, due_at, created_at) values (?, ?, ?, ?, ?)")
      .run(city, itemId, payloadJson, dueAt, this.now());
  }

  dueNotices(city: string, now: number, limit = 20): NoticeRow[] {
    return this.db
      .prepare("select * from notice_outbox where city = ? and sent_at is null and due_at <= ? order by due_at, id limit ?")
      .all(city, now, limit)
      .map((row) => ({
        id: Number(row.id),
        city: String(row.city),
        itemId: String(row.item_id),
        payloadJson: String(row.payload_json),
        dueAt: Number(row.due_at),
        attempts: Number(row.attempts),
      }));
  }

  settleNotice(id: number, outcome: { readonly sent: true } | { readonly sent: false; readonly retryAt: number }): void {
    if (outcome.sent) {
      this.db.prepare("update notice_outbox set sent_at = ?, attempts = attempts + 1 where id = ?").run(this.now(), id);
    } else {
      this.db.prepare("update notice_outbox set due_at = ?, attempts = attempts + 1 where id = ?").run(outcome.retryAt, id);
    }
  }

  insertMemory(scope: MemoryScope, memory: NewMemory): MemoryRow {
    const id = newId("mem");
    this.db
      .prepare(
        "insert into memories (id, city, owner_did, kind, text, source_ref, confirmed_by, version, updated_at) values (?, ?, ?, ?, ?, ?, ?, 1, ?)",
      )
      .run(id, scope.city, scope.ownerDid, memory.kind, memory.text, memory.sourceRef, memory.confirmedBy ?? null, this.now());
    return this.mustMemory(id);
  }

  getMemory(id: string): MemoryRow | undefined {
    const row = this.db.prepare("select * from memories where id = ?").get(id);
    return row ? memoryOf(row) : undefined;
  }

  private mustMemory(id: string): MemoryRow {
    const memory = this.getMemory(id);
    if (!memory) throw new Error(`memory ${id} vanished`);
    return memory;
  }

  listMemories(scope: MemoryScope): MemoryRow[] {
    return this.db
      .prepare("select * from memories where city = ? and owner_did = ? order by updated_at, id")
      .all(scope.city, scope.ownerDid)
      .map(memoryOf);
  }

  hotChars(scope: MemoryScope): number {
    return this.listMemories(scope).reduce((sum, memory) => sum + memoryChars(memory.text), 0);
  }

  updateMemory(scope: MemoryScope, id: string, expectedVersion: number, patch: MemoryPatch): Versioned<MemoryRow> {
    const changed = this.db
      .prepare(
        `update memories set kind = coalesce(?, kind), text = coalesce(?, text), confirmed_by = case when ? then ? else confirmed_by end,
         version = version + 1, updated_at = ? where id = ? and city = ? and owner_did = ? and version = ?`,
      )
      .run(
        patch.kind ?? null,
        patch.text ?? null,
        patch.confirmedBy !== undefined ? 1 : 0,
        patch.confirmedBy ?? null,
        this.now(),
        id,
        scope.city,
        scope.ownerDid,
        expectedVersion,
      ).changes;
    if (Number(changed) === 1) return { ok: true, value: this.mustMemory(id) };
    const current = this.getMemory(id);
    return { ok: false, reason: current && current.city === scope.city && current.ownerDid === scope.ownerDid ? "conflict" : "missing" };
  }

  deleteMemory(scope: MemoryScope, id: string, expectedVersion?: number): Versioned<MemoryRow> {
    return this.transaction(() => {
      const current = this.getMemory(id);
      if (!current || current.city !== scope.city || current.ownerDid !== scope.ownerDid) return { ok: false, reason: "missing" };
      if (expectedVersion !== undefined && current.version !== expectedVersion) return { ok: false, reason: "conflict" };
      this.db.prepare("delete from memories where id = ?").run(id);
      return { ok: true, value: current };
    });
  }

  searchMemories(scope: MemoryScope, query: string, limit: number): ColdHit[] {
    const terms = query.trim().split(/\s+/u).filter(Boolean);
    if (terms.length === 0) return [];
    if (terms.every((term) => memoryChars(term) >= FTS_MIN_CHARS)) {
      return this.db
        .prepare(
          `select m.id, m.updated_at, bm25(memories_fts) as rank, snippet(memories_fts, 0, '', '', '…', 16) as snip
           from memories_fts join memories m on m.rowid = memories_fts.rowid
           where memories_fts match ? and m.city = ? and m.owner_did = ? order by rank, m.updated_at desc limit ?`,
        )
        .all(terms.map(phrase).join(" "), scope.city, scope.ownerDid, limit)
        .map((row) => {
          const weight = Math.max(0, -Number(row.rank));
          return {
            id: String(row.id),
            source: "memory" as const,
            snippet: String(row.snip),
            at: Number(row.updated_at),
            score: Math.max(1, Math.round((1000 * weight) / (1 + weight))),
          };
        });
    }
    const where = terms.map(() => "text like ? escape '\\'").join(" and ");
    return this.db
      .prepare(
        `select id, text, updated_at from memories where city = ? and owner_did = ? and ${where} order by updated_at desc, id limit ?`,
      )
      .all(scope.city, scope.ownerDid, ...terms.map(likeTerm), limit)
      .map((row) => ({ id: String(row.id), source: "memory" as const, snippet: String(row.text), at: Number(row.updated_at), score: 500 }));
  }

  searchHistory(scope: MemoryScope, query: string, limit: number): ColdHit[] {
    const terms = query.trim().split(/\s+/u).filter(Boolean);
    if (terms.length === 0) return [];
    const hit = (row: Row, score: number, snippet: string): ColdHit => ({
      id: String(row.job_id),
      source: "history",
      snippet,
      at: Number(row.at),
      score,
    });
    if (terms.every((term) => memoryChars(term) >= FTS_MIN_CHARS)) {
      return this.db
        .prepare(
          `select job_id, at, bm25(history_fts) as rank, snippet(history_fts, 0, '', '', '…', 16) as snip
           from history_fts where history_fts match ? and city = ? and owner_did = ? order by rank, at desc limit ?`,
        )
        .all(terms.map(phrase).join(" "), scope.city, scope.ownerDid, limit)
        .map((row) => {
          const weight = Math.max(0, -Number(row.rank));
          return hit(row, Math.max(1, Math.round((1000 * weight) / (1 + weight))), String(row.snip));
        });
    }
    const where = terms.map(() => "text like ? escape '\\'").join(" and ");
    return this.db
      .prepare(`select job_id, at, text from history_fts where city = ? and owner_did = ? and ${where} order by at desc limit ?`)
      .all(scope.city, scope.ownerDid, ...terms.map(likeTerm), limit)
      .map((row) => hit(row, 400, String(row.text).slice(0, 160)));
  }
}
