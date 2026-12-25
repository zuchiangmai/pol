import type { DatabaseSync } from "node:sqlite";
import { contentText } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  type ConversationId,
  defineDoc,
  defineExtension,
  defineTool,
  type Extension,
  type Harness,
  LiveDoc,
  SubmissionSettled,
  section,
} from "@earendil-works/pi-durable";
import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import * as sqliteVec from "sqlite-vec";

export const SENDERS_TEXT =
  "Each input may start with a <sender> block: its kind (person | agent | subagent | webhook), a stable id, and a name. " +
  "Attribute every input by it. A message in a shared group thread may carry a <chat> block showing what members or bots " +
  "said since you were last addressed; use it as context and answer the current request.";

export interface HistoryScopeResolution {
  readonly ownerId: string;
  readonly askerId?: string;
  readonly botId: string;
  readonly threadId: string;
  readonly isGroupThread?: boolean;
}

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u30fc\uff70]/u;
const TOKEN_BREAK = "\u001f";
const GAP_TOKEN = "\ue000gap\ue000";
const BESIDE_CJK = new RegExp(`(?<=${CJK_CHAR.source})(?=[\\p{L}\\p{N}])|(?<=[\\p{L}\\p{N}\\p{M}])(?=${CJK_CHAR.source})`, "gu");
const BEFORE_GAP = new RegExp(`(?<=${CJK_CHAR.source})(?=\\p{M}*[^\\p{L}\\p{N}\\p{M}][^\\p{L}\\p{N}]*${CJK_CHAR.source})`, "gu");

function splitCjk(text: string): string {
  if (!CJK_CHAR.test(text)) return text;
  return text.replace(BEFORE_GAP, TOKEN_BREAK + GAP_TOKEN).replace(BESIDE_CJK, TOKEN_BREAK);
}

export function formatChatDigest(
  entries: readonly { readonly author: string; readonly kind: "person" | "agent" | "system"; readonly text: string }[],
): string {
  if (entries.length === 0) return "";
  const lines = entries.map((e) => `[${e.kind}:${e.author}] ${e.text.trim()}`).join("\n");
  return `<chat>\n${lines}\n</chat>`;
}

export function formatSenderHeader(opts: {
  readonly kind: "person" | "agent" | "subagent" | "webhook";
  readonly id: string;
  readonly name?: string;
  readonly threadId?: string;
}): string {
  const attrs = [`kind="${opts.kind}"`, `id="${opts.id.replace(/"/g, "'")}"`];
  if (opts.name) attrs.push(`name="${opts.name.replace(/"/g, "'")}"`);
  if (opts.threadId) attrs.push(`thread="${opts.threadId.replace(/"/g, "'")}"`);
  return `<sender ${attrs.join(" ")} />`;
}

export class BotHistoryIndex {
  readonly #db: DatabaseSync;
  readonly vecLoaded: boolean;

  constructor(db: DatabaseSync) {
    this.#db = db;
    let vecOk = false;
    try {
      this.#db.enableLoadExtension(true);
      sqliteVec.load(this.#db);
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
      CREATE VIRTUAL TABLE IF NOT EXISTS demos_bot_history_fts USING fts5(
        text
      );
    `);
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
    this.#db.prepare("INSERT INTO demos_bot_history_fts(rowid, text) VALUES (?, ?)").run(Number(res.lastInsertRowid), splitCjk(clean));
  }

  search(opts: {
    ownerId: string;
    askerId?: string;
    botId: string;
    threadId?: string;
    isGroupThread?: boolean;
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
    const restrictToThread = Boolean(opts.isGroupThread || (opts.askerId && opts.askerId !== opts.ownerId));
    if (opts.aroundConversationId !== undefined && opts.aroundEntryId !== undefined) {
      const span = Math.max(0, Math.min(10, opts.aroundSpan ?? 2));
      const rows = (
        restrictToThread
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
                opts.threadId ?? "",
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
    const rawTerms = (opts.query ?? "").replaceAll("\0", " ").trim().split(/\s+/).filter(Boolean);
    const ftsParts: string[] = [];
    for (const term of rawTerms) {
      if (CJK_CHAR.test(term)) {
        const segmented = splitCjk(term).replaceAll('"', '""');
        if (segmented) ftsParts.push(`"${segmented}"`);
      } else {
        const cleanToken = term.replace(/[^\p{L}\p{N}_-]/gu, "");
        if (cleanToken) ftsParts.push(`"${cleanToken}"*`);
      }
    }

    if (!ftsParts.length) {
      const rows = (
        restrictToThread
          ? this.#db
              .prepare(
                `SELECT thread_id, conversation_id, entry_id, role, substr(text, 1, 360) AS snippet, created_at
                 FROM demos_bot_history
                 WHERE owner_id = ? AND bot_id = ? AND thread_id = ?
                 ORDER BY id DESC LIMIT ?`,
              )
              .all(opts.ownerId, opts.botId, opts.threadId ?? "", limit)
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

    const ftsQuery = ftsParts.join(" AND ");
    const rows = (
      restrictToThread
        ? this.#db
            .prepare(
              `SELECT h.thread_id, h.conversation_id, h.entry_id, h.role, substr(h.text, 1, 360) AS snippet, h.created_at
               FROM demos_bot_history_fts f
               JOIN demos_bot_history h ON h.id = f.rowid
               WHERE demos_bot_history_fts MATCH ? AND h.owner_id = ? AND h.bot_id = ? AND h.thread_id = ?
               ORDER BY rank LIMIT ?`,
            )
            .all(ftsQuery, opts.ownerId, opts.botId, opts.threadId ?? "", limit)
        : this.#db
            .prepare(
              `SELECT h.thread_id, h.conversation_id, h.entry_id, h.role, substr(h.text, 1, 360) AS snippet, h.created_at
               FROM demos_bot_history_fts f
               JOIN demos_bot_history h ON h.id = f.rowid
               WHERE demos_bot_history_fts MATCH ? AND h.owner_id = ? AND h.bot_id = ? AND (h.is_group = 0 OR h.thread_id = ?)
               ORDER BY rank LIMIT ?`,
            )
            .all(ftsQuery, opts.ownerId, opts.botId, opts.threadId ?? "", limit)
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
      "Search earlier messages and outputs across this Bot's conversations, or pass aroundConversationId + aroundEntryId to read full messages around a hit.",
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
        ...(scope.askerId !== undefined ? { askerId: scope.askerId } : {}),
        botId: scope.botId,
        threadId: scope.threadId,
        ...(scope.isGroupThread !== undefined ? { isGroupThread: scope.isGroupThread } : {}),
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

const checkpointAt16 = (_v: unknown, _ops: unknown, info: { readonly deltasSinceBase: number }) => info.deltasSinceBase >= 16;

const SubagentsDoc = defineDoc<{ children: Record<string, ConversationId> }>({
  kind: "demos.subagents",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: () => ({ children: {} }),
  checkpointWhen: checkpointAt16,
});

export function createSubagentsExtension(
  getHarness: () => Harness,
  onChildCreated?: (parentConversationId: number, childConversationId: number) => void,
): Extension {
  const subagent = defineTool({
    name: "subagent",
    description:
      "Delegate parallel or background work to a named child subagent conversation sharing this Bot's workspace, wait for its answer, steer it, or stop it. Survives server restarts.",
    parameters: obj({
      action: str(),
      name: opt(str()),
      task: opt(str()),
      wait: opt(bool()),
    }),
    replay: "safe",
    async execute(args, api, ctx) {
      const harness = getHarness();
      const doc = (await harness.snapshot(SubagentsDoc, api.conversationId, ctx)) ?? { children: {} };
      if (args.action === "list") {
        const statuses: Record<string, unknown> = {};
        for (const [n, cid] of Object.entries(doc.children)) {
          const live = await harness.snapshot(LiveDoc, cid, ctx);
          statuses[n] = { conversationId: cid, running: live?.run !== undefined };
        }
        return { output: [{ type: "text", text: JSON.stringify(statuses, null, 2) }] };
      }
      const name = args.name?.trim() || "worker";
      if (args.action === "stop") {
        const cid = doc.children[name];
        if (!cid) return { output: [{ type: "text", text: `No subagent named ${name}.` }], isError: true };
        const child = await harness.conversation(cid, ctx);
        await child?.abort(ctx);
        return { output: [{ type: "text", text: `Stopped subagent ${name}.` }] };
      }
      const prompt = args.task?.trim();
      if (!prompt) return { output: [{ type: "text", text: "task is required." }], isError: true };
      let childId = doc.children[name];
      let child = childId !== undefined ? await harness.conversation(childId, ctx) : undefined;
      if (!child) {
        const parentAgent = await api.agent(ctx);
        child = await harness.createConversation(
          {
            ownership: { kind: "ownerless" },
            agent: {
              ...(parentAgent.model ? { model: parentAgent.model } : {}),
              thinkingLevel: parentAgent.thinkingLevel,
              maxTurns: 80,
              ...(parentAgent.instructions ? { instructions: parentAgent.instructions } : {}),
            },
          },
          ctx,
        );
        const createdId = child.id;
        childId = createdId;
        onChildCreated?.(Number(api.conversationId), Number(createdId));
        await harness.commit(async (tx) => {
          const d = await tx.doc(SubagentsDoc, api.conversationId);
          d.children[name] = createdId;
        }, ctx);
      }
      const subKey = `sub:${api.taskId}:${name}`;
      const settledKey = `settled:${api.taskId}:${name}`;
      const settled = await api.readSignal(SubmissionSettled, settledKey, ctx);
      if (settled?.kind !== "value") {
        await child.submit(
          {
            type: "input",
            content: prompt,
            requestId: subKey,
            ...(args.wait === false ? {} : { notify: { taskId: api.taskId, key: settledKey } }),
          },
          ctx,
        );
        if (args.wait === false) {
          return {
            output: [{ type: "text", text: JSON.stringify({ status: "running", name, conversationId: child.id }) }],
          };
        }
        return { kind: "sleep", signals: [SubmissionSettled.key(settledKey)] };
      }
      const page = await child.entries({}, 10, undefined, ctx);
      const lastAssistant = [...page.items].sort((a, b) => Number(b.id) - Number(a.id)).find((e) => AssistantEntry.is(e));
      const msg = lastAssistant?.model?.[0];
      const answer = msg?.role === "assistant" ? contentText(msg.content.filter((p) => p.type === "text")) : "(completed)";
      return { output: [{ type: "text", text: answer }] };
    },
  });

  return defineExtension({
    name: "pi.subagents",
    tools: [subagent],
  });
}
