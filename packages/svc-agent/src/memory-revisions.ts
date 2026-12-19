import type { DatabaseSync } from "node:sqlite";

export const SYNTHETIC_TOOL_IMAGE_CONTENT = "Attached images from tool results.";

export const OMITTED_TOOL_IMAGE_CONTENT = "[Earlier tool image omitted from context to preserve window budget.]";

export function isSyntheticToolImageMessage(msg: { readonly role: string; readonly content: string }): boolean {
  return msg.role === "user" && (msg.content === SYNTHETIC_TOOL_IMAGE_CONTENT || msg.content === OMITTED_TOOL_IMAGE_CONTENT);
}

export interface TurnEnvelopeMessage {
  readonly role: string;
  readonly content: string;
}

export class TurnEnvelopeStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      drop trigger if exists agent_turn_taints_job_removed;
      drop table if exists agent_turn_taints;
      create table if not exists agent_turn_envelopes (
        job_id     text not null,
        user_index integer not null,
        suffix     text not null,
        created_at integer not null,
        primary key (job_id, user_index)
      ) strict;
    `);
  }

  get(jobId: string, userIndex: number): string | undefined {
    if (!this.db.isOpen || !Number.isSafeInteger(userIndex) || userIndex < 0) return undefined;
    const row = this.db.prepare("select suffix from agent_turn_envelopes where job_id = ? and user_index = ?").get(jobId, userIndex) as
      | { readonly suffix?: unknown }
      | undefined;
    return typeof row?.suffix === "string" ? row.suffix : undefined;
  }

  listForJob(jobId: string): Map<number, string> {
    const out = new Map<number, string>();
    if (!this.db.isOpen) return out;
    const rows = this.db
      .prepare("select user_index, suffix from agent_turn_envelopes where job_id = ? order by user_index asc")
      .all(jobId) as Array<{ readonly user_index?: unknown; readonly suffix?: unknown }>;
    for (const row of rows) {
      if (typeof row.user_index === "number" && typeof row.suffix === "string") {
        out.set(row.user_index, row.suffix);
      }
    }
    return out;
  }

  private insertOrRead(jobId: string, userIndex: number, computed: string, now: number): string {
    if (!this.db.isOpen) return computed;
    const res = this.db
      .prepare("insert or ignore into agent_turn_envelopes (job_id, user_index, suffix, created_at) values (?, ?, ?, ?)")
      .run(jobId, userIndex, computed, Math.trunc(now));
    if (Number(res.changes ?? 0) > 0) return computed;
    return this.get(jobId, userIndex) ?? computed;
  }

  sealOrReplay(jobId: string, userIndex: number, computeSuffix: () => string, now: number): string {
    if (!Number.isSafeInteger(userIndex) || userIndex < 0) {
      throw new RangeError("userIndex must be a non-negative safe integer.");
    }
    const existing = this.get(jobId, userIndex);
    if (existing !== undefined) return existing;
    return this.insertOrRead(jobId, userIndex, computeSuffix(), now);
  }

  applySealedEnvelopes<T extends TurnEnvelopeMessage>(
    jobId: string,
    messages: readonly T[],
    computeCurrentSuffix: () => string,
    now: number,
  ): T[] {
    let lastUserIndex = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const candidate = messages[i];
      if (candidate?.role === "user" && !isSyntheticToolImageMessage(candidate)) {
        lastUserIndex = i;
        break;
      }
    }
    if (lastUserIndex === -1) return [...messages];

    const stored = this.listForJob(jobId);
    const latestSuffix = stored.get(lastUserIndex) ?? this.insertOrRead(jobId, lastUserIndex, computeCurrentSuffix(), now);

    return messages.map((message, index) => {
      if (message.role !== "user" || isSyntheticToolImageMessage(message)) return message;
      const suffix = index === lastUserIndex ? latestSuffix : stored.get(index);
      if (!suffix) return message;
      return {
        ...message,
        content: message.content + suffix,
      };
    });
  }

  deleteJob(jobId: string): number {
    if (!this.db.isOpen) return 0;
    return Number(this.db.prepare("delete from agent_turn_envelopes where job_id = ?").run(jobId).changes ?? 0);
  }

  attachJobCleanupTrigger(): boolean {
    if (!this.db.isOpen) return false;
    const row = this.db.prepare("select 1 from sqlite_master where type = 'table' and name = 'agent_jobs' limit 1").get();
    if (!row) return false;
    this.db.exec(`
      create trigger if not exists agent_turn_envelopes_job_removed
      after delete on agent_jobs begin
        delete from agent_turn_envelopes where job_id = old.id;
      end;
    `);
    return true;
  }
}
