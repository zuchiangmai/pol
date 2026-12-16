import { randomUUID } from "node:crypto";
import { hashCommandInput } from "@pol/app-kit";
import { SvcFailure } from "@pol/svc-kit";
import { articleOpenings, isArticleOpening } from "./editorial-preferences.ts";
import { automaticNotes } from "./reflection.ts";
import type { AgentMemoryRow, AgentStore, MemoryKind } from "./store.ts";
import type { AgentTool } from "./tools.ts";

type Scope = Pick<AgentMemoryRow, "city" | "owner" | "bot">;
const kinds = ["general", "profile", "project", "article"] as const satisfies readonly MemoryKind[];

function category(value: unknown) {
  if (value === undefined) return undefined;
  const kind = kinds.find((k) => k === value);
  if (!kind) throw new SvcFailure("bad", "Choose a memory category.");
  return kind;
}

function notes(store: AgentStore, scope: Scope) {
  return store.listMemories(scope.city, scope.owner, scope.bot).filter((row) => !row.skill);
}

function source(row: AgentMemoryRow, job: string) {
  if (row.id.startsWith("obs_")) return row.origin === "owner" ? "edited by the owner" : "learned from private chats and tasks";
  if (row.confirmedIn) return row.confirmedIn === job ? "confirmed in this chat" : "confirmed in another chat";
  if (row.origin === "owner") return "saved via account";
  if (row.origin === "agent") return "assistant workspace";
  return "unknown";
}

export function readChatMemories(store: AgentStore, scope: Scope, input: Record<string, unknown>, job: string, includeAutomatic = false) {
  const kind = category(input.kind);
  const rows = notes(store, scope);
  const current = includeAutomatic ? store.getOwnedJob(scope.city, scope.owner, job) : undefined;
  if (current?.bot === scope.bot) rows.push(...automaticNotes(store, current));
  const selected = rows.filter((row) => (!kind || (row.kind ?? "general") === kind) && (input.id === undefined || row.id === input.id));
  return {
    memories: selected.map((row) => ({
      id: row.id,
      kind: row.kind ?? "general",
      topic: row.topic,
      text: row.text,
      origin: row.origin ?? "unknown",
      source: source(row, job),
      updatedAt: row.updatedAt,
    })),
  };
}

export function prepareMemoryChange(store: AgentStore, scope: Scope, input: Record<string, unknown>) {
  const { action, id } = input;
  if (action !== "save" && action !== "forget") throw new SvcFailure("bad", "Choose a memory action.");
  const kind = category(input.kind);
  const rows = notes(store, scope);
  const current =
    id !== undefined ? rows.find((row) => row.id === id) : kind === "article" ? rows.find((row) => row.kind === "article") : undefined;
  if (!current && (action === "forget" || id !== undefined)) throw new SvcFailure("none", "Recall the saved memory first.");
  const use = kind ?? current?.kind ?? (current ? "general" : "profile");
  if (current && (current.kind ?? "general") !== use) throw new SvcFailure("bad", "The category must match the saved memory.");
  const topic =
    current?.topic ??
    (use === "article" ? "Article opening" : typeof input.topic === "string" && input.topic.trim() ? input.topic.trim() : "General");
  const text =
    action === "forget"
      ? current?.text
      : typeof input.text === "string"
        ? input.text
            .replace(/\r\n?/g, "\n")
            .replace(/[ \t]+\n/g, "\n")
            .trim()
        : "";
  if (!text || (action === "save" && (text.length > 2000 || topic.length > 120 || /[\r\n]/.test(topic))))
    throw new SvcFailure("bad", "Choose one short memory.");
  if (action === "save" && use === "article" && !isArticleOpening(text)) throw new SvcFailure("bad", "Choose an article opening.");
  if (
    action === "save" &&
    rows.some((row) => row.id !== current?.id && row.topic.toLowerCase() === topic.toLowerCase() && row.text === text)
  )
    throw new SvcFailure("conflict", "This is already saved. Recall it to edit it.");
  return {
    action,
    kind: use,
    topic,
    text,
    id: current?.id ?? `mem_${randomUUID()}`,
    version: current ? hashCommandInput({ current }) : store.memoryRevision(scope.city, scope.owner, scope.bot),
    ...(action === "save" && current && { previous: current.text }),
  };
}

export function applyMemoryChange(store: AgentStore, scope: Scope, input: Record<string, unknown>, job: string, now: number) {
  store.transaction(() => {
    const before = store.listMemories(scope.city, scope.owner, scope.bot);
    const { id, text, topic, action } = input;
    const kind = category(input.kind);
    if (typeof id !== "string" || typeof text !== "string" || typeof topic !== "string" || !kind)
      throw new SvcFailure("bad", "Invalid memory change.");
    const current = before.find((row) => row.id === id);
    const changed = current
      ? current.skill || hashCommandInput({ current }) !== input.version
      : input.version !== store.memoryRevision(scope.city, scope.owner, scope.bot);
    if (changed || (!current && (action === "forget" || (kind === "article" && before.some((row) => row.kind === "article")))))
      throw new SvcFailure("conflict", "This memory changed. Ask again to review the latest version.");
    if (action === "forget") {
      store.deleteMemory(scope.city, scope.owner, scope.bot, id);
    } else if (action === "save") {
      store.saveMemory({ ...scope, id, topic, text, origin: "owner", kind, confirmedIn: job, now });
    } else throw new SvcFailure("bad", "Invalid memory action.");
    const after = store.listMemories(scope.city, scope.owner, scope.bot);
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
    "Recall facts and sources. Automatic notes are read-only here and reviewed in the background. Only propose manual changes when explicitly requested. To edit or forget, recall its id first. For the default article opening, use kind article without id. Never infer authorship from the save channel.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { type: "string", enum: ["recall", "save", "forget"] },
      kind: { type: "string", enum: [...kinds] },
      id: { type: "string", description: "From recall. Omit for new notes." },
      topic: { type: "string", description: "Brief topic for a new note." },
      text: { type: "string", description: "For save only. For an article use exactly one of: " + articleOpenings.join(" | ") },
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
      ctx.onRecall({ kind: category(input.kind), id: input.id });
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
