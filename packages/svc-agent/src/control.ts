import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { dropLegacyJobs, legacyReferences, readLegacyJobs } from "./legacy-agent.ts";
import type { Change, Control } from "./pi-control.ts";
import { openPiStorage } from "./pi-storage.ts";
import type { AgentJobRow } from "./store.ts";

const live = new Map<string, { records: Map<string, Control>; users: number }>();
export class JobControls {
  readonly references: boolean;
  private readonly path: string;
  private readonly pi: ReturnType<typeof openPiStorage>;
  private readonly changes = new Map<string, Change>();
  private readonly records: Map<string, Control>;

  constructor(root: string | undefined, db: DatabaseSync, mode: string) {
    this.path = root ? resolve(root, "agent", "durable.sqlite") : ":memory:";
    this.pi = openPiStorage(this.path);
    try {
      const shared = live.get(this.path);
      db.exec("begin immediate");
      try {
        this.records = shared?.records ?? this.pi.control("load");
        this.references = this.pi.control("references", mode, legacyReferences(db));
        let migrated = false;
        for (const { events, ...legacy } of readLegacyJobs(db)) {
          const key = legacy.job.id;
          const state = { ...legacy, seq: events.length };
          if (!this.records.has(key)) this.pi.control("commit", [{ key, state, events }]);
          migrated = true;
        }
        if (migrated) {
          this.records = this.pi.control("load");
          const mark = db.prepare("insert or ignore into agent_history_reset(city,exclude_event_decks) values (?,0)");
          for (const { events, ...legacy } of readLegacyJobs(db)) {
            const state = this.records.get(legacy.job.id);
            const rows = this.pi.control("events", legacy.job.id, 0);
            if (
              !isDeepStrictEqual(state, { ...legacy, seq: events.length }) ||
              !isDeepStrictEqual(
                rows,
                events.map((e) => ({ ...e, data: JSON.stringify(JSON.parse(e.data)) })),
              )
            )
              throw new Error("Pi job migration failed read-back verification.");
            mark.run(legacy.job.city);
          }
        }
        dropLegacyJobs(db);
        db.exec("commit");
        if (shared) shared.users++;
        else if (root) live.set(this.path, { records: this.records, users: 1 });
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
    } catch (error) {
      void this.pi.storage.close(BACKGROUND_CONTEXT);
      throw error;
    }
  }

  release() {
    const shared = live.get(this.path);
    if (shared && --shared.users === 0) live.delete(this.path);
  }
  timelines(ids: string[]) {
    return this.pi.control("timelines", ids);
  }
  get storage() {
    return this.pi.storage;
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
    const rows = (this.records.get(key)?.seq ?? 0) > after ? this.pi.control("events", key, after) : [];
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
    this.pi.control("commit", [...this.changes.values()]);
    for (const { key, state } of this.changes.values()) {
      if (state) this.records.set(key, state);
      else this.records.delete(key);
    }
    this.changes.clear();
  }
}
