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
  type Registry,
  type Storage,
  type SubmissionId,
  type SubmissionRecord,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { isShortTextTool, toolResultReference } from "./ledger.ts";
import { backupLegacyJobs, dropLegacyJobs, legacyReferences, readLegacyJobs } from "./legacy-agent.ts";
import { type Change, type Control, createControl } from "./pi-control.ts";
import { PolSessionMetaDoc, type PolSessionMetaState, submissionKey } from "./pi-extensions.ts";
import type { AgentEventRow, AgentJobRow } from "./store.ts";

type Runtime = {
  registry: Registry;
  harness: Harness;
  config?: HarnessOptions;
  interrupted: Map<string, { turn: string; seq: number | undefined; input: SubmissionRecord; foreground: boolean }>;
};
const terminal = (e: AgentEventRow) => e.kind === "done" || e.kind === "stopped" || e.kind === "error";
const closing = new Map<string, Promise<unknown>>();
const live = new Map<string, Promise<JobControls>>();
export class JobControls {
  private readonly changes = new Map<string, Change>();
  private readonly records = new Map<string, { state: Control; rows: AgentEventRow[]; committed: Promise<void> }>();
  private readonly pi: ReturnType<typeof createControl>;
  readonly storage: Storage;
  readonly runtime: Runtime;
  private closed = false;
  private users = 0;
  private pending = Promise.resolve();
  private failure: unknown;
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
          if (scope.kind === "conversation") owner.projectAdmission(scope.conversationId, change.value as PolSessionMetaState);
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
        for (const { events, ...legacy } of readLegacyJobs(db)) {
          const key = legacy.job.id;
          const state = { ...legacy, seq: events.length };
          await pi.importLegacy(key, state, events);
          migrated = true;
        }
        const records = migrated ? await pi.load() : loaded;
        for (const [key, state] of records) {
          const events = await pi.events(key, 0);
          if (events.length !== state.seq || events.some((e, i) => e.seq !== i + 1)) throw new Error("Incomplete Pi conversation history.");
          owner.records.set(key, { state, rows: events, committed: owner.pending });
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
              const input = await storage.submission(id as SubmissionId, ctx);
              if (
                meta.jobId !== key ||
                meta.owner !== job.owner ||
                meta.asker !== job.asker ||
                meta.city !== job.city ||
                !input ||
                input.type === "write" ||
                input.conversationId !== home ||
                input.requestId !== submissionKey(key, seq ?? job.taskId, input.type)
              )
                throw new Error("Invalid Pi submission binding.");
              owner.projectAdmission(home, meta);
              runtime.interrupted.set(key, { turn: job.taskId, seq, input, foreground: meta.foreground !== false });
              if (input.status === "done" || input.status === "placed") {
                const projected = new Set(
                  events.filter((event) => event.kind === "tool_result").map((event) => JSON.parse(event.data).entryId),
                );
                const minEntryId = input.entry ?? meta.admission.boundary;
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
          for (const { events, ...legacy } of readLegacyJobs(db)) {
            if (
              !isDeepStrictEqual(records.get(legacy.job.id), { ...legacy, seq: events.length }) ||
              !isDeepStrictEqual(
                owner.records.get(legacy.job.id)?.rows,
                events.map((e) => ({ ...e, data: JSON.stringify(JSON.parse(e.data)) })),
              )
            )
              throw new Error("Pi job migration failed read-back verification.");
            mark.run(legacy.job.city);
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

  private projectAdmission(conversation: number, { jobId, admission }: PolSessionMetaState) {
    if (!jobId || !admission?.seq) return;
    const record = this.records.get(jobId);
    const job = record?.state.job;
    if (!record || !job || job.conversationId !== conversation || job.taskId !== admission.turn || job.submittedEventSeq >= admission.seq)
      return;
    const state = { ...record.state, job: { ...job, submittedEventSeq: admission.seq } };
    this.records.set(jobId, { ...record, state });
  }

  async release() {
    if (--this.users > 0) return;
    try {
      await this.persist();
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
    await this.pending;
    if (this.failure) throw this.failure;
  }
  async snapshot(id: string, after: number) {
    const current = this.records.get(id);
    if (!current?.state.job) return;
    await current.committed;
    if (this.failure) throw this.failure;
    const through = current.state.seq;
    return { job: structuredClone(current.state.job), through, events: current.rows.slice(Math.max(0, after), through) };
  }
  get(id: string) {
    return this.changes.get(id)?.state ?? this.records.get(id)?.state;
  }

  jobs(city: string): AgentJobRow[] {
    const jobs: AgentJobRow[] = [];
    for (const id of new Set([...this.records.keys(), ...this.changes.keys()])) {
      const job = this.get(id)?.job;
      if (job?.city === city) jobs.push(job);
    }
    return jobs;
  }

  edit(key: string) {
    const current = this.changes.get(key);
    if (current?.state) return current.state;
    const saved = this.records.get(key)?.state;
    const state: Control = saved
      ? { ...saved, clients: [...saved.clients], ...(saved.envelopes && { envelopes: { ...saved.envelopes } }) }
      : { seq: 0, approvalSeq: 0, restoreSeq: 0, clients: [], checkpoints: [] };
    this.changes.set(key, { key, state, events: [] });
    return state;
  }

  bind(key: string, conversationId: number) {
    this.edit(key);
    this.changes.get(key)!.bind = conversationId;
  }

  append(key: string, kind: Change["events"][number]["kind"], payload: unknown, at: number) {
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
    const event = { kind, seq: ++state.seq, data: JSON.stringify(payload), at };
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
    if (this.changes.size && this.failure) throw this.failure;
    host?.exec("commit");
    if (!this.changes.size) return;
    const changes = [...this.changes.values()];
    this.changes.clear();
    this.pending = this.pending
      .then(async () => {
        if (!this.failure) await this.pi.commit(changes);
      })
      .catch((error) => {
        this.failure = error;
      });
    for (const { key, state, events } of changes) {
      if (events.some(terminal)) this.runtime.interrupted.delete(key);
      const previous = this.records.get(key);
      const rows = previous?.rows ?? [];
      rows.push(...events);
      const committed = previous && !events.length && previous.state.job === state.job ? previous.committed : this.pending;
      this.records.set(key, { state, rows, committed });
    }
  }
}
