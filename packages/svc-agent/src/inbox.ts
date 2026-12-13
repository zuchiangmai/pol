import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { hashCommandInput } from "@pol/app-kit";
import { SvcFailure } from "@pol/svc-kit";
import { resumeInstruction } from "./resume.ts";
import type { AgentJobRow, AgentStore, PendingApproval } from "./store.ts";

export const LEASE_MS = 45_000;
const MAX_STEERS_ITEMS = 64;
const MAX_WAITING_JOBS = 32;
const MAX_WAITING_JOBS_PER_PERSON = 4;
const CAPACITY_BACKOFF_MS = [15_000, 30_000, 60_000, 120_000, 120_000];
const GREETING = /^(?:你?在[吗嗎么麼]|你好|您好|嗨|hi|hey|hello|are you (?:there|around)|you there)[\s?？!！。.]*$/iu;

function isGreeting(text: string): boolean {
  const greeting = text
    .trim()
    .replace(/^先(?:放下|不谈|不聊)[\p{L}\p{N} ]{1,16}[。！？,，]\s*/u, "")
    .replace(/[，,]?\s*(?:只|仅)回(?:复)?(?:一个)?[“「"]\p{L}{1,8}[”」"]字?[。！!]*$/u, "");
  return GREETING.test(greeting);
}

interface QueueLimits {
  readonly city: string;
  readonly running: number;
  readonly maxPerPerson: number;
}

export interface ClaimedJob {
  readonly lease: RunLease;
  readonly asker: string;
  readonly owner: string;
  readonly routine: boolean;
}

export interface RunLease {
  readonly jobId: string;
  readonly taskId: string;
  readonly generation: number;
  readonly now: () => number;
}

interface StartReceipt {
  readonly clientId?: string;
  readonly digest?: string;
}

interface Incoming extends StartReceipt {
  readonly uiLang?: string;
  readonly goalPrompt?: string;
  readonly jobId: string;
  readonly asker: string;
  readonly prompt: string;
  readonly at: number;
  readonly live?: boolean;
}

export interface LiveInput {
  readonly seq: number;
  readonly prompt: string;
  readonly deliverAs: "steer" | "followUp";
}

interface Dispatch {
  readonly prompt: string;
  readonly userMessage?: string;
  readonly steers: readonly string[];
  readonly greeting?: true;
  readonly approval?: { readonly decision: PendingApproval; readonly allow: boolean };
}

export const inputDigest = hashCommandInput;

function uiLanguageTag(raw?: string): string | null {
  if (!raw || raw.length > 32) return null;
  try {
    const { language, script } = new Intl.Locale(raw);
    if (!language || language === "und") return null;
    return script ? `${language}-${script}` : language;
  } catch {
    return null;
  }
}

const SCHEMA = `
  create table if not exists agent_inputs (
    seq integer primary key,
    city text not null,
    asker text not null,
    client_id text,
    digest text not null,
    job_id text not null,
    task_id text not null,
    kind text not null,
    prompt text not null,
    goal_prompt text,
    ui_lang text,
    delivery text,
    call_id text,
    tool text,
    tool_input text,
    allowed integer,
    state text not null default 'queued',
    accepted_at integer not null,
    generation integer,
    dispatched_at integer,
    settled_at integer
  ) strict;
  create unique index if not exists agent_input_request on agent_inputs(city, asker, client_id) where client_id is not null;
  create index if not exists agent_input_pending on agent_inputs(job_id, task_id, state, seq);
  create table if not exists agent_runs (
    generation integer primary key,
    job_id text not null,
    task_id text not null,
    payer text not null,
    started_at integer not null,
    expires_at integer not null,
    saving integer not null default 0,
    workflow_key text,
    finished_at integer,
    result text
  ) strict;
  create unique index if not exists agent_run_active on agent_runs(job_id) where finished_at is null;
  create index if not exists agent_job_queue on agent_jobs(city, state, updated_at) where state in ('queued','running');
`;

export class AgentInbox {
  private readonly db: DatabaseSync;
  private readonly store: AgentStore;
  private readonly scope = new AsyncLocalStorage<RunLease | undefined>();

  constructor(db: DatabaseSync, store: AgentStore) {
    this.db = db;
    this.store = store;
    db.exec(SCHEMA);
    if (!db.prepare("select 1 from pragma_table_info('agent_inputs') where name = 'goal_prompt'").get()) {
      db.exec("alter table agent_inputs add column goal_prompt text");
    }
    if (!db.prepare("select 1 from pragma_table_info('agent_inputs') where name = 'ui_lang'").get()) {
      db.exec("alter table agent_inputs add column ui_lang text");
    }
    db.exec("create index if not exists agent_input_language on agent_inputs(job_id, asker, seq) where ui_lang is not null");
    if (!db.prepare("select 1 from pragma_table_info('agent_inputs') where name = 'delivery'").get()) {
      db.exec("alter table agent_inputs add column delivery text");
    }
    if (!db.prepare("select 1 from pragma_table_info('agent_runs') where name = 'workflow_key'").get()) {
      db.exec("alter table agent_runs add column workflow_key text");
    }
  }

  receipt(city: string, asker: string, clientId: string, digest?: string): string | undefined {
    const row = this.db
      .prepare("select job_id, digest from agent_inputs where city = ? and asker = ? and client_id = ?")
      .get(city, asker, clientId);
    if (!row) return undefined;
    if (digest !== undefined && row.digest !== digest) {
      throw new SvcFailure("bad", "Request ID conflict: this ID was already used for a different input.");
    }
    return String(row.job_id);
  }

  lastInterruption(job: AgentJobRow): number | undefined {
    if (job.state !== "stopped" && job.state !== "failed") return;
    const terminal = this.db
      .prepare(`select seq, kind, json_extract(payload_json, '$.kind') as issue from agent_events
      where job_id = ? and kind not in ('handoff', 'checkpoint') order by seq desc limit 1`)
      .get(job.id);
    if (!terminal || (terminal.kind !== "stopped" && terminal.kind !== "error")) return;
    if (["no_progress", "context", "settlement", "provider_setup", "provider_payment", "price", "budget"].includes(String(terminal.issue)))
      return;
    return Number(terminal.seq);
  }

  resumePrompt(job: AgentJobRow, seq: number) {
    return resumeInstruction(this.db, job, seq);
  }

  uiLanguage(jobId: string, asker: string): string | undefined {
    const row = this.db
      .prepare(`select ui_lang from agent_inputs where job_id = ? and asker = ? and ui_lang is not null
      and (dispatched_at is not null or (kind in ('start', 'say') and state in ('cancelled', 'interrupted')))
      order by seq desc limit 1`)
      .get(jobId, asker);
    return typeof row?.ui_lang === "string" ? row.ui_lang : undefined;
  }

  enqueue(input: Incoming, kind: "start" | "say" | "steer" | "approval" | "resume", approval?: Dispatch["approval"]): void {
    const { jobId, asker, at } = input;
    const followUp = kind === "steer" ? /^\/followup\s+([\s\S]+)$/i.exec(input.prompt)?.[1] : undefined;
    const prompt = followUp ?? input.prompt;
    const delivery = kind === "steer" && input.live ? (followUp ? "followUp" : "steer") : null;
    const job = this.db.prepare("select city, task_id from agent_jobs where id = ?").get(jobId);
    if (!job) throw new SvcFailure("none", "No such agent job.");
    const fresh = kind === "start" || kind === "say";
    const taskId = !fresh && typeof job.task_id === "string" ? job.task_id : randomUUID();
    if (fresh && typeof job.task_id === "string") {
      this.db
        .prepare(`update agent_inputs set state = 'interrupted', settled_at = ?
          where job_id = ? and task_id = ? and kind = 'steer' and state = 'queued'`)
        .run(at, jobId, job.task_id);
    }
    if (fresh || !job.task_id) {
      this.db
        .prepare("update agent_jobs set task_id = ?, payer_did = coalesce(?, payer_did, asker) where id = ?")
        .run(taskId, fresh ? asker : null, jobId);
    }
    if (kind === "steer") {
      const count = this.db
        .prepare("select count(*) as n from agent_inputs where job_id = ? and task_id = ? and state = 'queued' and kind = 'steer'")
        .get(jobId, taskId);
      if (Number(count?.n) >= MAX_STEERS_ITEMS) throw new SvcFailure("busy", "Too many pending messages. Try again after this turn.");
    }
    const decision = approval?.decision;
    this.db
      .prepare(`insert into agent_inputs
      (city, asker, client_id, digest, job_id, task_id, kind, prompt, goal_prompt, ui_lang, delivery, call_id, tool, tool_input, allowed, accepted_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        String(job.city),
        asker,
        input.clientId ?? null,
        input.digest ?? inputDigest({ prompt, approval }),
        jobId,
        taskId,
        kind,
        prompt,
        input.goalPrompt ?? null,
        uiLanguageTag(input.uiLang),
        delivery,
        decision?.callId ?? null,
        decision?.tool ?? null,
        decision?.input ?? null,
        approval ? Number(approval.allow) : null,
        at,
      );
  }

  assertQueueSpace({ city, running, maxPerPerson }: QueueLimits, payer: string): void {
    const row = this.db
      .prepare(`select count(*) as total, count(*) filter (where coalesce(payer_did, asker) = ?) as mine
        from agent_jobs where city = ? and state in ('queued', 'running')`)
      .get(payer, city);
    if (
      Number(row?.total) >= running + MAX_WAITING_JOBS ||
      Number(row?.mine) >= Math.min(maxPerPerson, running) + MAX_WAITING_JOBS_PER_PERSON
    ) {
      throw new SvcFailure("busy", "The assistant queue is full. Please try again later.");
    }
  }

  schedule(jobId: string, routine: boolean): string {
    const row = this.db
      .prepare(`update agent_jobs set capacity_attempts = 0, retry_at = 0, queued_routine = ?, error = ?
        where id = ? and state = 'queued' returning task_id`)
      .get(Number(routine), "Waiting for a cloud computer. This task will start automatically.", jobId);
    if (typeof row?.task_id !== "string") throw new SvcFailure("busy", "This task is no longer queued.");
    return row.task_id;
  }

  claimReady(limits: QueueLimits, now: () => number, active: ReadonlyMap<string, unknown>): ClaimedJob[] {
    if (!this.db.isOpen) return [];
    return this.store.transaction(() => {
      const at = now();
      const rows = this.db
        .prepare(`select j.id, j.state, coalesce(j.payer_did, j.asker) as payer, coalesce(j.owner_did, j.asker) as owner,
          j.queued_routine, case when j.state = 'queued' then (
            select seq from agent_inputs where job_id = j.id and task_id = j.task_id and state = 'queued' order by seq limit 1
          ) end as position
          from agent_jobs j where j.city = ? and j.state in ('queued','running') and (j.state = 'running' or j.retry_at <= ?)
          order by position nulls first`)
        .all(limits.city, at);
      const running = new Map<string, number>();
      let slots = limits.running;
      const jobs: ClaimedJob[] = [];
      for (const row of rows) {
        const asker = String(row.payer);
        const mine = running.get(asker) ?? 0;
        if (row.state === "queued") {
          if (row.position === null || mine >= limits.maxPerPerson || active.has(String(row.id))) continue;
          const lease = this.claim(String(row.id), at, now);
          if (!lease) continue;
          jobs.push({ lease, asker, owner: String(row.owner), routine: row.queued_routine === 1 });
        }
        running.set(asker, mine + 1);
        if (--slots <= 0) break;
      }
      return jobs;
    });
  }

  claim(jobId: string, at: number, now: () => number = Date.now): RunLease | undefined {
    return this.store.transaction(() => {
      const job = this.db
        .prepare(`update agent_jobs set state = 'running', stop_reason = null, error = null, updated_at = ?
        where id = ? and state = 'queued' and task_id is not null and retry_at <= ?
          and not exists (select 1 from agent_runs where job_id = agent_jobs.id and finished_at is null)
          and exists (select 1 from agent_inputs where job_id = agent_jobs.id and task_id = agent_jobs.task_id and state = 'queued')
        returning task_id, payer_did`)
        .get(at, jobId, at);
      if (!job) return undefined;
      const result = this.db
        .prepare("insert into agent_runs(job_id, task_id, payer, started_at, expires_at) values (?, ?, ?, ?, ?)")
        .run(jobId, String(job.task_id), String(job.payer_did), at, at + LEASE_MS);
      return { jobId, taskId: String(job.task_id), generation: Number(result.lastInsertRowid), now };
    });
  }

  deferCapacity(lease: RunLease, message: string, maxAttempts = CAPACITY_BACKOFF_MS.length): "queued" | "exhausted" | "dispatched" {
    return this.store.transaction(() => {
      const at = lease.now();
      this.assertCurrent(lease, at);
      const sent = this.db
        .prepare("select 1 from agent_inputs where job_id = ? and task_id = ? and generation = ? and dispatched_at is not null limit 1")
        .get(lease.jobId, lease.taskId, lease.generation);
      if (sent || !this.hasPending(lease)) return "dispatched";
      const job = this.db.prepare("select capacity_attempts from agent_jobs where id = ?").get(lease.jobId);
      const attempt = Number(job?.capacity_attempts);
      const delay = attempt < maxAttempts ? CAPACITY_BACKOFF_MS[attempt] : undefined;
      if (delay === undefined) return "exhausted";
      this.finish(lease.jobId, "capacity", at);
      this.db
        .prepare(`update agent_jobs set state = 'queued', capacity_attempts = capacity_attempts + 1,
          retry_at = ?, error = ?, updated_at = ? where id = ?`)
        .run(at + delay, message, at, lease.jobId);
      return "queued";
    });
  }

  isCurrent(lease: RunLease, at = lease.now()): boolean {
    return (
      this.db.isOpen &&
      !!this.db
        .prepare(`select 1 from agent_runs r join agent_jobs j on j.id = r.job_id and j.task_id = r.task_id
      where r.job_id = ? and r.task_id = ? and r.generation = ? and r.finished_at is null and r.expires_at > ? and j.state = 'running'`)
        .get(lease.jobId, lease.taskId, lease.generation, at)
    );
  }

  relinquish(lease: RunLease): void {
    if (!this.db.isOpen) return;
    this.db.prepare("update agent_runs set expires_at = ? where generation = ? and finished_at is null").run(lease.now(), lease.generation);
  }

  renew(lease: RunLease): boolean {
    if (!this.db.isOpen) return false;
    const at = lease.now();
    return !!this.db
      .prepare(`update agent_runs set expires_at = ? where generation = ? and job_id = ? and task_id = ?
      and finished_at is null and expires_at > ?`)
      .run(at + LEASE_MS, lease.generation, lease.jobId, lease.taskId, at).changes;
  }

  withRun<T>(lease: RunLease | undefined, work: () => T): T {
    return this.scope.run(lease, work);
  }

  assertCurrent(lease = this.scope.getStore(), at = lease?.now()): void {
    if (lease && !this.isCurrent(lease, at)) throw new SvcFailure("busy", "The job lease has expired.");
  }

  nextLive(lease: RunLease, asker: string): LiveInput | undefined {
    this.assertCurrent(lease);
    const row = this.db
      .prepare(`select i.seq, i.asker, i.delivery, i.prompt from agent_inputs i
      join agent_runs r on r.job_id = i.job_id and r.task_id = i.task_id
      where i.job_id = ? and i.task_id = ? and i.state = 'queued'
        and r.generation = ? and r.payer = ? and r.saving = 0
      order by i.seq limit 1`)
      .get(lease.jobId, lease.taskId, lease.generation, asker);
    if (!row || row.asker !== asker || (row.delivery !== "steer" && row.delivery !== "followUp")) return;
    return { seq: Number(row.seq), prompt: String(row.prompt), deliverAs: row.delivery };
  }

  dispatchLive(lease: RunLease, asker: string, offered: LiveInput): void {
    this.store.transaction(() => {
      const input = this.nextLive(lease, asker);
      if (!input || input.seq !== offered.seq || input.prompt !== offered.prompt) {
        throw new SvcFailure("busy", "The queued message has changed.");
      }
      this.markDelivering(lease, lease.now(), [input.seq]);
    });
  }

  private markDelivering(lease: RunLease, at: number, positions: readonly number[]): void {
    const send = this.db.prepare("update agent_inputs set state = 'delivering', generation = ?, dispatched_at = ? where seq = ?");
    for (const seq of positions) send.run(lease.generation, at, seq);
    this.store.receipts.consume(lease);
  }

  dispatch(lease: RunLease, at: number): Dispatch | undefined {
    return this.store.transaction(() => {
      this.assertCurrent(lease, at);
      const { jobId, taskId } = lease;
      const rows = this.db
        .prepare(`select * from agent_inputs where job_id = ? and task_id = ? and state = 'queued'
        order by seq`)
        .all(jobId, taskId);
      if (rows.length === 0) return undefined;
      const primary = rows.find((row) => row.kind !== "steer");
      const selected = primary && primary.kind !== "approval" ? rows.filter((row) => Number(row.seq) <= Number(primary.seq)) : rows;
      this.markDelivering(
        lease,
        at,
        selected.map((row) => Number(row.seq)),
      );
      const steers = selected.filter((row) => row.kind === "steer").map((row) => String(row.prompt));
      const prompt = primary ? String(primary.prompt) : "";
      if (primary?.kind !== "approval" && primary?.kind !== "resume" && selected.every((row) => isGreeting(String(row.prompt))))
        return { prompt, steers, greeting: true };
      if (primary?.kind !== "approval")
        return {
          prompt: primary ? this.store.handoffs.withResults(jobId, prompt) : prompt,
          steers,
          ...((primary?.kind === "start" || primary?.kind === "say") && !steers.length ? { userMessage: prompt } : {}),
        };
      const decision = { callId: String(primary.call_id), tool: String(primary.tool), input: String(primary.tool_input) };
      return { prompt, steers, approval: { decision, allow: primary.allowed === 1 } };
    });
  }

  acknowledge(lease: RunLease, at: number): void {
    this.assertCurrent(lease, at);
    this.db
      .prepare(`update agent_inputs set state = 'consumed', settled_at = ?
      where job_id = ? and task_id = ? and generation = ? and state = 'delivering'`)
      .run(at, lease.jobId, lease.taskId, lease.generation);
  }

  hasPending(lease: RunLease): boolean {
    return !!this.db
      .prepare("select 1 from agent_inputs where job_id = ? and task_id = ? and state = 'queued' limit 1")
      .get(lease.jobId, lease.taskId);
  }

  beginSave(lease: RunLease): boolean {
    return this.store.transaction(() => {
      this.assertCurrent(lease);
      if (this.hasPending(lease)) return false;
      this.db.prepare("update agent_runs set saving = 1 where generation = ?").run(lease.generation);
      return true;
    });
  }

  saving(jobId: string): boolean {
    return !!this.db.prepare("select 1 from agent_runs where job_id = ? and finished_at is null and saving = 1").get(jobId);
  }

  queueNextTurn(lease: RunLease, at: number): void {
    const next = randomUUID();
    this.db
      .prepare("update agent_inputs set task_id = ? where job_id = ? and task_id = ? and state = 'queued'")
      .run(next, lease.jobId, lease.taskId);
    this.db.prepare("update agent_jobs set task_id = ? where id = ?").run(next, lease.jobId);
    this.store.updateJob(lease.jobId, { state: "queued", beginTurn: true, text: null, updatedAt: at });
  }

  finish(jobId: string, result: "cancelled" | "interrupted" | "done" | "waiting_approval" | "expired" | "capacity", at: number): void {
    this.db.prepare("update agent_runs set finished_at = ?, result = ? where job_id = ? and finished_at is null").run(at, result, jobId);
    if (result === "cancelled" || result === "interrupted") {
      this.db
        .prepare(`update agent_inputs set state = ?, settled_at = ? where job_id = ?
          and (state = 'delivering' or (state = 'queued' and (kind != 'steer' or ? = 'cancelled')))`)
        .run(result, at, jobId, result);
    }
  }

  recover(city: string, at: number): string[] {
    const rows = this.db
      .prepare(`select j.id, j.task_id, r.generation from agent_jobs j
      left join agent_runs r on j.id = r.job_id and r.finished_at is null
      where j.city = ? and j.state in ('queued','running')
        and (j.task_id is null or (j.state = 'running' and (r.generation is null or r.expires_at <= ?)))`)
      .all(city, at);
    const recovered: string[] = [];
    for (const row of rows) {
      const jobId = String(row.id);
      const safe =
        row.generation &&
        row.task_id &&
        this.db
          .prepare(`select 1 from agent_inputs
        where job_id = ? and task_id = ? and state = 'queued'
          and not exists (select 1 from agent_inputs where job_id = ? and task_id = ? and state = 'delivering') limit 1`)
          .get(jobId, row.task_id, jobId, row.task_id);
      if (safe) {
        this.finish(jobId, "expired", at);
        this.store.updateJob(jobId, { state: "queued", updatedAt: at });
      } else {
        const reason = "The host restarted. Please review the last operation before continuing.";
        this.finish(jobId, "interrupted", at);
        this.store.updateJob(jobId, { state: "stopped", stopReason: reason, updatedAt: at });
        this.store.appendEvent(jobId, "stopped", { reason }, at);
      }
      recovered.push(jobId);
    }
    return recovered;
  }
}
