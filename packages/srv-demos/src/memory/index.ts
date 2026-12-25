import type { DatabaseSync } from "node:sqlite";
import { defineExtension, defineTool, type Extension, section } from "@earendil-works/pi-durable";
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import {
  agentMemoryMaxBytes,
  botMemoryMaxBytes,
  buildAgentMemoryPrompt,
  byteLength,
  endDate,
  latestEndedDate,
  type MemoryPromptDocument,
  stampMemoryEntry,
} from "rakazo-memory";

export type MemoryScope = "bot" | "user";

export interface StoredMemoryDoc {
  readonly ownerId: string;
  readonly scope: MemoryScope;
  readonly botId: string;
  readonly path: "MEMORY.md" | "ARCHIVE.md";
  readonly content: string;
  readonly revision: number;
  readonly updatedAt: number;
}

export interface MemoryListItem {
  readonly id: string;
  readonly scope: MemoryScope;
  readonly topic: string;
  readonly text: string;
  readonly updatedAt: number;
}

export interface MemoryScopeResolution {
  readonly ownerId: string;
  readonly botId: string;
  readonly botOnly?: boolean;
  /** Whether the owner asks. Someone else sees only the memory of a Bot that many people share, and changes none. */
  readonly forOwner: boolean;
}

const PRIVATE_MEMORY = "This Bot's memory is private to its owner, who is not the one asking.";

function memoryClosed(scope: MemoryScopeResolution): boolean {
  return !scope.forOwner && scope.botOnly !== true;
}

const CREDENTIAL_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|password)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{12,}/i,
];

export function looksLikeCredential(text: string): boolean {
  return CREDENTIAL_PATTERNS.some((re) => re.test(text));
}

export class SqliteMarkdownMemoryStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS demos_memory_docs (
        owner_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        path TEXT NOT NULL,
        content TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, scope, bot_id, path)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_memory_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        path TEXT NOT NULL,
        revision INTEGER NOT NULL,
        content TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
    `);
  }

  readDoc(ownerId: string, scope: MemoryScope, botId: string, path: "MEMORY.md" | "ARCHIVE.md" = "MEMORY.md"): StoredMemoryDoc | undefined {
    const targetBot = scope === "user" ? "__shared__" : botId;
    const row = this.#db
      .prepare("SELECT content, revision, updated_at FROM demos_memory_docs WHERE owner_id = ? AND scope = ? AND bot_id = ? AND path = ?")
      .get(ownerId, scope, targetBot, path) as { content: string; revision: number; updated_at: number } | undefined;
    if (!row) return undefined;
    return {
      ownerId,
      scope,
      botId: targetBot,
      path,
      content: row.content,
      revision: Number(row.revision),
      updatedAt: Number(row.updated_at),
    };
  }

  commitDoc(input: {
    ownerId: string;
    scope: MemoryScope;
    botId: string;
    path?: "MEMORY.md" | "ARCHIVE.md";
    content: string;
    expectedRevision?: number;
    actorId: string;
    now?: number;
  }): StoredMemoryDoc {
    const path = input.path ?? "MEMORY.md";
    const targetBot = input.scope === "user" ? "__shared__" : input.botId;
    const now = input.now ?? Date.now();
    this.#db.exec("SAVEPOINT demos_commit_doc");
    try {
      const existing = this.readDoc(input.ownerId, input.scope, targetBot, path);
      if (input.expectedRevision !== undefined) {
        const currentRev = existing?.revision ?? 0;
        if (currentRev !== input.expectedRevision) {
          throw new Error(`Memory revision conflict: expected ${input.expectedRevision}, got ${currentRev}`);
        }
      }
      const nextRev = (existing?.revision ?? 0) + 1;
      this.#db
        .prepare(
          `INSERT INTO demos_memory_docs (owner_id, scope, bot_id, path, content, revision, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(owner_id, scope, bot_id, path) DO UPDATE SET
             content = excluded.content,
             revision = excluded.revision,
             updated_at = excluded.updated_at`,
        )
        .run(input.ownerId, input.scope, targetBot, path, input.content, nextRev, now);
      this.#db
        .prepare(
          `INSERT INTO demos_memory_revisions (owner_id, scope, bot_id, path, revision, content, actor_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(input.ownerId, input.scope, targetBot, path, nextRev, input.content, input.actorId, now);
      this.#db.exec("RELEASE SAVEPOINT demos_commit_doc");
      return {
        ownerId: input.ownerId,
        scope: input.scope,
        botId: targetBot,
        path,
        content: input.content,
        revision: nextRev,
        updatedAt: now,
      };
    } catch (err) {
      this.#db.exec("ROLLBACK TO SAVEPOINT demos_commit_doc; RELEASE SAVEPOINT demos_commit_doc");
      throw err;
    }
  }

  archiveEndedEntries(ownerId: string, scope: MemoryScope, botId: string, today: string, now = Date.now()): void {
    const active = this.readDoc(ownerId, scope, botId, "MEMORY.md");
    if (!active?.content.trim()) return;
    const kept: string[] = [];
    const expired: string[] = [];
    for (const line of active.content.split("\n")) {
      if (!line.trim()) continue;
      const ended = endDate(line);
      if (ended && ended < today) expired.push(line);
      else kept.push(line);
    }
    if (expired.length === 0) return;
    const archive = this.readDoc(ownerId, scope, botId, "ARCHIVE.md");
    const nextArchive = `${[archive?.content.trimEnd() ?? "", ...expired].filter(Boolean).join("\n")}\n`;
    this.commitDoc({
      ownerId,
      scope,
      botId,
      path: "ARCHIVE.md",
      content: nextArchive,
      actorId: ownerId,
      now,
    });
    this.commitDoc({
      ownerId,
      scope,
      botId,
      path: "MEMORY.md",
      content: kept.length ? `${kept.join("\n")}\n` : "",
      expectedRevision: active.revision,
      actorId: ownerId,
      now,
    });
  }

  loadPromptText(opts: { ownerId: string; botId: string; botOnly?: boolean; now?: Date }): string | undefined {
    const now = opts.now ?? new Date();
    const today = latestEndedDate(now);
    const scopes: MemoryScope[] = opts.botOnly ? ["bot"] : ["bot", "user"];
    const docs: MemoryPromptDocument[] = [];
    for (const scope of scopes) {
      this.archiveEndedEntries(opts.ownerId, scope, opts.botId, today, now.getTime());
      const doc = this.readDoc(opts.ownerId, scope, opts.botId, "MEMORY.md");
      if (doc?.content.trim()) {
        docs.push({
          scope,
          path: "MEMORY.md",
          revision: doc.revision,
          updatedAt: new Date(doc.updatedAt).toISOString(),
          content: doc.content,
        });
      }
    }
    return buildAgentMemoryPrompt(docs, agentMemoryMaxBytes()).text;
  }

  applyOperations(opts: {
    ownerId: string;
    botId: string;
    botOnly?: boolean;
    actorId: string;
    today: string;
    operations: readonly {
      action: "add" | "replace" | "remove";
      scope?: "bot" | "user";
      text?: string;
      oldText?: string;
      until?: string;
    }[];
  }): { ok: true; summary: string } | { ok: false; error: string } {
    for (const op of opts.operations) {
      if (op.text && looksLikeCredential(op.text)) {
        return { ok: false, error: "Refused to store secret or credential in memory; store secrets in Vault instead." };
      }
    }
    const grouped = new Map<MemoryScope, (typeof opts.operations)[number][]>();
    for (const op of opts.operations) {
      const scope: MemoryScope = opts.botOnly ? "bot" : (op.scope ?? "bot");
      const list = grouped.get(scope) ?? [];
      list.push(op);
      grouped.set(scope, list);
    }
    const maxBytes = botMemoryMaxBytes();
    const summaries: string[] = [];
    for (const [scope, ops] of grouped.entries()) {
      const current = this.readDoc(opts.ownerId, scope, opts.botId, "MEMORY.md");
      let lines = (current?.content ?? "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      for (const op of ops) {
        if (op.action === "remove") {
          const needle = (op.oldText ?? op.text ?? "").trim();
          if (!needle) return { ok: false, error: "remove requires oldText or text." };
          lines = lines.filter((l) => !l.includes(needle));
        } else if (op.action === "replace") {
          const needle = (op.oldText ?? "").trim();
          const replacement = (op.text ?? "").trim();
          if (!needle || !replacement) return { ok: false, error: "replace requires oldText and text." };
          const stamped = stampMemoryEntry(`- ${replacement.replace(/^-\s*/, "")}`, opts.today, op.until ?? "");
          const idx = lines.findIndex((l) => l.includes(needle));
          if (idx === -1) lines.push(stamped);
          else lines[idx] = stamped;
        } else {
          const raw = (op.text ?? "").trim();
          if (!raw) return { ok: false, error: "add requires text." };
          const bullet = `- ${raw.replace(/^-\s*/, "")}`;
          const stamped = stampMemoryEntry(bullet, opts.today, op.until ?? "");
          if (!lines.some((l) => l.includes(raw))) lines.push(stamped);
        }
      }
      const nextContent = lines.length ? `${lines.join("\n")}\n` : "";
      if (byteLength(nextContent) > maxBytes) {
        return {
          ok: false,
          error: `Memory exceeds ${maxBytes} bytes (${byteLength(nextContent)} bytes). Condense or remove older entries in the same remember call.`,
        };
      }
      this.commitDoc({
        ownerId: opts.ownerId,
        scope,
        botId: opts.botId,
        path: "MEMORY.md",
        content: nextContent,
        ...(current ? { expectedRevision: current.revision } : {}),
        actorId: opts.actorId,
      });
      summaries.push(`${scope}: ${lines.length} entries (${byteLength(nextContent)}/${maxBytes}B)`);
    }
    return { ok: true, summary: summaries.join("; ") };
  }

  recall(opts: { ownerId: string; botId: string; botOnly?: boolean; query?: string; past?: boolean }): string {
    const scopes: MemoryScope[] = opts.botOnly ? ["bot"] : ["bot", "user"];
    const paths: ("MEMORY.md" | "ARCHIVE.md")[] = opts.past ? ["ARCHIVE.md", "MEMORY.md"] : ["MEMORY.md"];
    const q = opts.query?.trim().toLowerCase() ?? "";
    const out: string[] = [];
    for (const scope of scopes) {
      for (const path of paths) {
        const doc = this.readDoc(opts.ownerId, scope, opts.botId, path);
        if (!doc?.content.trim()) continue;
        const matched = doc.content.split("\n").filter((l) => l.trim() && (!q || l.toLowerCase().includes(q)));
        if (matched.length) {
          out.push(`### ${scope}/${path}\n${matched.slice(-40).join("\n")}`);
        }
      }
    }
    return out.length ? out.join("\n\n") : "No matching memory entries.";
  }

  listEntries(ownerId: string, botId: string, botOnly = false): MemoryListItem[] {
    const scopes: MemoryScope[] = botOnly ? ["bot"] : ["bot", "user"];
    const items: MemoryListItem[] = [];
    for (const scope of scopes) {
      const doc = this.readDoc(ownerId, scope, botId, "MEMORY.md");
      if (!doc?.content.trim()) continue;
      const lines = doc.content
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      lines.forEach((line, idx) => {
        items.push({
          id: `${scope}_${idx}_${doc.revision}`,
          scope,
          topic: scope === "user" ? "Shared" : "Bot",
          text: line.replace(/^-\s*/, ""),
          updatedAt: doc.updatedAt,
        });
      });
    }
    return items;
  }
}

export function createRakazoMemoryExtension(
  store: SqliteMarkdownMemoryStore,
  resolveScope: (conversationId: number) => MemoryScopeResolution,
): Extension {
  const opSchema = obj({
    action: str(),
    scope: opt(str()),
    text: opt(str()),
    oldText: opt(str()),
    until: opt(str()),
  });

  const remember = defineTool({
    name: "remember",
    description:
      "Atomically add, replace, or remove durable preferences, standing rules, or ongoing work notes in MEMORY.md. Never store passwords or API keys.",
    parameters: obj({ operations: arr(opSchema) }),
    replay: "safe",
    async execute(args, api) {
      const scope = resolveScope(Number(api.conversationId));
      if (!scope.forOwner) {
        return { output: [{ type: "text", text: "Only this Bot's owner can change what it remembers." }], isError: true };
      }
      const today = latestEndedDate(new Date());
      const ops = args.operations.map((o) => {
        const memScope: MemoryScope | undefined = o.scope === "user" || o.scope === "bot" ? o.scope : undefined;
        return {
          action: (o.action === "replace" || o.action === "remove" ? o.action : "add") as "add" | "replace" | "remove",
          ...(memScope !== undefined ? { scope: memScope } : {}),
          ...(o.text !== undefined ? { text: o.text } : {}),
          ...(o.oldText !== undefined ? { oldText: o.oldText } : {}),
          ...(o.until !== undefined ? { until: o.until } : {}),
        };
      });
      const res = store.applyOperations({
        ownerId: scope.ownerId,
        botId: scope.botId,
        ...(scope.botOnly !== undefined ? { botOnly: scope.botOnly } : {}),
        actorId: scope.ownerId,
        today,
        operations: ops,
      });
      if (!res.ok) return { output: [{ type: "text", text: res.error }], isError: true };
      return { output: [{ type: "text", text: `Saved memory (${res.summary}).` }] };
    },
  });

  const recallMemory = defineTool({
    name: "recall_memory",
    description: "Search active MEMORY.md or past dated work logs in ARCHIVE.md (set past: true for historical logs).",
    parameters: obj({ query: opt(str()), past: opt(bool()) }),
    replay: "safe",
    async execute(args, api) {
      const scope = resolveScope(Number(api.conversationId));
      if (memoryClosed(scope)) return { output: [{ type: "text", text: PRIVATE_MEMORY }], isError: true };
      const text = store.recall({
        ownerId: scope.ownerId,
        botId: scope.botId,
        ...(scope.botOnly !== undefined ? { botOnly: scope.botOnly } : {}),
        ...(args.query !== undefined ? { query: args.query } : {}),
        ...(args.past !== undefined ? { past: args.past } : {}),
      });
      return { output: [{ type: "text", text }] };
    },
  });

  return defineExtension({
    name: "rakazo.memory",
    sections: [
      section("memory", (input) => {
        const scope = resolveScope(Number(input.conversationId));
        if (memoryClosed(scope)) return undefined;
        return store.loadPromptText({
          ownerId: scope.ownerId,
          botId: scope.botId,
          ...(scope.botOnly !== undefined ? { botOnly: scope.botOnly } : {}),
        });
      }),
    ],
    tools: [remember, recallMemory],
  });
}
