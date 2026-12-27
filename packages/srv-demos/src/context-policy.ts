import { createHash } from "node:crypto";
import type { AssistantMessage, ImageContent, Message, Models, TextContent, ToolResultMessage, Usage } from "@earendil-works/pi-ai";
import { contentText, getSystemMessageText } from "@earendil-works/pi-ai";
import {
  type CompactionPolicy,
  type CompactionSettings,
  CompactionTask,
  defineExtension,
  type Extension,
  GenerationTask,
  hook,
  ProviderDoc,
  type ToolExecutionResult,
  ToolTask,
  type Wrap,
} from "@earendil-works/pi-durable";
import { redactKeptToolText, sliceWellFormed, TOOL_RESULT_UNAVAILABLE, ToolResultRecovery, textBoundary } from "rakazo-context";
import type { ConversationScope } from "./collab.ts";

export const DEFAULT_COMPACTION_TARGET_TOKENS = 48_000;
export const TOP_LEVEL_TOOL_RESULT_MAX_CHARS = 12_000;
export const COLD_TOOL_RESULT_MAX_CHARS = 1_024;
export const RECENT_FULL_TOOL_RESULTS = 3;
export const RECENT_FULL_TOOL_RESULT_TOKENS = 8_192;
export const MAX_COLD_TOOL_IMAGES = 2;
export const RECOVERY_CONVERSATION_MAX_BYTES = 4 * 1024 * 1024;
export const MAX_COMPACTION_SOURCE_CHARS = 160_000;
export const MAX_COMPACTED_SUMMARY_CHARS = 14_000;
export const DEFAULT_WARM_CACHE_TTL_MS = 5 * 60_000;
export const TOOL_RESULT_URI_PREFIX = "tool-result://";
export const SKILL_URI_PREFIX = "skill://";

export const SYSTEM_SECTION_ORDER = ["instructions", "senders", "codemode", "mcp_connectors", "skills", "memory"] as const;

const MAX_RESERVE_TOKENS = 32_768;
const MAX_KEEP_RECENT_TOKENS = 20_000;
const FALLBACK_CONTEXT_WINDOW = 128_000;
const CHARS_PER_TOKEN = 3.5;
const IMAGE_TOKENS_ESTIMATE = 1_372;
const MESSAGE_FRAMING_TOKENS = 16;
const SHORT_JSON_LEAF = 128;
const MIN_KEPT_LEAF = 64;
const ENCODED_BLOB_PATTERN = /^[A-Za-z0-9+/_-]{129,}={0,2}$/;
const PROTECTED_JSON_KEY = /(?:id|cursor|token|url|path|name|status|type|query|offset|error|ok)$/i;
const SUMMARY_PREFIX_MARKER = "The conversation history before this point was compacted";
const FOLDED_HISTORY_NOTICE =
  "[Earlier conversation turns were folded to stay within the cold-context budget. Use history_search if you need older details.]";
const TOOL_IMAGE_REMOVED_NOTE = "[Older image removed; call the tool again if needed]";
const OMITTED_BEFORE_USE = "[Tool result truncated to fit context; omitted evidence is unavailable.]";
const OMITTED_AFTER_USE =
  "[Earlier result shortened after you read it; statements made from it stand. Re-run the tool only if you need the omitted text.]";
const RECOVERABLE_OMITTED = "[omitted; use read on tool-result:// for full text]";
const COMPACTION_SYSTEM_PROMPT =
  "You are a context summarization assistant. Read the conversation transcript and produce a concise structured checkpoint summary with Goal, Constraints & Preferences, Progress, Key Decisions, Next Steps, and Critical Context. Do not continue the conversation or answer questions. Output only the summary.";
const COMPACTION_USER_SUFFIX =
  "Summarize the conversation above into a concise checkpoint under 12,000 characters, preserving exact paths, identifiers, decisions, and open errors.";

const SECTION_RANK: Readonly<Record<string, number>> = {
  instructions: 0,
  senders: 1,
  codemode: 2,
  mcp_connectors: 3,
  skills: 4,
  memory: 100,
};

export function compactionPolicyForWindow(contextWindow: number, targetTokens = DEFAULT_COMPACTION_TARGET_TOKENS): CompactionPolicy {
  const window = Math.max(0, Math.floor(Number.isFinite(contextWindow) ? contextWindow : 0));
  const reserveTokens = Math.min(MAX_RESERVE_TOKENS, Math.floor(window / 4));
  const available = Math.max(0, window - reserveTokens);
  const targetBudget = Math.max(0, Math.floor(Number.isFinite(targetTokens) ? targetTokens : DEFAULT_COMPACTION_TARGET_TOKENS));
  const backgroundBudget = Math.min(targetBudget, Math.floor(0.6 * available));
  const keepRecentTokens = Math.min(MAX_KEEP_RECENT_TOKENS, Math.floor(0.3 * available));
  const backgroundTokens = Math.max(0, available - backgroundBudget);
  return {
    enabled: true,
    reserveTokens,
    keepRecentTokens,
    backgroundTokens,
  };
}

export function buildCompactionSettings(models: Models, targetTokens = DEFAULT_COMPACTION_TARGET_TOKENS): CompactionSettings {
  const modelOverrides: Record<string, CompactionPolicy> = {};
  for (const model of models.getModels()) {
    if (model.contextWindow > 0) {
      modelOverrides[`${model.provider}/${model.id}`] = compactionPolicyForWindow(model.contextWindow, targetTokens);
    }
  }
  return {
    ...compactionPolicyForWindow(FALLBACK_CONTEXT_WINDOW, targetTokens),
    modelOverrides,
  };
}

export function sumUsageTokens(
  models: Readonly<Record<string, Partial<Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite">>>> | undefined,
): number {
  let total = 0;
  for (const bucket of Object.values(models ?? {})) {
    total += (bucket.input ?? 0) + (bucket.output ?? 0) + (bucket.cacheRead ?? 0) + (bucket.cacheWrite ?? 0);
  }
  return total;
}

export function deterministicRecoveryId(callId: string, safeText: string): string {
  return createHash("sha256").update(callId).update("\0").update(safeText).digest("base64url").slice(0, 12);
}

function formatToolResultRecoveryNotice(id: string): string {
  return `[Shortened tool result. Read full text in 4 KB pages with read({ path: "${TOOL_RESULT_URI_PREFIX}${id}" }); pass offset=nextOffset for more.]`;
}

function expandSecrets(secrets: readonly string[]): string[] {
  return secrets.flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)]);
}

function stripRecoveryHeader(text: string): string {
  if (!text.startsWith("[Shortened tool result. ")) return text;
  const nl = text.indexOf("\n");
  return nl === -1 ? "" : text.slice(nl + 1);
}

const PRIVATE_MEMORY_TOOL_NAMES = new Set(["remember", "recall_memory"]);
const CODEMODE_PRIVATE_MEMORY_RE = /\b(?:remember|recall_memory)\b/;
const TOOL_RESULT_URI_RE = /tool-result:\/\/([A-Za-z0-9_-]+)/g;
const RECOVERY_HEADER_ID_RE = /^\[Shortened tool result\.[^\n]*tool-result:\/\/([A-Za-z0-9_-]+)/;
const UNAVAILABLE_PAGE_JSON = JSON.stringify({ error: TOOL_RESULT_UNAVAILABLE });

function isPrivateMemoryIsolated(scope: ConversationScope | undefined): boolean {
  return scope !== undefined && (scope.isGroupThread || !scope.forOwner) && !scope.botOnly;
}

function extractRecoveryReadFromArgs(args: unknown, argsError?: string): { readonly isRecoveryRead: boolean; readonly id: string } {
  if (args && typeof args === "object") {
    const rawPath = (args as { path?: unknown }).path;
    if (typeof rawPath === "string") {
      const trimmed = rawPath.trim();
      if (trimmed.startsWith(TOOL_RESULT_URI_PREFIX)) {
        return { isRecoveryRead: true, id: trimmed.slice(TOOL_RESULT_URI_PREFIX.length).trim() };
      }
    }
  }
  if (typeof argsError === "string" && argsError.includes(TOOL_RESULT_URI_PREFIX)) {
    return { isRecoveryRead: true, id: "" };
  }
  return { isRecoveryRead: false, id: "" };
}

function looksLikeRecoveryPageJson(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      parsed.untrusted === true &&
      typeof parsed.text === "string" &&
      typeof parsed.offset === "number"
    );
  } catch {
    return false;
  }
}

function extractNestedCallsFromDetails(details: unknown): readonly {
  readonly name?: unknown;
  readonly arguments?: unknown;
  readonly args?: unknown;
  readonly subject?: unknown;
  readonly argumentsBytes?: unknown;
}[] {
  if (!details || typeof details !== "object") return [];
  const rawCalls = (details as { calls?: unknown }).calls;
  if (!Array.isArray(rawCalls)) return [];
  return rawCalls.filter(
    (c): c is { name?: unknown; arguments?: unknown; args?: unknown; subject?: unknown; argumentsBytes?: unknown } =>
      typeof c === "object" && c !== null,
  );
}

function inspectReadArgsForPrivateRecovery(rawArgs: unknown, isPrivateRecoveryId: (id: string) => boolean): boolean {
  const direct = extractRecoveryReadFromArgs(rawArgs);
  if (direct.isRecoveryRead) {
    return direct.id === "" || isPrivateRecoveryId(direct.id);
  }
  if (typeof rawArgs === "string") {
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      const parsedRecovery = extractRecoveryReadFromArgs(parsed);
      if (parsedRecovery.isRecoveryRead) {
        return parsedRecovery.id === "" || isPrivateRecoveryId(parsedRecovery.id);
      }
    } catch {}
    if (rawArgs.includes(TOOL_RESULT_URI_PREFIX)) {
      TOOL_RESULT_URI_RE.lastIndex = 0;
      let matched = false;
      for (let match = TOOL_RESULT_URI_RE.exec(rawArgs); match !== null; match = TOOL_RESULT_URI_RE.exec(rawArgs)) {
        matched = true;
        const id = match[1] ?? "";
        if (!id || isPrivateRecoveryId(id)) return true;
      }
      if (!matched) return true;
    }
  }
  return false;
}

function codemodeTouchesPrivateMemory(opts: {
  readonly code?: string;
  readonly nestedCalls?: ToolResultMessage["nestedCalls"];
  readonly details?: unknown;
  readonly isPrivateRecoveryId: (id: string) => boolean;
}): boolean {
  const inspectCall = (name: unknown, args: unknown, subject: unknown, argsOmitted: boolean): boolean => {
    if (typeof name === "string" && PRIVATE_MEMORY_TOOL_NAMES.has(name)) return true;
    if (name === "read") {
      if (argsOmitted) return true;
      if (inspectReadArgsForPrivateRecovery(args, opts.isPrivateRecoveryId)) return true;
      if (inspectReadArgsForPrivateRecovery(subject, opts.isPrivateRecoveryId)) return true;
    }
    return false;
  };
  for (const call of opts.nestedCalls?.calls ?? []) {
    if (inspectCall(call.name, call.arguments, undefined, call.arguments === undefined && call.argumentsBytes !== undefined)) {
      return true;
    }
  }
  for (const call of extractNestedCallsFromDetails(opts.details)) {
    const rawArgs = call.arguments !== undefined ? call.arguments : call.args;
    if (inspectCall(call.name, rawArgs, call.subject, rawArgs === undefined && call.argumentsBytes !== undefined)) {
      return true;
    }
  }
  if (typeof opts.code === "string") {
    if (CODEMODE_PRIVATE_MEMORY_RE.test(opts.code)) return true;
    TOOL_RESULT_URI_RE.lastIndex = 0;
    for (let match = TOOL_RESULT_URI_RE.exec(opts.code); match !== null; match = TOOL_RESULT_URI_RE.exec(opts.code)) {
      const id = match[1] ?? "";
      if (!id || opts.isPrivateRecoveryId(id)) return true;
    }
  }
  return false;
}

function classifyPrivateToolResultIndices(
  messages: readonly Message[],
  recoveryStore: ConversationRecoveryStore,
  conversationId: number,
): ReadonlySet<number> {
  interface CandidateEntry {
    readonly msgIdx: number;
    readonly callId: string;
    readonly kind: "read" | "codemode";
    readonly recoveryId: string;
    readonly code?: string;
    readonly msg: ToolResultMessage;
    readonly fullText: string;
  }

  const activeCallById = new Map<
    string,
    {
      readonly toolName: string;
      readonly isRecoveryRead: boolean;
      readonly recoveryId: string;
      readonly code?: string;
    }
  >();
  const privateRecoveryIds = new Set<string>();
  const nonPrivateRecoveryIds = new Set<string>();
  const privateResultIndices = new Set<number>();
  const candidates: CandidateEntry[] = [];

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === "assistant") {
      for (const part of msg.content) {
        if (part.type !== "toolCall") continue;
        const recovery =
          part.name === "read" ? extractRecoveryReadFromArgs(part.arguments, part.argumentsError) : { isRecoveryRead: false, id: "" };
        const rawCode =
          part.name === "codemode" && part.arguments && typeof part.arguments === "object"
            ? (part.arguments as { code?: unknown }).code
            : undefined;
        activeCallById.set(part.id, {
          toolName: part.name,
          isRecoveryRead: recovery.isRecoveryRead,
          recoveryId: recovery.id,
          ...(typeof rawCode === "string" ? { code: rawCode } : {}),
        });
      }
      continue;
    }
    if (msg.role !== "toolResult") continue;
    const fullText = msg.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    const bodyText = stripRecoveryHeader(fullText);
    const origin = activeCallById.get(msg.toolCallId);

    if (PRIVATE_MEMORY_TOOL_NAMES.has(msg.toolName)) {
      privateResultIndices.add(i);
      TOOL_RESULT_URI_RE.lastIndex = 0;
      for (let match = TOOL_RESULT_URI_RE.exec(fullText); match !== null; match = TOOL_RESULT_URI_RE.exec(fullText)) {
        if (match[1]) privateRecoveryIds.add(match[1]);
      }
      if (bodyText.length > 128) privateRecoveryIds.add(deterministicRecoveryId(msg.toolCallId, bodyText));
      if (fullText !== bodyText && fullText.length > 128) privateRecoveryIds.add(deterministicRecoveryId(msg.toolCallId, fullText));
      continue;
    }

    if (msg.toolName === "read") {
      if (origin?.isRecoveryRead) {
        candidates.push({
          msgIdx: i,
          callId: msg.toolCallId,
          kind: "read",
          recoveryId: origin.recoveryId,
          msg,
          fullText,
        });
        continue;
      }
      if (!origin && looksLikeRecoveryPageJson(fullText)) {
        privateResultIndices.add(i);
        if (bodyText.length > 128) privateRecoveryIds.add(deterministicRecoveryId(msg.toolCallId, bodyText));
        continue;
      }
    }

    if (msg.toolName === "codemode") {
      candidates.push({
        msgIdx: i,
        callId: msg.toolCallId,
        kind: "codemode",
        recoveryId: "",
        ...(origin?.code !== undefined ? { code: origin.code } : {}),
        msg,
        fullText,
      });
      continue;
    }

    const headerMatch = RECOVERY_HEADER_ID_RE.exec(fullText);
    if (headerMatch?.[1]) nonPrivateRecoveryIds.add(headerMatch[1]);
    if (bodyText.length > 128) nonPrivateRecoveryIds.add(deterministicRecoveryId(msg.toolCallId, bodyText));
  }

  const isPrivateId = (id: string): boolean => {
    if (!id) return true;
    if (privateRecoveryIds.has(id)) return true;
    if (recoveryStore.hasPrivateEntry(conversationId, id)) return true;
    if (nonPrivateRecoveryIds.has(id)) return false;
    if (recoveryStore.hasNormalEntry(conversationId, id)) return false;
    return true;
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of candidates) {
      if (privateResultIndices.has(candidate.msgIdx)) continue;
      const tainted =
        candidate.kind === "read"
          ? isPrivateId(candidate.recoveryId)
          : codemodeTouchesPrivateMemory({
              ...(candidate.code !== undefined ? { code: candidate.code } : {}),
              nestedCalls: candidate.msg.nestedCalls,
              details: candidate.msg.details,
              isPrivateRecoveryId: isPrivateId,
            });
      if (!tainted) continue;
      privateResultIndices.add(candidate.msgIdx);
      changed = true;
      const bodyText = stripRecoveryHeader(candidate.fullText);
      const headerMatch = RECOVERY_HEADER_ID_RE.exec(candidate.fullText);
      if (headerMatch?.[1]) privateRecoveryIds.add(headerMatch[1]);
      if (bodyText.length > 128) privateRecoveryIds.add(deterministicRecoveryId(candidate.callId, bodyText));
    }
  }

  return privateResultIndices;
}

export class ConversationRecoveryStore {
  readonly #byConversation = new Map<number, ToolResultRecovery>();
  readonly #privateByConversation = new Map<number, ToolResultRecovery>();
  readonly #maxBytesPerConversation: number;

  constructor(maxBytesPerConversation = RECOVERY_CONVERSATION_MAX_BYTES) {
    this.#maxBytesPerConversation = maxBytesPerConversation;
  }

  #forBucket(bucket: Map<number, ToolResultRecovery>, conversationId: number): ToolResultRecovery {
    let store = bucket.get(conversationId);
    if (!store) {
      store = new ToolResultRecovery([], {
        maxAttemptBytes: this.#maxBytesPerConversation,
        evictOldest: true,
        idFor: deterministicRecoveryId,
        formatNotice: formatToolResultRecoveryNotice,
      });
      bucket.set(conversationId, store);
    }
    return store;
  }

  retain(
    conversationId: number,
    callId: string,
    text: string,
    secrets: readonly string[] = [],
    opts?: { readonly privateMemory?: boolean },
  ): { readonly id: string; readonly notice: string } | undefined {
    if (!callId || text.length <= 128) return undefined;
    const bucket = opts?.privateMemory ? this.#privateByConversation : this.#byConversation;
    const store = this.#forBucket(bucket, conversationId);
    store.offer(callId, text);
    const notice = store.notice(callId, text, secrets);
    const id = store.idOf(callId);
    if (notice === undefined || id === undefined) return undefined;
    return { id, notice };
  }

  read(conversationId: number, id: string, offset: unknown = 0, opts?: { readonly allowPrivateMemory?: boolean }): string {
    const normal = this.#byConversation.get(conversationId);
    if (normal) {
      const page = normal.read({ id, offset });
      if (page !== UNAVAILABLE_PAGE_JSON) return page;
    }
    if (opts?.allowPrivateMemory !== false) {
      const priv = this.#privateByConversation.get(conversationId);
      if (priv) return priv.read({ id, offset });
    }
    return UNAVAILABLE_PAGE_JSON;
  }

  hasNormalEntry(conversationId: number, id: string): boolean {
    if (!id) return false;
    const normal = this.#byConversation.get(conversationId);
    return normal !== undefined && normal.read({ id, offset: 0 }) !== UNAVAILABLE_PAGE_JSON;
  }

  hasPrivateEntry(conversationId: number, id: string): boolean {
    if (!id) return false;
    const priv = this.#privateByConversation.get(conversationId);
    return priv !== undefined && priv.read({ id, offset: 0 }) !== UNAVAILABLE_PAGE_JSON;
  }

  clearPrivateMemory(conversationId: number): void {
    this.#privateByConversation.delete(conversationId);
  }

  bytesUsed(conversationId: number): number {
    return (this.#byConversation.get(conversationId)?.bytesUsed ?? 0) + (this.#privateByConversation.get(conversationId)?.bytesUsed ?? 0);
  }

  clear(conversationId: number): void {
    this.#byConversation.delete(conversationId);
    this.#privateByConversation.delete(conversationId);
  }
}

function cutMiddle(text: string, keep: number, marker: string): string | undefined {
  if (text.length <= keep + marker.length + 2) return undefined;
  const head = textBoundary(text, Math.ceil(keep / 2));
  const tail = textBoundary(text, text.length - Math.floor(keep / 2));
  return `${text.slice(0, head)}\n${marker}\n${text.slice(tail)}`;
}

function evenKeep(lengths: readonly number[], needed: number, markerCost: number): number {
  let total = 0;
  for (let count = 1; count <= lengths.length; count++) {
    total += lengths[count - 1] ?? 0;
    const keep = Math.floor((total - needed) / count) - markerCost;
    const next = lengths[count];
    if (next === undefined || keep >= next - markerCost) {
      return Math.max(MIN_KEPT_LEAF, Math.min(keep, lengths[0] ?? MIN_KEPT_LEAF));
    }
  }
  return MIN_KEPT_LEAF;
}

interface JsonLeaf {
  readonly parent: Record<string, unknown>;
  readonly key: string;
  readonly depth: number;
  readonly original: string;
}

function shortenStructuredJson(source: string, budget: number, marker: string): string | undefined {
  const trimmed = source.trimStart();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (!payload || typeof payload !== "object") return undefined;
  const leaves: JsonLeaf[] = [];
  const visit = (value: unknown, depth: number): void => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === "string" && !PROTECTED_JSON_KEY.test(key)) {
        if (child.length > SHORT_JSON_LEAF) {
          leaves.push({ parent: value as Record<string, unknown>, key, depth, original: child });
        }
      } else if (child && typeof child === "object") {
        visit(child, depth + 1);
      }
    }
  };
  visit(payload, 1);
  if (!Array.isArray(payload)) (payload as Record<string, unknown>).contextTruncated = true;
  let encodedLength = JSON.stringify(payload).length;
  const write = (leaf: JsonLeaf, next: string): void => {
    const current = leaf.parent[leaf.key];
    if (typeof current !== "string" || current === next) return;
    encodedLength += JSON.stringify(next).length - JSON.stringify(current).length;
    leaf.parent[leaf.key] = next;
  };
  const encoded = new Set(leaves.filter((leaf) => ENCODED_BLOB_PATTERN.test(leaf.original)));
  for (const leaf of [...encoded].sort((a, b) => b.original.length - a.original.length)) {
    if (encodedLength <= budget) break;
    write(leaf, marker);
  }
  const readable = leaves.filter((leaf) => !encoded.has(leaf));
  const depths = [...new Set(readable.map((leaf) => leaf.depth))].sort((a, b) => b - a);
  for (const depth of depths) {
    if (encodedLength <= budget) break;
    const tier = readable.filter((leaf) => leaf.depth === depth).sort((a, b) => b.original.length - a.original.length);
    let prevKeep: number | undefined;
    for (let attempt = 0; attempt < 8 && encodedLength > budget; attempt++) {
      const saved = tier.reduce((sum, leaf) => {
        const cur = leaf.parent[leaf.key];
        return sum + leaf.original.length - (typeof cur === "string" ? cur.length : 0);
      }, 0);
      const keep = evenKeep(
        tier.map((leaf) => leaf.original.length),
        saved + encodedLength - budget,
        marker.length + 2,
      );
      if (keep === prevKeep) break;
      prevKeep = keep;
      for (const leaf of tier) {
        const shortened = cutMiddle(leaf.original, keep, marker);
        if (shortened !== undefined) write(leaf, shortened);
      }
    }
  }
  const out = JSON.stringify(payload);
  return out.length <= budget ? out : undefined;
}

function shortenPlainText(source: string, budget: number, marker: string): string {
  if (source.length <= budget) return source;
  const overhead = marker.length + 2;
  if (budget <= overhead + 8) return sliceWellFormed(source, Math.max(0, budget));
  const keep = budget - overhead;
  const headLen = Math.ceil(keep / 2);
  const tailLen = Math.floor(keep / 2);
  const head = sliceWellFormed(source, headLen);
  const tailStart = textBoundary(source, Math.max(head.length, source.length - tailLen));
  const candidate = `${head}\n${marker}\n${source.slice(tailStart)}`;
  return candidate.length <= budget ? candidate : sliceWellFormed(candidate, budget);
}

function shortenToolText(
  source: string,
  maxChars: number,
  opts: { readonly afterUse?: boolean; readonly recoveryNotice?: string } = {},
): string {
  const limit = Math.max(16, Math.floor(maxChars));
  const lead = opts.recoveryNotice ? `${opts.recoveryNotice}\n` : "";
  const bodySource = lead && source.startsWith(lead) ? source.slice(lead.length) : source;
  if (lead.length === 0 && bodySource.length <= limit) return bodySource;
  if (lead.length >= limit) return opts.recoveryNotice ?? sliceWellFormed(bodySource, limit);
  const budget = limit - lead.length;
  if (bodySource.length <= budget) return `${lead}${bodySource}`;
  const marker = opts.recoveryNotice ? RECOVERABLE_OMITTED : opts.afterUse ? OMITTED_AFTER_USE : OMITTED_BEFORE_USE;
  const structured = shortenStructuredJson(bodySource, budget, marker);
  if (structured !== undefined) return `${lead}${structured}`;
  const plainMarker = opts.afterUse && !opts.recoveryNotice ? OMITTED_AFTER_USE : marker;
  return `${lead}${shortenPlainText(bodySource, budget, plainMarker)}`;
}

export function stripPrivateMemorySections(messages: readonly Message[]): Message[] {
  let changed = false;
  const out: Message[] = [];
  for (const message of messages) {
    if (message.role !== "system") {
      out.push(message);
      continue;
    }
    const hadMemorySection = message.sections !== undefined && Object.hasOwn(message.sections, "memory");
    let nextSections = message.sections;
    if (hadMemorySection && message.sections) {
      changed = true;
      const filtered: Record<string, string | null> = {};
      for (const [key, value] of Object.entries(message.sections)) {
        if (key !== "memory") filtered[key] = value;
      }
      nextSections = Object.keys(filtered).length > 0 ? filtered : undefined;
    }
    let nextContent = message.content;
    if (typeof message.content === "string") {
      if (/<memory>[\s\S]*?<\/memory>/i.test(message.content)) {
        changed = true;
        nextContent = message.content.replace(/<memory>[\s\S]*?<\/memory>/gi, "").trim();
      }
    } else if (Array.isArray(message.content)) {
      let partChanged = false;
      const cleanedParts = message.content
        .map((part) => {
          if (part.type !== "text" || !/<memory>[\s\S]*?<\/memory>/i.test(part.text)) return part;
          partChanged = true;
          return { ...part, text: part.text.replace(/<memory>[\s\S]*?<\/memory>/gi, "").trim() };
        })
        .filter((part) => part.type !== "text" || part.text.length > 0);
      if (partChanged) {
        changed = true;
        nextContent = cleanedParts;
      }
    }
    const hasContent = typeof nextContent === "string" ? nextContent.trim().length > 0 : nextContent.length > 0;
    const hasTools = (message.toolsAdded?.length ?? 0) > 0 || (message.toolsRemoved?.length ?? 0) > 0;
    if (!hasContent && !nextSections && !hasTools && hadMemorySection) {
      changed = true;
      continue;
    }
    if (nextSections !== message.sections || nextContent !== message.content) {
      const { sections: _removed, ...rest } = message;
      out.push({
        ...rest,
        content: nextContent,
        ...(nextSections !== undefined ? { sections: nextSections } : {}),
      });
    } else {
      out.push(message);
    }
  }
  return changed ? out : [...messages];
}

export function reorderSystemMessageSections(messages: readonly Message[]): Message[] {
  let changed = false;
  const out = messages.map((message) => {
    if (message.role !== "system" || !message.sections) return message;
    const entries = Object.entries(message.sections);
    if (entries.length < 2) return message;
    const indexed = entries.map((entry, idx) => ({ entry, idx, rank: SECTION_RANK[entry[0]] ?? 50 }));
    indexed.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
    const sameOrder = indexed.every((item, idx) => item.idx === idx);
    if (sameOrder) return message;
    changed = true;
    const sections: Record<string, string | null> = {};
    for (const item of indexed) sections[item.entry[0]] = item.entry[1];
    return { ...message, sections };
  });
  return changed ? out : [...messages];
}

function estimateCalibratedTextTokens(text: string): number {
  let total = 0;
  let previous = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const kind = code >= 97 && code <= 122 ? 1 : code >= 65 && code <= 90 ? 2 : code >= 48 && code <= 57 ? 3 : 0;
    if (code >= 128) total += code < 0x0590 ? 0.6 : 1.25;
    else if (kind === 3) total += 1;
    else if (kind === 0 && code > 32 && code < 127) total += 0.4;
    else total += 0.3;
    if (
      (previous === 1 && kind === 2) ||
      (previous === 3 && (kind === 1 || kind === 2)) ||
      ((previous === 1 || previous === 2) && kind === 3)
    ) {
      total += 1;
    }
    previous = kind;
  }
  return Math.min(Math.ceil(total), Buffer.byteLength(text, "utf8"));
}

function estimateTextTokensConservative(text: string): number {
  if (!text) return 0;
  return Math.max(Math.ceil(text.length / CHARS_PER_TOKEN), estimateCalibratedTextTokens(text));
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function estimateMessageTokensConservative(message: Message): number {
  if (message.role === "system") {
    const promptTokens = estimateTextTokensConservative(getSystemMessageText(message));
    const addedTokens = message.toolsAdded?.length ? estimateTextTokensConservative(safeJson(message.toolsAdded)) : 0;
    const removedTokens = message.toolsRemoved?.length ? estimateTextTokensConservative(safeJson(message.toolsRemoved)) : 0;
    return promptTokens + addedTokens + removedTokens + MESSAGE_FRAMING_TOKENS;
  }
  if (message.role === "user" || message.role === "toolResult") {
    if (typeof message.content === "string") {
      return estimateTextTokensConservative(message.content) + MESSAGE_FRAMING_TOKENS;
    }
    let tokens = MESSAGE_FRAMING_TOKENS;
    for (const part of message.content) {
      if (part.type === "text") tokens += estimateTextTokensConservative(part.text);
      else tokens += IMAGE_TOKENS_ESTIMATE;
    }
    return tokens;
  }
  let tokens = MESSAGE_FRAMING_TOKENS;
  for (const part of message.content) {
    if (part.type === "text") tokens += estimateTextTokensConservative(part.text);
    else if (part.type === "thinking") tokens += estimateTextTokensConservative(part.thinking);
    else tokens += estimateTextTokensConservative(part.name) + estimateTextTokensConservative(safeJson(part.arguments));
  }
  return tokens;
}

export function estimateMessagesTokens(messages: readonly Message[]): number {
  let total = 0;
  for (const message of messages) total += estimateMessageTokensConservative(message);
  return total;
}

function messageTextOf(message: Message): string {
  if (message.role === "system") return getSystemMessageText(message);
  if (typeof message.content === "string") return message.content;
  return contentText(message.content);
}

function isCompactionSummaryMessage(message: Message): boolean {
  return message.role === "user" && messageTextOf(message).startsWith(SUMMARY_PREFIX_MARKER);
}

function isToolResult(message: Message | undefined): message is ToolResultMessage {
  return message?.role === "toolResult";
}

function isAssistant(message: Message | undefined): message is AssistantMessage {
  return message?.role === "assistant";
}

function hashMessage(message: Message): string {
  return createHash("sha256").update(safeJson(message)).digest("hex");
}

function buildProtocolGroups(messages: readonly Message[]): number[][] {
  const groups: number[][] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === "toolResult") {
      const prev = groups.at(-1);
      if (prev && messages[prev[0] ?? -1]?.role === "assistant") {
        prev.push(i);
        continue;
      }
    }
    groups.push([i]);
  }
  return groups;
}

function stripThinkingFrom(messages: Message[], fromIndex: number): Message[] {
  if (fromIndex >= messages.length) return messages;
  let changed = false;
  const out = messages.map((msg, idx) => {
    if (idx < fromIndex || msg.role !== "assistant") return msg;
    if (!msg.content.some((part) => part.type === "thinking")) return msg;
    changed = true;
    const kept = msg.content.filter((part) => part.type !== "thinking");
    return {
      ...msg,
      content: kept.length > 0 ? kept : [{ type: "text" as const, text: "" }],
    };
  });
  return changed ? out : messages;
}

interface FoldColdOptions {
  readonly conversationId: number;
  readonly coldBudget: number;
  readonly recoveryStore: ConversationRecoveryStore;
  readonly secrets?: readonly string[];
  readonly coldToolResultMaxChars?: number;
  readonly recentFullToolResults?: number;
  readonly recentFullToolResultTokens?: number;
  readonly maxToolImages?: number;
  readonly privateMemoryIsolated?: boolean;
  readonly botOnly?: boolean;
}

interface FoldColdResult {
  readonly messages: Message[];
  readonly modified: boolean;
  readonly foldedToolResults: number;
  readonly removedToolImages: number;
  readonly droppedGroups: number;
  readonly estimatedTokens: number;
}

export function foldColdMessages(inputMessages: readonly Message[], opts: FoldColdOptions): FoldColdResult {
  const coldMaxChars = opts.coldToolResultMaxChars ?? COLD_TOOL_RESULT_MAX_CHARS;
  const maxRecentResults = opts.recentFullToolResults ?? RECENT_FULL_TOOL_RESULTS;
  const maxRecentTokens = opts.recentFullToolResultTokens ?? RECENT_FULL_TOOL_RESULT_TOKENS;
  const maxToolImages = opts.maxToolImages ?? MAX_COLD_TOOL_IMAGES;
  const secrets = opts.secrets ?? [];

  const working = reorderSystemMessageSections(inputMessages);
  const workingPrivateResultIndices =
    opts.botOnly === true ? new Set<number>() : classifyPrivateToolResultIndices(working, opts.recoveryStore, opts.conversationId);
  let firstChanged = working.length;
  let foldedToolResults = 0;
  let removedToolImages = 0;
  let droppedGroups = 0;

  const markChanged = (index: number): void => {
    if (index < firstChanged) firstChanged = index;
  };

  const shortenToolResultAt = (index: number, afterUse: boolean): boolean => {
    const msg = working[index];
    if (!isToolResult(msg)) return false;
    const textParts = msg.content.filter((part): part is TextContent => part.type === "text");
    const fullText = textParts.map((part) => part.text).join("\n");
    if (fullText.length <= coldMaxChars) return false;
    const bodyText = stripRecoveryHeader(fullText);
    const expanded = expandSecrets(secrets);
    const safeFull = redactKeptToolText(bodyText, expanded);
    const isPrivateMemoryTool = opts.botOnly !== true && workingPrivateResultIndices.has(index);
    const retained =
      isPrivateMemoryTool && opts.privateMemoryIsolated
        ? undefined
        : opts.recoveryStore.retain(opts.conversationId, msg.toolCallId, bodyText, secrets, {
            privateMemory: isPrivateMemoryTool,
          });
    const shortened =
      isPrivateMemoryTool && opts.privateMemoryIsolated
        ? "[Private memory tool result omitted.]"
        : shortenToolText(safeFull, coldMaxChars, {
            afterUse,
            ...(retained ? { recoveryNotice: retained.notice } : {}),
          });
    if (shortened.length >= fullText.length) return false;
    const nonText = msg.content.filter((part) => part.type !== "text");
    working[index] = {
      ...msg,
      content: [{ type: "text", text: shortened }, ...nonText],
    };
    foldedToolResults += 1;
    markChanged(index);
    return true;
  };

  let lastAssistantIdx = -1;
  for (let i = working.length - 1; i >= 0; i--) {
    if (isAssistant(working[i])) {
      lastAssistantIdx = i;
      break;
    }
  }

  const protectedRecentToolIndices = new Set<number>();
  let recentCount = 0;
  let recentTokens = 0;
  for (let i = lastAssistantIdx - 1; i >= 0; i--) {
    const msg = working[i];
    if (!isToolResult(msg)) continue;
    const msgTokens = estimateMessageTokensConservative(msg);
    if (recentCount < maxRecentResults && recentTokens + msgTokens <= maxRecentTokens) {
      protectedRecentToolIndices.add(i);
      recentCount += 1;
      recentTokens += msgTokens;
    } else {
      shortenToolResultAt(i, true);
    }
  }

  let keptImages = 0;
  for (let i = working.length - 1; i >= 0; i--) {
    const msg = working[i];
    if (!isToolResult(msg)) continue;
    const images = msg.content.filter((part): part is ImageContent => part.type === "image");
    if (images.length === 0) continue;
    const remaining = Math.max(0, maxToolImages - keptImages);
    if (remaining >= images.length) {
      keptImages += images.length;
      continue;
    }
    const skipCount = images.length - remaining;
    let seen = 0;
    const nextContent = msg.content.filter((part) => {
      if (part.type !== "image") return true;
      seen += 1;
      return seen > skipCount;
    });
    nextContent.push({ type: "text", text: TOOL_IMAGE_REMOVED_NOTE });
    working[i] = { ...msg, content: nextContent };
    removedToolImages += skipCount;
    keptImages = maxToolImages;
    markChanged(i);
  }

  let currentTokens = estimateMessagesTokens(working);
  if (currentTokens > opts.coldBudget) {
    const recentOrdered = [...protectedRecentToolIndices].sort((a, b) => a - b);
    for (const idx of recentOrdered) {
      if (currentTokens <= opts.coldBudget) break;
      const before = estimateMessageTokensConservative(working[idx] as Message);
      if (shortenToolResultAt(idx, true)) {
        const after = estimateMessageTokensConservative(working[idx] as Message);
        currentTokens -= before - after;
      }
    }
  }

  let finalMessages = working;
  if (currentTokens > opts.coldBudget) {
    const groups = buildProtocolGroups(working);
    const groupTokens = groups.map((g) => g.reduce((sum, idx) => sum + estimateMessageTokensConservative(working[idx] as Message), 0));

    let lastUserGroup = -1;
    for (let g = groups.length - 1; g >= 0; g--) {
      const first = working[groups[g]?.[0] ?? -1];
      if (first?.role === "user") {
        lastUserGroup = g;
        break;
      }
    }
    const activeTailStart = lastUserGroup >= 0 ? lastUserGroup : Math.max(0, groups.length - 1);

    const dropped = new Set<number>();
    let hasSummary = false;
    for (let g = 0; g < groups.length; g++) {
      const first = working[groups[g]?.[0] ?? -1];
      if (first && isCompactionSummaryMessage(first)) hasSummary = true;
    }

    for (let g = 0; g < groups.length && currentTokens > opts.coldBudget; g++) {
      if (g >= activeTailStart) continue;
      const first = working[groups[g]?.[0] ?? -1];
      if (!first) continue;
      if (first.role === "system") continue;
      if (isCompactionSummaryMessage(first)) continue;
      dropped.add(g);
      droppedGroups += 1;
      currentTokens -= groupTokens[g] ?? 0;
      markChanged(groups[g]?.[0] ?? 0);
    }

    if (dropped.size > 0) {
      const rebuilt: Message[] = [];
      let insertedNotice = hasSummary;
      for (let g = 0; g < groups.length; g++) {
        if (dropped.has(g)) continue;
        const idxs = groups[g] ?? [];
        const first = working[idxs[0] ?? -1];
        if (!insertedNotice && first && first.role !== "system") {
          rebuilt.push({ role: "user", content: FOLDED_HISTORY_NOTICE, timestamp: 0 });
          insertedNotice = true;
        }
        for (const idx of idxs) {
          const item = working[idx];
          if (item) rebuilt.push(item);
        }
      }
      finalMessages = rebuilt;
      currentTokens = estimateMessagesTokens(finalMessages);
      const firstNonSystem = finalMessages.findIndex((m) => m.role !== "system");
      if (firstNonSystem >= 0) markChanged(firstNonSystem);
    }
  }

  if (currentTokens > opts.coldBudget) {
    const finalPrivateResultIndices =
      opts.botOnly === true ? new Set<number>() : classifyPrivateToolResultIndices(finalMessages, opts.recoveryStore, opts.conversationId);
    const expanded = expandSecrets(secrets);
    for (let i = 0; i < finalMessages.length && currentTokens > opts.coldBudget; i++) {
      const msg = finalMessages[i];
      if (!isToolResult(msg)) continue;
      const textParts = msg.content.filter((part): part is TextContent => part.type === "text");
      const fullText = textParts.map((part) => part.text).join("\n");
      if (fullText.length <= coldMaxChars) continue;
      const before = estimateMessageTokensConservative(msg);
      const bodyText = stripRecoveryHeader(fullText);
      const safeFull = redactKeptToolText(bodyText, expanded);
      const isPrivateMemoryTool = opts.botOnly !== true && finalPrivateResultIndices.has(i);
      const retained =
        isPrivateMemoryTool && opts.privateMemoryIsolated
          ? undefined
          : opts.recoveryStore.retain(opts.conversationId, msg.toolCallId, bodyText, secrets, {
              privateMemory: isPrivateMemoryTool,
            });
      const shortened =
        isPrivateMemoryTool && opts.privateMemoryIsolated
          ? "[Private memory tool result omitted.]"
          : shortenToolText(safeFull, coldMaxChars, {
              afterUse: false,
              ...(retained ? { recoveryNotice: retained.notice } : {}),
            });
      if (shortened.length >= fullText.length) continue;
      const nonText = msg.content.filter((part) => part.type !== "text");
      finalMessages[i] = { ...msg, content: [{ type: "text", text: shortened }, ...nonText] };
      const after = estimateMessageTokensConservative(finalMessages[i] as Message);
      currentTokens -= before - after;
      foldedToolResults += 1;
      markChanged(i);
    }
  }

  const modified = firstChanged < working.length || droppedGroups > 0 || finalMessages.some((m, i) => m !== inputMessages[i]);
  const sanitized =
    firstChanged < working.length ? stripThinkingFrom(finalMessages, Math.min(firstChanged, finalMessages.length)) : finalMessages;
  return {
    messages: sanitized,
    modified,
    foldedToolResults,
    removedToolImages,
    droppedGroups,
    estimatedTokens: estimateMessagesTokens(sanitized),
  };
}

export function serializeMessagesForCompaction(messages: readonly Message[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      const text = typeof message.content === "string" ? message.content : contentText(message.content);
      if (text.length > 0) parts.push(`[User]: ${text}`);
    } else if (message.role === "assistant") {
      const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
      const calls = message.content.flatMap((part) =>
        part.type === "toolCall"
          ? [
              `${part.name}(${Object.entries(part.arguments)
                .map(([k, v]) => `${k}=${safeJson(v)}`)
                .join(", ")})`,
            ]
          : [],
      );
      if (text.length > 0) parts.push(`[Assistant]: ${text.join("\n")}`);
      if (calls.length > 0) parts.push(`[Assistant tool calls]: ${calls.join("; ")}`);
    } else if (message.role === "toolResult") {
      const text = contentText(message.content);
      if (text.length > 0) {
        const clipped =
          text.length <= 2_000 ? text : `${sliceWellFormed(text, 2_000)}\n\n[... ${text.length - 2_000} more characters truncated]`;
        parts.push(`[Tool result]: ${clipped}`);
      }
    }
  }
  return parts.join("\n\n");
}

export function capCompactionSource(serialized: string, maxChars = MAX_COMPACTION_SOURCE_CHARS): string {
  if (serialized.length <= maxChars) return serialized;
  const marker = "\n\n[... middle conversation turns omitted to fit compaction source cap ...]\n\n";
  const headBudget = Math.min(MAX_COMPACTED_SUMMARY_CHARS, Math.floor(maxChars * 0.15));
  const tailBudget = Math.max(0, maxChars - headBudget - marker.length);
  const head = sliceWellFormed(serialized, headBudget);
  const tailStart = textBoundary(serialized, Math.max(head.length, serialized.length - tailBudget));
  const combined = `${head}${marker}${serialized.slice(tailStart)}`;
  return combined.length <= maxChars ? combined : sliceWellFormed(combined, maxChars);
}

export function clampCompactedSummary(summary: string, maxChars = MAX_COMPACTED_SUMMARY_CHARS): string {
  const trimmed = summary.trim();
  if (trimmed.length <= maxChars) return trimmed;
  const suffix = "\n\n[Summary truncated to 14,000-character limit.]";
  const bodyBudget = Math.max(0, maxChars - suffix.length);
  return `${sliceWellFormed(trimmed, bodyBudget).trimEnd()}${suffix}`;
}

function buildFallbackSummary(cappedSource: string): string {
  const header = "## Compaction Checkpoint\nEarlier conversation exceeded the direct summarization source cap.\n\n## Retained Excerpt\n";
  const bodyBudget = Math.max(256, MAX_COMPACTED_SUMMARY_CHARS - header.length);
  return clampCompactedSummary(`${header}${shortenPlainText(cappedSource, bodyBudget, "[... middle excerpt omitted ...]")}`);
}

function sliceSkillLines(markdown: string, offset?: unknown, limit?: unknown): string {
  if (offset === undefined && limit === undefined) return markdown;
  const lines = markdown.split("\n");
  const start = typeof offset === "number" && Number.isFinite(offset) ? Math.max(0, Math.trunc(offset) - 1) : 0;
  if (start >= lines.length) throw new Error(`Offset ${String(offset)} is beyond end of skill (${lines.length} lines total)`);
  const end =
    typeof limit === "number" && Number.isFinite(limit) ? Math.min(lines.length, start + Math.max(0, Math.trunc(limit))) : lines.length;
  return lines.slice(start, end).join("\n");
}

function isErrorPageJson(page: string): boolean {
  try {
    const parsed = JSON.parse(page) as Record<string, unknown>;
    return typeof parsed === "object" && parsed !== null && typeof parsed.error === "string";
  } catch {
    return false;
  }
}

export interface ContextPolicyOptions {
  readonly resolveScope: (conversationId: number) => ConversationScope;
  readonly readSkill?: (scope: ConversationScope, slug: string) => string | undefined;
  readonly secretsOf?: (conversationId: number) => readonly string[];
  readonly targetTokens?: number;
  readonly warmCacheTtlMs?: number;
  readonly store?: ConversationRecoveryStore;
}

function wrapReadTool(opts: {
  readonly store: ConversationRecoveryStore;
  readonly resolveScope: (conversationId: number) => ConversationScope;
  readonly readSkill?: (scope: ConversationScope, slug: string) => string | undefined;
}): Wrap {
  return {
    kind: "tool",
    tool: "read",
    wrap(base) {
      const description =
        `${base.description} Also supports "${TOOL_RESULT_URI_PREFIX}<id>" to read shortened tool results in 4 KB pages ` +
        `(0-based character offset; follow nextOffset) and "${SKILL_URI_PREFIX}<slug>" to read a skill directly from host memory.`;
      return {
        ...base,
        description,
        replay: "safe",
        async execute(rawArgs, api, context) {
          const args = rawArgs as { path?: unknown; offset?: unknown; limit?: unknown };
          const rawPath = typeof args.path === "string" ? args.path.trim() : "";
          if (rawPath.startsWith(TOOL_RESULT_URI_PREFIX)) {
            const id = rawPath.slice(TOOL_RESULT_URI_PREFIX.length).trim();
            const convId = Number(api.conversationId);
            const scope = (() => {
              try {
                return opts.resolveScope(convId);
              } catch {
                return undefined;
              }
            })();
            const memoryIsolated = scope === undefined || isPrivateMemoryIsolated(scope);
            if (memoryIsolated) {
              opts.store.clearPrivateMemory(convId);
            }
            const page = opts.store.read(convId, id, args.offset ?? 0, {
              allowPrivateMemory: !memoryIsolated,
            });
            const isError = isErrorPageJson(page);
            return {
              output: [{ type: "text", text: page }],
              structuredOutput: page,
              ...(isError ? { isError: true } : {}),
            };
          }
          if (rawPath.startsWith(SKILL_URI_PREFIX)) {
            const slug = rawPath
              .slice(SKILL_URI_PREFIX.length)
              .replace(/^\/+/, "")
              .replace(/\/SKILL\.md$/i, "")
              .trim();
            const scope = opts.resolveScope(Number(api.conversationId));
            const markdown = opts.readSkill?.(scope, slug);
            if (markdown === undefined) {
              const missing = `Skill not found: ${slug}`;
              return {
                output: [{ type: "text", text: missing }],
                structuredOutput: missing,
                isError: true,
              };
            }
            const text = sliceSkillLines(markdown, args.offset, args.limit);
            return {
              output: text === "" ? [] : [{ type: "text", text }],
              structuredOutput: text,
            };
          }
          return base.execute(rawArgs, api, context);
        },
      };
    },
  };
}

interface WarmRequestState {
  readonly lastRequestAt: number;
  readonly modelKey: string;
  readonly sourceHashes: readonly string[];
  readonly sentMessages: readonly Message[];
}

function isPurePrefix(prevHashes: readonly string[], nextHashes: readonly string[]): boolean {
  if (prevHashes.length > nextHashes.length) return false;
  for (let i = 0; i < prevHashes.length; i++) {
    if (prevHashes[i] !== nextHashes[i]) return false;
  }
  return true;
}

function lastAssistantTimestamp(messages: readonly Message[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg?.role === "assistant" && typeof msg.timestamp === "number" && msg.timestamp > 0) return msg.timestamp;
  }
  return undefined;
}

export function createContextPolicyExtension(opts: ContextPolicyOptions): Extension {
  const store = opts.store ?? new ConversationRecoveryStore();
  const targetTokens = opts.targetTokens ?? DEFAULT_COMPACTION_TARGET_TOKENS;
  const warmStates = new Map<number, WarmRequestState>();

  const readSecrets = (conversationId: number): readonly string[] => {
    try {
      return opts.secretsOf?.(conversationId) ?? [];
    } catch {
      return [];
    }
  };

  return defineExtension({
    name: "demos.context-policy",
    wraps: [
      wrapReadTool({
        store,
        resolveScope: opts.resolveScope,
        ...(opts.readSkill ? { readSkill: opts.readSkill } : {}),
      }),
    ],
    hooks: [
      hook(ToolTask, {
        afterTool(call, result, api) {
          if (call.parent !== undefined) return undefined;
          const output = result.output;
          if (!output || output.length === 0) return undefined;
          const textParts = output.filter((part): part is TextContent => part.type === "text");
          if (textParts.length === 0) return undefined;
          const fullText = textParts.map((part) => part.text).join("\n");
          if (fullText.length <= TOP_LEVEL_TOOL_RESULT_MAX_CHARS) return undefined;

          const convId = Number(api.conversationId);
          const scope = (() => {
            try {
              return opts.resolveScope(convId);
            } catch {
              return undefined;
            }
          })();
          const isPrivateRecoveryId = (id: string): boolean => {
            if (!id) return true;
            if (store.hasPrivateEntry(convId, id)) return true;
            return !store.hasNormalEntry(convId, id);
          };
          const rawCode =
            call.name === "codemode" && call.arguments && typeof call.arguments === "object"
              ? (call.arguments as { code?: unknown }).code
              : undefined;
          const readRecovery = call.name === "read" ? extractRecoveryReadFromArgs(call.arguments) : { isRecoveryRead: false, id: "" };
          const isPrivateMemoryTool =
            scope?.botOnly !== true &&
            (PRIVATE_MEMORY_TOOL_NAMES.has(call.name) ||
              (readRecovery.isRecoveryRead && isPrivateRecoveryId(readRecovery.id)) ||
              (call.name === "codemode" &&
                codemodeTouchesPrivateMemory({
                  ...(typeof rawCode === "string" ? { code: rawCode } : {}),
                  details: result.details,
                  isPrivateRecoveryId,
                })));
          const memoryIsolated = isPrivateMemoryIsolated(scope);
          const secrets = readSecrets(convId);
          const safeFull = redactKeptToolText(fullText, expandSecrets(secrets));
          const retained =
            isPrivateMemoryTool && memoryIsolated
              ? undefined
              : store.retain(convId, call.id, fullText, secrets, { privateMemory: isPrivateMemoryTool });
          const shortened =
            isPrivateMemoryTool && memoryIsolated
              ? "[Private memory tool result omitted.]"
              : shortenToolText(safeFull, TOP_LEVEL_TOOL_RESULT_MAX_CHARS, {
                  afterUse: false,
                  ...(retained ? { recoveryNotice: retained.notice } : {}),
                });
          const nonText = output.filter((part) => part.type !== "text");
          const nextResult: ToolExecutionResult = {
            ...result,
            output: [{ type: "text", text: shortened }, ...nonText],
          };
          return nextResult;
        },
      }),
      hook(GenerationTask, {
        async beforeRequest({ messages }, api, context) {
          const convId = Number(api.conversationId);
          const agent = await api.agent(context);
          const modelRef = agent.model;
          const model = modelRef ? api.models.getModel(modelRef.provider, modelRef.modelId) : undefined;
          const modelKey = modelRef ? `${modelRef.provider}/${modelRef.modelId}` : "unknown";
          const contextWindow = model?.contextWindow && model.contextWindow > 0 ? model.contextWindow : FALLBACK_CONTEXT_WINDOW;
          const policy = compactionPolicyForWindow(contextWindow, targetTokens);
          const availableWindow = Math.max(1, contextWindow - policy.reserveTokens);
          const coldBudget = Math.max(1, availableWindow - policy.backgroundTokens);
          const cacheTtlMs =
            opts.warmCacheTtlMs !== undefined
              ? opts.warmCacheTtlMs
              : model?.promptCache?.short !== undefined
                ? model.promptCache.short * 1_000
                : DEFAULT_WARM_CACHE_TTL_MS;
          const now = api.now();

          const scope = (() => {
            try {
              return opts.resolveScope(convId);
            } catch {
              return undefined;
            }
          })();
          const memoryIsolated = isPrivateMemoryIsolated(scope);
          if (memoryIsolated) {
            store.clearPrivateMemory(convId);
          }
          const scopedMessages = memoryIsolated ? stripPrivateMemorySections(messages) : messages;
          const reordered = reorderSystemMessageSections(scopedMessages);
          const sourceHashes = reordered.map(hashMessage);
          const prev = warmStates.get(convId);

          if (
            prev &&
            prev.modelKey === modelKey &&
            cacheTtlMs > 0 &&
            now >= prev.lastRequestAt &&
            now - prev.lastRequestAt < cacheTtlMs &&
            isPurePrefix(prev.sourceHashes, sourceHashes)
          ) {
            const appended = [...prev.sentMessages, ...reordered.slice(prev.sourceHashes.length)];
            if (estimateMessagesTokens(appended) <= availableWindow) {
              warmStates.set(convId, { lastRequestAt: now, modelKey, sourceHashes, sentMessages: appended });
              return { messages: appended };
            }
          }

          if (!prev) {
            const prevAssistantAt = lastAssistantTimestamp(reordered);
            const warmAfterRestart =
              prevAssistantAt !== undefined && cacheTtlMs > 0 && now >= prevAssistantAt && now - prevAssistantAt < cacheTtlMs;
            const freshFirstTurn = prevAssistantAt === undefined;
            if (
              (warmAfterRestart || freshFirstTurn) &&
              estimateMessagesTokens(reordered) <= (freshFirstTurn ? coldBudget : availableWindow)
            ) {
              warmStates.set(convId, { lastRequestAt: now, modelKey, sourceHashes, sentMessages: reordered });
              return { messages: reordered };
            }
          }

          const folded = foldColdMessages(reordered, {
            conversationId: convId,
            coldBudget,
            recoveryStore: store,
            secrets: readSecrets(convId),
            privateMemoryIsolated: memoryIsolated,
            botOnly: scope?.botOnly === true,
          });
          warmStates.set(convId, {
            lastRequestAt: now,
            modelKey,
            sourceHashes,
            sentMessages: folded.messages,
          });
          return { messages: folded.messages };
        },
      }),
      hook(CompactionTask, {
        async beforeCompact(compaction, api, context) {
          const serialized = serializeMessagesForCompaction(compaction.messages);
          if (serialized.length <= MAX_COMPACTION_SOURCE_CHARS) return undefined;

          const cappedSource = capCompactionSource(serialized, MAX_COMPACTION_SOURCE_CHARS);
          const agent = await api.agent(context);
          const modelRef = agent.model;
          const model = modelRef ? api.models.getModel(modelRef.provider, modelRef.modelId) : undefined;
          if (!model) {
            return { kind: "summary", summary: buildFallbackSummary(cappedSource) };
          }

          const providerDoc = await api.snapshot(ProviderDoc, api.conversationId, context);
          const focus = compaction.instructions ? `\n\nAdditional focus: ${compaction.instructions}` : "";
          const now = api.now();
          const promptMessages: Message[] = [
            { role: "system", content: COMPACTION_SYSTEM_PROMPT, timestamp: now },
            {
              role: "user",
              content: [{ type: "text", text: `<conversation>\n${cappedSource}\n</conversation>\n\n${COMPACTION_USER_SUFFIX}${focus}` }],
              timestamp: now,
            },
          ];
          const outputLimit = model.reasoning
            ? Math.min(16_384, model.maxTokens > 0 ? model.maxTokens : 16_384)
            : Math.min(4_096, model.maxTokens > 0 ? model.maxTokens : 4_096);
          const response = await api.models.completeSimple(
            model,
            { messages: promptMessages },
            {
              cacheRetention: "none",
              maxTokens: outputLimit,
              ...(providerDoc?.sessionId ? { sessionId: providerDoc.sessionId } : {}),
              ...(context.abortSignal ? { signal: context.abortSignal } : {}),
              ...(agent.thinkingLevel === "off" ? {} : { reasoning: agent.thinkingLevel }),
            },
          );
          if (context.abortSignal?.aborted) {
            throw new Error("Compaction aborted");
          }
          if (response.stopReason === "stop" && !response.content.some((part) => part.type === "toolCall")) {
            const text = response.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("\n")
              .trim();
            if (text.length > 0) {
              return { kind: "summary", summary: clampCompactedSummary(text, MAX_COMPACTED_SUMMARY_CHARS) };
            }
          }
          return { kind: "summary", summary: buildFallbackSummary(cappedSource) };
        },
      }),
    ],
  });
}
