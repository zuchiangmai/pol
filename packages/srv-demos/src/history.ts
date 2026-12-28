import type { DatabaseSync } from "node:sqlite";
import { defineExtension, defineTool, type Extension, section } from "@earendil-works/pi-durable";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import { messageMatch, messageTerms, splitCjk } from "pi-roam-parts";
import * as sqliteVec from "sqlite-vec";
import { DemosConnection } from "./connection.ts";
import { SENDERS_TEXT } from "./senders.ts";

type StoreDatabase = DatabaseSync | DemosConnection;

export interface HistoryScopeResolution {
  readonly ownerId: string;
  readonly botId: string;
  readonly threadId: string;
  readonly isGroupThread?: boolean;
  /** Whether the owner asks. Someone else searches only the thread they ask in. */
  readonly forOwner: boolean;
}

const TERMS_TABLE = "demos_bot_history_terms";

function historyMatch(query: string): string | undefined {
  const matches = messageTerms(query)
    .filter((term) => /[\p{L}\p{N}]/u.test(term))
    .flatMap((term) => messageMatch(term) ?? [])
    .map((phrase) => `${phrase}*`);
  return matches.length === 0 ? undefined : matches.join(" AND ");
}

export class BotHistoryIndex {
  readonly #db: StoreDatabase;
  readonly vecLoaded: boolean;

  constructor(db: StoreDatabase) {
    this.#db = db;
    let vecOk = false;
    try {
      if (this.#db instanceof DemosConnection) this.#db.loadVector();
      else {
        this.#db.enableLoadExtension(true);
        sqliteVec.load(this.#db);
      }
      vecOk = true;
    } catch {
      vecOk = false;
    }
    this.vecLoaded = vecOk;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS demos_bot_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        is_group INTEGER NOT NULL DEFAULT 0,
        conversation_id INTEGER NOT NULL,
        entry_id INTEGER NOT NULL,
        role TEXT NOT NULL,
        author TEXT,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(conversation_id, entry_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_demos_bot_history_scope
        ON demos_bot_history (owner_id, bot_id, is_group, thread_id);
    `);
    this.#openTerms();
  }

  #openTerms(): void {
    if (this.#db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(TERMS_TABLE)) return;
    if (this.#db instanceof DemosConnection) this.#db.begin("demos_history_terms");
    else this.#db.exec("SAVEPOINT demos_history_terms");
    try {
      this.#db.exec(`
        DROP TABLE IF EXISTS demos_bot_history_fts;
        CREATE VIRTUAL TABLE ${TERMS_TABLE} USING fts5(text, content='');
      `);
      const rows = this.#db.prepare("SELECT id, text FROM demos_bot_history ORDER BY id").all() as { id: number; text: string }[];
      for (const row of rows) this.#indexTerms(row.id, row.text);
      if (this.#db instanceof DemosConnection) this.#db.release("demos_history_terms");
      else this.#db.exec("RELEASE SAVEPOINT demos_history_terms");
    } catch (err) {
      if (this.#db instanceof DemosConnection) this.#db.cancel("demos_history_terms");
      else this.#db.exec("ROLLBACK TO SAVEPOINT demos_history_terms; RELEASE SAVEPOINT demos_history_terms");
      throw err;
    }
  }

  #indexTerms(id: number, text: string): void {
    this.#db.prepare(`INSERT INTO ${TERMS_TABLE}(rowid, text) VALUES (?, ?)`).run(id, splitCjk(text));
  }

  indexEntry(input: {
    ownerId: string;
    botId: string;
    threadId: string;
    isGroupThread?: boolean;
    conversationId: number;
    entryId: number;
    role: "user" | "assistant";
    author?: string;
    text: string;
    createdAt?: number;
  }): void {
    const clean = input.text.trim();
    if (!clean) return;
    const existing = this.#db
      .prepare("SELECT id FROM demos_bot_history WHERE conversation_id = ? AND entry_id = ?")
      .get(input.conversationId, input.entryId) as { id: number } | undefined;
    if (existing) return;
    if (this.#db instanceof DemosConnection) this.#db.begin("demos_history_entry");
    else this.#db.exec("SAVEPOINT demos_history_entry");
    try {
      const res = this.#db
        .prepare(
          `INSERT INTO demos_bot_history (owner_id, bot_id, thread_id, is_group, conversation_id, entry_id, role, author, text, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.ownerId,
          input.botId,
          input.threadId,
          input.isGroupThread ? 1 : 0,
          input.conversationId,
          input.entryId,
          input.role,
          input.author ?? null,
          clean,
          input.createdAt ?? Date.now(),
        );
      this.#indexTerms(Number(res.lastInsertRowid), clean);
      if (this.#db instanceof DemosConnection) this.#db.release("demos_history_entry");
      else this.#db.exec("RELEASE SAVEPOINT demos_history_entry");
    } catch (err) {
      if (this.#db instanceof DemosConnection) this.#db.cancel("demos_history_entry");
      else this.#db.exec("ROLLBACK TO SAVEPOINT demos_history_entry; RELEASE SAVEPOINT demos_history_entry");
      throw err;
    }
  }

  search(opts: {
    ownerId: string;
    botId: string;
    threadId?: string;
    threadOnly?: boolean;
    query?: string;
    aroundConversationId?: number;
    aroundEntryId?: number;
    aroundSpan?: number;
    limit?: number;
  }): {
    threadId: string;
    conversationId: number;
    entryId: number;
    role: string;
    snippet: string;
    createdAt: number;
  }[] {
    if (opts.aroundConversationId !== undefined && opts.aroundEntryId !== undefined) {
      const span = Math.max(0, Math.min(10, opts.aroundSpan ?? 2));
      const rows = (
        opts.threadOnly && opts.threadId
          ? this.#db
              .prepare(
                `SELECT thread_id, conversation_id, entry_id, role, substr(text, 1, 4000) AS snippet, created_at
                 FROM demos_bot_history
                 WHERE owner_id = ? AND bot_id = ? AND thread_id = ? AND conversation_id = ?
                   AND entry_id BETWEEN ? AND ?
                 ORDER BY entry_id ASC`,
              )
              .all(
                opts.ownerId,
                opts.botId,
                opts.threadId,
                opts.aroundConversationId,
                Math.max(1, opts.aroundEntryId - span),
                opts.aroundEntryId + span,
              )
          : this.#db
              .prepare(
                `SELECT thread_id, conversation_id, entry_id, role, substr(text, 1, 4000) AS snippet, created_at
                 FROM demos_bot_history
                 WHERE owner_id = ? AND bot_id = ? AND (is_group = 0 OR thread_id = ?) AND conversation_id = ?
                   AND entry_id BETWEEN ? AND ?
                 ORDER BY entry_id ASC`,
              )
              .all(
                opts.ownerId,
                opts.botId,
                opts.threadId ?? "",
                opts.aroundConversationId,
                Math.max(1, opts.aroundEntryId - span),
                opts.aroundEntryId + span,
              )
      ) as Record<string, unknown>[];
      return rows.map(mapHistoryRow);
    }

    const limit = Math.max(1, Math.min(20, opts.limit ?? 8));
    const match = historyMatch(opts.query ?? "");

    if (match === undefined) {
      const rows = (
        opts.threadOnly && opts.threadId
          ? this.#db
              .prepare(
                `SELECT thread_id, conversation_id, entry_id, role, substr(text, 1, 360) AS snippet, created_at
                 FROM demos_bot_history
                 WHERE owner_id = ? AND bot_id = ? AND thread_id = ?
                 ORDER BY id DESC LIMIT ?`,
              )
              .all(opts.ownerId, opts.botId, opts.threadId, limit)
          : this.#db
              .prepare(
                `SELECT thread_id, conversation_id, entry_id, role, substr(text, 1, 360) AS snippet, created_at
                 FROM demos_bot_history
                 WHERE owner_id = ? AND bot_id = ? AND (is_group = 0 OR thread_id = ?)
                 ORDER BY id DESC LIMIT ?`,
              )
              .all(opts.ownerId, opts.botId, opts.threadId ?? "", limit)
      ) as Record<string, unknown>[];
      return rows.map(mapHistoryRow);
    }

    const rows = (
      opts.threadOnly && opts.threadId
        ? this.#db
            .prepare(
              `SELECT h.thread_id, h.conversation_id, h.entry_id, h.role, substr(h.text, 1, 360) AS snippet, h.created_at
               FROM ${TERMS_TABLE} f
               JOIN demos_bot_history h ON h.id = f.rowid
               WHERE ${TERMS_TABLE} MATCH ? AND h.owner_id = ? AND h.bot_id = ? AND h.thread_id = ?
               ORDER BY rank LIMIT ?`,
            )
            .all(match, opts.ownerId, opts.botId, opts.threadId, limit)
        : this.#db
            .prepare(
              `SELECT h.thread_id, h.conversation_id, h.entry_id, h.role, substr(h.text, 1, 360) AS snippet, h.created_at
               FROM ${TERMS_TABLE} f
               JOIN demos_bot_history h ON h.id = f.rowid
               WHERE ${TERMS_TABLE} MATCH ? AND h.owner_id = ? AND h.bot_id = ? AND (h.is_group = 0 OR h.thread_id = ?)
               ORDER BY rank LIMIT ?`,
            )
            .all(match, opts.ownerId, opts.botId, opts.threadId ?? "", limit)
    ) as Record<string, unknown>[];
    return rows.map(mapHistoryRow);
  }
}

function mapHistoryRow(r: Record<string, unknown>) {
  return {
    threadId: String(r.thread_id),
    conversationId: Number(r.conversation_id),
    entryId: Number(r.entry_id),
    role: String(r.role),
    snippet: String(r.snippet),
    createdAt: Number(r.created_at),
  };
}

export function createBotHistoryExtension(
  index: BotHistoryIndex,
  resolveScope: (conversationId: number) => HistoryScopeResolution,
): Extension {
  const historySearch = defineTool({
    name: "history_search",
    description:
      "Search earlier messages and outputs across this Bot's conversations by key words separated by spaces (all must appear), or pass aroundConversationId + aroundEntryId to read full messages around a hit.",
    parameters: obj({
      query: opt(str()),
      aroundConversationId: opt(num()),
      aroundEntryId: opt(num()),
      aroundSpan: opt(num()),
      limit: opt(num()),
    }),
    replay: "safe",
    async execute(args, api) {
      const scope = resolveScope(Number(api.conversationId));
      const hits = index.search({
        ownerId: scope.ownerId,
        botId: scope.botId,
        threadId: scope.threadId,
        threadOnly: scope.isGroupThread === true || !scope.forOwner,
        ...(args.query !== undefined ? { query: args.query } : {}),
        ...(args.aroundConversationId !== undefined ? { aroundConversationId: args.aroundConversationId } : {}),
        ...(args.aroundEntryId !== undefined ? { aroundEntryId: args.aroundEntryId } : {}),
        ...(args.aroundSpan !== undefined ? { aroundSpan: args.aroundSpan } : {}),
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      });
      return {
        output: [{ type: "text", text: JSON.stringify({ hits }, null, 2) }],
      };
    },
  });

  return defineExtension({
    name: "pi.bot-history",
    sections: [section("senders", () => SENDERS_TEXT)],
    tools: [historySearch],
  });
}
