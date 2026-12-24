import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  type Cursor,
  createRegistry,
  Harness,
  type HarnessOptions,
  LiveDoc,
  type Registry,
  type Storage,
  type SubmissionId,
  type SubmissionRecord,
  ToolTask,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { asObject } from "@pol/svc-kit";
import { isPrivateMemoryTool, isShortTextTool, toolResultReference } from "./ledger.ts";
import { backupLegacyJobs, dropLegacyJobs, legacyReferences, readLegacyJobs } from "./legacy-agent.ts";
import { type Change, type Control, createControl } from "./pi-control.ts";
import { clientSubmissionKey, PolSessionMetaDoc, type PolSessionMetaState, submissionKey } from "./pi-extensions.ts";
import type { AgentEventRow, AgentJobRow } from "./store.ts";

type Runtime = {
  registry: Registry;
  harness: Harness;
  config?: HarnessOptions;
  interrupted: Map<
    string,
    { turn: string; seq: number | undefined; input: SubmissionRecord; prior: SubmissionRecord[]; foreground: boolean; blocked: boolean }
  >;
};
const terminal = (e: AgentEventRow) => e.kind === "done" || e.kind === "stopped" || e.kind === "error";
const closing = new Map<string, Promise<unknown>>();
const live = new Map<string, Promise<JobControls>>();
export class JobControls {
  private readonly changes = new Map<string, Change>();
  private readonly requests = new Map<string, { id: string; digest: string | undefined; createdAt: number }>();
  private readonly records = new Map<string, { state: Control; rows: AgentEventRow[]; committed: Promise<void> }>();
  private readonly durableRecords = new Map<string, { state: Control; rows: AgentEventRow[] }>();
  private readonly inflightCounts = new Map<string, number>();
  private readonly poisonedKeys = new Set<string>();
  private readonly pi: ReturnType<typeof createControl>;
  readonly storage: Storage;
  readonly runtime: Runtime;
  private closed = false;
  private users = 0;
  private queue: Promise<void> = Promise.resolve();
  private lastBatch: Promise<void> | undefined;
  references = false;
  private constructor(storage: Storage, runtime: Runtime) {
    this.storage = storage;
    this.runtime = runtime;
    this.pi = createControl(storage, runtime.harness);
  }
  static async open(root: string | undefined, db: DatabaseSync, mode: string): Promise<JobControls> {
    const path = root ? resolve(root, "agent", "durable.sqlite") : ":memory:";
    const existing = root && live.get(path);
    const opening = existing || JobControls.initialize(path, db, mode);
    if (root) live.set(path, opening);
    try {
      const current = await opening;
      if (current.closed) return JobControls.open(root, db, mode);
      current.users++;
      return current;
    } catch (error) {
      if (live.get(path) === opening) live.delete(path);
      throw error;
    }
  }
  private static async initialize(path: string, db: DatabaseSync, mode: string) {
    await closing.get(path);
    const storage = await openNodeSqliteStorage(path);
    try {
      await backupLegacyJobs(path, db, storage);
    } catch (error) {
      await storage.close(ctx);
      throw error;
    }
    const registry = createRegistry();
    let runtime: Runtime;
    const harness = await Harness.open(
      storage,
      {
        registry,
        now: () => runtime?.config?.now?.() ?? Date.now(),
        settings: () => {
          const value = runtime.config?.settings;
          return typeof value === "function" ? value() : value;
        },
        env: (target, context) => runtime.config?.env?.(target, context),
        models: () => {
          const value = runtime.config?.models;
          if (!value) throw new Error("Agent models are unavailable.");
          return typeof value === "function" ? value() : value;
        },
      },
      ctx,
    );
    runtime = { registry, harness, interrupted: new Map() };
    const owner = new JobControls(storage, runtime);
    harness.observeCommits({
      advance: ({ changes }) => {
        for (const change of changes) {
          if (change.type !== "document" || change.kind !== "change" || change.record.kind !== PolSessionMetaDoc.definition.kind) continue;
          const scope = change.record.scope;
          if (scope.kind !== "conversation") continue;
          const meta = change.value as PolSessionMetaState;
          if (meta.admission && changes.some((c) => c.type === "submission" && c.value.id === meta.admission?.id))
            owner.projectAdmission(scope.conversationId, meta, runtime.config?.now?.() ?? Date.now());
        }
      },
      end: () => {},
    });
    const closed = harness.closed;
    harness.subscribeClose(() => {
      owner.closed = true;
      if (path === ":memory:") return;
      live.delete(path);
      closing.set(path, closed);
      void closed.then(() => closing.delete(path));
    });
    try {
      const pi = owner.pi;
      const mark = db.prepare("insert or ignore into agent_history_reset(city,exclude_event_decks) values (?,0)");
      const loaded = await pi.load((city) => mark.run(city));
      owner.references = await pi.references(mode, legacyReferences(db));
      db.exec("begin immediate");
      try {
        let migrated = false;
        for (const { events, envelopes, ...legacy } of readLegacyJobs(db)) {
          const key = legacy.job.id;
          const state = { ...legacy, seq: events.length };
          await pi.importLegacy(key, state, events, envelopes);
          migrated = true;
        }
        const records = migrated ? await pi.load() : loaded;
        for (const [key, { state, rows: events }] of records) {
          owner.indexRequests(state);
          owner.durableRecords.set(key, { state, rows: [...events] });
          owner.records.set(key, { state, rows: [...events], committed: Promise.resolve() });
          const job = state.job;
          const home = pi.home(key);
          if (
            job?.taskId &&
            home &&
            home === job.conversationId &&
            (job.state === "running" || job.state === "queued") &&
            (!job.retryAt || job.capacityAttempts > 0)
          ) {
            const meta = await harness.snapshot(PolSessionMetaDoc, home, ctx);
            const last = events.findLast(terminal);
            if (meta?.admission?.turn === job.taskId && (!last || (meta.admission.seq ?? 0) > last.seq)) {
              const { id, seq } = meta.admission;
              let input = await storage.submission(id as SubmissionId, ctx);
              const admittedEvent = seq !== undefined ? events.find((e) => e.seq === seq) : undefined;
              const expectedRequestId =
                input?.type === "input" && admittedEvent?.requestId
                  ? clientSubmissionKey(job.asker, admittedEvent.requestId, job.holder, job.cap)
                  : input && input.type !== "write"
                    ? submissionKey(key, seq ?? job.taskId, input.type)
                    : undefined;
              if (
                meta.jobId !== key ||
                meta.owner !== job.owner ||
                meta.asker !== job.asker ||
                meta.city !== job.city ||
                !input ||
                input.type === "write" ||
                input.conversationId !== home ||
                input.requestId !== expectedRequestId
              )
                throw new Error("Invalid Pi submission binding.");
              owner.projectAdmission(home, meta);
              while (input.status === "done") {
                const next: SubmissionRecord | undefined = await storage.submissionByRequest(
                  home,
                  submissionKey(key, input.answer, "auto"),
                  ctx,
                );
                if (!next || next.type === "write") break;
                input = next;
              }
              const live = input.status === "queued" || input.status === "placed" ? await harness.snapshot(LiveDoc, home, ctx) : undefined;
              let blocked = input.status === "unanswered" && input.reason === "aborted";
              for (const slot of [...(live?.tools ?? []), ...(live?.nestedTools ?? [])]) {
                if (slot.status === "done" || (slot.status === "pending" && !slot.taskId)) continue;
                const task = slot.taskId ? await storage.task(slot.taskId, ctx) : undefined;
                const checkpoint = task && task.state.status !== "terminal" && asObject(task.state.checkpoint);
                const call = asObject(task?.input);
                const matches =
                  "parentTaskId" in slot
                    ? call?.kind === "nested" && call.parent === slot.parentTaskId && asObject(call.call)?.id === slot.callId
                    : call?.kind === "model" && call.callId === slot.callId && typeof call.assistant === "number";
                if (
                  !task ||
                  task.conversationId !== home ||
                  task.kind !== ToolTask.definition.name ||
                  task.abortRequested ||
                  !matches ||
                  !checkpoint ||
                  !(
                    checkpoint.phase === "call" ||
                    checkpoint.phase === "parked" ||
                    (checkpoint.phase === "execute" && checkpoint.replay === "safe")
                  )
                ) {
                  blocked = true;
                  break;
                }
              }
              const projected = new Set<number>();
              const unbound = new Map<string, string>();
              for (const event of events) {
                if (event.kind === "tool_result") {
                  const result = JSON.parse(event.data);
                  if (result.durableConversation === home) projected.add(result.entryId);
                  if (unbound.get(result.callId) === result.tool) unbound.delete(result.callId);
                } else if (event.kind === "tool_call" && event.seq > (last?.seq ?? 0) && input.status !== "done") {
                  const call = JSON.parse(event.data);
                  if ((call.durableConversation === home && typeof call.entryId === "number") || isPrivateMemoryTool(call.tool)) continue;
                  if (unbound.has(call.callId)) blocked = true;
                  unbound.set(call.callId, call.tool);
                }
              }
              const prior: SubmissionRecord[] = [];
              const first = meta.admission.first;
              if (first === undefined) {
                for (const event of events) {
                  if (event.seq <= (last?.seq ?? 0) || event.seq >= (seq ?? 0) || (event.kind !== "steer" && event.kind !== "user"))
                    continue;
                  const reqKey = event.requestId
                    ? clientSubmissionKey(job.asker, event.requestId, job.holder, job.cap)
                    : submissionKey(key, event.seq, "input");
                  const previous = await storage.submissionByRequest(home, reqKey, ctx);
                  if (previous?.type === "input") prior.push(previous);
                }
              } else if (first !== id) {
                const validPriorKeys = new Set<string>();
                for (const event of events) {
                  if (event.seq <= (last?.seq ?? 0) || event.seq >= (seq ?? Infinity) || (event.kind !== "steer" && event.kind !== "user"))
                    continue;
                  validPriorKeys.add(submissionKey(key, event.seq, "input"));
                  if (event.requestId) validPriorKeys.add(clientSubmissionKey(job.asker, event.requestId, job.holder, job.cap));
                }
                let cursor: Cursor | undefined;
                do {
                  const page = await storage.scanSubmissions({ conversationId: home, order: "descending" }, 64, cursor, ctx);
                  for (const previous of page.items) {
                    if (previous.id < first || previous.id >= id || previous.type !== "input") continue;
                    if (previous.requestId && validPriorKeys.has(previous.requestId)) prior.push(previous);
                  }
                  cursor = (page.items.at(-1)?.id ?? 0) > first ? page.next : undefined;
                } while (cursor);
                prior.reverse();
              }
              runtime.interrupted.set(key, {
                prior,
                turn: job.taskId,
                seq,
                input,
                foreground: meta.foreground !== false,
                blocked: blocked || unbound.size > 0,
              });
              if (input.status === "done" || input.status === "placed" || live?.run?.first !== undefined) {
                const minEntryId = live?.run?.first ?? input.entry ?? meta.admission.boundary;
                let cursor: Cursor | undefined;
                let assistantId: number | undefined;
                do {
                  const page = await storage.scanEntries(
                    {
                      conversationId: home,
                      ...(minEntryId !== undefined && { minEntryId }),
                      ...(input.answer ? { maxEntryId: input.answer } : {}),
                      order: "ascending",
                    },
                    128,
                    cursor,
                    ctx,
                  );
                  for (const entry of page.items) {
                    if (entry.conversationId !== home || projected.has(entry.id)) continue;
                    if (seq === events.length + 1 && input.type === "input" && entry.id === input.entry) {
                      const msg = entry.model?.[0];
                      const visible = entry.kind === "pol.user" && asObject(entry.data)?.turn === job.taskId;
                      const text =
                        visible && msg?.role === "user" && typeof msg.content === "string" ? msg.content : seq === 1 ? job.ask : undefined;
                      if (text)
                        owner.append(
                          key,
                          "user",
                          { text, owner: job.owner, role: job.role, profile: job.profile, bot: job.bot },
                          msg?.timestamp ?? job.createdAt,
                        );
                    }
                    if (job.replyMode === "messages" && AssistantEntry.is(entry)) assistantId = entry.id;
                    const result = toolResultReference(entry, undefined, assistantId);
                    if (result) owner.append(key, "tool_result", result, entry.model?.[0]?.timestamp ?? job.updatedAt);
                  }
                  cursor = page.next;
                } while (cursor);
              }
            }
          }
        }
        if (migrated) {
          for (const { events, envelopes, ...legacy } of readLegacyJobs(db)) {
            const home = pi.home(legacy.job.id);
            const meta = home !== undefined ? await harness.snapshot(PolSessionMetaDoc, home, ctx) : undefined;
            if (
              !isDeepStrictEqual(records.get(legacy.job.id)?.state, { ...legacy, seq: events.length }) ||
              !isDeepStrictEqual(meta?.envelopes, envelopes) ||
              !isDeepStrictEqual(
                owner.records.get(legacy.job.id)?.rows,
                events.map((e) => ({ ...e, data: JSON.stringify(JSON.parse(e.data)) })),
              )
            )
              throw new Error("Pi job migration failed read-back verification.");
            mark.run(legacy.job.city);
          }
        }
        if (migrated) {
          for (const { record } of (await harness.inspect(ctx)).tasks) {
            if (record.kind !== "pol.city-work") continue;
            const job = asObject(record.input)?.job;
            if (typeof job !== "string" || records.get(job)?.state.job?.dispatch?.kind !== "evidence")
              throw new Error("Unbound legacy workflow task.");
            await harness.abortTask(record.id, ctx);
          }
        }
        owner.flush();
        await owner.persist();
        dropLegacyJobs(db);
        db.exec("commit");
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
      return owner;
    } catch (error) {
      await runtime.harness.close(ctx);
      throw error;
    }
  }

  private projectAdmission(conversation: number, { jobId, admission, owner, city, asker }: PolSessionMetaState, at?: number) {
    if (!jobId || !admission?.seq) return;
    const record = this.records.get(jobId);
    const job = record?.state.job;
    if (
      !record ||
      !job ||
      job.conversationId !== conversation ||
      job.taskId !== admission.turn ||
      job.submittedEventSeq >= admission.seq ||
      job.owner !== owner ||
      job.city !== city ||
      job.asker !== asker
    )
      return;
    const next = { ...job, submittedEventSeq: admission.seq };
    if (at !== undefined && job.state === "queued") {
      Object.assign(next, { state: "running", capacityAttempts: 0, retryAt: 0, queuedRoutine: false, updatedAt: at });
      delete next.error;
      delete next.stopReason;
    }
    const state = { ...record.state, job: next };
    this.records.set(jobId, { ...record, state });
  }

  async release() {
    if (--this.users > 0) return;
    try {
      await this.persist().catch(() => undefined);
    } finally {
      if (this.users === 0) {
        await this.runtime.harness.close(ctx);
      }
    }
  }
  home(key: string) {
    return this.pi.home(key);
  }
  async persist() {
    const current = this.lastBatch;
    if (!current) {
      await this.queue;
      return;
    }
    try {
      await current;
    } finally {
      if (this.lastBatch === current) {
        this.lastBatch = undefined;
      }
    }
  }
  async snapshot(id: string, after: number) {
    const initial = this.records.get(id);
    if (!initial?.state.job) return;
    await initial.committed;
    const latest = this.records.get(id);
    if (!latest) return;
    const view = latest.committed === initial.committed ? latest : initial;
    if (!view.state.job) return;
    const through = view.state.seq;
    return { job: structuredClone(view.state.job), through, events: view.rows.slice(Math.max(0, after), through) };
  }
  get(id: string) {
    return this.changes.get(id)?.state ?? this.records.get(id)?.state;
  }

  private indexRequests(state: Control, prior?: Control) {
    const job = state.job;
    if (!job) return;
    const { city, id, asker, holder = "", cap = "", clientId, clientDigest, createdAt } = job;
    if (!prior?.job && clientId !== undefined)
      this.requests.set(JSON.stringify([city, asker, holder, cap, clientId]), { id, digest: clientDigest, createdAt });
    for (let i = prior?.clients.length ?? 0; i < state.clients.length; i++) {
      const ref = state.clients[i];
      if (ref)
        this.requests.set(JSON.stringify([city, ref.asker, ref.holder ?? "", ref.cap ?? "", ref.clientId]), {
          id,
          digest: ref.digest,
          createdAt: ref.createdAt,
        });
    }
  }

  private rebuildRequests() {
    this.requests.clear();
    for (const { state } of this.records.values()) {
      this.indexRequests(state);
    }
  }

  request(city: string, asker: string, clientId: string, holder = "", cap = "") {
    for (const { state } of this.changes.values()) {
      const job = state.job;
      if (job?.city !== city) continue;
      const alias = state.clients.find(
        (c) => c.asker === asker && (c.holder ?? "") === holder && (c.cap ?? "") === cap && c.clientId === clientId,
      );
      if (alias) return { id: job.id, digest: alias.digest, createdAt: alias.createdAt };
      if (job.asker === asker && (job.holder ?? "") === holder && (job.cap ?? "") === cap && job.clientId === clientId)
        return { id: job.id, digest: job.clientDigest, createdAt: job.createdAt };
    }
    return this.requests.get(JSON.stringify([city, asker, holder, cap, clientId]));
  }

  jobs(city: string): AgentJobRow[] {
    const jobs: AgentJobRow[] = [];
    for (const id of new Set([...this.records.keys(), ...this.changes.keys()])) {
      const job = this.get(id)?.job;
      if (job?.city === city) jobs.push(job);
    }
    return jobs;
  }

  allJobs(): AgentJobRow[] {
    const jobs: AgentJobRow[] = [];
    for (const id of new Set([...this.records.keys(), ...this.changes.keys()])) {
      const job = this.get(id)?.job;
      if (job) jobs.push(job);
    }
    return jobs;
  }

  edit(key: string) {
    const current = this.changes.get(key);
    if (current?.state) return current.state;
    const saved = this.records.get(key)?.state;
    const state: Control = saved
      ? { ...saved, clients: [...saved.clients], ...(saved.envelopes ? { envelopes: { ...saved.envelopes } } : {}) }
      : { seq: 0, approvalSeq: 0, restoreSeq: 0, clients: [], checkpoints: [] };
    this.changes.set(key, { key, state, events: [] });
    return state;
  }

  bind(key: string, conversationId: number) {
    this.edit(key);
    this.changes.get(key)!.bind = conversationId;
  }

  append(key: string, kind: Change["events"][number]["kind"], payload: unknown, at: number, requestId?: string): AgentEventRow {
    const state = this.edit(key);
    if (state.job?.replyMode === "messages" && payload && typeof payload === "object") {
      if (kind === "user" || kind === "assistant") payload = { ...payload, replyMode: "messages" };
      else if (
        kind === "tool_result" &&
        "tool" in payload &&
        isShortTextTool(payload.tool) &&
        "durableConversation" in payload &&
        "callId" in payload &&
        !("callEntryId" in payload) &&
        !("isError" in payload)
      ) {
        const result = payload;
        const request = this.currentTurn(key).turn.findLast((e) => {
          if (e.kind !== "tool_call") return false;
          const call = JSON.parse(e.data);
          return call.callId === result.callId && call.tool === result.tool && call.durableConversation === result.durableConversation;
        });
        if (request) payload = { ...result, callEntryId: JSON.parse(request.data).entryId };
      }
    }
    const event: AgentEventRow = {
      kind,
      seq: ++state.seq,
      data: JSON.stringify(payload),
      at,
      ...(requestId !== undefined ? { requestId } : {}),
    };
    this.changes.get(key)?.events.push(event);
    if (kind === "approval_req") {
      state.approvalSeq = event.seq;
      delete state.approvalInput;
    }
    return event;
  }

  firstEvent(key: string, matches: (event: AgentEventRow) => boolean) {
    return this.records.get(key)?.rows.find(matches) ?? this.changes.get(key)?.events.find(matches);
  }

  lastEvent(key: string, matches: (event: AgentEventRow) => boolean) {
    return this.changes.get(key)?.events.findLast(matches) ?? this.records.get(key)?.rows.findLast(matches);
  }

  currentTurn(key: string) {
    const last = this.lastEvent(key, terminal);
    return { last, turn: this.events(key, last?.seq ?? 0) };
  }

  events(key: string, after: number) {
    if ((this.get(key)?.seq ?? 0) <= after) return [];
    const rows = this.records.get(key)?.rows.slice(Math.max(0, after)) ?? [];
    const pending = this.changes.get(key);
    return pending ? rows.concat(pending.events.filter((row) => row.seq > after)) : rows;
  }

  rollback() {
    this.changes.clear();
  }

  flush(host?: DatabaseSync) {
    host?.exec("commit");
    if (!this.changes.size) return;
    const changes = [...this.changes.values()];
    this.changes.clear();
    const savedInterrupted = new Map<string, Runtime["interrupted"] extends Map<string, infer V> ? V : never>();
    for (const { key } of changes) {
      this.inflightCounts.set(key, (this.inflightCounts.get(key) ?? 0) + 1);
      const intr = this.runtime.interrupted.get(key);
      if (intr) savedInterrupted.set(key, intr);
    }
    const runBatch = async () => {
      try {
        if (changes.some(({ key }) => this.poisonedKeys.has(key))) {
          throw new Error("Prior durable commit for conversation failed.");
        }
        await this.pi.commit(changes);
        for (const { key, state, events } of changes) {
          const prevDurable = this.durableRecords.get(key);
          const nextRows = prevDurable ? [...prevDurable.rows, ...events] : [...events];
          this.durableRecords.set(key, { state, rows: nextRows });
        }
      } catch (error) {
        for (const { key } of changes) {
          if ((this.inflightCounts.get(key) ?? 1) > 1) {
            this.poisonedKeys.add(key);
          }
        }
        throw error;
      } finally {
        let revertedAny = false;
        for (const { key } of changes) {
          const remaining = (this.inflightCounts.get(key) ?? 1) - 1;
          if (remaining <= 0) {
            this.inflightCounts.delete(key);
            const wasPoisoned = this.poisonedKeys.delete(key);
            const durable = this.durableRecords.get(key);
            const current = this.records.get(key);
            if (wasPoisoned || !durable || current?.state !== durable.state) {
              revertedAny = true;
              if (durable) {
                this.records.set(key, { state: durable.state, rows: [...durable.rows], committed: Promise.resolve() });
              } else {
                this.records.delete(key);
              }
              const prevIntr = savedInterrupted.get(key);
              if (prevIntr && !durable?.rows.some(terminal)) {
                this.runtime.interrupted.set(key, prevIntr);
              }
            }
          } else {
            this.inflightCounts.set(key, remaining);
          }
        }
        if (revertedAny) {
          this.rebuildRequests();
        }
      }
    };
    const batch = this.queue.then(runBatch);
    this.queue = batch.catch(() => undefined);
    this.lastBatch = batch;
    for (const { key, state, events } of changes) {
      if (events.some(terminal)) this.runtime.interrupted.delete(key);
      const previous = this.records.get(key);
      const rows = previous ? [...previous.rows, ...events] : [...events];
      const committed = previous && !events.length && previous.state.job === state.job ? previous.committed : batch;
      this.indexRequests(state, previous?.state);
      this.records.set(key, { state, rows, committed });
    }
  }
}
