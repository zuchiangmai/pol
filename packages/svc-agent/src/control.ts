import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createRegistry, Harness, type HarnessOptions, type Registry, type Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { backupLegacyJobs, dropLegacyJobs, legacyReferences, readLegacyJobs } from "./legacy-agent.ts";
import { type Change, type Control, createControl } from "./pi-control.ts";
import type { AgentEventRow, AgentJobRow } from "./store.ts";

type Runtime = {
  registry: Registry;
  harness: Harness;
  config?: HarnessOptions;
};
const live = new Map<string, Promise<JobControls>>();
export class JobControls {
  private readonly changes = new Map<string, Change>();
  private readonly records = new Map<string, Control>();
  private readonly rows = new Map<string, AgentEventRow[]>();
  private readonly pi: ReturnType<typeof createControl>;
  readonly storage: Storage;
  readonly runtime: Runtime;
  private readonly path: string;
  private users = 0;
  private pending = Promise.resolve();
  private failure: unknown;
  references = false;
  private constructor(path: string, storage: Storage, runtime: Runtime) {
    this.path = path;
    this.storage = storage;
    this.runtime = runtime;
    this.pi = createControl(storage, runtime.harness);
  }
  static async open(root: string | undefined, db: DatabaseSync, mode: string) {
    const path = root ? resolve(root, "agent", "durable.sqlite") : ":memory:";
    const existing = root && live.get(path);
    const opening = existing || JobControls.initialize(path, db, mode);
    if (root) live.set(path, opening);
    try {
      const current = await opening;
      current.users++;
      return current;
    } catch (error) {
      if (live.get(path) === opening) live.delete(path);
      throw error;
    }
  }
  private static async initialize(path: string, db: DatabaseSync, mode: string) {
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
    runtime = { registry, harness };
    const owner = new JobControls(path, storage, runtime);
    try {
      const pi = owner.pi;
      const loaded = await pi.load(true);
      owner.references = await pi.references(mode, legacyReferences(db));
      db.exec("begin immediate");
      try {
        let migrated = false;
        for (const { events, ...legacy } of readLegacyJobs(db)) {
          const key = legacy.job.id;
          const state = { ...legacy, seq: events.length };
          if (!loaded.has(key)) await pi.commit([{ key, state, events }]);
          migrated = true;
        }
        const records = migrated ? await pi.load() : loaded;
        for (const [key, state] of records) {
          const events = await pi.events(key, 0);
          if (events.length !== state.seq || events.some((e, i) => e.seq !== i + 1)) throw new Error("Incomplete Pi conversation history.");
          owner.records.set(key, state);
          owner.rows.set(key, events);
        }
        if (migrated) {
          const mark = db.prepare("insert or ignore into agent_history_reset(city,exclude_event_decks) values (?,0)");
          for (const { events, ...legacy } of readLegacyJobs(db)) {
            if (
              !isDeepStrictEqual(records.get(legacy.job.id), { ...legacy, seq: events.length }) ||
              !isDeepStrictEqual(
                owner.rows.get(legacy.job.id),
                events.map((e) => ({ ...e, data: JSON.stringify(JSON.parse(e.data)) })),
              )
            )
              throw new Error("Pi job migration failed read-back verification.");
            mark.run(legacy.job.city);
          }
        }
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

  async release() {
    if (--this.users > 0) return;
    try {
      await this.persist();
    } finally {
      if (this.users === 0) {
        live.delete(this.path);
        await this.runtime.harness.close(ctx);
      }
    }
  }
  home(key: string) {
    return this.pi.home(key);
  }
  timelines(ids: string[]) {
    return this.pi.timelines(ids);
  }
  afterCommit(cleanup: () => void) {
    this.pending = this.pending
      .then(() => {
        if (!this.failure) cleanup();
      })
      .catch((error) => {
        this.failure = error;
      });
  }
  async persist() {
    await this.pending;
    if (this.failure) throw this.failure;
  }
  get(id: string) {
    const change = this.changes.get(id);
    return change ? change.state : this.records.get(id);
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
    const state: Control = structuredClone(
      this.records.get(key) ?? { seq: 0, approvalSeq: 0, restoreSeq: 0, clients: [], checkpoints: [] },
    );
    this.changes.set(key, { key, state, events: [] });
    return state;
  }

  bind(key: string, conversationId: number) {
    this.edit(key);
    this.changes.get(key)!.bind = conversationId;
  }

  append(key: string, kind: Change["events"][number]["kind"], payload: unknown, at: number) {
    const state = this.edit(key);
    const event = { kind, seq: ++state.seq, data: JSON.stringify(payload), at };
    this.changes.get(key)?.events.push(event);
    if (kind === "approval_req") {
      state.approvalSeq = event.seq;
      delete state.approvalInput;
    }
    return event;
  }

  events(key: string, after: number) {
    if ((this.get(key)?.seq ?? 0) <= after) return [];
    const rows = (this.records.get(key)?.seq ?? 0) > after ? (this.rows.get(key) ?? []).slice(Math.max(0, after)) : [];
    return rows.concat(this.changes.get(key)?.events.filter((row) => row.seq > after) ?? []);
  }

  remove(key: string) {
    this.changes.set(key, { key, events: [] });
  }

  rollback() {
    this.changes.clear();
  }

  flush() {
    if (!this.changes.size) return;
    if (this.failure) throw this.failure;
    const changes = [...this.changes.values()];
    for (const { key, state, events } of changes) {
      if (state) {
        this.records.set(key, state);
        const rows = this.rows.get(key) ?? [];
        rows.push(...events);
        this.rows.set(key, rows);
      } else {
        this.records.delete(key);
        this.rows.delete(key);
      }
    }
    this.changes.clear();
    this.pending = this.pending
      .then(async () => {
        if (!this.failure) await this.pi.commit(changes);
      })
      .catch((error) => {
        this.failure = error;
      });
  }
}
