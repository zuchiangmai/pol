import type { DatabaseSync } from "node:sqlite";

export const MAX_MEMORY_REVISIONS = 100;

export const MEMORY_REVISION_CONFLICT_MESSAGE = "Memory changed since it was read. Read the latest version and save again.";

export type MemoryDocumentScope = "bot" | "shared";

export interface MemoryDocumentKey {
  readonly city: string;
  readonly ownerDid: string;
  readonly scope: MemoryDocumentScope;
  readonly botId: string;
  readonly path: string;
}

export interface MemoryRevisionHead {
  readonly revision: number;
  readonly content: string;
  readonly updatedAt: number;
}

export interface MemoryRevisionEntry {
  readonly revisionId: number;
  readonly city: string;
  readonly ownerDid: string;
  readonly scope: MemoryDocumentScope;
  readonly botId: string;
  readonly path: string;
  readonly revision: number;
  readonly content: string;
  readonly sourceJobId?: string;
  readonly tainted: boolean;
  readonly createdAt: number;
}

export interface CommitMemoryDocumentInput {
  readonly content: string;
  readonly expectedRevision?: number;
  readonly sourceJobId?: string;
  readonly tainted?: boolean;
  readonly now: number;
}

export interface CommitMemoryMutation {
  readonly content: string;
  readonly sourceJobId?: string;
  readonly tainted?: boolean;
  readonly now: number;
}

export interface CommitMemoryDocumentResult {
  readonly revision: number;
  readonly content: string;
  readonly updatedAt: number;
  readonly tainted: boolean;
  readonly sourceJobId?: string;
}

export interface RollbackMemoryRevisionOptions {
  readonly expectedRevision?: number;
  readonly sourceJobId?: string;
  readonly tainted?: boolean;
  readonly now: number;
}

export class MemoryRevisionConflictError extends Error {
  readonly expectedRevision?: number;
  readonly actualRevision?: number;

  constructor(expectedRevision?: number, actualRevision?: number, message?: string) {
    super(
      message ??
        (expectedRevision !== undefined && actualRevision !== undefined
          ? `Memory revision conflict: expected ${expectedRevision}, got ${actualRevision}.`
          : MEMORY_REVISION_CONFLICT_MESSAGE),
    );
    this.name = "MemoryRevisionConflictError";
    if (expectedRevision !== undefined) this.expectedRevision = expectedRevision;
    if (actualRevision !== undefined) this.actualRevision = actualRevision;
  }
}

export class MemoryRevisionNotFoundError extends Error {
  readonly targetRevision: number;

  constructor(targetRevision: number) {
    super(`Memory revision ${targetRevision} not found.`);
    this.name = "MemoryRevisionNotFoundError";
    this.targetRevision = targetRevision;
  }
}

let savepointCounter = 0;

function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  if (db.isTransaction) {
    savepointCounter += 1;
    const name = `mr_sp_${savepointCounter}`;
    db.exec(`savepoint ${name}`);
    try {
      const out = work();
      db.exec(`release savepoint ${name}`);
      return out;
    } catch (err) {
      if (db.isTransaction) {
        db.exec(`rollback to savepoint ${name}`);
        db.exec(`release savepoint ${name}`);
      }
      throw err;
    }
  }
  db.exec("begin immediate");
  try {
    const out = work();
    db.exec("commit");
    return out;
  } catch (err) {
    if (db.isTransaction) db.exec("rollback");
    throw err;
  }
}

function keyTuple(key: MemoryDocumentKey): [string, string, MemoryDocumentScope, string, string] {
  if (key.scope !== "bot" && key.scope !== "shared") {
    throw new RangeError(`Invalid memory document scope: ${String(key.scope)}`);
  }
  return [key.city, key.ownerDid, key.scope, key.botId, key.path];
}

function rowToRevisionEntry(row: Record<string, unknown>): MemoryRevisionEntry {
  const sourceJobId = typeof row.source_job_id === "string" ? row.source_job_id : undefined;
  return {
    revisionId: Number(row.revision_id),
    city: String(row.city),
    ownerDid: String(row.owner_did),
    scope: row.scope === "shared" ? "shared" : "bot",
    botId: String(row.bot_id),
    path: String(row.path),
    revision: Number(row.revision),
    content: String(row.content),
    ...(sourceJobId !== undefined ? { sourceJobId } : {}),
    tainted: Number(row.tainted) !== 0,
    createdAt: Number(row.created_at),
  };
}

export class MemoryRevisionStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      create table if not exists agent_memory_heads (
        city       text not null,
        owner_did  text not null,
        scope      text not null check (scope in ('bot', 'shared')),
        bot_id     text not null,
        path       text not null,
        revision   integer not null,
        content    text not null,
        updated_at integer not null,
        primary key (city, owner_did, scope, bot_id, path)
      ) strict;

      create table if not exists agent_memory_revisions (
        revision_id   integer primary key autoincrement,
        city          text not null,
        owner_did     text not null,
        scope         text not null check (scope in ('bot', 'shared')),
        bot_id        text not null,
        path          text not null,
        revision      integer not null,
        content       text not null,
        source_job_id text,
        tainted       integer not null default 0 check (tainted in (0, 1)),
        created_at    integer not null,
        unique (city, owner_did, scope, bot_id, path, revision)
      ) strict;
    `);
  }

  readHead(key: MemoryDocumentKey): MemoryRevisionHead | undefined {
    if (!this.db.isOpen) return undefined;
    const row = this.db
      .prepare(
        `select revision, content, updated_at
         from agent_memory_heads
         where city = ? and owner_did = ? and scope = ? and bot_id = ? and path = ?`,
      )
      .get(...keyTuple(key)) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      revision: Number(row.revision),
      content: String(row.content),
      updatedAt: Number(row.updated_at),
    };
  }

  getRevision(key: MemoryDocumentKey, revision: number): MemoryRevisionEntry | undefined {
    if (!this.db.isOpen || !Number.isSafeInteger(revision) || revision < 1) return undefined;
    const row = this.db
      .prepare(
        `select revision_id, city, owner_did, scope, bot_id, path, revision, content, source_job_id, tainted, created_at
         from agent_memory_revisions
         where city = ? and owner_did = ? and scope = ? and bot_id = ? and path = ? and revision = ?`,
      )
      .get(...keyTuple(key), revision) as Record<string, unknown> | undefined;
    return row ? rowToRevisionEntry(row) : undefined;
  }

  commitDocument(key: MemoryDocumentKey, input: CommitMemoryDocumentInput): CommitMemoryDocumentResult {
    const tuple = keyTuple(key);
    const now = Math.trunc(input.now);
    const tainted = Boolean(input.tainted);
    const sourceJobId = input.sourceJobId;
    return inTransaction(this.db, () => {
      const existing = this.readHead(key);
      const currentRev = existing?.revision ?? 0;
      if (input.expectedRevision !== undefined && currentRev !== input.expectedRevision) {
        throw new MemoryRevisionConflictError(input.expectedRevision, currentRev);
      }
      const nextRevision = currentRev + 1;
      this.db
        .prepare(
          `insert into agent_memory_heads (city, owner_did, scope, bot_id, path, revision, content, updated_at)
           values (?, ?, ?, ?, ?, ?, ?, ?)
           on conflict(city, owner_did, scope, bot_id, path) do update set
             revision = excluded.revision,
             content = excluded.content,
             updated_at = excluded.updated_at`,
        )
        .run(...tuple, nextRevision, input.content, now);
      this.db
        .prepare(
          `insert into agent_memory_revisions (
             city, owner_did, scope, bot_id, path, revision, content, source_job_id, tainted, created_at
           ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(...tuple, nextRevision, input.content, sourceJobId ?? null, tainted ? 1 : 0, now);
      this.db
        .prepare(
          `delete from agent_memory_revisions
           where revision_id in (
             select revision_id from agent_memory_revisions
             where city = ? and owner_did = ? and scope = ? and bot_id = ? and path = ?
             order by revision desc
             limit -1 offset ?
           )`,
        )
        .run(...tuple, MAX_MEMORY_REVISIONS);
      return {
        revision: nextRevision,
        content: input.content,
        updatedAt: now,
        tainted,
        ...(sourceJobId !== undefined ? { sourceJobId } : {}),
      };
    });
  }

  commitWithRetry(
    key: MemoryDocumentKey,
    mutate: (current: { readonly revision: number; readonly content: string }) => CommitMemoryMutation,
    maxAttempts = 3,
  ): CommitMemoryDocumentResult {
    const attempts = Math.max(1, Math.trunc(maxAttempts));
    for (let attempt = 1; ; attempt += 1) {
      const head = this.readHead(key);
      const current = {
        revision: head?.revision ?? 0,
        content: head?.content ?? "",
      };
      const next = mutate(current);
      try {
        return this.commitDocument(key, {
          content: next.content,
          expectedRevision: current.revision,
          ...(next.sourceJobId !== undefined ? { sourceJobId: next.sourceJobId } : {}),
          ...(next.tainted !== undefined ? { tainted: next.tainted } : {}),
          now: next.now,
        });
      } catch (error) {
        if (!(error instanceof MemoryRevisionConflictError) || attempt >= attempts) {
          throw error;
        }
      }
    }
  }

  listRevisions(key: MemoryDocumentKey, limit = 20): MemoryRevisionEntry[] {
    if (!this.db.isOpen) return [];
    const capped = Math.max(0, Math.trunc(limit));
    if (capped === 0) return [];
    const rows = this.db
      .prepare(
        `select revision_id, city, owner_did, scope, bot_id, path, revision, content, source_job_id, tainted, created_at
         from agent_memory_revisions
         where city = ? and owner_did = ? and scope = ? and bot_id = ? and path = ?
         order by revision desc
         limit ?`,
      )
      .all(...keyTuple(key), capped) as Record<string, unknown>[];
    return rows.map(rowToRevisionEntry);
  }

  rollbackToRevision(key: MemoryDocumentKey, targetRevision: number, opts: RollbackMemoryRevisionOptions): CommitMemoryDocumentResult {
    return inTransaction(this.db, () => {
      const target = this.getRevision(key, targetRevision);
      if (!target) {
        throw new MemoryRevisionNotFoundError(targetRevision);
      }
      return this.commitDocument(key, {
        content: target.content,
        ...(opts.expectedRevision !== undefined ? { expectedRevision: opts.expectedRevision } : {}),
        ...(opts.sourceJobId !== undefined ? { sourceJobId: opts.sourceJobId } : {}),
        tainted: opts.tainted ?? target.tainted,
        now: opts.now,
      });
    });
  }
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

  sealOrReplay(jobId: string, userIndex: number, computeSuffix: () => string, now: number): string {
    if (!Number.isSafeInteger(userIndex) || userIndex < 0) {
      throw new RangeError("userIndex must be a non-negative safe integer.");
    }
    const existing = this.get(jobId, userIndex);
    if (existing !== undefined) return existing;
    const computed = computeSuffix();
    this.db
      .prepare(
        `insert or ignore into agent_turn_envelopes (job_id, user_index, suffix, created_at)
         values (?, ?, ?, ?)`,
      )
      .run(jobId, userIndex, computed, Math.trunc(now));
    const stored = this.get(jobId, userIndex);
    return stored ?? computed;
  }

  applySealedEnvelopes<T extends TurnEnvelopeMessage>(
    jobId: string,
    messages: readonly T[],
    computeCurrentSuffix: () => string,
    now: number,
  ): T[] {
    let lastUserIndex = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "user") {
        lastUserIndex = i;
        break;
      }
    }
    if (lastUserIndex === -1) return [...messages];

    const stored = this.listForJob(jobId);
    const latestSuffix = stored.get(lastUserIndex) ?? this.sealOrReplay(jobId, lastUserIndex, computeCurrentSuffix, now);

    return messages.map((message, index) => {
      if (message.role !== "user") return message;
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

export const OUTSIDE_TAINT_TOOLS: ReadonlySet<string> = new Set([
  "web_search",
  "web_fetch",
  "read_web_page",
  "fetch_url",
  "browser_navigate",
  "browser_snapshot",
  "browser_act",
  "pol_web_search",
  "pol_web_fetch",
]);

const EXTERNAL_MEMORY_TAINT_TOOLS: ReadonlySet<string> = new Set([
  "recall_memory",
  "reflect_memory",
  "pol_recall_memory",
  "pol_reflect_memory",
]);

export function isOutsideContentTool(toolName: string): boolean {
  const normalized = toolName.trim().toLowerCase();
  if (!normalized) return false;
  if (OUTSIDE_TAINT_TOOLS.has(normalized)) return true;
  if (EXTERNAL_MEMORY_TAINT_TOOLS.has(normalized)) return true;
  if (normalized.startsWith("mcp_")) return true;
  if (normalized.startsWith("pol_")) {
    const unprefixed = normalized.slice(4);
    if (OUTSIDE_TAINT_TOOLS.has(unprefixed)) return true;
  }
  return false;
}

export class TurnTaintTracker {
  private readonly tainted = new Map<string, Set<string>>();

  markTainted(jobId: string, reason: string): void {
    const cleanReason = reason.trim() || "outside_content";
    let entries = this.tainted.get(jobId);
    if (!entries) {
      entries = new Set<string>();
      this.tainted.set(jobId, entries);
    }
    entries.add(cleanReason);
  }

  recordToolResult(jobId: string, toolName: string): boolean {
    if (!isOutsideContentTool(toolName)) return false;
    this.markTainted(jobId, toolName.trim().toLowerCase());
    return true;
  }

  isTainted(jobId: string): boolean {
    return (this.tainted.get(jobId)?.size ?? 0) > 0;
  }

  reasons(jobId: string): readonly string[] {
    return [...(this.tainted.get(jobId) ?? [])];
  }

  clear(jobId: string): void {
    this.tainted.delete(jobId);
  }
}

export interface RememberGateInput {
  readonly tainted: boolean;
  readonly personalDirectOwner: boolean;
  readonly shared?: boolean;
  readonly destructiveClear?: boolean;
}

export type RememberGateDecision =
  | { readonly allowed: false; readonly needsApproval: false; readonly reason: string }
  | { readonly allowed: true; readonly needsApproval: false }
  | { readonly allowed: true; readonly needsApproval: true; readonly reason: string };

export function evaluateRememberGate(input: RememberGateInput): RememberGateDecision {
  if (!input.personalDirectOwner) {
    return {
      allowed: false,
      needsApproval: false,
      reason: "Use your own assistant in a direct chat.",
    };
  }
  if (input.destructiveClear) {
    return {
      allowed: true,
      needsApproval: true,
      reason: input.shared ? "Clearing shared memory requires owner confirmation." : "Clearing memory requires owner confirmation.",
    };
  }
  if (input.tainted) {
    return {
      allowed: true,
      needsApproval: true,
      reason: input.shared
        ? "Shared memory write after outside content requires owner confirmation."
        : "Memory write after outside content requires owner confirmation.",
    };
  }
  return { allowed: true, needsApproval: false };
}

export interface SandboxMemorySyncGuardInput {
  readonly tainted: boolean;
  readonly previousContent: string;
  readonly nextContent: string;
}

export type SandboxMemorySyncGuardResult =
  | { readonly allow: true; readonly changed: boolean }
  | { readonly allow: false; readonly reason: "tainted_turn" };

export function guardSandboxMemorySync(input: SandboxMemorySyncGuardInput): SandboxMemorySyncGuardResult {
  const changed = input.previousContent !== input.nextContent;
  if (!changed) {
    return { allow: true, changed: false };
  }
  if (input.tainted) {
    return { allow: false, reason: "tainted_turn" };
  }
  return { allow: true, changed: true };
}
