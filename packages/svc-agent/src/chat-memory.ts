import { randomUUID } from "node:crypto";
import { hashCommandInput } from "@pol/app-kit";
import { SvcFailure } from "@pol/svc-kit";
import {
  botMemoryMaxBytes,
  byteLength,
  escapePromptData,
  readMemoryArchiveEntries,
  stampMemoryEntry,
  truncateUtf8,
  wallClock,
} from "rakazo-memory";
import { articleOpenings, isArticleOpening } from "./editorial-preferences.ts";
import { EMPTY_MEMORY_MARKDOWN, EMPTY_SHARED_MEMORY_MARKDOWN, renderMemoryMarkdown } from "./muse-memory.ts";
import { automaticNotes } from "./reflection.ts";
import { type AgentMemoryRow, type AgentStore, type MemoryKind, type MemoryScopeKind, normalizeMemoryEndDate } from "./store.ts";
import type { AgentTool } from "./tools.ts";

type Scope = Pick<AgentMemoryRow, "city" | "owner" | "bot">;
const kinds = ["general", "profile", "project", "article"] as const satisfies readonly MemoryKind[];
const ARCHIVE_MAX_BYTES = 8_000;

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
  });
}

export const personalMemoryTool: AgentTool = {
  name: "personal_memory",
  requiresBot: true,
  description:
    'Recall active notes, search archived/ended notes (`archive`), or propose saving/forgetting durable facts (`save`/`forget`). Use `scope: "shared"` for rules and user facts every bot shares, or `scope: "bot"` (default) for your own notes. Pass `until` (YYYY-MM-DD) for temporary facts. Automatic notes are read-only here and reviewed in the background. Only propose manual changes when explicitly requested. To edit or forget, recall its id first. For the default article opening, use kind article without id. Never infer authorship from the save channel.',
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { type: "string", enum: ["recall", "archive", "save", "forget"] },
      scope: { type: "string", enum: ["bot", "shared"], description: "bot (default) for your own notes; shared across all owner bots." },
      kind: { type: "string", enum: [...kinds] },
      id: { type: "string", description: "From recall. Omit for new notes." },
      topic: { type: "string", description: "Brief topic for a new note." },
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
