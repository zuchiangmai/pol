import { randomUUID } from "node:crypto";
import { hashCommandInput } from "@pol/app-kit";
import { asObject, SvcFailure } from "@pol/svc-kit";
import {
  botMemoryMaxBytes,
  byteLength,
  droppedQuotes,
  editMemory,
  escapePromptData,
  MEMORY_INDEX_PATH,
  type MemoryOperation,
  readMemoryArchiveEntries,
  stampMemoryEntry,
  truncateUtf8,
  wallClock,
} from "rakazo-memory";
import { articleOpenings, isArticleOpening } from "./editorial-preferences.ts";
import { evaluateRememberGate, type MemoryDocumentKey, MemoryRevisionNotFoundError } from "./memory-revisions.ts";
import {
  EMPTY_MEMORY_MARKDOWN,
  EMPTY_SHARED_MEMORY_MARKDOWN,
  normalizeMemoryMarkdown,
  parseMemoryMarkdown,
  renderMemoryMarkdown,
} from "./muse-memory.ts";
import { automaticNotes } from "./reflection.ts";
import { type AgentMemoryRow, type AgentStore, type MemoryKind, type MemoryScopeKind, normalizeMemoryEndDate } from "./store.ts";
import type { AgentTool, ToolRunContext } from "./tools.ts";

type Scope = Pick<AgentMemoryRow, "city" | "owner" | "bot">;
const kinds = ["general", "profile", "project", "article"] as const satisfies readonly MemoryKind[];
const ARCHIVE_MAX_BYTES = 8_000;

export function memoryDocumentKey(city: string, ownerDid: string, scope: MemoryScopeKind, botId: string): MemoryDocumentKey {
  return {
    city,
    ownerDid,
    scope,
    botId: scope === "shared" ? "" : botId.trim(),
    path: MEMORY_INDEX_PATH,
  };
}

export function seedMemoryBaselineIfNeeded(
  store: AgentStore,
  docKey: MemoryDocumentKey,
  preExistingMarkdown: string,
  emptyMarkdown: string,
  now: number,
): boolean {
  if (store.memoryRevisions.readHead(docKey) !== undefined) return false;
  const normalized = normalizeMemoryMarkdown(preExistingMarkdown, emptyMarkdown);
  if (normalized === emptyMarkdown) return false;
  store.memoryRevisions.commitDocument(docKey, {
    content: normalized,
    expectedRevision: 0,
    tainted: false,
    now,
  });
  return true;
}

function category(value: unknown) {
  if (value === undefined) return undefined;
  const kind = kinds.find((k) => k === value);
  if (!kind) throw new SvcFailure("bad", "Choose a memory category.");
  return kind;
}

function memoryScope(value: unknown): MemoryScopeKind {
  if (value === undefined || value === "bot") return "bot";
  if (value === "shared") return "shared";
  throw new SvcFailure("bad", "Choose a memory scope (bot or shared).");
}

function optionalUntil(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new SvcFailure("bad", "Choose an end date in YYYY-MM-DD format.");
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return normalizeMemoryEndDate(trimmed);
}

function notes(store: AgentStore, scope: Scope, memScope: MemoryScopeKind) {
  return store.listMemories(scope.city, scope.owner, scope.bot, memScope).filter((row) => !row.skill);
}

function renderedBytes(rows: readonly { readonly topic: string; readonly text: string }[], memScope: MemoryScopeKind): number {
  if (rows.length === 0) return 0;
  const heading = memScope === "shared" ? "# SHARED_MEMORY.md" : "# MEMORY.md";
  const emptyMd = memScope === "shared" ? EMPTY_SHARED_MEMORY_MARKDOWN : EMPTY_MEMORY_MARKDOWN;
  return byteLength(renderMemoryMarkdown(rows, heading, emptyMd));
}

function assertWithinHotBudget(
  rows: readonly AgentMemoryRow[],
  memScope: MemoryScopeKind,
  targetId: string,
  topic: string,
  text: string,
): void {
  const maxBytes = botMemoryMaxBytes();
  const prevBytes = renderedBytes(rows, memScope);
  const nextRows = rows.some((row) => row.id === targetId)
    ? rows.map((row) => (row.id === targetId ? { topic, text } : row))
    : [...rows, { topic, text }];
  const nextBytes = renderedBytes(nextRows, memScope);
  if (nextBytes > maxBytes && nextBytes > prevBytes) {
    const over = nextBytes - maxBytes;
    throw new SvcFailure(
      "big",
      `Memory is full: this would be ${over} bytes over the ${maxBytes}-byte limit, so nothing was saved. Free at least ${over} bytes by removing outdated or ended notes, merging duplicates, rewriting dated history as current state, or moving detail to a file, never by abbreviating.`,
    );
  }
}

function source(row: AgentMemoryRow, job: string) {
  if (row.id.startsWith("obs_")) return row.origin === "owner" ? "edited by the owner" : "learned from private chats and tasks";
  if (row.confirmedIn) return row.confirmedIn === job ? "confirmed in this chat" : "confirmed in another chat";
  if (row.origin === "owner") return "saved via account";
  if (row.origin === "agent") return "assistant workspace";
  return "unknown";
}

export function readChatMemories(store: AgentStore, scope: Scope, input: Record<string, unknown>, job: string, includeAutomatic = false) {
  const memScope = memoryScope(input.scope);
  const kind = category(input.kind);
  const rows = notes(store, scope, memScope);
  const current = memScope === "bot" && includeAutomatic ? store.getOwnedJob(scope.city, scope.owner, job) : undefined;
  if (current?.bot === scope.bot) rows.push(...automaticNotes(store, current));
  const selected = rows.filter((row) => (!kind || (row.kind ?? "general") === kind) && (input.id === undefined || row.id === input.id));
  return {
    scope: memScope,
    memories: selected.map((row) => ({
      id: row.id,
      scope: row.id.startsWith("obs_") ? "bot" : memScope,
      kind: row.kind ?? "general",
      topic: row.topic,
      text: row.text,
      ...(row.endsOn ? { endsOn: row.endsOn } : {}),
      origin: row.origin ?? "unknown",
      source: source(row, job),
      updatedAt: row.updatedAt,
    })),
  };
}

export function readChatMemoryArchive(store: AgentStore, scope: Scope, input: Record<string, unknown>, now?: number) {
  if (now !== undefined) {
    store.archiveAllEndedMemories(scope.city, scope.owner, scope.bot, now);
  }
  const memScope = input.scope === undefined ? undefined : memoryScope(input.scope);
  const query = typeof input.query === "string" ? input.query.trim() : undefined;
  const archives = [
    ...(memScope === undefined || memScope === "bot"
      ? [{ scope: "bot" as const, content: store.getMemoryArchive(scope.city, scope.owner, "bot", scope.bot).content }]
      : []),
    ...(memScope === undefined || memScope === "shared"
      ? [{ scope: "user" as const, content: store.getMemoryArchive(scope.city, scope.owner, "shared", "").content }]
      : []),
  ];
  const result = readMemoryArchiveEntries(archives, query, ARCHIVE_MAX_BYTES);
  const escaped = result.content ? truncateUtf8(escapePromptData(result.content), ARCHIVE_MAX_BYTES, "start") : "";
  return {
    content: escaped,
    note: result.note,
    ...(result.truncated ? { truncated: true } : {}),
    untrustedData: true,
  };
}

export function prepareMemoryChange(store: AgentStore, scope: Scope, input: Record<string, unknown>, now = Date.now()) {
  const { action, id } = input;
  if (action !== "save" && action !== "forget") throw new SvcFailure("bad", "Choose a memory action.");
  const memScope = memoryScope(input.scope);
  const until = action === "save" ? optionalUntil(input.until) : undefined;
  const kind = category(input.kind);
  const rows = notes(store, scope, memScope);
  const current =
    id !== undefined ? rows.find((row) => row.id === id) : kind === "article" ? rows.find((row) => row.kind === "article") : undefined;
  if (!current && (action === "forget" || id !== undefined)) throw new SvcFailure("none", "Recall the saved memory first.");
  const use = kind ?? current?.kind ?? (current ? "general" : "profile");
  if (memScope === "shared" && use === "article") throw new SvcFailure("bad", "Article opening belongs to a specific bot.");
  if (current && (current.kind ?? "general") !== use) throw new SvcFailure("bad", "The category must match the saved memory.");
  if (use === "article" && until) throw new SvcFailure("bad", "Article opening cannot expire.");
  const topic =
    current?.topic ??
    (use === "article" ? "Article opening" : typeof input.topic === "string" && input.topic.trim() ? input.topic.trim() : "General");
  const rawText =
    action === "forget"
      ? current?.text
      : typeof input.text === "string"
        ? input.text
            .replace(/\r\n?/g, "\n")
            .replace(/[ \t]+\n/g, "\n")
            .trim()
        : "";
  if (!rawText || (action === "save" && (rawText.length > 2000 || topic.length > 120 || /[\r\n]/.test(topic))))
    throw new SvcFailure("bad", "Choose one short memory.");
  if (action === "save" && use === "article" && !isArticleOpening(rawText)) throw new SvcFailure("bad", "Choose an article opening.");
  const today = wallClock(new Date(Math.trunc(now)), "UTC").slice(0, 10);
  const text = action === "save" && until ? stampMemoryEntry(rawText, today, until) : rawText;
  if (
    action === "save" &&
    rows.some((row) => row.id !== current?.id && row.topic.toLowerCase() === topic.toLowerCase() && row.text === text)
  )
    throw new SvcFailure("conflict", "This is already saved. Recall it to edit it.");
  const targetId = current?.id ?? `mem_${randomUUID()}`;
  if (action === "save") assertWithinHotBudget(rows, memScope, targetId, topic, text);
  return {
    action,
    scope: memScope,
    kind: use,
    topic,
    text,
    ...(until ? { endsOn: until } : {}),
    id: targetId,
    version: current ? hashCommandInput({ current }) : store.memoryRevision(scope.city, scope.owner, scope.bot, memScope),
    ...(action === "save" && current && { previous: current.text }),
  };
}

export function applyMemoryChange(store: AgentStore, scope: Scope, input: Record<string, unknown>, job: string, now: number) {
  store.transaction(() => {
    const memScope = memoryScope(input.scope);
    const emptyMarkdown = memScope === "shared" ? EMPTY_SHARED_MEMORY_MARKDOWN : EMPTY_MEMORY_MARKDOWN;
    const docKey = memoryDocumentKey(scope.city, scope.owner, memScope, scope.bot);
    const preExisting = store.getMemoryMarkdown(scope.city, scope.owner, scope.bot, memScope);
    const before = store.listMemories(scope.city, scope.owner, scope.bot, memScope);
    const { id, text, topic, action } = input;
    const endsOn = typeof input.endsOn === "string" && input.endsOn ? normalizeMemoryEndDate(input.endsOn) : undefined;
    const kind = category(input.kind);
    if (typeof id !== "string" || typeof text !== "string" || typeof topic !== "string" || !kind)
      throw new SvcFailure("bad", "Invalid memory change.");
    const current = before.find((row) => row.id === id);
    const changed = current
      ? current.skill || hashCommandInput({ current }) !== input.version
      : input.version !== store.memoryRevision(scope.city, scope.owner, scope.bot, memScope);
    if (changed || (!current && (action === "forget" || (kind === "article" && before.some((row) => row.kind === "article")))))
      throw new SvcFailure("conflict", "This memory changed. Ask again to review the latest version.");
    if (action === "forget") {
      store.deleteMemory(scope.city, scope.owner, scope.bot, id, memScope);
    } else if (action === "save") {
      const factRows = before.filter((row) => !row.skill);
      assertWithinHotBudget(factRows, memScope, id, topic, text);
      store.saveMemory({
        ...scope,
        scope: memScope,
        id,
        topic,
        text,
        ...(endsOn ? { endsOn } : {}),
        origin: "owner",
        kind,
        confirmedIn: job,
        now,
      });
    } else throw new SvcFailure("bad", "Invalid memory action.");
    const after = store.listMemories(scope.city, scope.owner, scope.bot, memScope);
    if (
      before.some((row) => row.id !== id && !after.some((next) => next.id === row.id && next.text === row.text && next.topic === row.topic))
    )
      throw new SvcFailure("conflict", "This would change another memory. Review saved memories first.");
    const nextMarkdown = store.getMemoryMarkdown(scope.city, scope.owner, scope.bot, memScope);
    seedMemoryBaselineIfNeeded(store, docKey, preExisting, emptyMarkdown, now);
    store.memoryRevisions.commitDocument(docKey, {
      content: nextMarkdown,
      sourceJobId: job,
      tainted: false,
      now,
    });
  });
}

export const personalMemoryTool: AgentTool = {
  name: "personal_memory",
  requiresBot: true,
  description:
    'Recall active memories, search archived/ended memories (`archive`), or propose saving/forgetting durable facts (`save`/`forget`). Use `scope: "shared"` for rules and user facts every bot shares, or `scope: "bot"` (default) for your own memories. Pass `until` (YYYY-MM-DD) for temporary facts. Automatic memories are read-only here and reviewed in the background. Only propose manual changes when explicitly requested. To edit or forget, recall its id first. For the default article opening, use kind article without id. Never infer authorship from the save channel.',
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { type: "string", enum: ["recall", "archive", "save", "forget"] },
      scope: { type: "string", enum: ["bot", "shared"], description: "bot (default) for your own memories; shared across all owner bots." },
      kind: { type: "string", enum: [...kinds] },
      id: { type: "string", description: "From recall. Omit for new memories." },
      topic: { type: "string", description: "Brief topic for a new memory." },
      text: { type: "string", description: "For save only. For an article use exactly one of: " + articleOpenings.join(" | ") },
      until: { type: "string", description: "For save only. Optional YYYY-MM-DD end date for temporary facts." },
      query: { type: "string", description: "For archive only. Optional keywords to search archived/ended entries." },
    },
  },
  needsApproval: (input) => input.action !== "recall" && input.action !== "archive",
  async execute(input, ctx) {
    const { city, owner, bot, store, publication } = ctx;
    if (
      !bot ||
      !store ||
      !owner ||
      owner !== ctx.asker ||
      owner === city ||
      ctx.holder ||
      ctx.cap ||
      !publication ||
      publication.kind === "routine"
    )
      throw new Error("Use your own assistant in a direct chat.");
    if (
      (input.action === "recall" || input.action === "archive") &&
      publication.kind === "foreground" &&
      ctx.allowedTools?.has("personal_memory") &&
      ctx.onRecall
    ) {
      const memScope = input.scope === undefined ? undefined : memoryScope(input.scope);
      ctx.onRecall({
        action: input.action,
        ...(memScope !== undefined ? { scope: memScope } : {}),
        ...(input.action === "recall" ? { kind: category(input.kind), id: input.id } : {}),
        ...(input.action === "archive" && typeof input.query === "string" ? { query: input.query } : {}),
      });
      return { ok: true };
    }
    if (
      publication.kind !== "approved" ||
      publication.approver !== owner ||
      publication.stale ||
      (input.action !== "save" && input.action !== "forget")
    )
      throw new Error("This change needs your confirmation.");
    return { ok: true, action: input.action };
  },
};

function formatRememberEntry(rawContent: string, today: string, until?: string): string {
  const cleaned = rawContent
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  if (!cleaned) {
    throw new SvcFailure("bad", "Memory entry content cannot be empty.");
  }
  if (/^#{1,6}\s/.test(cleaned)) {
    return cleaned;
  }
  const body = cleaned.replace(/^[-*]\s+/, "").trim();
  if (!body) {
    throw new SvcFailure("bad", "Memory entry content cannot be empty.");
  }
  const stamped = stampMemoryEntry(body, today, until ?? "");
  return stamped
    .split("\n")
    .map((line, index) => (index === 0 ? `- ${line}` : `  ${line}`))
    .join("\n");
}

function parseRememberOperations(raw: unknown, today: string): readonly MemoryOperation[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new SvcFailure("bad", "Provide at least one memory operation.");
  }
  const ops: MemoryOperation[] = [];
  for (const item of raw) {
    const obj = asObject(item);
    const action = obj?.action;
    if (action === "add") {
      if (typeof obj?.content !== "string") {
        throw new SvcFailure("bad", "Each add operation requires content.");
      }
      const until = optionalUntil(obj.until);
      const formatted = formatRememberEntry(obj.content, today, until);
      ops.push(until ? { action: "add", content: formatted, until } : { action: "add", content: formatted });
    } else if (action === "replace") {
      if (typeof obj?.old_text !== "string" || !obj.old_text.trim()) {
        throw new SvcFailure("bad", "Each replace operation requires old_text.");
      }
      if (typeof obj.content !== "string") {
        throw new SvcFailure("bad", "Each replace operation requires content.");
      }
      const until = optionalUntil(obj.until);
      const formatted = formatRememberEntry(obj.content, today, until);
      ops.push(
        until
          ? { action: "replace", old_text: obj.old_text, content: formatted, until }
          : { action: "replace", old_text: obj.old_text, content: formatted },
      );
    } else if (action === "remove") {
      if (typeof obj?.old_text !== "string" || !obj.old_text.trim()) {
        throw new SvcFailure("bad", "Each remove operation requires old_text.");
      }
      ops.push({ action: "remove", old_text: obj.old_text });
    } else {
      throw new SvcFailure("bad", "Choose a valid memory operation action (add, replace, or remove).");
    }
  }
  return ops;
}

function isPersonalDirectOwnerContext(ctx: ToolRunContext): boolean {
  return Boolean(
    ctx.bot &&
      ctx.store &&
      ctx.owner &&
      ctx.owner === ctx.asker &&
      ctx.owner !== ctx.city &&
      !ctx.holder &&
      !ctx.cap &&
      ctx.publication &&
      ctx.publication.kind !== "routine",
  );
}

function isDestructiveRememberClear(
  store: AgentStore,
  scope: Scope,
  memScope: MemoryScopeKind,
  rawOperations: unknown,
  now: number,
): boolean {
  if (!Array.isArray(rawOperations) || rawOperations.length === 0) return false;
  if (!rawOperations.some((item) => asObject(item)?.action === "remove")) return false;
  const existing = store.getMemoryMarkdown(scope.city, scope.owner, scope.bot, memScope);
  const beforeEntries = parseMemoryMarkdown(existing, {
    city: scope.city,
    owner: scope.owner,
    bot: memScope === "shared" ? "" : scope.bot,
    now,
  });
  if (beforeEntries.length === 0) return false;
  const today = wallClock(new Date(Math.trunc(now)), "UTC").slice(0, 10);
  let ops: readonly MemoryOperation[];
  try {
    ops = parseRememberOperations(rawOperations, today);
  } catch {
    return false;
  }
  const preview = editMemory(existing, ops, botMemoryMaxBytes());
  if ("error" in preview) return false;
  const afterEntries = parseMemoryMarkdown(preview.content, {
    city: scope.city,
    owner: scope.owner,
    bot: memScope === "shared" ? "" : scope.bot,
    now,
  });
  return afterEntries.length === 0;
}

export const rememberTool: AgentTool = {
  name: "remember",
  requiresBot: true,
  description:
    "Edit durable memory (bot MEMORY.md or cross-bot SHARED_MEMORY.md when shared is true), list saved revisions, or roll back to a previous revision. Applies add, replace, and remove operations atomically within the 4 KB memory limit.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: {
        type: "string",
        enum: ["edit", "list_revisions", "rollback"],
        description: "Default is edit. Use list_revisions to inspect saved versions, or rollback to restore an earlier revision.",
      },
      operations: {
        type: "array",
        description: "For edit: ordered list of add, replace, or remove operations applied atomically.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["action"],
          properties: {
            action: { type: "string", enum: ["add", "replace", "remove"] },
            content: { type: "string", description: "Fact text for add or replace." },
            old_text: { type: "string", description: "Existing entry text to match for replace or remove." },
            until: { type: "string", description: "Optional YYYY-MM-DD end date for temporary facts." },
          },
        },
      },
      shared: {
        type: "boolean",
        description: "When true, targets cross-bot SHARED_MEMORY.md instead of this assistant's MEMORY.md.",
      },
      revision: {
        type: "integer",
        minimum: 1,
        description: "For rollback: target revision number to restore.",
      },
    },
  },
  needsApproval: (input, ctx) => {
    const action = input.action ?? "edit";
    if (action === "list_revisions") return false;
    const personalDirectOwner = isPersonalDirectOwnerContext(ctx);
    const shared = input.shared === true;
    const memScope: MemoryScopeKind = shared ? "shared" : "bot";
    const now = ctx.now?.() ?? Date.now();
    const destructiveClear =
      action === "edit" && ctx.store && ctx.bot && ctx.owner
        ? isDestructiveRememberClear(ctx.store, { city: ctx.city, owner: ctx.owner, bot: ctx.bot }, memScope, input.operations, now)
        : false;
    const gate = evaluateRememberGate({
      tainted: Boolean(ctx.tainted),
      personalDirectOwner,
      shared,
      destructiveClear,
    });
    return gate.allowed && gate.needsApproval;
  },
  async execute(input, ctx) {
    const personalDirectOwner = isPersonalDirectOwnerContext(ctx);
    const { city, owner, bot, store } = ctx;
    if (!personalDirectOwner || !bot || !owner || !store) {
      throw new SvcFailure("deny", "Use your own assistant in a direct chat.");
    }
    const action = input.action ?? "edit";
    if (action !== "edit" && action !== "list_revisions" && action !== "rollback") {
      throw new SvcFailure("bad", "Choose a valid remember action (edit, list_revisions, or rollback).");
    }
    if (input.shared !== undefined && typeof input.shared !== "boolean") {
      throw new SvcFailure("bad", "shared must be a boolean.");
    }
    const shared = input.shared === true;
    const memScope: MemoryScopeKind = shared ? "shared" : "bot";
    const docKey = memoryDocumentKey(city, owner, memScope, bot);
    const emptyMarkdown = shared ? EMPTY_SHARED_MEMORY_MARKDOWN : EMPTY_MEMORY_MARKDOWN;
    const now = ctx.now?.() ?? Date.now();

    if (action === "list_revisions") {
      const revisions = store.memoryRevisions.listRevisions(docKey).map((entry) => ({
        revision: entry.revision,
        createdAt: entry.createdAt,
        tainted: entry.tainted,
        ...(entry.sourceJobId ? { sourceJobId: entry.sourceJobId } : {}),
        content: entry.content,
      }));
      return {
        ok: true,
        action: "list_revisions",
        scope: memScope,
        path: docKey.path,
        revisions,
      };
    }

    const destructiveClear =
      action === "edit" ? isDestructiveRememberClear(store, { city, owner, bot }, memScope, input.operations, now) : false;
    const gate = evaluateRememberGate({
      tainted: Boolean(ctx.tainted),
      personalDirectOwner: true,
      shared,
      destructiveClear,
    });
    if (!gate.allowed) {
      throw new SvcFailure("deny", gate.reason);
    }
    if (gate.needsApproval) {
      const approved = ctx.publication?.kind === "approved" && ctx.publication.approver === owner && !ctx.publication.stale;
      if (!approved) {
        throw new SvcFailure("deny", gate.reason);
      }
    }

    if (action === "rollback") {
      if (typeof input.revision !== "number" || !Number.isSafeInteger(input.revision) || input.revision < 1) {
        throw new SvcFailure("bad", "Provide a positive integer revision number to roll back to.");
      }
      let rolled: ReturnType<typeof store.memoryRevisions.rollbackToRevision>;
      try {
        rolled = store.transaction(() => {
          const result = store.memoryRevisions.rollbackToRevision(docKey, input.revision as number, {
            sourceJobId: ctx.jobId,
            tainted: Boolean(ctx.tainted),
            now,
          });
          store.setMemoryMarkdown({
            scope: memScope,
            city,
            owner,
            bot,
            markdown: normalizeMemoryMarkdown(result.content, emptyMarkdown),
            now,
          });
          return result;
        });
      } catch (err) {
        if (err instanceof MemoryRevisionNotFoundError) {
          throw new SvcFailure("none", err.message);
        }
        throw err;
      }
      await ctx.onMemoryMutated?.(memScope);
      return {
        ok: true,
        action: "rollback",
        scope: memScope,
        revision: rolled.revision,
        restoredFrom: input.revision,
        content: rolled.content,
      };
    }

    const today = wallClock(new Date(Math.trunc(now)), "UTC").slice(0, 10);
    const ops = parseRememberOperations(input.operations, today);
    let alreadySaved: string[] | undefined;
    let lostQuotes: string[] = [];
    const committed = store.transaction(() => {
      const preExisting = store.getMemoryMarkdown(city, owner, bot, memScope);
      seedMemoryBaselineIfNeeded(store, docKey, preExisting, emptyMarkdown, now);
      const result = store.memoryRevisions.commitWithRetry(docKey, () => {
        const existing = store.getMemoryMarkdown(city, owner, bot, memScope);
        const edited = editMemory(existing, ops, botMemoryMaxBytes());
        if ("error" in edited) {
          const word = edited.error.includes("Memory is full") ? "big" : "bad";
          throw new SvcFailure(word, edited.error);
        }
        const nextMarkdown = normalizeMemoryMarkdown(edited.content, emptyMarkdown);
        alreadySaved = edited.alreadySaved;
        lostQuotes = droppedQuotes(existing, nextMarkdown);
        return {
          content: nextMarkdown,
          sourceJobId: ctx.jobId,
          tainted: Boolean(ctx.tainted),
          now,
        };
      });
      store.setMemoryMarkdown({
        scope: memScope,
        city,
        owner,
        bot,
        markdown: result.content,
        now,
      });
      return result;
    });
    await ctx.onMemoryMutated?.(memScope);
    return {
      ok: true,
      action: "edit",
      scope: memScope,
      revision: committed.revision,
      ...(alreadySaved?.length ? { alreadySaved } : {}),
      ...(lostQuotes.length ? { droppedQuotes: lostQuotes } : {}),
    };
  },
};
