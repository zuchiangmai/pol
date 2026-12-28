import { randomUUID } from "node:crypto";
import { defineDoc, defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import { arr, bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import { decide, refusalText } from "pi-roam-parts";
import { assertOwned, type DemosConnection, type DemosStatement, type SqliteWriteGate } from "./connection.ts";
import { formatChatDigest } from "./senders.ts";
import { type CardBatch, cardTarget, wrapUntrustedDataFence } from "./tool-gate.ts";

export type { SqliteWriteGate } from "./connection.ts";

export type DemosThreadState = "idle" | "running" | "waiting_input" | "failed" | "stopped";

export type DemosTriggerKind = "user" | "bot_message" | "routine" | "webhook" | "approval" | "approval_declined";

export type DemosDispatchStatus = "queued" | "submitted" | "completed" | "cancelled" | "failed";

export type DemosRunStatus = "active" | "completed" | "failed" | "stopped";

export const ROOM_DIGEST_MAX_CHARS = 24_000;

export type MessageBlock =
  | { readonly kind: "text"; readonly text: string; readonly interim?: boolean }
  | {
      readonly kind: "image";
      readonly artifactId: string;
      readonly name: string;
      readonly mime: string;
      readonly sizeBytes: number;
      readonly skipModel?: boolean;
    }
  | {
      readonly kind: "file";
      readonly artifactId: string;
      readonly name: string;
      readonly mime: string;
      readonly sizeBytes: number;
      readonly path?: string;
    }
  | {
      readonly kind: "thinking";
      readonly text: string;
    }
  | {
      readonly kind: "tool";
      readonly callId: string;
      readonly tool: string;
      readonly status: "pending" | "running" | "sleeping" | "waiting" | "done" | "error";
      readonly detail?: string;
      readonly failed?: boolean;
    }
  | {
      readonly kind: "steps";
      readonly steps: readonly {
        readonly callId: string;
        readonly tool: string;
        readonly summary?: string;
        readonly failed?: boolean;
      }[];
    }
  | {
      readonly kind: "artifact";
      readonly artifactId: string;
      readonly name: string;
      readonly version: number;
      readonly mime: string;
      readonly artifactKind: string;
      readonly description: string;
      readonly sizeBytes: number;
    }
  | {
      readonly kind: "question";
      readonly questionId: string;
      readonly prompt: string;
      readonly options?: readonly string[];
      readonly multiSelect?: boolean;
      readonly status: "pending" | "answered" | "expired";
      readonly answer?: string;
    }
  | {
      readonly kind: "device_work";
      readonly workId: string;
      readonly connector: string;
      readonly action: string;
      readonly summary: string;
      readonly payloadJson: string;
      readonly status: "pending" | "submitted" | "declined" | "expired" | "sign_failed";
      readonly errorReason?: string;
    }
  | {
      readonly kind: "card_feedback";
      readonly cardId?: string;
      readonly action?: string;
      readonly text: string;
    }
  | {
      readonly kind: "bot_message";
      readonly direction: "sent" | "received";
      readonly peerBotId: string;
      readonly peerOwnerId: string;
      readonly text: string;
    }
  | {
      readonly kind: "error";
      readonly summary: string;
      readonly details?: string;
      readonly reason?: string;
      readonly recovery?: "connection" | "model" | "plan";
      readonly retryMayHelp?: boolean;
      readonly errorKind?: string;
      readonly status?: number;
      readonly resetAt?: number;
    };

export interface DemosThreadEvent {
  readonly threadId: string;
  readonly eventSeq: number;
  readonly eventType: "message.created" | "message.updated" | "thread.updated";
  readonly messageSeq?: number;
  readonly messageId?: string;
  readonly message?: DemosThreadMessage;
  readonly payloadJson: string;
  readonly createdAt: number;
}

export interface DemosThreadMessage {
  readonly seq: number;
  readonly eventSeq: number;
  readonly messageId: string;
  readonly threadId: string;
  readonly role: "user" | "bot" | "system";
  readonly authorId?: string;
  readonly authorBotId?: string;
  readonly requestId?: string;
  readonly createdAt: number;
  readonly blocks: readonly MessageBlock[];
}

export interface DemosThreadMember {
  readonly threadId: string;
  readonly memberKind: "user" | "bot";
  readonly ownerId: string;
  readonly botId?: string;
  readonly displayName: string;
  readonly joinedAt: number;
}

export interface DemosThreadSummary {
  readonly threadId: string;
  readonly botId: string;
  readonly ownerId: string;
  readonly title: string;
  readonly isHome: boolean;
  readonly isGroup: boolean;
  readonly state: DemosThreadState;
  readonly tokens: number;
  readonly unread: number;
  readonly originKind?: string;
  readonly originRoutineId?: string;
  readonly originTriggerJson?: string;
  readonly originSettled: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosBotRecord {
  readonly ownerId: string;
  readonly botId: string;
  readonly displayName: string;
  readonly soul: string;
  readonly model?: string;
  readonly botOnly: boolean;
  readonly promotedFromOwnerId?: string;
  readonly promotedFromBotId?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosContextRecord {
  readonly threadId: string;
  readonly ownerId: string;
  readonly botId: string;
  readonly conversationId: number;
  readonly askerId: string;
  readonly lastSeenSeq: number;
  readonly updatedAt: number;
}

export interface DemosDispatchPayload {
  readonly text?: string;
  readonly soul?: string;
  readonly whenBusy?: "steer" | "followUp";
  readonly senderHeader?: string;
  readonly from?: BotRef;
  readonly fromThreadId?: string;
  readonly chain?: readonly string[];
  readonly isReply?: boolean;
  readonly expectReply?: boolean;
  readonly grantRequestId?: string;
  readonly workId?: string;
  readonly workStatus?: "submitted" | "declined" | "sign_failed";
  readonly workSummary?: string;
  readonly workConnector?: string;
  readonly workAction?: string;
  readonly workOk?: boolean;
  readonly workResultText?: string;
  readonly artifactIds?: readonly string[];
  readonly cardFeedback?: string;
  readonly originKind?: string;
  readonly originRoutineId?: string;
  readonly originTriggerJson?: string;
}

export interface DemosDispatchRecord {
  readonly dispatchId: string;
  readonly requestId: string;
  readonly threadId: string;
  readonly ownerId: string;
  readonly botId: string;
  readonly askerId: string;
  readonly payerId: string;
  readonly triggerKind: DemosTriggerKind;
  readonly sourceSeq?: number;
  readonly payload: DemosDispatchPayload;
  readonly status: DemosDispatchStatus;
  readonly conversationId?: number;
  readonly runId?: string;
  readonly error?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosRunRecord {
  readonly runId: string;
  readonly conversationId: number;
  readonly threadId: string;
  readonly ownerId: string;
  readonly botId: string;
  readonly askerId: string;
  readonly payerId: string;
  readonly triggerKind: DemosTriggerKind;
  readonly dispatchId?: string;
  readonly piTaskId?: number;
  readonly firstEntryId?: number;
  readonly status: DemosRunStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ConversationScope {
  /** The Bot's conversation in the thread; for a subagent, that of the Bot it works for. */
  readonly conversationId: number;
  readonly isSubagent: boolean;
  readonly threadId: string;
  readonly ownerId: string;
  readonly askerId: string;
  readonly payerId?: string;
  readonly triggerKind?: DemosTriggerKind;
  /** Whether the person asking is the owner, or may act for them. Only then may the Bot use what is private to the owner. */
  readonly forOwner: boolean;
  readonly botId: string;
  /** Whether many people share this Bot: it has no memory of one person. */
  readonly botOnly: boolean;
  readonly isGroupThread: boolean;
}

/** Whether `askerId` may act for `ownerId`, someone else. */
export type ActsFor = (askerId: string, ownerId: string) => boolean;

export interface BotRef {
  readonly ownerId: string;
  readonly botId: string;
}

interface ReplyGrant {
  readonly grantId: number;
  readonly replyThreadId: string;
}

const MAIN_BOT = "demos";

const THREAD_UPGRADE_COLUMNS = {
  origin_kind: "TEXT",
  origin_routine_id: "TEXT",
  origin_trigger_json: "TEXT",
  origin_settled: "INTEGER NOT NULL DEFAULT 0",
  next_event_seq: "INTEGER NOT NULL DEFAULT 1",
} as const;

const MESSAGE_UPGRADE_COLUMNS = {
  event_seq: "INTEGER NOT NULL DEFAULT 0",
  request_fingerprint: "TEXT",
} as const;

const RUN_UPGRADE_COLUMNS = {
  pi_task_id: "INTEGER",
  first_entry_id: "INTEGER",
} as const;

const PRIVATE_MEMORY_TOOLS = new Set(["remember", "recall_memory", "codemode"]);

function shouldStripPrivateToolSummary(tool: string, summary?: unknown, detail?: unknown): boolean {
  if (PRIVATE_MEMORY_TOOLS.has(tool)) return true;
  if (tool === "read") {
    if (typeof summary === "string" && summary.includes("tool-result://")) return true;
    if (typeof detail === "string" && detail.includes("tool-result://")) return true;
  }
  return false;
}

interface RequestConflictError extends Error {
  readonly code: "conflict";
  readonly word: "conflict";
}

export function createRequestConflictError(message = "The requestId was already used with different arguments."): RequestConflictError {
  return Object.assign(new Error(message), {
    name: "ConflictError",
    code: "conflict" as const,
    word: "conflict" as const,
  });
}

function escapeSqlLike(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

function sanitizePrivateMemoryBlocks(blocks: readonly MessageBlock[]): readonly MessageBlock[] {
  let changed = false;
  const out = blocks.map((block): MessageBlock => {
    if (block.kind === "tool") {
      const raw = block as Record<string, unknown>;
      if (!shouldStripPrivateToolSummary(block.tool, raw.summary, block.detail)) return block;
      if (block.detail === undefined && !Object.hasOwn(raw, "summary")) return block;
      changed = true;
      const { detail: _removedDetail, summary: _removedSummary, ...rest } = raw;
      return rest as MessageBlock;
    }
    if (block.kind === "steps") {
      let stepsChanged = false;
      const nextSteps = block.steps.map((step) => {
        if (step.summary === undefined || !shouldStripPrivateToolSummary(step.tool, step.summary)) return step;
        stepsChanged = true;
        const { summary: _removed, ...rest } = step;
        return rest;
      });
      if (stepsChanged) {
        changed = true;
        return { ...block, steps: nextSteps };
      }
    }
    return block;
  });
  return changed ? out : blocks;
}

export function botKey(bot: BotRef): string {
  return `${bot.ownerId}:${bot.botId}`;
}

type BlockTest = (block: MessageBlock) => boolean;
const cardPredicates = new WeakMap<BlockTest, BlockTest>();
const isCard = (block: MessageBlock) => block.kind === "device_work" || block.kind === "question";

export function cardPredicate(predicate: (block: MessageBlock) => boolean): (block: MessageBlock) => boolean {
  const wrapped = (block: MessageBlock) => isCard(block) && predicate(block);
  cardPredicates.set(wrapped, predicate);
  return wrapped;
}

type ThreadVersion = { next_seq: number; next_event_seq: number };

type CardPrefix = {
  threadId: string;
  oldest: number | undefined;
  exhausted: boolean;
  version: ThreadVersion | undefined;
} & ({ batch: CardBatch; positions: Map<string, number> } | { batch: undefined; candidates: number[] });

function cardId(block: MessageBlock | undefined) {
  if (block?.kind === "device_work") return block.workId;
  if (block?.kind === "question") return block.questionId;
  return undefined;
}

function requireAppendClose(statement: DemosStatement): asserts statement is DemosStatement & { close(): void } {
  if (!("close" in statement) || typeof statement.close !== "function") throw new Error("StatementSync.close required");
}

function closeFailedAppend(statement: { close(): void }, error: unknown): never {
  try {
    statement.close();
  } catch (closeError) {
    throw new AggregateError([error, closeError], "Append and statement close failed", { cause: error });
  }
  throw error;
}

type CardKey = { kind: CardBatch["kind"]; id: string };

function blockKeys(blocks: readonly MessageBlock[]): CardKey[] | undefined {
  const keys: CardKey[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== "object" || typeof block.kind !== "string") return;
    if (block.kind !== "question" && block.kind !== "device_work") continue;
    const id = cardId(block);
    if (typeof id !== "string" || !id || id.includes("\0") || Buffer.from(id).toString() !== id) return;
    keys.push({ kind: block.kind, id });
  }
  return keys;
}

function encodedKeys(json: string) {
  let blocks;
  try {
    blocks = JSON.parse(json);
  } catch {
    return;
  }
  return Array.isArray(blocks) ? blockKeys(blocks) : undefined;
}

function sameKeys(before: CardKey[] | undefined, after: CardKey[] | undefined) {
  return (
    !!before && !!after && before.length === after.length && before.every((k, i) => k.kind === after[i]?.kind && k.id === after[i]?.id)
  );
}

const cardTables = [
  `CREATE TABLE demos_card_state (
    id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, cookie INTEGER,
    revision INTEGER NOT NULL, writing INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE demos_card_locations (
    thread_id TEXT NOT NULL, kind TEXT NOT NULL, card_id TEXT NOT NULL, seq INTEGER NOT NULL,
    PRIMARY KEY(thread_id, kind, card_id)
  ) STRICT, WITHOUT ROWID`,
  `CREATE TABLE demos_card_pending (
    thread_id TEXT NOT NULL, seq INTEGER NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(thread_id, seq)
  ) STRICT, WITHOUT ROWID`,
];

const markNew = `INSERT INTO demos_card_pending
  SELECT NEW.thread_id, NEW.seq, revision FROM demos_card_state WHERE id = 1
  ON CONFLICT DO NOTHING;`;
const markOld = `INSERT INTO demos_card_pending VALUES (OLD.thread_id, OLD.seq, -1) ON CONFLICT DO NOTHING;`;
const advanceCards = "UPDATE demos_card_state SET revision = revision + 1 WHERE id = 1;";

// REPLACE can delete a different row without invoking its DELETE trigger.
function markDisplaced(event: "INSERT" | "UPDATE") {
  const conflicts = [
    "rowid = NEW.rowid",
    "message_id = NEW.message_id",
    "thread_id = NEW.thread_id AND sender_key = NEW.sender_key AND request_id = NEW.request_id",
  ];
  return `CREATE TRIGGER demos_card_before_${event.toLowerCase()} BEFORE ${event} ON demos_messages BEGIN
    ${conflicts
      .map(
        (condition) => `INSERT INTO demos_card_pending
      SELECT thread_id, seq, -1 FROM demos_messages WHERE ${condition}
      AND (thread_id <> NEW.thread_id OR seq <> NEW.seq) ON CONFLICT DO NOTHING;`,
      )
      .join("\n")}
  END`;
}

const cardSchema = [
  ...cardTables,
  `CREATE TRIGGER demos_card_metadata BEFORE UPDATE OF version, cookie ON demos_card_state
    WHEN OLD.cookie IS NOT NULL OR NEW.version <> OLD.version BEGIN DELETE FROM demos_card_state; END`,
  markDisplaced("INSERT"),
  markDisplaced("UPDATE"),
  `CREATE TRIGGER demos_card_insert AFTER INSERT ON demos_messages BEGIN ${advanceCards} ${markNew} END`,
  `CREATE TRIGGER demos_card_delete AFTER DELETE ON demos_messages BEGIN ${advanceCards} ${markOld} END`,
  `CREATE TRIGGER demos_card_update AFTER UPDATE ON demos_messages BEGIN
    ${advanceCards}
    INSERT INTO demos_card_pending SELECT OLD.thread_id, OLD.seq, -1
      WHERE OLD.thread_id <> NEW.thread_id OR OLD.seq <> NEW.seq ON CONFLICT DO NOTHING;
    ${markNew}
  END`,
  ...["INSERT", "UPDATE"].map(
    (event) => `CREATE TRIGGER demos_card_location_${event.toLowerCase()} BEFORE ${event} ON demos_card_locations
    WHEN (SELECT writing FROM demos_card_state WHERE id = 1) = 0 BEGIN DELETE FROM demos_card_state; END`,
  ),
  ...["DELETE", "UPDATE"].map(
    (event) => `CREATE TRIGGER demos_card_pending_${event.toLowerCase()} BEFORE ${event} ON demos_card_pending
    WHEN (SELECT writing FROM demos_card_state WHERE id = 1) = 0 BEGIN DELETE FROM demos_card_state; END`,
  ),
];

class CardLocations {
  readonly #db: DemosConnection;
  readonly #schema: DemosStatement;
  readonly #tempSchema: DemosStatement;
  readonly #state: DemosStatement;
  readonly #start: DemosStatement;
  readonly #finish: DemosStatement;

  #validatedCookie: number | undefined;
  #validatedGeneration: object | undefined;

  static open(db: DemosConnection) {
    const objects = db.prepare("SELECT sql FROM main.sqlite_schema WHERE name GLOB 'demos_card_*'").all();
    if (objects.length) {
      const definitions = new Set(objects.map((row) => row.sql));
      if (objects.length !== cardSchema.length || !cardSchema.every((sql) => definitions.has(sql))) return;
    } else {
      db.begin("demos_card_schema");
      try {
        for (const sql of cardSchema) db.exec(sql);
        db.exec("INSERT INTO demos_card_state VALUES (1, 1, NULL, 0, 0);");
        db.release("demos_card_schema");
      } catch (error) {
        db.cancel("demos_card_schema");
        throw error;
      }
    }
    return new CardLocations(db);
  }

  private constructor(db: DemosConnection) {
    this.#db = db;
    this.#schema = db.prepare("PRAGMA main.schema_version");
    this.#tempSchema = db.prepare("PRAGMA temp.schema_version");
    this.#state = db.prepare("SELECT cookie, revision FROM main.demos_card_state WHERE id = 1 AND version = 1 AND writing = 0");
    this.#start = db.prepare("UPDATE main.demos_card_state SET writing = 1 WHERE id = 1");
    this.#finish = db.prepare("UPDATE main.demos_card_state SET writing = 0 WHERE id = 1");
  }

  revision(initialize = false) {
    if (!this.#db.isTransaction || this.#tempSchema.get()?.schema_version !== 0) return;
    const cookie = this.#schema.get()?.schema_version;
    if (typeof cookie !== "number") return;
    if (cookie !== this.#validatedCookie || this.#validatedGeneration !== this.#db.schemaGeneration) {
      const definitions = new Set(
        this.#db
          .prepare(
            "SELECT sql FROM main.sqlite_schema WHERE name GLOB 'demos_card_*' OR (type = 'trigger' AND tbl_name = 'demos_messages')",
          )
          .all()
          .map((row) => row.sql),
      );
      if (definitions.size !== cardSchema.length || !cardSchema.every((sql) => definitions.has(sql))) return;
      this.#validatedCookie = cookie;
      this.#validatedGeneration = this.#db.schemaGeneration;
    }
    const state = this.#state.get();
    if (!state || typeof state.revision !== "number") return;
    // Pin the schema after all stores have initialized, before publishing the first position.
    if (state.cookie === null) {
      if (!initialize) {
        if (this.#db.prepare("SELECT 1 FROM main.demos_card_locations LIMIT 1").get()) return;
        return state.revision;
      }
      const pinned = this.#db
        .prepare(
          "UPDATE main.demos_card_state SET cookie = ? WHERE id = 1 AND cookie IS NULL AND NOT EXISTS (SELECT 1 FROM main.demos_card_locations LIMIT 1)",
        )
        .run(cookie);
      if (pinned.changes !== 1) return;
    } else if (state.cookie !== cookie) return;
    return state.revision;
  }

  find(threadId: string, key: CardKey) {
    const row = this.#db
      .prepare(`SELECT l.seq FROM main.demos_card_locations l
      WHERE l.thread_id = ? AND l.kind = ? AND l.card_id = ?
        AND NOT EXISTS (SELECT 1 FROM main.demos_card_pending p WHERE p.thread_id = l.thread_id AND p.seq >= l.seq)`)
      .get(threadId, key.kind, key.id);
    return typeof row?.seq === "number" ? row.seq : undefined;
  }

  verify(threadId: string, seq: number, appendKeys?: CardKey[]) {
    const revision = this.revision(appendKeys !== undefined);
    if (revision === undefined) return;
    if (appendKeys?.length) {
      const last = this.#db.prepare("SELECT seq FROM demos_messages WHERE thread_id = ? ORDER BY seq DESC LIMIT 1").get(threadId);
      if (last?.seq !== seq) return;
    }
    this.#start.run();
    // A pre-existing mark has an older revision. Never clear it on a later state change.
    const clear = this.#db.prepare("DELETE FROM main.demos_card_pending WHERE thread_id = ? AND seq = ? AND revision = ?");
    requireAppendClose(clear);
    let cleared;
    try {
      cleared = clear.run(threadId, seq, revision);
    } catch (error) {
      closeFailedAppend(clear, error);
    }
    clear.close();
    if (cleared.changes === 1 && appendKeys?.length) {
      const put = this.#db.prepare(`INSERT INTO main.demos_card_locations VALUES (?, ?, ?, ?)
        ON CONFLICT(thread_id, kind, card_id) DO UPDATE SET seq = excluded.seq`);
      requireAppendClose(put);
      try {
        for (const key of appendKeys) put.run(threadId, key.kind, key.id, seq);
      } catch (error) {
        closeFailedAppend(put, error);
      }
      put.close();
    }
    this.#finish.run();
    return revision;
  }
}

type CardProgress = {
  readonly generation: object;
  batch: CardBatch | undefined;
  threads: Map<string, CardPrefix>;
  count: number;
  revision: number;
};

function rememberCard(group: CardProgress, prefix: CardPrefix & { batch: CardBatch }, key: string, seq: number) {
  if (prefix.positions.has(key)) return;
  if (group.count === 50) {
    group.threads.clear();
    group.threads.set(prefix.threadId, prefix);
    group.count = prefix.positions.size;
  }
  if (group.count === 50) throw new Error("Invalid card batch size");
  prefix.positions.set(key, seq);
  group.count++;
}

type CardSearch = {
  prefix: CardPrefix;
  group: CardProgress;
  before: ThreadVersion;
  id: string | undefined;
  direct: number | undefined;
};

export class CollabStore {
  readonly #db: DemosConnection;
  readonly #actsFor: ActsFor;
  readonly #writeGate: SqliteWriteGate | undefined;
  readonly #listeners = new Map<string, Set<(msg: DemosThreadMessage) => void>>();
  readonly #eventListeners = new Map<string, Set<(event: DemosThreadEvent) => void>>();
  #txDepth = 0;
  readonly #locations: CardLocations | undefined;
  #progress: CardProgress | undefined;
  #searching = false;

  constructor(db: DemosConnection, actsFor: ActsFor = () => false, writeGate?: SqliteWriteGate) {
    assertOwned(db, writeGate);
    this.#db = db;
    this.#actsFor = actsFor;
    this.#writeGate = writeGate;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS demos_bots (
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        soul TEXT NOT NULL DEFAULT '',
        model TEXT,
        bot_only INTEGER NOT NULL DEFAULT 0,
        promoted_from_owner_id TEXT,
        promoted_from_bot_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, bot_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_threads (
        thread_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        primary_bot_id TEXT NOT NULL,
        title TEXT NOT NULL,
        is_home INTEGER NOT NULL DEFAULT 0,
        is_group INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'idle',
        tokens INTEGER NOT NULL DEFAULT 0,
        unread INTEGER NOT NULL DEFAULT 0,
        next_seq INTEGER NOT NULL DEFAULT 1,
        next_event_seq INTEGER NOT NULL DEFAULT 1,
        origin_kind TEXT,
        origin_routine_id TEXT,
        origin_trigger_json TEXT,
        origin_settled INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_demos_threads_owner_bot
        ON demos_threads (owner_id, primary_bot_id, is_home, updated_at DESC);
      CREATE TABLE IF NOT EXISTS demos_thread_members (
        thread_id TEXT NOT NULL,
        member_key TEXT NOT NULL,
        member_kind TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        bot_id TEXT,
        display_name TEXT NOT NULL,
        joined_at INTEGER NOT NULL,
        PRIMARY KEY (thread_id, member_key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_messages (
        thread_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_seq INTEGER NOT NULL DEFAULT 0,
        message_id TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL,
        author_id TEXT,
        author_bot_id TEXT,
        sender_key TEXT NOT NULL,
        request_id TEXT,
        request_fingerprint TEXT,
        blocks_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (thread_id, seq),
        UNIQUE (thread_id, sender_key, request_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_contexts (
        thread_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        conversation_id INTEGER NOT NULL UNIQUE,
        asker_id TEXT NOT NULL,
        last_seen_seq INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (thread_id, owner_id, bot_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_subagents (
        conversation_id INTEGER PRIMARY KEY,
        parent_conversation_id INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_exchange_chains (
        conversation_id INTEGER PRIMARY KEY,
        chain_json TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_reply_grants (
        grant_id INTEGER PRIMARY KEY AUTOINCREMENT,
        holder_conversation_id INTEGER NOT NULL,
        from_bot_key TEXT NOT NULL,
        reply_thread_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        spent_by TEXT,
        UNIQUE (holder_conversation_id, request_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_dispatches (
        dispatch_id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        asker_id TEXT NOT NULL,
        payer_id TEXT NOT NULL,
        trigger_kind TEXT NOT NULL,
        source_seq INTEGER,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        conversation_id INTEGER,
        run_id TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (thread_id, owner_id, bot_id, request_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_demos_dispatches_status
        ON demos_dispatches (status, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_demos_dispatches_target_status
        ON demos_dispatches (thread_id, owner_id, bot_id, status, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_demos_dispatches_request
        ON demos_dispatches (thread_id, request_id);
      CREATE TABLE IF NOT EXISTS demos_runs (
        run_id TEXT PRIMARY KEY,
        conversation_id INTEGER NOT NULL,
        thread_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        asker_id TEXT NOT NULL,
        payer_id TEXT NOT NULL,
        trigger_kind TEXT NOT NULL,
        dispatch_id TEXT,
        pi_task_id INTEGER,
        first_entry_id INTEGER,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_demos_runs_conv_status
        ON demos_runs (conversation_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_demos_runs_target_status
        ON demos_runs (thread_id, owner_id, bot_id, status, created_at DESC);
      CREATE TABLE IF NOT EXISTS demos_thread_events (
        thread_id TEXT NOT NULL,
        event_seq INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        message_seq INTEGER,
        message_id TEXT,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (thread_id, event_seq)
      ) STRICT;
    `);
    this.#upgradeSchema();
    this.#locations = CardLocations.open(db);
  }

  #upgradeSchema(): void {
    const threadCols = this.#db.prepare("PRAGMA table_info(demos_threads)").all() as { name: string }[];
    let addedNextEventSeq = false;
    for (const [col, def] of Object.entries(THREAD_UPGRADE_COLUMNS)) {
      if (!threadCols.some((c) => c.name === col)) {
        this.#db.exec(`ALTER TABLE demos_threads ADD COLUMN ${col} ${def}`);
        if (col === "next_event_seq") addedNextEventSeq = true;
      }
    }
    if (addedNextEventSeq) {
      this.#db.exec("UPDATE demos_threads SET next_event_seq = MAX(next_seq, next_event_seq)");
    }
    const msgCols = this.#db.prepare("PRAGMA table_info(demos_messages)").all() as { name: string }[];
    let addedEventSeq = false;
    for (const [col, def] of Object.entries(MESSAGE_UPGRADE_COLUMNS)) {
      if (!msgCols.some((c) => c.name === col)) {
        this.#db.exec(`ALTER TABLE demos_messages ADD COLUMN ${col} ${def}`);
        if (col === "event_seq") addedEventSeq = true;
      }
    }
    if (addedEventSeq) {
      this.#db.exec("UPDATE demos_messages SET event_seq = seq WHERE event_seq = 0");
    }
    const runCols = this.#db.prepare("PRAGMA table_info(demos_runs)").all() as { name: string }[];
    for (const [col, def] of Object.entries(RUN_UPGRADE_COLUMNS)) {
      if (!runCols.some((c) => c.name === col)) {
        this.#db.exec(`ALTER TABLE demos_runs ADD COLUMN ${col} ${def}`);
      }
    }
  }

  async runSerializedWrite<T>(work: () => T): Promise<T> {
    const execute = () => {
      this.#progress = undefined;
      this.#txDepth += 1;
      const sp = `demos_collab_tx_${this.#txDepth}`;
      try {
        this.#db.begin(sp);
        try {
          const result = this.#db.runSync(work);
          this.#db.release(sp);
          return result;
        } catch (err) {
          this.#db.cancel(sp);
          throw err;
        }
      } finally {
        this.#txDepth -= 1;
        this.#progress = undefined;
      }
    };
    return this.#writeGate ? this.#writeGate(execute) : execute();
  }

  #emitNotification(threadId: string, msg: DemosThreadMessage, event?: DemosThreadEvent): void {
    this.#db.notify({
      message: () => {
        if (this.#listeners.has(threadId)) this.#notifyListeners(threadId, event ? JSON.parse(event.payloadJson) : msg);
      },
      event: () => {
        if (event && this.#eventListeners.has(threadId)) this.#notifyEventListeners({ ...event, message: JSON.parse(event.payloadJson) });
      },
    });
  }

  ensureBot(opts: {
    ownerId: string;
    botId: string;
    displayName?: string;
    soul?: string;
    model?: string;
    botOnly?: boolean;
    promotedFromOwnerId?: string;
    promotedFromBotId?: string;
    now?: number;
  }): DemosBotRecord {
    const existing = this.getBot(opts.ownerId, opts.botId);
    const now = opts.now ?? Date.now();
    if (!existing) {
      this.#db
        .prepare(
          `INSERT INTO demos_bots (owner_id, bot_id, display_name, soul, model, bot_only, promoted_from_owner_id, promoted_from_bot_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          opts.ownerId,
          opts.botId,
          opts.displayName?.trim() || opts.botId,
          opts.soul ?? "",
          opts.model ?? null,
          opts.botOnly ? 1 : 0,
          opts.promotedFromOwnerId ?? null,
          opts.promotedFromBotId ?? null,
          now,
          now,
        );
    } else if (opts.soul !== undefined || opts.displayName !== undefined || opts.model !== undefined || opts.botOnly !== undefined) {
      this.#db
        .prepare(
          `UPDATE demos_bots
           SET display_name = ?, soul = ?, model = ?, bot_only = ?, updated_at = ?
           WHERE owner_id = ? AND bot_id = ?`,
        )
        .run(
          opts.displayName?.trim() || existing.displayName,
          opts.soul !== undefined ? opts.soul : existing.soul,
          opts.model !== undefined ? opts.model : (existing.model ?? null),
          opts.botOnly !== undefined ? (opts.botOnly ? 1 : 0) : existing.botOnly ? 1 : 0,
          now,
          opts.ownerId,
          opts.botId,
        );
    }
    const loaded = this.getBot(opts.ownerId, opts.botId);
    if (!loaded) throw new Error(`Failed to persist bot ${opts.ownerId}:${opts.botId}`);
    return loaded;
  }

  getBot(ownerId: string, botId: string): DemosBotRecord | undefined {
    const r = this.#db.prepare("SELECT * FROM demos_bots WHERE owner_id = ? AND bot_id = ?").get(ownerId, botId) as
      | Record<string, unknown>
      | undefined;
    return r ? mapBotRow(r) : undefined;
  }

  listBots(ownerId: string): DemosBotRecord[] {
    const rows = this.#db.prepare("SELECT * FROM demos_bots WHERE owner_id = ? ORDER BY updated_at DESC").all(ownerId) as Record<
      string,
      unknown
    >[];
    if (rows.length === 0) {
      return [this.ensureBot({ ownerId, botId: "demos", displayName: "Demos" })];
    }
    return rows.map(mapBotRow);
  }

  removeBot(ownerId: string, botId: string): boolean {
    const clean = botId.trim();
    if (!clean || clean === MAIN_BOT) return false;
    const res = this.#db.prepare("DELETE FROM demos_bots WHERE owner_id = ? AND bot_id = ?").run(ownerId, clean);
    return Number(res.changes) > 0;
  }

  createThread(opts: {
    threadId?: string;
    ownerId: string;
    botId: string;
    title?: string;
    isHome?: boolean;
    isGroup?: boolean;
    members?: readonly { memberKind: "user" | "bot"; ownerId: string; botId?: string; displayName?: string }[];
    originKind?: string;
    originRoutineId?: string;
    originTriggerJson?: string;
    originSettled?: boolean;
    now?: number;
  }): DemosThreadSummary {
    const now = opts.now ?? Date.now();
    this.ensureBot({ ownerId: opts.ownerId, botId: opts.botId, now });
    if (opts.isHome) {
      const existingHome = this.#db
        .prepare("SELECT * FROM demos_threads WHERE owner_id = ? AND primary_bot_id = ? AND is_home = 1 LIMIT 1")
        .get(opts.ownerId, opts.botId) as Record<string, unknown> | undefined;
      if (existingHome) return mapThreadRow(existingHome);
    }
    const threadId = opts.threadId?.trim() || `thr_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const existingById = this.getThread(threadId);
    if (existingById) return existingById;

    const isGroup = opts.isGroup === true || (opts.members?.filter((m) => m.memberKind === "bot").length ?? 0) > 1;
    this.#db
      .prepare(
        `INSERT INTO demos_threads (
           thread_id, owner_id, primary_bot_id, title, is_home, is_group, state, tokens, unread,
           next_seq, next_event_seq, origin_kind, origin_routine_id, origin_trigger_json, origin_settled, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, 'idle', 0, 0, 1, 1, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        threadId,
        opts.ownerId,
        opts.botId,
        opts.title?.trim() || (opts.isHome ? `${opts.botId}` : "Conversation"),
        opts.isHome ? 1 : 0,
        isGroup ? 1 : 0,
        opts.originKind ?? null,
        opts.originRoutineId ?? null,
        opts.originTriggerJson ?? null,
        opts.originSettled ? 1 : 0,
        now,
        now,
      );

    this.addThreadMember({
      threadId,
      memberKind: "user",
      ownerId: opts.ownerId,
      displayName: opts.ownerId,
      now,
    });
    this.addThreadMember({
      threadId,
      memberKind: "bot",
      ownerId: opts.ownerId,
      botId: opts.botId,
      displayName: opts.botId,
      now,
    });
    if (opts.members) {
      for (const m of opts.members) {
        this.addThreadMember({
          threadId,
          memberKind: m.memberKind,
          ownerId: m.ownerId,
          ...(m.botId !== undefined ? { botId: m.botId } : {}),
          ...(m.displayName !== undefined ? { displayName: m.displayName } : {}),
          now,
        });
      }
    }
    const created = this.getThread(threadId);
    if (!created) throw new Error(`Failed to load thread ${threadId}`);
    return created;
  }

  addThreadMember(opts: {
    threadId: string;
    memberKind: "user" | "bot";
    ownerId: string;
    botId?: string;
    displayName?: string;
    now?: number;
  }): void {
    const now = opts.now ?? Date.now();
    if (opts.memberKind === "bot" && opts.botId) {
      this.ensureBot({ ownerId: opts.ownerId, botId: opts.botId, now });
    }
    const key = opts.memberKind === "bot" ? `bot:${opts.ownerId}:${opts.botId ?? "demos"}` : `user:${opts.ownerId}`;
    this.#db
      .prepare(
        `INSERT INTO demos_thread_members (thread_id, member_key, member_kind, owner_id, bot_id, display_name, joined_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id, member_key) DO NOTHING`,
      )
      .run(
        opts.threadId,
        key,
        opts.memberKind,
        opts.ownerId,
        opts.botId ?? null,
        opts.displayName?.trim() || opts.botId || opts.ownerId,
        now,
      );
    const botCount = this.#db
      .prepare("SELECT COUNT(*) AS cnt FROM demos_thread_members WHERE thread_id = ? AND member_kind = 'bot'")
      .get(opts.threadId) as { cnt: number };
    const userCount = this.#db
      .prepare("SELECT COUNT(*) AS cnt FROM demos_thread_members WHERE thread_id = ? AND member_kind = 'user'")
      .get(opts.threadId) as { cnt: number };
    if (Number(botCount.cnt) > 1 || Number(userCount.cnt) > 1) {
      this.#db.prepare("UPDATE demos_threads SET is_group = 1 WHERE thread_id = ?").run(opts.threadId);
    }
  }

  isForOwner(askerId: string, ownerId: string): boolean {
    return askerId === ownerId || this.#actsFor(askerId, ownerId);
  }

  /** Whether this owner, or a Bot of theirs, is in the thread. */
  isInThread(threadId: string, ownerId: string): boolean {
    return (
      this.#db.prepare("SELECT 1 FROM demos_thread_members WHERE thread_id = ? AND owner_id = ? LIMIT 1").get(threadId, ownerId) !==
      undefined
    );
  }

  listThreadMembers(threadId: string): DemosThreadMember[] {
    const rows = this.#db.prepare("SELECT * FROM demos_thread_members WHERE thread_id = ? ORDER BY joined_at ASC").all(threadId) as Record<
      string,
      unknown
    >[];
    return rows.map((r) => ({
      threadId: String(r.thread_id),
      memberKind: r.member_kind === "bot" ? "bot" : "user",
      ownerId: String(r.owner_id),
      ...(typeof r.bot_id === "string" ? { botId: r.bot_id } : {}),
      displayName: String(r.display_name),
      joinedAt: Number(r.joined_at),
    }));
  }

  getThread(threadId: string): DemosThreadSummary | undefined {
    const r = this.#db.prepare("SELECT * FROM demos_threads WHERE thread_id = ?").get(threadId) as Record<string, unknown> | undefined;
    return r ? mapThreadRow(r) : undefined;
  }

  findHomeThread(ownerId: string, botId: string): DemosThreadSummary | undefined {
    const r = this.#db
      .prepare("SELECT * FROM demos_threads WHERE owner_id = ? AND primary_bot_id = ? AND is_home = 1 LIMIT 1")
      .get(ownerId, botId) as Record<string, unknown> | undefined;
    return r ? mapThreadRow(r) : undefined;
  }

  listThreads(ownerId: string, botId?: string, limit = 50): DemosThreadSummary[] {
    const clamped = Math.max(1, Math.min(200, limit));
    const rows = (
      botId
        ? this.#db
            .prepare(
              `SELECT DISTINCT t.* FROM demos_threads t
               LEFT JOIN demos_thread_members m ON m.thread_id = t.thread_id
               WHERE (t.owner_id = ? AND t.primary_bot_id = ?)
                  OR (m.owner_id = ? AND m.bot_id = ?)
               ORDER BY t.updated_at DESC LIMIT ?`,
            )
            .all(ownerId, botId, ownerId, botId, clamped)
        : this.#db
            .prepare(
              `SELECT DISTINCT t.* FROM demos_threads t
               LEFT JOIN demos_thread_members m ON m.thread_id = t.thread_id
               WHERE t.owner_id = ? OR m.owner_id = ?
               ORDER BY t.updated_at DESC LIMIT ?`,
            )
            .all(ownerId, ownerId, clamped)
    ) as Record<string, unknown>[];
    return rows.map(mapThreadRow);
  }

  updateThreadMeta(
    threadId: string,
    patch: {
      state?: DemosThreadState;
      tokens?: number;
      unreadDelta?: number;
      clearUnread?: boolean;
      title?: string;
      originKind?: string | null;
      originRoutineId?: string | null;
      originTriggerJson?: string | null;
      originSettled?: boolean;
    },
  ): void {
    const cur = this.getThread(threadId);
    if (!cur) return;
    const nextState = patch.state ?? cur.state;
    const nextTokens = patch.tokens ?? cur.tokens;
    const nextUnread = patch.clearUnread ? 0 : Math.max(0, cur.unread + (patch.unreadDelta ?? 0));
    const nextTitle = patch.title?.trim() || cur.title;
    const nextOriginKind = patch.originKind === undefined ? (cur.originKind ?? null) : patch.originKind;
    const nextOriginRoutineId = patch.originRoutineId === undefined ? (cur.originRoutineId ?? null) : patch.originRoutineId;
    const nextOriginTriggerJson = patch.originTriggerJson === undefined ? (cur.originTriggerJson ?? null) : patch.originTriggerJson;
    const nextOriginSettled = patch.originSettled === undefined ? (cur.originSettled ? 1 : 0) : patch.originSettled ? 1 : 0;
    this.#db
      .prepare(
        `UPDATE demos_threads
         SET state = ?, tokens = ?, unread = ?, title = ?,
             origin_kind = ?, origin_routine_id = ?, origin_trigger_json = ?, origin_settled = ?,
             updated_at = ?
         WHERE thread_id = ?`,
      )
      .run(
        nextState,
        nextTokens,
        nextUnread,
        nextTitle,
        nextOriginKind,
        nextOriginRoutineId,
        nextOriginTriggerJson,
        nextOriginSettled,
        Date.now(),
        threadId,
      );
  }

  setThreadOrigin(
    threadId: string,
    origin: {
      readonly kind?: string | null;
      readonly routineId?: string | null;
      readonly triggerJson?: string | null;
      readonly settled?: boolean;
    },
    now = Date.now(),
  ): void {
    const cur = this.getThread(threadId);
    if (!cur) return;
    const nextOriginKind = origin.kind === undefined ? (cur.originKind ?? null) : origin.kind;
    const nextOriginRoutineId = origin.routineId === undefined ? (cur.originRoutineId ?? null) : origin.routineId;
    const nextOriginTriggerJson = origin.triggerJson === undefined ? (cur.originTriggerJson ?? null) : origin.triggerJson;
    const nextOriginSettled = origin.settled === undefined ? 0 : origin.settled ? 1 : 0;
    this.#db
      .prepare(
        `UPDATE demos_threads
         SET origin_kind = ?, origin_routine_id = ?, origin_trigger_json = ?, origin_settled = ?, updated_at = ?
         WHERE thread_id = ?`,
      )
      .run(nextOriginKind, nextOriginRoutineId, nextOriginTriggerJson, nextOriginSettled, now, threadId);
  }

  markThreadOriginSettled(threadId: string, settled: boolean, now = Date.now()): void {
    this.#db
      .prepare(
        `UPDATE demos_threads
         SET origin_settled = ?, updated_at = ?
         WHERE thread_id = ?
           AND (origin_kind IS NOT NULL OR origin_routine_id IS NOT NULL OR origin_trigger_json IS NOT NULL)`,
      )
      .run(settled ? 1 : 0, now, threadId);
  }

  findMessageByRequest(
    threadId: string,
    opts: { readonly authorId?: string; readonly authorBotId?: string; readonly requestId: string },
  ): { readonly message: DemosThreadMessage; readonly requestFingerprint?: string } | undefined {
    const reqId = opts.requestId.trim();
    if (!reqId) return undefined;
    const senderKey = opts.authorBotId ? `bot:${opts.authorId ?? ""}:${opts.authorBotId}` : `user:${opts.authorId ?? "system"}`;
    const existing = this.#db
      .prepare("SELECT * FROM demos_messages WHERE thread_id = ? AND sender_key = ? AND request_id = ?")
      .get(threadId, senderKey, reqId) as Record<string, unknown> | undefined;
    if (!existing) return undefined;
    return {
      message: mapMessageRow(existing),
      ...(typeof existing.request_fingerprint === "string" ? { requestFingerprint: existing.request_fingerprint } : {}),
    };
  }

  appendMessage(opts: {
    threadId: string;
    role: "user" | "bot" | "system";
    authorId?: string;
    authorBotId?: string;
    requestId?: string;
    requestFingerprint?: string;
    blocks: readonly MessageBlock[];
    now?: number;
  }): { message: DemosThreadMessage; duplicate: boolean } {
    const senderKey = opts.authorBotId ? `bot:${opts.authorId ?? ""}:${opts.authorBotId}` : `user:${opts.authorId ?? "system"}`;
    const reqId = opts.requestId?.trim() || null;
    if (reqId) {
      const existing = this.#db
        .prepare("SELECT * FROM demos_messages WHERE thread_id = ? AND sender_key = ? AND request_id = ?")
        .get(opts.threadId, senderKey, reqId) as Record<string, unknown> | undefined;
      if (existing) {
        const existingFp = typeof existing.request_fingerprint === "string" ? existing.request_fingerprint : undefined;
        if (opts.requestFingerprint !== undefined && existingFp !== undefined) {
          if (opts.requestFingerprint !== existingFp) {
            throw createRequestConflictError();
          }
        } else if (JSON.stringify(opts.blocks) !== String(existing.blocks_json ?? "[]")) {
          throw createRequestConflictError();
        }
        return { message: mapMessageRow(existing), duplicate: true };
      }
    }
    const now = opts.now ?? Date.now();
    this.#db.begin("demos_append_msg");
    let created: DemosThreadMessage;
    try {
      let threadRow;
      const readThread = this.#db.prepare("SELECT next_seq, next_event_seq, title FROM demos_threads WHERE thread_id = ?");
      requireAppendClose(readThread);
      try {
        threadRow = readThread.get(opts.threadId) as { next_seq: number; next_event_seq: number; title: string } | undefined;
      } catch (error) {
        closeFailedAppend(readThread, error);
      }
      readThread.close();
      if (!threadRow) throw new Error(`Thread ${opts.threadId} not found.`);
      const seq = Number(threadRow.next_seq);
      const eventSeq = Math.max(seq, Number(threadRow.next_event_seq || seq));
      const messageId = `msg_${opts.threadId}_${seq}`;
      const blocksJson = this.#db.execute(() => JSON.stringify(opts.blocks));
      const insertMessage =
        this.#db.prepare(`INSERT INTO demos_messages (thread_id, seq, event_seq, message_id, role, author_id, author_bot_id, sender_key, request_id, request_fingerprint, blocks_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      requireAppendClose(insertMessage);
      try {
        insertMessage.run(
          opts.threadId,
          seq,
          eventSeq,
          messageId,
          opts.role,
          opts.authorId ?? null,
          opts.authorBotId ?? null,
          senderKey,
          reqId,
          opts.requestFingerprint ?? null,
          blocksJson,
          now,
        );
      } catch (error) {
        closeFailedAppend(insertMessage, error);
      }
      insertMessage.close();
      const keys = encodedKeys(blocksJson);
      if (keys) this.#locations?.verify(opts.threadId, seq, keys);
      let nextTitle = threadRow.title;
      if (seq === 1 && opts.role === "user") {
        const firstText = opts.blocks.find((b): b is Extract<MessageBlock, { kind: "text" }> => b.kind === "text")?.text;
        if (firstText?.trim() && (nextTitle === "Conversation" || nextTitle === "demos")) {
          nextTitle = firstText.trim().slice(0, 64);
        }
      }
      const advanceThread = this.#db.prepare(
        "UPDATE demos_threads SET next_seq = ?, next_event_seq = ?, title = ?, updated_at = ? WHERE thread_id = ?",
      );
      requireAppendClose(advanceThread);
      try {
        advanceThread.run(seq + 1, eventSeq + 1, nextTitle, now, opts.threadId);
      } catch (error) {
        closeFailedAppend(advanceThread, error);
      }
      advanceThread.close();
      created = {
        seq,
        eventSeq,
        messageId,
        threadId: opts.threadId,
        role: opts.role,
        ...(opts.authorId !== undefined ? { authorId: opts.authorId } : {}),
        ...(opts.authorBotId !== undefined ? { authorBotId: opts.authorBotId } : {}),
        ...(reqId ? { requestId: reqId } : {}),
        createdAt: now,
        blocks: JSON.parse(blocksJson),
      };
      const payloadJson = this.#db.execute(() => JSON.stringify(created));
      const insertEvent =
        this.#db.prepare(`INSERT OR REPLACE INTO demos_thread_events (thread_id, event_seq, event_type, message_seq, message_id, payload_json, created_at)
           VALUES (?, ?, 'message.created', ?, ?, ?, ?)`);
      requireAppendClose(insertEvent);
      try {
        insertEvent.run(opts.threadId, eventSeq, seq, messageId, payloadJson, now);
      } catch (error) {
        closeFailedAppend(insertEvent, error);
      }
      insertEvent.close();
      this.#db.release("demos_append_msg");
      const createdEvent: DemosThreadEvent = {
        threadId: opts.threadId,
        eventSeq,
        eventType: "message.created",
        messageSeq: seq,
        messageId,
        message: created,
        payloadJson,
        createdAt: now,
      };
      this.#emitNotification(opts.threadId, created, createdEvent);
      return { message: created, duplicate: false };
    } catch (err) {
      this.#db.cancel("demos_append_msg");
      throw err;
    }
  }

  #threadVersion(threadId: string): ThreadVersion | undefined {
    return this.#db.prepare("SELECT next_seq, next_event_seq FROM demos_threads WHERE thread_id = ?").get(threadId) as
      | ThreadVersion
      | undefined;
  }

  #beginCardSearch(threadId: string, predicate: BlockTest, nested: boolean) {
    this.#db.requireAccess();
    const last = this.#progress;
    this.#progress = undefined;
    const source = cardPredicates.get(predicate);
    if (!source || nested || this.#txDepth > 1 || !this.#db.isTransaction) return;
    const target = cardTarget(source);
    if (!target && this.#txDepth !== 1) return;
    const batch = target?.batch;
    const before = this.#threadVersion(threadId);
    if (!before) return;
    const revision = this.#locations?.revision();
    const reusable = this.#txDepth === 1 && revision !== undefined && (!target || !!batch);
    const group: CardProgress =
      reusable && last && last.generation === this.#db.generation && last.batch === batch && last.revision === revision
        ? last
        : { generation: this.#db.generation, batch, threads: new Map(), count: 0, revision: revision ?? -1 };
    let prefix = group.threads.get(threadId);
    if (!prefix || prefix.version?.next_seq !== before.next_seq || prefix.version.next_event_seq !== before.next_event_seq) {
      if (prefix?.batch) group.count -= prefix.positions.size;
      if ((!prefix && group.threads.size === 50) || !batch) {
        group.threads.clear();
        group.count = 0;
      }
      prefix = {
        threadId,
        oldest: undefined,
        exhausted: false,
        version: undefined,
        ...(batch ? { batch, positions: new Map<string, number>() } : { batch, candidates: [] }),
      };
      group.threads.set(threadId, prefix);
    }
    prefix.version = undefined;
    if (reusable) this.#progress = group;
    const direct = target && revision !== undefined ? this.#locations?.find(threadId, target) : undefined;
    return { prefix, group, before, id: target?.id, direct };
  }

  #findBlock(
    threadId: string,
    predicate: BlockTest,
    search?: CardSearch,
  ): { seq: number; json: string; blocks: MessageBlock[]; idx: number } | undefined {
    const prefix = search?.prefix;
    const id = search?.id;
    if (search && search.direct !== undefined) {
      const seq = search.direct;
      const json = this.#db
        .prepare("SELECT blocks_json FROM demos_messages WHERE thread_id = ? AND seq = ?")
        .get(threadId, seq)?.blocks_json;
      if (typeof json === "string") {
        const blocks = parseMessageBlocks(json);
        if (blockKeys(blocks)) {
          const idx = blocks.findIndex(predicate);
          if (idx !== -1) return { seq, json, blocks, idx };
        }
      }
      // A failed point read proves nothing about the rows between this message and the tail.
      this.#progress = undefined;
      search.prefix.oldest = undefined;
      search.prefix.exhausted = false;
      if (search.prefix.batch) search.prefix.positions.clear();
      else search.prefix.candidates.length = 0;
      search.group.threads.clear();
      search.group.count = 0;
    }
    const batchSize = 50;
    const known = prefix?.batch && id !== undefined ? prefix.positions.get(id) : undefined;
    const candidates = prefix?.batch ? (known === undefined ? [] : [known]) : prefix?.candidates;
    if (candidates?.length) {
      const read = this.#db.prepare("SELECT blocks_json FROM demos_messages WHERE thread_id = ? AND seq = ?");
      for (const seq of candidates) {
        const json = read.get(threadId, seq)?.blocks_json;
        if (typeof json !== "string") throw new Error("Missing card message during update");
        const blocks = parseMessageBlocks(json);
        const batch = prefix?.batch;
        const idx = batch
          ? blocks.findIndex((block) => {
              if (!block || block.kind !== batch.kind) return false;
              const key = cardId(block);
              return key !== undefined && batch.ids.has(key) && key === id && predicate(block);
            })
          : blocks.findIndex(predicate);
        if (idx !== -1) return { seq, json, blocks, idx };
        if (prefix?.batch) throw new Error("Card changed during update");
      }
    }
    if (prefix?.exhausted) return;

    let before = prefix?.oldest;
    let earlier: ReturnType<DemosConnection["prepare"]> | undefined;
    for (;;) {
      const page =
        before === undefined
          ? this.#db.prepare("SELECT seq, blocks_json FROM demos_messages WHERE thread_id = ? ORDER BY seq DESC LIMIT ?")
          : (earlier ??= this.#db.prepare(
              "SELECT seq, blocks_json FROM demos_messages WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?",
            ));
      page.setReturnArrays(true);
      const rows = before === undefined ? page.all(threadId, batchSize) : page.all(threadId, before, batchSize);
      for (const row of rows) {
        if (!Array.isArray(row)) throw new Error("Invalid message row");
        const [seq, json]: unknown[] = row;
        if (typeof seq !== "number" || typeof json !== "string") throw new Error("Invalid message columns");
        const blocks = parseMessageBlocks(json);
        let idx = -1;
        if (prefix?.batch) {
          for (let i = 0; i < blocks.length; i++) {
            const block = blocks[i];
            if (!block || block.kind !== prefix.batch.kind) continue;
            const key = cardId(block);
            if (key === undefined || !prefix.batch.ids.has(key)) continue;
            if (search) rememberCard(search.group, prefix, key, seq);
            if (idx === -1 && key === id && predicate(block)) idx = i;
          }
          if (idx === -1) {
            before = seq;
            continue;
          }
          prefix.oldest = seq;
        } else {
          idx = blocks.findIndex(predicate);
          if (prefix && prefix.candidates.length < batchSize) {
            if (blocks.some(isCard)) prefix.candidates.push(seq);
            prefix.oldest = seq;
          }
        }
        if (prefix && prefix.oldest === seq) prefix.exhausted = rows.length < batchSize && row === rows.at(-1);
        if (idx !== -1) return { seq, json, blocks, idx };
        before = seq;
      }
      if (rows.length < batchSize) {
        if (prefix?.batch && before !== undefined) prefix.oldest = before;
        return;
      }
    }
  }

  updateMessageBlock(
    threadId: string,
    predicate: (block: MessageBlock) => boolean,
    updater: (block: MessageBlock) => MessageBlock,
  ): DemosThreadMessage | undefined {
    this.#db.requireAccess();
    const generation = this.#db.generation;
    const version = this.#db.isTransaction ? undefined : this.#db.dataVersion();
    const unchanged = () => {
      this.#db.requireAccess();
      if (generation !== this.#db.generation || (version !== undefined && version !== this.#db.dataVersion())) {
        throw new Error("Card lookup changed during update");
      }
    };
    const nested = this.#searching;
    this.#searching = true;
    let search: CardSearch | undefined;
    try {
      search = this.#beginCardSearch(threadId, predicate, nested);
      const match = this.#findBlock(threadId, (block) => this.#db.execute(() => predicate(block)), search);
      unchanged();
      if (!match) {
        if (search?.prefix.batch) {
          search.prefix.exhausted = true;
          search.prefix.version = search.before;
        }
        return undefined;
      }
      const { seq, json, blocks, idx } = match;
      const originalKeys = blockKeys(blocks);
      const nextBlocks = blocks.map((b, i) => (i === idx ? this.#db.execute(() => updater(b)) : b));
      unchanged();
      const row = this.#db.prepare("SELECT * FROM demos_messages WHERE thread_id = ? AND seq = ?").get(threadId, seq);
      if (row?.blocks_json !== json) throw new Error("Message changed during block update");
      const msg = messageWithBlocks(row, blocks);
      let eventSeq = msg.eventSeq;
      const now = Date.now();
      let updated: DemosThreadMessage;
      let updatedEvent: DemosThreadEvent;
      this.#db.begin("demos_update_msg_block");
      try {
        const threadRow = this.#threadVersion(threadId);
        eventSeq = threadRow
          ? Math.max(Number(threadRow.next_event_seq || 1), Number(threadRow.next_seq || 1), msg.eventSeq + 1)
          : msg.eventSeq + 1;
        const nextJson = this.#db.execute(() => JSON.stringify(nextBlocks));
        unchanged();
        this.#db
          .prepare("UPDATE demos_messages SET blocks_json = ?, event_seq = ? WHERE thread_id = ? AND seq = ?")
          .run(nextJson, eventSeq, threadId, msg.seq);
        const revision = sameKeys(originalKeys, encodedKeys(nextJson)) ? this.#locations?.verify(threadId, msg.seq) : undefined;
        if (threadRow) {
          this.#db
            .prepare("UPDATE demos_threads SET next_event_seq = ?, updated_at = ? WHERE thread_id = ?")
            .run(eventSeq + 1, now, threadId);
        }
        updated = { ...msg, eventSeq, blocks: JSON.parse(nextJson) };
        const payloadJson = this.#db.execute(() => JSON.stringify(updated));
        unchanged();
        this.#db
          .prepare(
            `INSERT OR REPLACE INTO demos_thread_events (thread_id, event_seq, event_type, message_seq, message_id, payload_json, created_at)
             VALUES (?, ?, 'message.updated', ?, ?, ?, ?)`,
          )
          .run(threadId, eventSeq, msg.seq, msg.messageId, payloadJson, now);
        this.#db.release("demos_update_msg_block");
        if (
          search &&
          this.#progress === search.group &&
          search.group.generation === this.#db.generation &&
          revision === search.group.revision + 1 &&
          threadRow?.next_seq === search.before.next_seq &&
          threadRow.next_event_seq === search.before.next_event_seq
        ) {
          search.group.revision = revision;
          search.prefix.version = { next_seq: threadRow.next_seq, next_event_seq: eventSeq + 1 };
        }
        updatedEvent = {
          threadId,
          eventSeq,
          eventType: "message.updated",
          messageSeq: msg.seq,
          messageId: msg.messageId,
          message: updated,
          payloadJson,
          createdAt: now,
        };
      } catch (err) {
        this.#db.cancel("demos_update_msg_block");
        throw err;
      }
      this.#emitNotification(threadId, updated, updatedEvent);
      return updated;
    } finally {
      this.#searching = nested;
      if (!search?.prefix.version || this.#progress !== search.group || search.group.generation !== this.#db.generation)
        this.#progress = undefined;
    }
  }

  listMessages(
    threadId: string,
    afterSeq?: number,
    limit = 100,
    opts?: { readonly beforeSeq?: number | undefined; readonly afterEventSeq?: number | undefined },
  ): {
    messages: DemosThreadMessage[];
    cursor: number;
    eventCursor: number;
    beforeSeq?: number;
    hasMoreBefore: boolean;
    hasMoreAfter: boolean;
  } {
    const top = this.#db.prepare("SELECT next_seq, next_event_seq FROM demos_threads WHERE thread_id = ?").get(threadId) as
      | { next_seq: number; next_event_seq: number }
      | undefined;
    const topSeq = top ? Math.max(0, Number(top.next_seq) - 1) : 0;
    const topEventSeq = top ? Math.max(0, Number(top.next_event_seq) - 1, topSeq) : 0;
    if (limit <= 0) {
      return {
        messages: [],
        cursor: topSeq > 0 ? topSeq : (afterSeq ?? 0),
        eventCursor: topEventSeq > 0 ? topEventSeq : (opts?.afterEventSeq ?? 0),
        hasMoreBefore: topSeq > 0,
        hasMoreAfter: false,
      };
    }
    const clamped = Math.max(1, Math.min(500, limit));
    let rows: Record<string, unknown>[];
    let hasMoreBefore = false;
    let hasMoreAfter = false;
    if (opts?.afterEventSeq !== undefined) {
      const fetched = this.#db
        .prepare(
          `SELECT * FROM demos_messages
           WHERE thread_id = ? AND COALESCE(NULLIF(event_seq, 0), seq) > ?
           ORDER BY COALESCE(NULLIF(event_seq, 0), seq) ASC LIMIT ?`,
        )
        .all(threadId, opts.afterEventSeq, clamped + 1) as Record<string, unknown>[];
      if (fetched.length > clamped) {
        hasMoreAfter = true;
        rows = fetched.slice(0, clamped);
      } else {
        rows = fetched;
      }
    } else if (opts?.beforeSeq !== undefined) {
      const fetched = this.#db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM demos_messages WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?
           ) ORDER BY seq ASC`,
        )
        .all(threadId, opts.beforeSeq, clamped + 1) as Record<string, unknown>[];
      if (fetched.length > clamped) {
        hasMoreBefore = true;
        rows = fetched.slice(fetched.length - clamped);
      } else {
        rows = fetched;
      }
      hasMoreAfter = topSeq >= opts.beforeSeq;
    } else if (afterSeq !== undefined) {
      const fetched = this.#db
        .prepare("SELECT * FROM demos_messages WHERE thread_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?")
        .all(threadId, afterSeq, clamped + 1) as Record<string, unknown>[];
      if (fetched.length > clamped) {
        hasMoreAfter = true;
        rows = fetched.slice(0, clamped);
      } else {
        rows = fetched;
      }
      hasMoreBefore = afterSeq > 0;
    } else {
      const fetched = this.#db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM demos_messages WHERE thread_id = ? ORDER BY seq DESC LIMIT ?
           ) ORDER BY seq ASC`,
        )
        .all(threadId, clamped + 1) as Record<string, unknown>[];
      if (fetched.length > clamped) {
        hasMoreBefore = true;
        rows = fetched.slice(fetched.length - clamped);
      } else {
        rows = fetched;
      }
    }
    const rawMessages = rows.map(mapMessageRow);
    const messages = this.#sanitizeGroupMessages(threadId, rawMessages);
    const lastSeq = messages[messages.length - 1]?.seq;
    const cursor = lastSeq !== undefined ? lastSeq : top ? topSeq : (afterSeq ?? 0);
    let maxEventSeq = 0;
    for (const m of messages) if (m.eventSeq > maxEventSeq) maxEventSeq = m.eventSeq;
    const eventCursor = maxEventSeq > 0 ? maxEventSeq : top ? topEventSeq : (opts?.afterEventSeq ?? 0);
    const firstSeq = messages[0]?.seq;
    return {
      messages,
      cursor,
      eventCursor,
      ...(firstSeq !== undefined ? { beforeSeq: firstSeq } : {}),
      hasMoreBefore,
      hasMoreAfter,
    };
  }

  latestEventSeq(threadId: string): number {
    const row = this.#db.prepare("SELECT next_seq, next_event_seq FROM demos_threads WHERE thread_id = ?").get(threadId) as
      | { next_seq: number; next_event_seq: number }
      | undefined;
    if (!row) return 0;
    return Math.max(0, Number(row.next_event_seq || 1) - 1, Number(row.next_seq || 1) - 1);
  }

  listThreadEvents(threadId: string, afterEventSeq = 0, limit = 200): DemosThreadEvent[] {
    const clamped = Math.max(1, Math.min(500, limit));
    const rows = this.#db
      .prepare("SELECT * FROM demos_thread_events WHERE thread_id = ? AND event_seq > ? ORDER BY event_seq ASC LIMIT ?")
      .all(threadId, afterEventSeq, clamped) as Record<string, unknown>[];
    return this.#sanitizeGroupEvents(threadId, rows.map(mapThreadEventRow));
  }

  #groupBotOnlyCache(threadId: string): ((authorId?: string, authorBotId?: string) => boolean) | undefined {
    const thread = this.getThread(threadId);
    if (!thread?.isGroup) return undefined;
    const cache = new Map<string, boolean>();
    return (authorId?: string, authorBotId?: string) => {
      const owner = authorId || thread.ownerId;
      const bot = authorBotId || thread.botId;
      const key = `${owner}\0${bot}`;
      const cached = cache.get(key);
      if (cached !== undefined) return cached;
      const isPrivateBot = this.getBot(owner, bot)?.botOnly !== true;
      cache.set(key, isPrivateBot);
      return isPrivateBot;
    };
  }

  #sanitizeGroupMessages(threadId: string, messages: DemosThreadMessage[]): DemosThreadMessage[] {
    const needsSanitize = this.#groupBotOnlyCache(threadId);
    if (!needsSanitize) return messages;
    return messages.map((m) => {
      if (!needsSanitize(m.authorId, m.authorBotId)) return m;
      const cleaned = sanitizePrivateMemoryBlocks(m.blocks);
      return cleaned === m.blocks ? m : { ...m, blocks: cleaned };
    });
  }

  #sanitizeGroupEvents(threadId: string, events: DemosThreadEvent[]): DemosThreadEvent[] {
    const needsSanitize = this.#groupBotOnlyCache(threadId);
    if (!needsSanitize) return events;
    return events.map((ev) => {
      if (!ev.message || !needsSanitize(ev.message.authorId, ev.message.authorBotId)) return ev;
      const cleaned = sanitizePrivateMemoryBlocks(ev.message.blocks);
      if (cleaned === ev.message.blocks) return ev;
      const nextMessage: DemosThreadMessage = { ...ev.message, blocks: cleaned };
      return { ...ev, message: nextMessage, payloadJson: JSON.stringify(nextMessage) };
    });
  }

  onThreadEvent(threadId: string, listener: (event: DemosThreadEvent) => void): () => void {
    let set = this.#eventListeners.get(threadId);
    if (!set) {
      set = new Set();
      this.#eventListeners.set(threadId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.#eventListeners.delete(threadId);
    };
  }

  #notifyEventListeners(event: DemosThreadEvent): void {
    const set = this.#eventListeners.get(event.threadId);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(event);
      } catch {}
    }
  }

  bindContext(opts: { threadId: string; ownerId: string; botId: string; conversationId: number; askerId: string }): DemosContextRecord {
    const now = Date.now();
    this.#db
      .prepare(
        `INSERT INTO demos_contexts (thread_id, owner_id, bot_id, conversation_id, asker_id, last_seen_seq, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)
         ON CONFLICT(thread_id, owner_id, bot_id) DO UPDATE SET
           asker_id = excluded.asker_id,
           updated_at = excluded.updated_at`,
      )
      .run(opts.threadId, opts.ownerId, opts.botId, opts.conversationId, opts.askerId, now);
    const loaded = this.getContext(opts.threadId, opts.ownerId, opts.botId);
    if (!loaded) throw new Error("Failed to bind context.");
    return loaded;
  }

  getContext(threadId: string, ownerId: string, botId: string): DemosContextRecord | undefined {
    const r = this.#db
      .prepare("SELECT * FROM demos_contexts WHERE thread_id = ? AND owner_id = ? AND bot_id = ?")
      .get(threadId, ownerId, botId) as Record<string, unknown> | undefined;
    return r ? mapContextRow(r) : undefined;
  }

  listContextsForThread(threadId: string): DemosContextRecord[] {
    const rows = this.#db.prepare("SELECT * FROM demos_contexts WHERE thread_id = ?").all(threadId) as Record<string, unknown>[];
    return rows.map(mapContextRow);
  }

  /** The conversations of every Bot and sub-task, the newest first. */
  conversationIds(): number[] {
    const rows = this.#db
      .prepare("SELECT conversation_id AS id FROM demos_contexts UNION SELECT conversation_id FROM demos_subagents ORDER BY id DESC")
      .all();
    return rows.map((row) => Number(row.id));
  }

  bindSubagent(parentConversationId: number, childConversationId: number): void {
    this.#db
      .prepare(
        `INSERT INTO demos_subagents (conversation_id, parent_conversation_id) VALUES (?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET parent_conversation_id = excluded.parent_conversation_id`,
      )
      .run(childConversationId, parentConversationId);
  }

  /** Whose conversation this is. Throws for one that belongs to no Bot: nothing may run under a guessed owner. */
  resolveConversationScope(conversationId: number): ConversationScope {
    const own = this.#scopeOf(conversationId);
    if (own) return own;
    const link = this.#db.prepare("SELECT parent_conversation_id FROM demos_subagents WHERE conversation_id = ?").get(conversationId) as
      | { parent_conversation_id: number }
      | undefined;
    const parent = link && this.#scopeOf(link.parent_conversation_id);
    if (!parent) throw new Error(`Conversation ${conversationId} belongs to no Bot.`);
    return { ...parent, isSubagent: true };
  }

  #scopeOf(conversationId: number): ConversationScope | undefined {
    const r = this.#db
      .prepare(
        `SELECT c.thread_id, c.owner_id, c.bot_id, c.asker_id, t.is_group, COALESCE(b.bot_only, 0) AS bot_only
         FROM demos_contexts c
         JOIN demos_threads t ON t.thread_id = c.thread_id
         LEFT JOIN demos_bots b ON b.owner_id = c.owner_id AND b.bot_id = c.bot_id
         WHERE c.conversation_id = ?`,
      )
      .get(conversationId) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    const ownerId = String(r.owner_id);
    const botOnly = Number(r.bot_only) === 1;
    const activeRun = this.getActiveRun(conversationId);
    const askerId = activeRun?.askerId ?? String(r.asker_id);
    const payerId = activeRun?.payerId ?? (botOnly ? ownerId : askerId);
    return {
      conversationId,
      isSubagent: false,
      threadId: String(r.thread_id),
      ownerId,
      askerId,
      payerId,
      ...(activeRun ? { triggerKind: activeRun.triggerKind } : {}),
      forOwner: this.isForOwner(askerId, ownerId),
      botId: String(r.bot_id),
      botOnly,
      isGroupThread: Number(r.is_group) === 1,
    };
  }

  enqueueDispatch(opts: {
    readonly dispatchId?: string;
    readonly requestId: string;
    readonly threadId: string;
    readonly ownerId: string;
    readonly botId: string;
    readonly askerId: string;
    readonly payerId?: string;
    readonly triggerKind: DemosTriggerKind;
    readonly sourceSeq?: number;
    readonly payload: DemosDispatchPayload;
    readonly now?: number;
  }): { dispatch: DemosDispatchRecord; created: boolean } {
    const existing = this.#db
      .prepare("SELECT * FROM demos_dispatches WHERE thread_id = ? AND owner_id = ? AND bot_id = ? AND request_id = ?")
      .get(opts.threadId, opts.ownerId, opts.botId, opts.requestId) as Record<string, unknown> | undefined;
    if (existing) return { dispatch: mapDispatchRow(existing), created: false };
    const dispatchId = opts.dispatchId?.trim() || `dsp_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = opts.now ?? Date.now();
    const bot = this.getBot(opts.ownerId, opts.botId);
    const payerId = opts.payerId?.trim() || (bot?.botOnly ? opts.ownerId : opts.askerId);
    this.#db
      .prepare(
        `INSERT INTO demos_dispatches (
           dispatch_id, request_id, thread_id, owner_id, bot_id, asker_id, payer_id,
           trigger_kind, source_seq, payload_json, status, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
      )
      .run(
        dispatchId,
        opts.requestId,
        opts.threadId,
        opts.ownerId,
        opts.botId,
        opts.askerId,
        payerId,
        opts.triggerKind,
        opts.sourceSeq ?? null,
        JSON.stringify(opts.payload),
        now,
        now,
      );
    const loaded = this.getDispatch(dispatchId);
    if (!loaded) throw new Error(`Failed to persist dispatch ${dispatchId}`);
    return { dispatch: loaded, created: true };
  }

  getDispatch(dispatchId: string): DemosDispatchRecord | undefined {
    const r = this.#db.prepare("SELECT * FROM demos_dispatches WHERE dispatch_id = ?").get(dispatchId) as
      | Record<string, unknown>
      | undefined;
    return r ? mapDispatchRow(r) : undefined;
  }

  listQueuedDispatches(filter?: {
    readonly threadId?: string;
    readonly ownerId?: string;
    readonly botId?: string;
    readonly requestId?: string;
  }): DemosDispatchRecord[] {
    if (filter?.threadId && filter.ownerId && filter.botId) {
      const rows = this.#db
        .prepare(
          `SELECT * FROM demos_dispatches
           WHERE thread_id = ? AND owner_id = ? AND bot_id = ? AND status = 'queued'
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all(filter.threadId, filter.ownerId, filter.botId) as Record<string, unknown>[];
      return rows.map(mapDispatchRow);
    }
    if (filter?.threadId && filter.requestId) {
      const rows = this.#db
        .prepare(
          `SELECT * FROM demos_dispatches
           WHERE thread_id = ? AND request_id = ? AND status = 'queued'
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all(filter.threadId, filter.requestId) as Record<string, unknown>[];
      return rows.map(mapDispatchRow);
    }
    if (filter?.threadId) {
      const rows = this.#db
        .prepare(
          `SELECT * FROM demos_dispatches
           WHERE thread_id = ? AND status = 'queued'
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all(filter.threadId) as Record<string, unknown>[];
      return rows.map(mapDispatchRow);
    }
    const rows = this.#db
      .prepare("SELECT * FROM demos_dispatches WHERE status = 'queued' ORDER BY created_at ASC, rowid ASC")
      .all() as Record<string, unknown>[];
    return rows.map(mapDispatchRow);
  }

  listDispatchesBySourceSeq(threadId: string, sourceSeq: number): DemosDispatchRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM demos_dispatches
         WHERE thread_id = ? AND source_seq = ?
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all(threadId, sourceSeq) as Record<string, unknown>[];
    return rows.map(mapDispatchRow);
  }

  listDispatchesByRequest(threadId: string, requestId: string, askerId?: string): DemosDispatchRecord[] {
    const legacyLike = `${escapeSqlLike(requestId)}:%`;
    const tupleLike = `${escapeSqlLike(`[${JSON.stringify(requestId)},`)}%`;
    const rows = (
      askerId !== undefined
        ? this.#db
            .prepare(
              `SELECT * FROM demos_dispatches
               WHERE thread_id = ? AND asker_id = ?
                 AND (request_id = ? OR request_id LIKE ? ESCAPE '\\' OR request_id LIKE ? ESCAPE '\\')
               ORDER BY created_at ASC, rowid ASC`,
            )
            .all(threadId, askerId, requestId, legacyLike, tupleLike)
        : this.#db
            .prepare(
              `SELECT * FROM demos_dispatches
               WHERE thread_id = ?
                 AND (request_id = ? OR request_id LIKE ? ESCAPE '\\' OR request_id LIKE ? ESCAPE '\\')
               ORDER BY created_at ASC, rowid ASC`,
            )
            .all(threadId, requestId, legacyLike, tupleLike)
    ) as Record<string, unknown>[];
    return rows.map(mapDispatchRow);
  }

  listDispatchesForMessage(threadId: string, sourceSeq: number, requestId?: string, askerId?: string): DemosDispatchRecord[] {
    const bySeq = this.listDispatchesBySourceSeq(threadId, sourceSeq);
    if (bySeq.length > 0) return bySeq;
    return requestId ? this.listDispatchesByRequest(threadId, requestId, askerId) : [];
  }

  listQueuedDispatchesByRequestPrefix(prefix: string): DemosDispatchRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM demos_dispatches
         WHERE status = 'queued' AND request_id LIKE ?
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all(`${prefix}%`) as Record<string, unknown>[];
    return rows.map(mapDispatchRow);
  }

  hasQueuedDispatches(threadId: string, ownerId?: string, botId?: string): boolean {
    if (ownerId !== undefined && botId !== undefined) {
      return (
        this.#db
          .prepare("SELECT 1 FROM demos_dispatches WHERE thread_id = ? AND owner_id = ? AND bot_id = ? AND status = 'queued' LIMIT 1")
          .get(threadId, ownerId, botId) !== undefined
      );
    }
    return this.#db.prepare("SELECT 1 FROM demos_dispatches WHERE thread_id = ? AND status = 'queued' LIMIT 1").get(threadId) !== undefined;
  }

  markDispatchSubmitted(dispatchId: string, conversationId: number, runId?: string, now = Date.now()): void {
    this.#db
      .prepare(
        `UPDATE demos_dispatches
         SET status = 'submitted', conversation_id = ?, run_id = ?, updated_at = ?
         WHERE dispatch_id = ?`,
      )
      .run(conversationId, runId ?? null, now, dispatchId);
  }

  markDispatchCompleted(dispatchId: string, now = Date.now()): void {
    this.#db.prepare("UPDATE demos_dispatches SET status = 'completed', updated_at = ? WHERE dispatch_id = ?").run(now, dispatchId);
  }

  markDispatchesCompletedForRun(runId: string, now = Date.now()): void {
    this.#db
      .prepare("UPDATE demos_dispatches SET status = 'completed', updated_at = ? WHERE run_id = ? AND status = 'submitted'")
      .run(now, runId);
  }

  markDispatchFailed(dispatchId: string, error: string, now = Date.now()): void {
    this.#db
      .prepare("UPDATE demos_dispatches SET status = 'failed', error = ?, updated_at = ? WHERE dispatch_id = ?")
      .run(error, now, dispatchId);
  }

  cancelQueuedDispatches(threadId: string, now = Date.now()): number {
    const res = this.#db
      .prepare("UPDATE demos_dispatches SET status = 'cancelled', updated_at = ? WHERE thread_id = ? AND status = 'queued'")
      .run(now, threadId);
    return Number(res.changes);
  }

  createRun(opts: {
    readonly runId?: string;
    readonly conversationId: number;
    readonly threadId: string;
    readonly ownerId: string;
    readonly botId: string;
    readonly askerId: string;
    readonly payerId: string;
    readonly triggerKind: DemosTriggerKind;
    readonly dispatchId?: string;
    readonly now?: number;
  }): DemosRunRecord {
    const runId = opts.runId?.trim() || `run_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = opts.now ?? Date.now();
    this.#db
      .prepare(
        `INSERT INTO demos_runs (
           run_id, conversation_id, thread_id, owner_id, bot_id, asker_id, payer_id,
           trigger_kind, dispatch_id, status, created_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(
        runId,
        opts.conversationId,
        opts.threadId,
        opts.ownerId,
        opts.botId,
        opts.askerId,
        opts.payerId,
        opts.triggerKind,
        opts.dispatchId ?? null,
        now,
        now,
      );
    const loaded = this.#db.prepare("SELECT * FROM demos_runs WHERE run_id = ?").get(runId) as Record<string, unknown> | undefined;
    if (!loaded) throw new Error(`Failed to persist run ${runId}`);
    return mapRunRow(loaded);
  }

  getActiveRun(conversationId: number): DemosRunRecord | undefined {
    const r = this.#db
      .prepare("SELECT * FROM demos_runs WHERE conversation_id = ? AND status = 'active' ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(conversationId) as Record<string, unknown> | undefined;
    return r ? mapRunRow(r) : undefined;
  }

  getActiveRunForTarget(threadId: string, ownerId: string, botId: string): DemosRunRecord | undefined {
    const r = this.#db
      .prepare(
        `SELECT * FROM demos_runs
         WHERE thread_id = ? AND owner_id = ? AND bot_id = ? AND status = 'active'
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(threadId, ownerId, botId) as Record<string, unknown> | undefined;
    return r ? mapRunRow(r) : undefined;
  }

  listActiveRuns(): DemosRunRecord[] {
    const rows = this.#db.prepare("SELECT * FROM demos_runs WHERE status = 'active' ORDER BY created_at ASC, rowid ASC").all() as Record<
      string,
      unknown
    >[];
    return rows.map(mapRunRow);
  }

  getRun(runId: string): DemosRunRecord | undefined {
    const r = this.#db.prepare("SELECT * FROM demos_runs WHERE run_id = ?").get(runId) as Record<string, unknown> | undefined;
    return r ? mapRunRow(r) : undefined;
  }

  attachRunBinding(runId: string, binding: { readonly piTaskId?: number; readonly firstEntryId?: number }, now = Date.now()): void {
    this.#db
      .prepare(
        `UPDATE demos_runs
         SET pi_task_id = COALESCE(?, pi_task_id),
             first_entry_id = COALESCE(?, first_entry_id),
             updated_at = ?
         WHERE run_id = ?`,
      )
      .run(binding.piTaskId ?? null, binding.firstEntryId ?? null, now, runId);
  }

  findRunForEnd(conversationId: number, piTaskId: number, firstEntryId?: number, lastEntryId?: number): DemosRunRecord | undefined {
    const byTask = this.#db
      .prepare("SELECT * FROM demos_runs WHERE conversation_id = ? AND pi_task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(conversationId, piTaskId) as Record<string, unknown> | undefined;
    if (byTask) return mapRunRow(byTask);
    if (firstEntryId !== undefined) {
      const byFirst = this.#db
        .prepare("SELECT * FROM demos_runs WHERE conversation_id = ? AND first_entry_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
        .get(conversationId, firstEntryId) as Record<string, unknown> | undefined;
      if (byFirst) return mapRunRow(byFirst);
      if (lastEntryId !== undefined && lastEntryId >= firstEntryId) {
        const byRange = this.#db
          .prepare(
            `SELECT * FROM demos_runs
             WHERE conversation_id = ? AND first_entry_id >= ? AND first_entry_id <= ?
             ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          )
          .get(conversationId, firstEntryId, lastEntryId) as Record<string, unknown> | undefined;
        if (byRange) return mapRunRow(byRange);
      }
    }
    return undefined;
  }

  findUnboundActiveRun(conversationId: number): DemosRunRecord | undefined {
    const r = this.#db
      .prepare(
        `SELECT * FROM demos_runs
         WHERE conversation_id = ? AND status = 'active' AND pi_task_id IS NULL AND first_entry_id IS NULL
         ORDER BY created_at ASC, rowid ASC LIMIT 1`,
      )
      .get(conversationId) as Record<string, unknown> | undefined;
    return r ? mapRunRow(r) : undefined;
  }

  hasActiveRunForThread(threadId: string): boolean {
    return this.#db.prepare("SELECT 1 FROM demos_runs WHERE thread_id = ? AND status = 'active' LIMIT 1").get(threadId) !== undefined;
  }

  settleRun(runId: string, status: "completed" | "failed" | "stopped", now = Date.now()): void {
    this.#db.prepare("UPDATE demos_runs SET status = ?, updated_at = ? WHERE run_id = ?").run(status, now, runId);
    this.markDispatchesCompletedForRun(runId, now);
  }

  settleActiveRunsForConversation(conversationId: number, status: "completed" | "failed" | "stopped", now = Date.now()): DemosRunRecord[] {
    const active = this.#db
      .prepare("SELECT * FROM demos_runs WHERE conversation_id = ? AND status = 'active'")
      .all(conversationId) as Record<string, unknown>[];
    const runs = active.map(mapRunRow);
    if (runs.length > 0) {
      this.#db
        .prepare("UPDATE demos_runs SET status = ?, updated_at = ? WHERE conversation_id = ? AND status = 'active'")
        .run(status, now, conversationId);
      for (const r of runs) this.markDispatchesCompletedForRun(r.runId, now);
    }
    return runs;
  }

  settleActiveRunsForThread(threadId: string, status: "completed" | "failed" | "stopped", now = Date.now()): void {
    const active = this.#db.prepare("SELECT run_id FROM demos_runs WHERE thread_id = ? AND status = 'active'").all(threadId) as {
      run_id: string;
    }[];
    this.#db
      .prepare("UPDATE demos_runs SET status = ?, updated_at = ? WHERE thread_id = ? AND status = 'active'")
      .run(status, now, threadId);
    for (const row of active) this.markDispatchesCompletedForRun(String(row.run_id), now);
  }

  hasBot(bot: BotRef, sameOwnerAs?: string): boolean {
    return (bot.botId === MAIN_BOT && bot.ownerId === sameOwnerAs) || this.getBot(bot.ownerId, bot.botId) !== undefined;
  }

  /** The Bots whose messages led to what this conversation does now, since a person last spoke in it. */
  exchangeChain(conversationId: number): readonly string[] {
    const r = this.#db.prepare("SELECT chain_json FROM demos_exchange_chains WHERE conversation_id = ?").get(conversationId) as
      | { chain_json: string }
      | undefined;
    return r ? (JSON.parse(r.chain_json) as string[]) : [];
  }

  setExchangeChain(conversationId: number, chain: Iterable<string>): void {
    this.#db
      .prepare(
        `INSERT INTO demos_exchange_chains (conversation_id, chain_json) VALUES (?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET chain_json = excluded.chain_json`,
      )
      .run(conversationId, JSON.stringify([...new Set(chain)]));
  }

  giveReplyGrant(opts: { holderConversationId: number; from: BotRef; replyThreadId: string; requestId: string }): void {
    this.#db
      .prepare(
        `INSERT INTO demos_reply_grants (holder_conversation_id, from_bot_key, reply_thread_id, request_id) VALUES (?, ?, ?, ?)
         ON CONFLICT(holder_conversation_id, request_id) DO NOTHING`,
      )
      .run(opts.holderConversationId, botKey(opts.from), opts.replyThreadId, opts.requestId);
  }

  /** The newest reply this conversation still owes `to`; one `requestId` already spent counts as its own. */
  findReplyGrant(holderConversationId: number, to: BotRef, requestId: string): ReplyGrant | undefined {
    const r = this.#db
      .prepare(
        `SELECT grant_id, reply_thread_id FROM demos_reply_grants
         WHERE holder_conversation_id = ? AND from_bot_key = ? AND (spent_by IS NULL OR spent_by = ?)
         ORDER BY spent_by IS NULL, grant_id DESC LIMIT 1`,
      )
      .get(holderConversationId, botKey(to), requestId) as { grant_id: number; reply_thread_id: string } | undefined;
    return r && { grantId: Number(r.grant_id), replyThreadId: r.reply_thread_id };
  }

  spendReplyGrant(grantId: number, requestId: string): void {
    this.#db.prepare("UPDATE demos_reply_grants SET spent_by = ? WHERE grant_id = ?").run(requestId, grantId);
  }

  buildRoomDigestAndAdvance(threadId: string, ownerId: string, botId: string, excludeSeq?: number): string {
    const ctx = this.getContext(threadId, ownerId, botId);
    const afterSeq = ctx?.lastSeenSeq ?? 0;
    const rows = this.#db
      .prepare("SELECT * FROM demos_messages WHERE thread_id = ? AND seq > ? ORDER BY seq DESC LIMIT 200")
      .all(threadId, afterSeq) as Record<string, unknown>[];
    const maxRow = this.#db.prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM demos_messages WHERE thread_id = ?").get(threadId) as
      | { max_seq: number }
      | undefined;
    const cursor = Math.max(afterSeq, Number(maxRow?.max_seq ?? 0), excludeSeq ?? 0);
    if (ctx && cursor > afterSeq) {
      this.#db
        .prepare("UPDATE demos_contexts SET last_seen_seq = ?, updated_at = ? WHERE thread_id = ? AND owner_id = ? AND bot_id = ?")
        .run(cursor, Date.now(), threadId, ownerId, botId);
    }
    const source = `room:${threadId}`;
    const overhead = wrapUntrustedDataFence(source, "<chat>\n\n</chat>").length;
    const lineBudget = Math.max(0, ROOM_DIGEST_MAX_CHARS - overhead);
    const selected: { author: string; kind: "person" | "agent" | "system"; text: string }[] = [];
    let usedChars = 0;
    for (const row of rows) {
      const m = mapMessageRow(row);
      if (excludeSeq !== undefined && m.seq === excludeSeq) continue;
      if (m.authorBotId === botId && m.authorId === ownerId) continue;
      const textParts = m.blocks
        .filter((b): b is Extract<MessageBlock, { kind: "text" }> => b.kind === "text")
        .map((b) => b.text.trim())
        .filter(Boolean);
      if (textParts.length === 0) continue;
      const author = m.authorBotId ? `${m.authorId ?? ""}:${m.authorBotId}` : (m.authorId ?? "system");
      const kind: "person" | "agent" | "system" = m.role === "bot" ? "agent" : m.role === "user" ? "person" : "system";
      const rawText = textParts.join("\n");
      const prefixLen = `[${kind}:${author}] `.length;
      const sepLen = selected.length > 0 ? 1 : 0;
      const needed = sepLen + prefixLen + rawText.length;
      if (usedChars + needed <= lineBudget) {
        selected.push({ author, kind, text: rawText });
        usedChars += needed;
      } else if (selected.length === 0 && lineBudget > prefixLen + 1) {
        const truncated = `${rawText.slice(0, lineBudget - prefixLen - 1)}…`;
        selected.push({ author, kind, text: truncated });
        usedChars = prefixLen + truncated.length;
        break;
      } else {
        break;
      }
    }
    if (selected.length === 0) return "";
    selected.reverse();
    const chatDigest = formatChatDigest(selected);
    if (!chatDigest) return "";
    const fenced = wrapUntrustedDataFence(source, chatDigest);
    return fenced.length <= ROOM_DIGEST_MAX_CHARS ? fenced : fenced.slice(0, ROOM_DIGEST_MAX_CHARS);
  }

  listUserRequestIds(threadId: string): { seq: number; requestId: string; text: string }[] {
    const rows = this.#db
      .prepare(
        "SELECT seq, request_id, blocks_json FROM demos_messages WHERE thread_id = ? AND role = 'user' AND request_id IS NOT NULL ORDER BY seq ASC",
      )
      .all(threadId) as { seq: number; request_id: string; blocks_json: string }[];
    const out: { seq: number; requestId: string; text: string }[] = [];
    for (const r of rows) {
      let text = "";
      try {
        const blocks = JSON.parse(r.blocks_json) as MessageBlock[];
        text = blocks
          .filter((b): b is Extract<MessageBlock, { kind: "text" }> => b.kind === "text")
          .map((b) => b.text)
          .join("\n");
      } catch {}
      out.push({ seq: Number(r.seq), requestId: String(r.request_id), text });
    }
    return out;
  }

  findThreadByRequestId(requestId: string): { threadId: string; state: DemosThreadState; createdAt: number } | undefined {
    const row = this.#db
      .prepare(
        `SELECT m.thread_id, m.created_at, t.state
         FROM demos_messages m
         JOIN demos_threads t ON t.thread_id = m.thread_id
         WHERE m.request_id = ?
         ORDER BY m.created_at DESC LIMIT 1`,
      )
      .get(requestId) as { thread_id: string; created_at: number; state: string } | undefined;
    if (!row) return undefined;
    const st = row.state;
    const state: DemosThreadState = st === "running" || st === "waiting_input" || st === "failed" || st === "stopped" ? st : "idle";
    return { threadId: String(row.thread_id), state, createdAt: Number(row.created_at) };
  }

  onThreadMessage(threadId: string, listener: (msg: DemosThreadMessage) => void): () => void {
    let set = this.#listeners.get(threadId);
    if (!set) {
      set = new Set();
      this.#listeners.set(threadId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.#listeners.delete(threadId);
    };
  }

  #notifyListeners(threadId: string, msg: DemosThreadMessage): void {
    const set = this.#listeners.get(threadId);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(msg);
      } catch {}
    }
  }
}

function mapBotRow(r: Record<string, unknown>): DemosBotRecord {
  return {
    ownerId: String(r.owner_id),
    botId: String(r.bot_id),
    displayName: String(r.display_name),
    soul: String(r.soul ?? ""),
    ...(typeof r.model === "string" && r.model ? { model: r.model } : {}),
    botOnly: Number(r.bot_only) === 1,
    ...(typeof r.promoted_from_owner_id === "string" ? { promotedFromOwnerId: r.promoted_from_owner_id } : {}),
    ...(typeof r.promoted_from_bot_id === "string" ? { promotedFromBotId: r.promoted_from_bot_id } : {}),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapThreadRow(r: Record<string, unknown>): DemosThreadSummary {
  const st = String(r.state ?? "idle");
  const state: DemosThreadState = st === "running" || st === "waiting_input" || st === "failed" || st === "stopped" ? st : "idle";
  return {
    threadId: String(r.thread_id),
    ownerId: String(r.owner_id),
    botId: String(r.primary_bot_id),
    title: String(r.title),
    isHome: Number(r.is_home) === 1,
    isGroup: Number(r.is_group) === 1,
    state,
    tokens: Number(r.tokens ?? 0),
    unread: Number(r.unread ?? 0),
    ...(typeof r.origin_kind === "string" ? { originKind: r.origin_kind } : {}),
    ...(typeof r.origin_routine_id === "string" ? { originRoutineId: r.origin_routine_id } : {}),
    ...(typeof r.origin_trigger_json === "string" ? { originTriggerJson: r.origin_trigger_json } : {}),
    originSettled: Number(r.origin_settled ?? 0) === 1,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function parseMessageBlocks(json: unknown): MessageBlock[] {
  try {
    const parsed = JSON.parse(String(json || "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mapMessageRow(r: Record<string, unknown>): DemosThreadMessage {
  return messageWithBlocks(r, parseMessageBlocks(r.blocks_json));
}

function messageWithBlocks(r: Record<string, unknown>, blocks: MessageBlock[]): DemosThreadMessage {
  const roleRaw = String(r.role);
  const role: "user" | "bot" | "system" = roleRaw === "bot" || roleRaw === "system" ? roleRaw : "user";
  const seq = Number(r.seq);
  const rawEventSeq = Number(r.event_seq ?? 0);
  return {
    seq,
    eventSeq: rawEventSeq > 0 ? rawEventSeq : seq,
    messageId: String(r.message_id),
    threadId: String(r.thread_id),
    role,
    ...(typeof r.author_id === "string" ? { authorId: r.author_id } : {}),
    ...(typeof r.author_bot_id === "string" ? { authorBotId: r.author_bot_id } : {}),
    ...(typeof r.request_id === "string" ? { requestId: r.request_id } : {}),
    createdAt: Number(r.created_at),
    blocks,
  };
}

function mapContextRow(r: Record<string, unknown>): DemosContextRecord {
  return {
    threadId: String(r.thread_id),
    ownerId: String(r.owner_id),
    botId: String(r.bot_id),
    conversationId: Number(r.conversation_id),
    askerId: String(r.asker_id),
    lastSeenSeq: Number(r.last_seen_seq ?? 0),
    updatedAt: Number(r.updated_at),
  };
}

function mapTriggerKind(raw: unknown): DemosTriggerKind {
  switch (String(raw)) {
    case "bot_message":
    case "routine":
    case "webhook":
    case "approval":
    case "approval_declined":
      return String(raw) as DemosTriggerKind;
    default:
      return "user";
  }
}

function mapDispatchRow(r: Record<string, unknown>): DemosDispatchRecord {
  let payload: DemosDispatchPayload = {};
  try {
    const parsed = JSON.parse(String(r.payload_json || "{}"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as DemosDispatchPayload;
  } catch {}
  const st = String(r.status);
  const status: DemosDispatchStatus = st === "submitted" || st === "completed" || st === "cancelled" || st === "failed" ? st : "queued";
  return {
    dispatchId: String(r.dispatch_id),
    requestId: String(r.request_id),
    threadId: String(r.thread_id),
    ownerId: String(r.owner_id),
    botId: String(r.bot_id),
    askerId: String(r.asker_id),
    payerId: String(r.payer_id),
    triggerKind: mapTriggerKind(r.trigger_kind),
    ...(typeof r.source_seq === "number" ? { sourceSeq: r.source_seq } : {}),
    payload,
    status,
    ...(typeof r.conversation_id === "number" ? { conversationId: r.conversation_id } : {}),
    ...(typeof r.run_id === "string" ? { runId: r.run_id } : {}),
    ...(typeof r.error === "string" ? { error: r.error } : {}),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function mapThreadEventRow(r: Record<string, unknown>): DemosThreadEvent {
  const rawType = String(r.event_type);
  const eventType: DemosThreadEvent["eventType"] =
    rawType === "message.updated" || rawType === "thread.updated" ? rawType : "message.created";
  const payloadJson = String(r.payload_json ?? "{}");
  let message: DemosThreadMessage | undefined;
  if (eventType === "message.created" || eventType === "message.updated") {
    try {
      const parsed = JSON.parse(payloadJson) as DemosThreadMessage;
      if (parsed && typeof parsed === "object" && typeof parsed.messageId === "string") message = parsed;
    } catch {}
  }
  return {
    threadId: String(r.thread_id),
    eventSeq: Number(r.event_seq),
    eventType,
    ...(typeof r.message_seq === "number" ? { messageSeq: r.message_seq } : {}),
    ...(typeof r.message_id === "string" ? { messageId: r.message_id } : {}),
    ...(message ? { message } : {}),
    payloadJson,
    createdAt: Number(r.created_at),
  };
}

function mapRunRow(r: Record<string, unknown>): DemosRunRecord {
  const st = String(r.status);
  const status: DemosRunStatus = st === "completed" || st === "failed" || st === "stopped" ? st : "active";
  return {
    runId: String(r.run_id),
    conversationId: Number(r.conversation_id),
    threadId: String(r.thread_id),
    ownerId: String(r.owner_id),
    botId: String(r.bot_id),
    askerId: String(r.asker_id),
    payerId: String(r.payer_id),
    triggerKind: mapTriggerKind(r.trigger_kind),
    ...(typeof r.dispatch_id === "string" ? { dispatchId: r.dispatch_id } : {}),
    ...(typeof r.pi_task_id === "number" ? { piTaskId: r.pi_task_id } : {}),
    ...(typeof r.first_entry_id === "number" ? { firstEntryId: r.first_entry_id } : {}),
    status,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export interface BotMessage {
  readonly requestId: string;
  readonly from: BotRef;
  readonly fromThreadId: string;
  /** The person whose request led to this message. */
  readonly askerId: string;
  readonly targets: readonly BotRef[];
  readonly text: string;
  readonly groupTitle?: string;
  readonly targetThreadId?: string;
  /** The Bots that led to this message, the sender included. */
  readonly chain: readonly string[];
  /** Whether this answers a message of the target. It goes to the thread that asked. */
  readonly isReply: boolean;
  /** Whether each target may answer the sender once. */
  readonly expectReply: boolean;
}

export interface BotMessageDelivery {
  readonly threadId: string;
  readonly delivered: readonly { ownerId: string; botId: string; conversationId: number }[];
}

const checkpointAt16 = (_v: unknown, _ops: unknown, info: { readonly deltasSinceBase: number }) => info.deltasSinceBase >= 16;

const CollabSleepDoc = defineDoc<{ wakeAtByTask: Record<string, number> }>({
  kind: "demos.collab-sleep",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: () => ({ wakeAtByTask: {} }),
  checkpointWhen: checkpointAt16,
});

const NETWORK = "bots";

export function createCollabExtension(
  deliver: (message: BotMessage) => Promise<BotMessageDelivery>,
  collab: CollabStore,
  resolveScope: (conversationId: number) => ConversationScope,
): Extension {
  const peerSchema = obj({
    ownerId: opt(str()),
    botId: str(),
  });

  const messageBot = defineTool({
    name: "message_bot",
    description:
      "Send a direct message, handoff, or multi-Bot group room invitation to one or more peer Bots (optionally after a zero-RAM durable sleepMinutes delay). " +
      "A Bot you write to may answer you once; when a Bot wrote to you, answer it with one message and finish. expectReply: false asks for no answer.",
    parameters: obj({
      targetBotId: opt(str()),
      targetOwnerId: opt(str()),
      peers: opt(arr(peerSchema)),
      threadId: opt(str()),
      groupTitle: opt(str()),
      message: str(),
      sleepMinutes: opt(num()),
      expectReply: opt(bool()),
    }),
    replay: "safe",
    async execute(args, api, ctx) {
      const scope = resolveScope(Number(api.conversationId));
      if (args.sleepMinutes !== undefined && args.sleepMinutes > 0) {
        const key = String(api.taskId);
        const now = Date.now();
        let wakeAt: number | undefined;
        await api.commit(async (tx) => {
          const doc = await tx.doc(CollabSleepDoc, api.conversationId);
          if (doc.wakeAtByTask[key] === undefined) {
            doc.wakeAtByTask[key] = now + Math.round((args.sleepMinutes ?? 0) * 60_000);
          }
          wakeAt = doc.wakeAtByTask[key];
        }, ctx);
        if (wakeAt !== undefined && wakeAt > Date.now()) {
          return { kind: "sleep", until: wakeAt };
        }
      }

      const targets: BotRef[] = [];
      if (args.targetBotId?.trim()) {
        targets.push({
          ownerId: args.targetOwnerId?.trim() || scope.ownerId,
          botId: args.targetBotId.trim(),
        });
      }
      if (args.peers) {
        for (const p of args.peers) {
          if (!p.botId.trim()) continue;
          targets.push({
            ownerId: p.ownerId?.trim() || scope.ownerId,
            botId: p.botId.trim(),
          });
        }
      }
      if (targets.length === 0) {
        return { output: [{ type: "text", text: "Provide targetBotId or peers." }], isError: true };
      }

      const from: BotRef = { ownerId: scope.ownerId, botId: scope.botId };
      const requestId = `message_bot:${api.taskId}`;
      const chain = collab.exchangeChain(scope.conversationId);
      const targetThreadId = args.threadId?.trim();
      if (targetThreadId && !collab.listThreadMembers(targetThreadId).some((m) => m.ownerId === from.ownerId && m.botId === from.botId)) {
        return { output: [{ type: "text", text: `message_bot: this Bot is not in thread ${targetThreadId}` }], isError: true };
      }

      const refusals: string[] = [];
      const starts: BotRef[] = [];
      const replies: { to: BotRef; grant: ReplyGrant }[] = [];
      for (const target of targets) {
        const key = botKey(target);
        const grant = collab.findReplyGrant(scope.conversationId, target, requestId);
        const decision = decide({
          verb: "send",
          network: NETWORK,
          self: key === botKey(from),
          target: collab.hasBot(target, from.ownerId)
            ? { kind: "live", name: key, network: NETWORK, inbox: chain.includes(key) ? "replies" : "open", admin: false }
            : { kind: "gone" },
          grant: grant !== undefined,
        });
        if (decision.kind === "refused") {
          refusals.push(refusalText(decision.why, key));
        } else if (decision.kind === "reply" && grant) {
          replies.push({ to: target, grant });
        } else {
          if (target.ownerId !== from.ownerId) {
            const targetBot = collab.getBot(target.ownerId, target.botId);
            if (target.botId !== MAIN_BOT && targetBot?.botOnly !== true) {
              refusals.push(
                `message_bot: ${key} is private to its owner; cross-owner messages may only target ${MAIN_BOT} or a shared Bot`,
              );
              continue;
            }
          }
          starts.push(target);
        }
      }
      if (refusals.length > 0) {
        return { output: [{ type: "text", text: refusals.join("\n") }], isError: true };
      }

      const common = {
        requestId,
        from,
        fromThreadId: scope.threadId,
        askerId: scope.askerId,
        text: args.message,
        chain: [...chain, botKey(from)],
      };
      const sent: BotMessageDelivery[] = [];
      for (const { to, grant } of replies) {
        collab.spendReplyGrant(grant.grantId, requestId);
        sent.push(await deliver({ ...common, targets: [to], targetThreadId: grant.replyThreadId, isReply: true, expectReply: false }));
      }
      if (starts.length > 0) {
        sent.push(
          await deliver({
            ...common,
            targets: starts,
            ...(args.groupTitle !== undefined ? { groupTitle: args.groupTitle } : {}),
            ...(targetThreadId ? { targetThreadId } : {}),
            isReply: false,
            expectReply: args.expectReply !== false,
          }),
        );
      }
      const res = sent.length === 1 ? sent[0] : sent;

      return {
        output: [{ type: "text", text: JSON.stringify(res, null, 2) }],
      };
    },
  });

  return defineExtension({
    name: "demos.collab",
    tools: [messageBot],
  });
}
