import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { hashCommandInput, parseAssistantRoster } from "@pol/app-kit";
import type { AgentJobState } from "@pol/contract/svc/agent";
import { type AiBudget, type Meter, SvcFailure } from "@pol/svc-kit";
import { ASSIGNING_EDITOR } from "./city-editorial.ts";
import { type AgentChatAnswer, type AgentChatRequest, agentBilling } from "./pi-models.ts";
import type { AgentStore } from "./store.ts";

export interface CityWorkInput {
  readonly requestId: string;
  readonly agentId: string;
  readonly prompt: string;
  readonly budgetMicros?: number;
  readonly groupMessage?: boolean;
  readonly replyTo?: { readonly coordinator: string; readonly bot: string; readonly revision?: string };
  readonly authorized?: () => boolean;
}

export interface CityWorkReceipt {
  readonly requestId: string;
  readonly agentId: string;
  readonly job: string;
  readonly task: string;
  readonly city: string;
  readonly owner: string;
  readonly payer: string;
  readonly bot?: string;
  readonly state: AgentJobState;
  readonly text: string;
  readonly error?: string;
  readonly spent: number;
  readonly held: number;
  readonly pending: number;
  readonly unresolved: number;
  readonly attempts: number;
  readonly tokens: number;
}

interface Primary {
  readonly bot: string;
  readonly revision: string;
}

export interface CityWorkService {
  primary(coordinator: string): string | undefined;
  primaryBinding(coordinator: string): Primary | undefined;
  submit(input: CityWorkInput): CityWorkReceipt;
  get(requestId: string): CityWorkReceipt | undefined;
  stop(requestId: string): CityWorkReceipt | undefined;
}

const REPLY_RETENTION_MS = 30 * 86_400_000;
const CLEANUP_MS = 3_600_000;

export class CityWorkStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`create table if not exists agent_city_work (
      city text not null, request text not null, digest text not null, agent text not null, bot text,
      in_room integer not null default 0, job text not null unique, task text not null unique, state text not null, text text not null default '',
      error text, tokens integer not null default 0, updated integer not null,
      primary key(city,request)) strict;
      create index if not exists agent_city_work_open on agent_city_work(city,state) where state in ('queued','running');`);
    if (
      !db
        .prepare("PRAGMA table_info(agent_city_work)")
        .all()
        .some((row) => row.name === "in_room")
    ) {
      db.exec("ALTER TABLE agent_city_work ADD COLUMN in_room INTEGER NOT NULL DEFAULT 0");
    }
    db.exec(
      "CREATE INDEX IF NOT EXISTS agent_city_work_room_expiry ON agent_city_work(city,updated) WHERE (in_room=1 OR bot IS NOT NULL) AND text<>''",
    );
  }

  recover(city: string, now: number) {
    this.db
      .prepare(
        "update agent_city_work set state='stopped', error='Interrupted. Check billing before retrying.', updated=? where city=? and state in ('queued','running')",
      )
      .run(now, city);
    this.purge(city, now);
  }

  purge(city: string, now: number) {
    if (this.db.isOpen)
      this.db
        .prepare("update agent_city_work set text='' where city=? and (in_room=1 or bot is not null) and text<>'' and updated<=?")
        .run(city, now - REPLY_RETENTION_MS);
  }

  read(
    city: string,
    request: string,
    now: number,
    digest?: string,
  ): Omit<CityWorkReceipt, "spent" | "held" | "pending" | "attempts" | "unresolved"> | undefined {
    const row = this.db.prepare("select * from agent_city_work where city=? and request=?").get(city, request);
    if (!row) return;
    if (digest !== undefined && row.digest !== digest) throw new SvcFailure("bad", "This request is already bound to a different task.");
    const state = row.state;
    if (state !== "queued" && state !== "running" && state !== "done" && state !== "failed" && state !== "stopped")
      throw new SvcFailure("busy", "Check the task status.");
    return {
      city,
      owner: city,
      payer: city,
      requestId: request,
      agentId: String(row.agent),
      job: String(row.job),
      task: String(row.task),
      state,
      ...(row.bot ? { bot: String(row.bot) } : {}),
      text: (row.bot || row.in_room) && Number(row.updated) + REPLY_RETENTION_MS <= now ? "" : String(row.text),
      ...(row.error ? { error: String(row.error) } : {}),
      tokens: Number(row.tokens),
    };
  }

  start(city: string, input: CityWorkInput, digest: string, now: number) {
    const job = `ag_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const task = `tsk_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    this.db
      .prepare(
        `insert into agent_city_work(city,request,digest,agent,bot,job,task,state,updated,in_room) values(?,?,?,?,?,?,?,'queued',?,?)`,
      )
      .run(city, input.requestId, digest, input.agentId, input.replyTo?.bot ?? null, job, task, now, input.groupMessage ? 1 : 0);
    return { job, task };
  }

  update(job: string, now: number, state: "running" | "stopped" | "done" | "failed", text = "", tokens = 0, error?: string) {
    if (this.db.isOpen)
      this.db
        .prepare("update agent_city_work set state=?, text=?, tokens=?, error=?, updated=? where job=? and state in ('queued','running')")
        .run(state, text, tokens, error ?? null, now, job);
  }
}

interface WorkHost {
  readonly store: AgentStore;
  readonly city: string;
  readonly ledger: AiBudget | undefined;
  readonly meter: Meter;
  now(): number;
  isCoordinator(owner: string): boolean;
  limits(): { maxChars: number; maxTokens: number; timeoutMs: number };
  check(): void;
  schedule(job: string, run: () => Promise<void>): Promise<void>;
  invoke(req: AgentChatRequest, billing: ReturnType<typeof agentBilling>): Promise<AgentChatAnswer>;
}

function validKey(value: string, limit: number) {
  return typeof value === "string" && !!value && value.trim() === value && value.length <= limit && !/\p{Cc}/u.test(value);
}

export function createCityWork(host: WorkHost) {
  const { city, ledger, meter, store, now } = host;
  const jobs = store.cityWork;
  const active = new Map<string, AbortController>();
  jobs.recover(city, now());
  const sweep = setInterval(() => jobs.purge(city, now()), CLEANUP_MS);
  sweep.unref();

  function primaryBinding(coordinator: string) {
    if (!coordinator || coordinator === city || !host.isCoordinator(coordinator)) return;
    const { state, revision } = store.rosters.read({ city, owner: coordinator });
    const roster = parseAssistantRoster(state);
    if (!roster?.main || !roster.bots.some((b) => b.id === roster.main && !b.removed)) return;
    return { bot: roster.main, revision };
  }

  function get(requestId: string, digest?: string): CityWorkReceipt | undefined {
    const row = jobs.read(city, requestId, now(), digest);
    if (!row) return;
    const totals = ledger?.reports().taskTotal(city, row.task);
    return { ...row, ...(totals ?? { spent: 0, held: 0, pending: 0, unresolved: 0, attempts: 0 }) };
  }

  function cancel(job: string) {
    jobs.update(job, now(), "stopped");
    active.get(job)?.abort();
  }

  function submit(input: CityWorkInput) {
    const { requestId, agentId, prompt, budgetMicros, authorized } = input;
    const route = input.replyTo ? { ...input.replyTo } : undefined;
    if (
      !validKey(requestId, 256) ||
      !validKey(agentId, 128) ||
      agentId === ASSIGNING_EDITOR ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      (budgetMicros !== undefined && (!Number.isSafeInteger(budgetMicros) || budgetMicros < 0))
    )
      throw new SvcFailure("bad", "Check the work request.");
    const digest = hashCommandInput({ agentId, prompt, budgetMicros, route, ...(input.groupMessage ? { groupMessage: true } : {}) });
    const existing = get(requestId, digest);
    if (existing) return existing;
    if (prompt.length > host.limits().maxChars) throw new SvcFailure("big", "The task is too long.");
    if (!ledger || ledger.city !== city) throw new SvcFailure("busy", "City billing is unavailable.");
    const binding = route && primaryBinding(route.coordinator);
    const allowed = () => {
      if (authorized && !authorized()) return false;
      if (!route) return true;
      const current = primaryBinding(route.coordinator);
      return (
        !!current &&
        current.bot === route.bot &&
        binding?.revision === current.revision &&
        (!route.revision || current.revision === route.revision)
      );
    };
    if (!allowed()) throw new SvcFailure("deny", "This task is no longer authorized.");
    host.check();
    const { job, task } = jobs.start(city, input, digest, now());
    const abort = new AbortController();
    active.set(job, abort);
    const run = async () => {
      if (abort.signal.aborted || !allowed()) return cancel(job);
      const { maxTokens, timeoutMs } = host.limits();
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]);
      jobs.update(job, now(), "running");
      const billing = agentBilling({ ledger, meter }, city, route ? "work-reply" : "workflow", task, "1", agentId);
      if (!billing) throw new SvcFailure("busy", "City billing is unavailable.");
      const answer = await host.invoke(
        {
          messages: [
            {
              role: "system",
              content:
                (route
                  ? "You are the coordinator’s primary assistant responding to a public task in a work group."
                  : "You are a city assistant handling a public task.") +
                " Use only the supplied public evidence. Cite the source of any factual answer. If evidence is missing, ask for it. Do not approve actions, claim to have written changes, or infer private information.",
            },
            { role: "user", content: prompt },
          ],
          user: job,
          slot: route ? "assistant" : "operations",
          think: false,
          maxTokens,
          explicitMaxTokens: true,
          timeoutMs,
          signal,
        },
        { ...billing, ...(budgetMicros !== undefined ? { taskLimitMicros: budgetMicros } : {}) },
      );
      if (answer.tokens > 0) meter.add(city, answer.tokens, 0);
      if (signal.aborted || !allowed()) return jobs.update(job, now(), "stopped", "", answer.tokens);
      if (answer.cut || answer.calls?.length || !answer.text.trim()) throw new SvcFailure("bad", "The answer is incomplete.");
      jobs.update(job, now(), "done", answer.text.trim(), answer.tokens);
    };
    void host
      .schedule(job, run)
      .catch((err: unknown) => {
        const over = err instanceof SvcFailure && err.word === "full";
        jobs.update(job, now(), "failed", "", 0, over ? "Check the city or task budget." : "The assistant could not complete this task.");
      })
      .finally(() => active.delete(job));
    const receipt = get(requestId);
    if (!receipt) throw new SvcFailure("busy", "The task could not be saved.");
    return receipt;
  }

  const service: CityWorkService = {
    primaryBinding,
    primary: (owner) => primaryBinding(owner)?.bot,
    submit,
    get: (id) => get(id),
    stop(id) {
      const row = get(id);
      if (row) cancel(row.job);
      return get(id);
    },
  };
  return {
    service: Object.freeze(service),
    size: () => active.size,
    dispose() {
      clearInterval(sweep);
      for (const job of active.keys()) cancel(job);
    },
  };
}
