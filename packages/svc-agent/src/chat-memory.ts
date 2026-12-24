import { randomUUID } from "node:crypto";
import { hashCommandInput } from "@pol/app-kit";
import { SvcFailure } from "@pol/svc-kit";
import { botMemoryMaxBytes, byteLength, stampMemoryEntry, wallClock } from "rakazo-memory";
import { articleOpenings, isArticleOpening } from "./editorial-skills.ts";
import { EMPTY_MEMORY_MARKDOWN, renderMemoryMarkdown } from "./muse-memory.ts";
import { builtins } from "./skill-catalog.ts";
import { type AgentMemoryRow, type AgentStore, type MemoryKind, normalizeMemoryEndDate } from "./store.ts";
import type { AgentTool } from "./tools.ts";

type Scope = Pick<AgentMemoryRow, "city" | "owner" | "bot">;
const kinds = ["general", "profile", "project", "article"] as const satisfies readonly MemoryKind[];

function category(value: unknown) {
  if (value === undefined) return undefined;
  const kind = kinds.find((k) => k === value);
  if (!kind) throw new SvcFailure("bad", "Choose a memory category.");
  return kind;
}

function optionalUntil(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new SvcFailure("bad", "Choose an end date in YYYY-MM-DD format.");
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return normalizeMemoryEndDate(trimmed);
}

function optionalShared(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new SvcFailure("bad", "Choose whether this memory is shared.");
  return value;
}

function targetBotFor(scope: Scope, shared: boolean): string {
  return shared ? "shared" : scope.bot;
}

function notes(store: AgentStore, scope: Scope, shared = false) {
  return store.listMemories(scope.city, scope.owner, targetBotFor(scope, shared));
}

function renderedBytes(rows: readonly { readonly topic: string; readonly text: string }[]): number {
  if (rows.length === 0) return 0;
  return byteLength(renderMemoryMarkdown(rows, "# MEMORY.md", EMPTY_MEMORY_MARKDOWN));
}

function assertWithinHotBudget(rows: readonly AgentMemoryRow[], targetId: string, topic: string, text: string): void {
  const maxBytes = botMemoryMaxBytes();
  const prevBytes = renderedBytes(rows);
  const nextRows = rows.some((row) => row.id === targetId)
    ? rows.map((row) => (row.id === targetId ? { topic, text } : row))
    : [...rows, { topic, text }];
  const nextBytes = renderedBytes(nextRows);
  if (nextBytes > maxBytes && nextBytes > prevBytes) {
    const over = nextBytes - maxBytes;
    throw new SvcFailure(
      "big",
      `Memory is full: this would be ${over} bytes over the ${maxBytes}-byte limit, so nothing was saved. Free at least ${over} bytes by removing outdated or ended notes, merging duplicates, rewriting dated history as current state, or moving detail to a file, never by abbreviating.`,
    );
  }
}

function source(row: AgentMemoryRow, job: string) {
  if (row.confirmedIn) return row.confirmedIn === job ? "confirmed in this chat" : "confirmed in another chat";
  if (row.origin === "owner") return "saved via account";
  if (row.origin === "agent") return "assistant workspace";
  return "unknown";
}

function formatRecallRow(row: AgentMemoryRow, shared: boolean, job: string) {
  return {
    id: row.id,
    shared,
    kind: row.kind ?? "general",
    topic: row.topic,
    text: row.text,
    ...(row.endsOn ? { endsOn: row.endsOn } : {}),
    origin: row.origin ?? "unknown",
    source: source(row, job),
    updatedAt: row.updatedAt,
  };
}

export function readChatMemories(store: AgentStore, scope: Scope, input: Record<string, unknown>, job: string) {
  if (input.skill !== undefined) {
    const file =
      typeof input.skill === "string" && !builtins.has(input.skill)
        ? store.readBotSkill(scope.city, scope.owner, scope.bot, input.skill)
        : undefined;
    return { memories: [], ...(file ? { skill: { slug: file.slug, content: file.content } } : { unavailable: true }) };
  }
  const sharedFilter = optionalShared(input.shared);
  const kind = category(input.kind);
  const matches = (row: AgentMemoryRow) => (!kind || (row.kind ?? "general") === kind) && (input.id === undefined || row.id === input.id);
  const combined = [
    ...(sharedFilter === true
      ? []
      : notes(store, scope, false)
          .filter(matches)
          .map((row) => formatRecallRow(row, false, job))),
    ...(sharedFilter === false
      ? []
      : notes(store, scope, true)
          .filter(matches)
          .map((row) => formatRecallRow(row, true, job))),
  ];
  return { memories: combined };
}

export function prepareMemoryChange(store: AgentStore, scope: Scope, input: Record<string, unknown>, now = Date.now()) {
  const { action, id } = input;
  if (action !== "save" && action !== "forget") throw new SvcFailure("bad", "Choose a memory action.");
  const shared = optionalShared(input.shared) === true;
  const targetBot = targetBotFor(scope, shared);
  const until = action === "save" ? optionalUntil(input.until) : undefined;
  const kind = category(input.kind);
  const rows = notes(store, scope, shared);
  const current =
    id !== undefined ? rows.find((row) => row.id === id) : kind === "article" ? rows.find((row) => row.kind === "article") : undefined;
  if (!current && (action === "forget" || id !== undefined)) throw new SvcFailure("none", "Recall the saved memory first.");
  const use = kind ?? current?.kind ?? (current ? "general" : "profile");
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
  if (action === "save") assertWithinHotBudget(rows, targetId, topic, text);
  return {
    action,
    ...(shared ? { shared: true } : {}),
    kind: use,
    topic,
    text,
    ...(until ? { endsOn: until } : {}),
    id: targetId,
    version: current ? hashCommandInput({ current }) : store.memoryRevision(scope.city, scope.owner, targetBot),
    ...(action === "save" && current && { previous: current.text }),
  };
}

export function applyMemoryChange(store: AgentStore, scope: Scope, input: Record<string, unknown>, job: string, now: number) {
  const shared = optionalShared(input.shared) === true;
  const targetBot = targetBotFor(scope, shared);
  store.transaction(() => {
    const before = store.listMemories(scope.city, scope.owner, targetBot);
    const { id, text, topic, action } = input;
    const endsOn = typeof input.endsOn === "string" && input.endsOn ? normalizeMemoryEndDate(input.endsOn) : undefined;
    const kind = category(input.kind);
    if (typeof id !== "string" || typeof text !== "string" || typeof topic !== "string" || !kind)
      throw new SvcFailure("bad", "Invalid memory change.");
    const current = before.find((row) => row.id === id);
    const changed = current
      ? hashCommandInput({ current }) !== input.version
      : input.version !== store.memoryRevision(scope.city, scope.owner, targetBot);
    if (changed || (!current && (action === "forget" || (kind === "article" && before.some((row) => row.kind === "article")))))
      throw new SvcFailure("conflict", "This memory changed. Ask again to review the latest version.");
    if (action === "forget") {
      store.deleteMemory(scope.city, scope.owner, targetBot, id);
    } else if (action === "save") {
      assertWithinHotBudget(before, id, topic, text);
      store.saveMemory({
        city: scope.city,
        owner: scope.owner,
        bot: targetBot,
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
    const after = store.listMemories(scope.city, scope.owner, targetBot);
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
    "Recall active memories or propose saving/forgetting durable facts (`save`/`forget`) in Your memory: MEMORY.md (this Bot's work, `shared: false`/omitted) or Shared memory: MEMORY.md (`shared: true`, facts and preferences about the owner shared across all their Bots). Pass `until` (YYYY-MM-DD) for temporary facts. Only propose manual changes when explicitly requested. To edit or forget, recall its id first. For the default article opening, use kind article without id. Never infer authorship from the save channel.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { type: "string", enum: ["recall", "save", "forget"] },
      shared: {
        type: "boolean",
        description: "Set true for Shared memory: MEMORY.md across all the owner's Bots; false or omit for this Bot's MEMORY.md.",
      },
      kind: { type: "string", enum: [...kinds] },
      skill: { type: "string", description: "For recall, load one Skill by its listed slug." },
      id: { type: "string", description: "From recall. Omit for new memories." },
      topic: { type: "string", description: "Brief topic for a new memory." },
      text: { type: "string", description: "For save only. For an article use exactly one of: " + articleOpenings.join(" | ") },
      until: { type: "string", description: "For save only. Optional YYYY-MM-DD end date for temporary facts." },
      version: { type: "string", description: "Optional version hash from recall when updating or forgetting an entry." },
    },
  },
  needsApproval: (input) => input.action !== "recall",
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
    if (input.action === "recall" && publication.kind === "foreground" && ctx.allowedTools?.has("personal_memory") && ctx.onRecall) {
      const shared = optionalShared(input.shared);
      ctx.onRecall({
        action: "recall",
        ...(shared !== undefined ? { shared } : {}),
        skill: input.skill,
        kind: category(input.kind),
        id: input.id,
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
