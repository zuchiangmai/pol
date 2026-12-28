import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { contentText, type Message, type SystemMessage, type TextContent, type ToolResultMessage } from "@earendil-works/pi-ai";
import {
  CompactionTask,
  defineExtension,
  defineTool,
  type Extension,
  GenerationTask,
  hook,
  ProviderDoc,
  section,
  type ToolExecutionResult,
  ToolTask,
  type Wrap,
} from "@earendil-works/pi-durable";
import { CodemodeStoreDoc } from "@earendil-works/pi-durable/codemode";
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import { TOOL_RESULT_BAD_OFFSET, TOOL_RESULT_UNAVAILABLE } from "rakazo-context";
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
import { DemosConnection } from "../connection.ts";
import {
  capCompactionSource,
  clampCompactedSummary,
  deterministicRecoveryId,
  MAX_COMPACTED_SUMMARY_CHARS,
  MAX_COMPACTION_SOURCE_CHARS,
  serializeMessagesForCompaction,
  TOOL_RESULT_URI_PREFIX,
} from "../context-policy.ts";

type StoreDatabase = DatabaseSync | DemosConnection;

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
  /** Whether the conversation is a multi-member group thread. Personal bots disable private memory in groups. */
  readonly isGroupThread?: boolean;
}

const PRIVATE_MEMORY = "This Bot's memory is private to its owner, who is not the one asking.";
const GROUP_PRIVATE_MEMORY = "Private memory is disabled in group threads.";
const OWNER_ONLY_MEMORY = "Only this Bot's owner can change what it remembers.";
const MEMORY_TOOL_NAMES = new Set(["remember", "recall_memory"]);
const SAFE_MEMORY_REFUSALS = new Set([PRIVATE_MEMORY, GROUP_PRIVATE_MEMORY, OWNER_ONLY_MEMORY]);
const COMPACTION_SUMMARY_MARKER = "The conversation history before this point was compacted";
const COMPACTION_SUMMARY_PREFIX = "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
const COMPACTION_SUMMARY_SUFFIX = "\n</summary>";
const GROUP_OMITTED_COMPACTION_SUMMARY = "Private conversation summary omitted in group thread.";
const NON_OWNER_OMITTED_COMPACTION_SUMMARY = "Private conversation summary omitted because this Bot's memory is private to its owner.";
const COMPACTION_SYSTEM_PROMPT =
  "You are a context summarization assistant. Read the conversation transcript and produce a concise structured checkpoint summary with Goal, Constraints & Preferences, Progress, Key Decisions, Next Steps, and Critical Context. Do not continue the conversation or answer questions. Output only the summary.";
const COMPACTION_USER_SUFFIX =
  "Summarize the conversation above into a concise checkpoint under 12,000 characters, preserving exact paths, identifiers, decisions, and open errors.";

const SAFE_COMPACTION_HASH_VERSION = "v2:cm";
const CODEMODE_PRIVATE_MEMORY_RE = /\b(?:remember|recall_memory)\b/;
const CODEMODE_STORE_ACCESS_RE = /\b(?:load|store|globalThis|this|self|eval|Function|Reflect|with|constructor)\b|\\u|\[/;
const TOOL_RESULT_URI_RE = /tool-result:\/\/([A-Za-z0-9_-]+)/g;
const RECOVERY_HEADER_ID_RE = /^\[Shortened tool result\.[^\n]*tool-result:\/\/([A-Za-z0-9_-]+)/;
const UNAVAILABLE_PAGE_JSON = JSON.stringify({ error: TOOL_RESULT_UNAVAILABLE });
const SAFE_RECOVERY_ERROR_TEXTS = new Set([UNAVAILABLE_PAGE_JSON, JSON.stringify({ error: TOOL_RESULT_BAD_OFFSET })]);
const REDACTED_RECOVERY_URI = `${TOOL_RESULT_URI_PREFIX}redacted`;

function hashTextSha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function hashCompactionSummary(summary: string): string {
  return `${SAFE_COMPACTION_HASH_VERSION}:${hashTextSha256(summary)}`;
}

function stripRecoveryHeader(text: string): string {
  if (!text.startsWith("[Shortened tool result. ")) return text;
  const nl = text.indexOf("\n");
  return nl === -1 ? "" : text.slice(nl + 1);
}

function extractReadRecoveryId(args: unknown, argsError?: string): { readonly isRecoveryRead: boolean; readonly id: string } {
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

function looksLikeRecoveryPageText(text: string): boolean {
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
  const direct = extractReadRecoveryId(rawArgs);
  if (direct.isRecoveryRead) {
    return direct.id === "" || isPrivateRecoveryId(direct.id);
  }
  if (typeof rawArgs === "string") {
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      const parsedRecovery = extractReadRecoveryId(parsed);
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
  readonly recordedRecoveryIds?: readonly string[];
  readonly isPrivateRecoveryId: (id: string) => boolean;
}): boolean {
  for (const id of opts.recordedRecoveryIds ?? []) {
    if (!id || opts.isPrivateRecoveryId(id)) return true;
  }
  const inspectCall = (name: unknown, args: unknown, subject: unknown, argsOmitted: boolean): boolean => {
    if (typeof name === "string" && MEMORY_TOOL_NAMES.has(name)) return true;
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

interface TrackedCallEntry {
  readonly kind: "read" | "codemode";
  readonly assistantMsgIdx: number;
  readonly partIdx: number;
  readonly callId: string;
  readonly recoveryId: string;
  readonly code?: string;
  readonly resultMsgIdx?: number;
  readonly resultText?: string;
  readonly nestedCalls?: ToolResultMessage["nestedCalls"];
  readonly details?: unknown;
}

function classifyRecoveryReads(
  messages: readonly Message[],
  opts?: {
    readonly isSafeRecoveryRead?: (toolCallId: string, resultText: string) => boolean;
    readonly isPrivateCodemodeCall?: (toolCallId: string) => boolean;
    readonly isSafeIsolatedCodemodeCall?: (toolCallId: string) => boolean;
    readonly listCodemodeRecoveryReads?: (toolCallId: string) => readonly string[];
  },
): {
  readonly matchedReadResultIndices: ReadonlySet<number>;
  readonly unsafeAssistantCallKeys: ReadonlySet<string>;
  readonly unsafeCodemodeCallKeys: ReadonlySet<string>;
  readonly unsafeToolResultIndices: ReadonlySet<number>;
  readonly taintedPrivateRecoveryIds: ReadonlySet<string>;
} {
  const activeCallById = new Map<
    string,
    {
      readonly assistantMsgIdx: number;
      readonly partIdx: number;
      readonly callId: string;
      readonly toolName: string;
      readonly isRecoveryRead: boolean;
      readonly recoveryId: string;
      readonly trackedEntryIdx?: number;
    }
  >();
  const trackedEntries: TrackedCallEntry[] = [];
  const matchedReadResultIndices = new Set<number>();
  const privateRecoveryIds = new Set<string>();
  const nonPrivateRecoveryIds = new Set<string>();

  for (let msgIdx = 0; msgIdx < messages.length; msgIdx++) {
    const message = messages[msgIdx];
    if (!message) continue;
    if (message.role === "assistant") {
      for (let partIdx = 0; partIdx < message.content.length; partIdx++) {
        const part = message.content[partIdx];
        if (part?.type !== "toolCall") continue;
        const recovery =
          part.name === "read" ? extractReadRecoveryId(part.arguments, part.argumentsError) : { isRecoveryRead: false, id: "" };
        let trackedEntryIdx: number | undefined;
        if (recovery.isRecoveryRead) {
          trackedEntryIdx = trackedEntries.length;
          trackedEntries.push({
            kind: "read",
            assistantMsgIdx: msgIdx,
            partIdx,
            callId: part.id,
            recoveryId: recovery.id,
          });
        } else if (part.name === "codemode") {
          const rawCode = part.arguments && typeof part.arguments === "object" ? (part.arguments as { code?: unknown }).code : undefined;
          trackedEntryIdx = trackedEntries.length;
          trackedEntries.push({
            kind: "codemode",
            assistantMsgIdx: msgIdx,
            partIdx,
            callId: part.id,
            recoveryId: "",
            ...(typeof rawCode === "string" ? { code: rawCode } : {}),
          });
        }
        activeCallById.set(part.id, {
          assistantMsgIdx: msgIdx,
          partIdx,
          callId: part.id,
          toolName: part.name,
          isRecoveryRead: recovery.isRecoveryRead,
          recoveryId: recovery.id,
          ...(trackedEntryIdx !== undefined ? { trackedEntryIdx } : {}),
        });
      }
      continue;
    }
    if (message.role !== "toolResult") continue;
    const fullText = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    const origin = activeCallById.get(message.toolCallId);
    if (message.toolName === "read" && origin?.toolName === "read") {
      matchedReadResultIndices.add(msgIdx);
    }
    if (origin?.trackedEntryIdx !== undefined) {
      const entry = trackedEntries[origin.trackedEntryIdx];
      if (entry) {
        trackedEntries[origin.trackedEntryIdx] = {
          ...entry,
          resultMsgIdx: msgIdx,
          resultText: fullText,
          ...(message.nestedCalls !== undefined ? { nestedCalls: message.nestedCalls } : {}),
          ...(message.details !== undefined ? { details: message.details } : {}),
        };
      }
      continue;
    }
    if (message.toolName === "codemode") {
      trackedEntries.push({
        kind: "codemode",
        assistantMsgIdx: -1,
        partIdx: -1,
        callId: message.toolCallId,
        recoveryId: "",
        resultMsgIdx: msgIdx,
        resultText: fullText,
        ...(message.nestedCalls !== undefined ? { nestedCalls: message.nestedCalls } : {}),
        ...(message.details !== undefined ? { details: message.details } : {}),
      });
      continue;
    }
    const bodyText = stripRecoveryHeader(fullText);
    if (MEMORY_TOOL_NAMES.has(message.toolName)) {
      TOOL_RESULT_URI_RE.lastIndex = 0;
      for (let match = TOOL_RESULT_URI_RE.exec(fullText); match !== null; match = TOOL_RESULT_URI_RE.exec(fullText)) {
        if (match[1]) privateRecoveryIds.add(match[1]);
      }
      if (bodyText.length > 128) {
        privateRecoveryIds.add(deterministicRecoveryId(message.toolCallId, bodyText));
      }
      if (fullText !== bodyText && fullText.length > 128) {
        privateRecoveryIds.add(deterministicRecoveryId(message.toolCallId, fullText));
      }
      continue;
    }
    const headerMatch = RECOVERY_HEADER_ID_RE.exec(fullText);
    if (headerMatch?.[1]) {
      nonPrivateRecoveryIds.add(headerMatch[1]);
    }
    if (bodyText.length > 128) {
      nonPrivateRecoveryIds.add(deterministicRecoveryId(message.toolCallId, bodyText));
    }
  }

  const isPrivateId = (id: string): boolean => {
    if (!id) return true;
    if (privateRecoveryIds.has(id)) return true;
    return !nonPrivateRecoveryIds.has(id);
  };

  const unsafeEntryIndices = new Set<number>();
  const unsafeAssistantCallKeys = new Set<string>();
  const unsafeCodemodeCallKeys = new Set<string>();
  const unsafeToolResultIndices = new Set<number>();

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < trackedEntries.length; i++) {
      if (unsafeEntryIndices.has(i)) continue;
      const entry = trackedEntries[i];
      if (!entry) continue;
      let isUnsafe = false;
      if (entry.kind === "read") {
        const isPrivate = entry.recoveryId !== "" && privateRecoveryIds.has(entry.recoveryId);
        const isGroupRecordedSafe = entry.resultText !== undefined && opts?.isSafeRecoveryRead?.(entry.callId, entry.resultText) === true;
        const isSafe = !isPrivate && (isGroupRecordedSafe || (entry.recoveryId !== "" && nonPrivateRecoveryIds.has(entry.recoveryId)));
        isUnsafe = !isSafe;
      } else {
        const recordedPrivate = opts?.isPrivateCodemodeCall?.(entry.callId) === true;
        const recordedSafeIsolated = opts?.isSafeIsolatedCodemodeCall?.(entry.callId) === true;
        const recordedRecoveries = opts?.listCodemodeRecoveryReads?.(entry.callId) ?? [];
        const touchesPrivateStore = !recordedSafeIsolated && typeof entry.code === "string" && CODEMODE_STORE_ACCESS_RE.test(entry.code);
        isUnsafe =
          recordedPrivate ||
          touchesPrivateStore ||
          codemodeTouchesPrivateMemory({
            ...(entry.code !== undefined ? { code: entry.code } : {}),
            ...(entry.nestedCalls !== undefined ? { nestedCalls: entry.nestedCalls } : {}),
            ...(entry.details !== undefined ? { details: entry.details } : {}),
            recordedRecoveryIds: recordedRecoveries,
            isPrivateRecoveryId: isPrivateId,
          });
      }
      if (!isUnsafe) continue;
      unsafeEntryIndices.add(i);
      if (entry.assistantMsgIdx >= 0 && entry.partIdx >= 0) {
        if (entry.kind === "read") {
          unsafeAssistantCallKeys.add(`${entry.assistantMsgIdx}:${entry.partIdx}`);
        } else {
          unsafeCodemodeCallKeys.add(`${entry.assistantMsgIdx}:${entry.partIdx}`);
        }
      }
      if (entry.resultMsgIdx !== undefined) {
        unsafeToolResultIndices.add(entry.resultMsgIdx);
      }
      changed = true;
      const pageText = entry.resultText;
      if (pageText && pageText.length > 128 && !SAFE_RECOVERY_ERROR_TEXTS.has(pageText)) {
        const bodyText = stripRecoveryHeader(pageText);
        if (bodyText.length > 128) {
          privateRecoveryIds.add(deterministicRecoveryId(entry.callId, bodyText));
        }
        const headerMatch = RECOVERY_HEADER_ID_RE.exec(pageText);
        if (headerMatch?.[1]) {
          privateRecoveryIds.add(headerMatch[1]);
        }
      }
    }
  }

  return {
    matchedReadResultIndices,
    unsafeAssistantCallKeys,
    unsafeCodemodeCallKeys,
    unsafeToolResultIndices,
    taintedPrivateRecoveryIds: privateRecoveryIds,
  };
}

function extractCompactionSummaryBody(message: Message): { readonly body: string } | undefined {
  if (message.role !== "user") return undefined;
  const text = typeof message.content === "string" ? message.content : contentText(message.content);
  if (!text.startsWith(COMPACTION_SUMMARY_MARKER)) return undefined;
  if (text.startsWith(COMPACTION_SUMMARY_PREFIX) && text.endsWith(COMPACTION_SUMMARY_SUFFIX)) {
    return { body: text.slice(COMPACTION_SUMMARY_PREFIX.length, text.length - COMPACTION_SUMMARY_SUFFIX.length) };
  }
  return { body: text };
}

function buildSanitizedFallbackSummary(cappedSource: string): string {
  const header = "## Compaction Checkpoint\nEarlier conversation was compacted with private memory excluded.\n\n## Retained Excerpt\n";
  const bodyBudget = Math.max(256, MAX_COMPACTED_SUMMARY_CHARS - header.length);
  const excerpt = cappedSource.length <= bodyBudget ? cappedSource : capCompactionSource(cappedSource, bodyBudget);
  return clampCompactedSummary(`${header}${excerpt}`, MAX_COMPACTED_SUMMARY_CHARS);
}

function groupPrivateMemoryClosed(scope: MemoryScopeResolution): boolean {
  return scope.isGroupThread === true && scope.botOnly !== true;
}

function memoryClosed(scope: MemoryScopeResolution): boolean {
  return groupPrivateMemoryClosed(scope) || (!scope.forOwner && scope.botOnly !== true);
}

const MEMORY_BLOCK_RE = /<memory>[\s\S]*?<\/memory>/gi;

function scrubMemoryTagText(text: string): string {
  return text
    .replace(MEMORY_BLOCK_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function scrubSystemContent(content: SystemMessage["content"]): {
  readonly content: SystemMessage["content"];
  readonly changed: boolean;
  readonly hasText: boolean;
} {
  if (typeof content === "string") {
    const cleaned = MEMORY_BLOCK_RE.test(content) ? scrubMemoryTagText(content) : content;
    MEMORY_BLOCK_RE.lastIndex = 0;
    return { content: cleaned, changed: cleaned !== content, hasText: cleaned.trim().length > 0 };
  }
  let changed = false;
  const next: TextContent[] = [];
  for (const part of content) {
    const hasTag = MEMORY_BLOCK_RE.test(part.text);
    MEMORY_BLOCK_RE.lastIndex = 0;
    if (!hasTag) {
      next.push(part);
      continue;
    }
    changed = true;
    const cleaned = scrubMemoryTagText(part.text);
    if (cleaned) next.push({ ...part, text: cleaned });
  }
  const hasText = next.some((p) => p.text.trim().length > 0);
  return { content: changed ? next : content, changed, hasText };
}

function stripPrivateMemoryFromMessages(
  messages: readonly Message[],
  reason: string,
  opts?: {
    readonly isSafeSummary: (summaryBody: string) => boolean;
    readonly placeholderBody: string;
    readonly isSafeRecoveryRead?: (toolCallId: string, resultText: string) => boolean;
    readonly isPrivateCodemodeCall?: (toolCallId: string) => boolean;
    readonly isSafeIsolatedCodemodeCall?: (toolCallId: string) => boolean;
    readonly listCodemodeRecoveryReads?: (toolCallId: string) => readonly string[];
    readonly onTaintedPrivateRecoveryIds?: (ids: ReadonlySet<string>) => void;
  },
): Message[] | undefined {
  const classified = classifyRecoveryReads(messages, {
    ...(opts?.isSafeRecoveryRead ? { isSafeRecoveryRead: opts.isSafeRecoveryRead } : {}),
    ...(opts?.isPrivateCodemodeCall ? { isPrivateCodemodeCall: opts.isPrivateCodemodeCall } : {}),
    ...(opts?.isSafeIsolatedCodemodeCall ? { isSafeIsolatedCodemodeCall: opts.isSafeIsolatedCodemodeCall } : {}),
    ...(opts?.listCodemodeRecoveryReads ? { listCodemodeRecoveryReads: opts.listCodemodeRecoveryReads } : {}),
  });
  if (classified.taintedPrivateRecoveryIds.size > 0) {
    opts?.onTaintedPrivateRecoveryIds?.(classified.taintedPrivateRecoveryIds);
  }
  let changed = false;
  const out: Message[] = [];
  for (let idx = 0; idx < messages.length; idx++) {
    const message = messages[idx];
    if (!message) continue;
    if (message.role === "system") {
      const hadMemorySection = message.sections !== undefined && Object.hasOwn(message.sections, "memory");
      let nextSections = message.sections;
      if (hadMemorySection && message.sections) {
        changed = true;
        const filtered: Record<string, string | null> = {};
        for (const [key, val] of Object.entries(message.sections)) {
          if (key !== "memory") filtered[key] = val;
        }
        nextSections = Object.keys(filtered).length > 0 ? filtered : undefined;
      }
      const scrubbed = scrubSystemContent(message.content);
      if (scrubbed.changed) changed = true;
      const hasTools = (message.toolsAdded?.length ?? 0) > 0 || (message.toolsRemoved?.length ?? 0) > 0;
      const hasSections = nextSections !== undefined && Object.keys(nextSections).length > 0;
      if (!scrubbed.hasText && !hasSections && !hasTools && idx > 0) {
        changed = true;
        continue;
      }
      if (!hadMemorySection && !scrubbed.changed) {
        out.push(message);
      } else {
        const { sections: _removed, ...rest } = message;
        out.push({
          ...rest,
          content: scrubbed.content,
          ...(nextSections !== undefined ? { sections: nextSections } : {}),
        });
      }
      continue;
    }
    if (message.role === "user" && opts) {
      const extracted = extractCompactionSummaryBody(message);
      if (extracted !== undefined) {
        const isPlaceholder =
          extracted.body === GROUP_OMITTED_COMPACTION_SUMMARY || extracted.body === NON_OWNER_OMITTED_COMPACTION_SUMMARY;
        if (!isPlaceholder && !opts.isSafeSummary(extracted.body)) {
          changed = true;
          const safeText = `${COMPACTION_SUMMARY_PREFIX}${opts.placeholderBody}${COMPACTION_SUMMARY_SUFFIX}`;
          out.push({
            ...message,
            content: typeof message.content === "string" ? safeText : [{ type: "text", text: safeText }],
          });
          continue;
        }
      }
    }
    if (message.role === "assistant") {
      let msgChanged = false;
      const nextContent = message.content.map((part, partIdx) => {
        if (part.type !== "toolCall") return part;
        if (MEMORY_TOOL_NAMES.has(part.name)) {
          const hasArgs = part.arguments !== undefined && Object.keys(part.arguments).length > 0;
          const hasArgsErr = part.argumentsError !== undefined;
          if (!hasArgs && !hasArgsErr) return part;
          msgChanged = true;
          const { argumentsError: _removedErr, ...rest } = part;
          return { ...rest, arguments: {} };
        }
        if (part.name === "read" && classified.unsafeAssistantCallKeys.has(`${idx}:${partIdx}`)) {
          const argsObj = part.arguments as Record<string, unknown> | undefined;
          const alreadyRedacted =
            part.argumentsError === undefined &&
            argsObj !== undefined &&
            Object.keys(argsObj).length === 1 &&
            argsObj.path === REDACTED_RECOVERY_URI;
          if (alreadyRedacted) return part;
          msgChanged = true;
          const { argumentsError: _removedErr, ...rest } = part;
          return { ...rest, arguments: { path: REDACTED_RECOVERY_URI } };
        }
        if (part.name === "codemode" && classified.unsafeCodemodeCallKeys.has(`${idx}:${partIdx}`)) {
          const argsObj = part.arguments as Record<string, unknown> | undefined;
          const alreadyRedacted =
            part.argumentsError === undefined && argsObj !== undefined && Object.keys(argsObj).length === 1 && argsObj.code === "";
          if (alreadyRedacted) return part;
          msgChanged = true;
          const { argumentsError: _removedErr, ...rest } = part;
          return { ...rest, arguments: { code: "" } };
        }
        return part;
      });
      if (msgChanged) {
        changed = true;
        out.push({ ...message, content: nextContent });
      } else {
        out.push(message);
      }
      continue;
    }
    if (message.role === "toolResult" && MEMORY_TOOL_NAMES.has(message.toolName)) {
      const firstPart = message.content.length === 1 ? message.content[0] : undefined;
      const isSafeRefusal =
        message.isError &&
        message.details === undefined &&
        message.nestedCalls === undefined &&
        firstPart?.type === "text" &&
        SAFE_MEMORY_REFUSALS.has(firstPart.text);
      if (!isSafeRefusal) {
        changed = true;
        const { details: _removedDetails, nestedCalls: _removedNested, ...rest } = message;
        out.push({
          ...rest,
          content: [{ type: "text", text: reason }],
        });
        continue;
      }
    }
    if (message.role === "toolResult" && message.toolName === "codemode" && classified.unsafeToolResultIndices.has(idx)) {
      const firstPart = message.content.length === 1 ? message.content[0] : undefined;
      const isSafeRefusal =
        message.isError &&
        message.details === undefined &&
        message.nestedCalls === undefined &&
        firstPart?.type === "text" &&
        (SAFE_MEMORY_REFUSALS.has(firstPart.text) || SAFE_RECOVERY_ERROR_TEXTS.has(firstPart.text));
      if (!isSafeRefusal) {
        changed = true;
        const { details: _removedDetails, nestedCalls: _removedNested, ...rest } = message;
        out.push({
          ...rest,
          content: [{ type: "text", text: reason }],
        });
        continue;
      }
    }
    if (message.role === "toolResult" && message.toolName === "read") {
      const fullText = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
      const isUnsafeRecoveryResult = classified.unsafeToolResultIndices.has(idx);
      const isOrphanRecoveryPage =
        !isUnsafeRecoveryResult &&
        !classified.matchedReadResultIndices.has(idx) &&
        opts?.isSafeRecoveryRead?.(message.toolCallId, fullText) !== true &&
        message.content.some((part) => part.type === "text" && looksLikeRecoveryPageText(part.text));
      if (isUnsafeRecoveryResult || isOrphanRecoveryPage) {
        const firstPart = message.content.length === 1 ? message.content[0] : undefined;
        const isSafeRecoveryError =
          message.isError &&
          message.details === undefined &&
          message.nestedCalls === undefined &&
          firstPart?.type === "text" &&
          (SAFE_RECOVERY_ERROR_TEXTS.has(firstPart.text) || SAFE_MEMORY_REFUSALS.has(firstPart.text));
        if (!isSafeRecoveryError) {
          changed = true;
          const { details: _removedDetails, nestedCalls: _removedNested, ...rest } = message;
          out.push({
            ...rest,
            content: [{ type: "text", text: reason }],
          });
          continue;
        }
      }
    }
    out.push(message);
  }
  return changed ? out : undefined;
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

function isReadonlySqliteError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const msg = String((err as { message?: unknown }).message ?? "");
  const errstr = String((err as { errstr?: unknown }).errstr ?? "");
  return /readonly/i.test(msg) || /readonly/i.test(errstr);
}

function isMissingTableSqliteError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const msg = String((err as { message?: unknown }).message ?? "");
  return /no such table/i.test(msg);
}

export class SqliteMarkdownMemoryStore {
  readonly #db: StoreDatabase;

  constructor(db: StoreDatabase) {
    this.#db = db;
    try {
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
        CREATE TABLE IF NOT EXISTS demos_memory_safe_compactions (
          conversation_id INTEGER NOT NULL,
          summary_sha256 TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (conversation_id, summary_sha256)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS demos_memory_safe_recovery_reads (
          conversation_id INTEGER NOT NULL,
          tool_call_id TEXT NOT NULL,
          result_sha256 TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (conversation_id, tool_call_id, result_sha256)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS demos_memory_private_codemode_calls (
          conversation_id INTEGER NOT NULL,
          tool_call_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (conversation_id, tool_call_id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS demos_memory_codemode_recovery_reads (
          conversation_id INTEGER NOT NULL,
          parent_call_id TEXT NOT NULL,
          recovery_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (conversation_id, parent_call_id, recovery_id)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS demos_memory_private_codemode_store_taint (
          conversation_id INTEGER PRIMARY KEY,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS demos_memory_safe_codemode_store_keys (
          conversation_id INTEGER NOT NULL,
          store_key TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (conversation_id, store_key)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS demos_memory_codemode_store_state (
          conversation_id INTEGER PRIMARY KEY,
          scope_mode TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);
    } catch (err) {
      if (!isReadonlySqliteError(err)) throw err;
    }

    let hasStaleCompactions = false;
    try {
      hasStaleCompactions =
        this.#db
          .prepare(`SELECT 1 FROM demos_memory_safe_compactions WHERE summary_sha256 NOT LIKE '${SAFE_COMPACTION_HASH_VERSION}:%' LIMIT 1`)
          .get() !== undefined;
    } catch (err) {
      if (!isMissingTableSqliteError(err)) throw err;
    }
    if (hasStaleCompactions) {
      try {
        this.#db.exec(`DELETE FROM demos_memory_safe_compactions WHERE summary_sha256 NOT LIKE '${SAFE_COMPACTION_HASH_VERSION}:%';`);
      } catch (err) {
        if (!isReadonlySqliteError(err)) throw err;
      }
    }
  }

  recordSafeCompactionSummary(conversationId: number, summary: string, now = Date.now()): void {
    const digest = hashCompactionSummary(summary);
    this.#db
      .prepare(
        `INSERT INTO demos_memory_safe_compactions (conversation_id, summary_sha256, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(conversation_id, summary_sha256) DO NOTHING`,
      )
      .run(conversationId, digest, now);
  }

  isSafeCompactionSummary(conversationId: number, summary: string): boolean {
    const digest = hashCompactionSummary(summary);
    try {
      return (
        this.#db
          .prepare("SELECT 1 FROM demos_memory_safe_compactions WHERE conversation_id = ? AND summary_sha256 = ? LIMIT 1")
          .get(conversationId, digest) !== undefined
      );
    } catch (err) {
      if (isMissingTableSqliteError(err)) return false;
      throw err;
    }
  }

  recordSafeRecoveryRead(conversationId: number, toolCallId: string, resultText: string, now = Date.now()): void {
    const digest = hashTextSha256(resultText);
    this.#db
      .prepare(
        `INSERT INTO demos_memory_safe_recovery_reads (conversation_id, tool_call_id, result_sha256, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(conversation_id, tool_call_id, result_sha256) DO NOTHING`,
      )
      .run(conversationId, toolCallId, digest, now);
  }

  isSafeRecoveryRead(conversationId: number, toolCallId: string, resultText: string): boolean {
    const digest = hashTextSha256(resultText);
    try {
      return (
        this.#db
          .prepare(
            "SELECT 1 FROM demos_memory_safe_recovery_reads WHERE conversation_id = ? AND tool_call_id = ? AND result_sha256 = ? LIMIT 1",
          )
          .get(conversationId, toolCallId, digest) !== undefined
      );
    } catch (err) {
      if (isMissingTableSqliteError(err)) return false;
      throw err;
    }
  }

  recordSafeIsolatedCodemodeCall(conversationId: number, toolCallId: string, now = Date.now()): void {
    this.#db
      .prepare(
        `INSERT INTO demos_memory_safe_recovery_reads (conversation_id, tool_call_id, result_sha256, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(conversation_id, tool_call_id, result_sha256) DO NOTHING`,
      )
      .run(conversationId, `codemode:${toolCallId}`, "isolated", now);
  }

  isSafeIsolatedCodemodeCall(conversationId: number, toolCallId: string): boolean {
    try {
      return (
        this.#db
          .prepare(
            "SELECT 1 FROM demos_memory_safe_recovery_reads WHERE conversation_id = ? AND tool_call_id = ? AND result_sha256 = ? LIMIT 1",
          )
          .get(conversationId, `codemode:${toolCallId}`, "isolated") !== undefined
      );
    } catch (err) {
      if (isMissingTableSqliteError(err)) return false;
      throw err;
    }
  }

  recordPrivateCodemodeCall(conversationId: number, toolCallId: string, now = Date.now()): void {
    this.#db
      .prepare(
        `INSERT INTO demos_memory_private_codemode_calls (conversation_id, tool_call_id, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(conversation_id, tool_call_id) DO NOTHING`,
      )
      .run(conversationId, toolCallId, now);
  }

  isPrivateCodemodeCall(conversationId: number, toolCallId: string): boolean {
    try {
      return (
        this.#db
          .prepare("SELECT 1 FROM demos_memory_private_codemode_calls WHERE conversation_id = ? AND tool_call_id = ? LIMIT 1")
          .get(conversationId, toolCallId) !== undefined
      );
    } catch (err) {
      if (isMissingTableSqliteError(err)) return false;
      throw err;
    }
  }

  recordCodemodeRecoveryRead(conversationId: number, parentCallId: string, recoveryId: string, now = Date.now()): void {
    this.#db
      .prepare(
        `INSERT INTO demos_memory_codemode_recovery_reads (conversation_id, parent_call_id, recovery_id, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(conversation_id, parent_call_id, recovery_id) DO NOTHING`,
      )
      .run(conversationId, parentCallId, recoveryId, now);
  }

  listCodemodeRecoveryReads(conversationId: number, parentCallId: string): string[] {
    try {
      const rows = this.#db
        .prepare("SELECT recovery_id FROM demos_memory_codemode_recovery_reads WHERE conversation_id = ? AND parent_call_id = ?")
        .all(conversationId, parentCallId) as { recovery_id: string }[];
      return rows.map((r) => r.recovery_id);
    } catch (err) {
      if (isMissingTableSqliteError(err)) return [];
      throw err;
    }
  }

  markPrivateCodemodeStoreTainted(conversationId: number, now = Date.now()): void {
    this.#db
      .prepare(
        `INSERT INTO demos_memory_private_codemode_store_taint (conversation_id, created_at)
         VALUES (?, ?)
         ON CONFLICT(conversation_id) DO NOTHING`,
      )
      .run(conversationId, now);
  }

  isPrivateCodemodeStoreTainted(conversationId: number): boolean {
    try {
      return (
        this.#db
          .prepare("SELECT 1 FROM demos_memory_private_codemode_store_taint WHERE conversation_id = ? LIMIT 1")
          .get(conversationId) !== undefined
      );
    } catch (err) {
      if (isMissingTableSqliteError(err)) return false;
      throw err;
    }
  }

  getCodemodeStoreMode(conversationId: number): "private" | "isolated" | undefined {
    try {
      const row = this.#db
        .prepare("SELECT scope_mode FROM demos_memory_codemode_store_state WHERE conversation_id = ? LIMIT 1")
        .get(conversationId) as { scope_mode?: string } | undefined;
      if (row?.scope_mode === "private" || row?.scope_mode === "isolated") return row.scope_mode;
      return undefined;
    } catch (err) {
      if (isMissingTableSqliteError(err)) return undefined;
      throw err;
    }
  }

  setCodemodeStoreMode(conversationId: number, mode: "private" | "isolated", now = Date.now()): void {
    this.#db
      .prepare(
        `INSERT INTO demos_memory_codemode_store_state (conversation_id, scope_mode, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(conversation_id) DO UPDATE SET scope_mode = excluded.scope_mode, updated_at = excluded.updated_at`,
      )
      .run(conversationId, mode, now);
  }

  listSafeCodemodeStoreKeys(conversationId: number): Set<string> {
    try {
      const rows = this.#db
        .prepare("SELECT store_key FROM demos_memory_safe_codemode_store_keys WHERE conversation_id = ?")
        .all(conversationId) as { store_key: string }[];
      return new Set(rows.map((r) => r.store_key));
    } catch (err) {
      if (isMissingTableSqliteError(err)) return new Set();
      throw err;
    }
  }

  syncSafeCodemodeStoreKeys(conversationId: number, liveKeys: readonly string[], now = Date.now()): void {
    const liveSet = new Set(liveKeys);
    const existing = this.listSafeCodemodeStoreKeys(conversationId);
    const insertStmt = this.#db.prepare(
      `INSERT INTO demos_memory_safe_codemode_store_keys (conversation_id, store_key, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(conversation_id, store_key) DO NOTHING`,
    );
    for (const key of liveSet) {
      if (!existing.has(key)) {
        insertStmt.run(conversationId, key, now);
      }
    }
    const deleteStmt = this.#db.prepare("DELETE FROM demos_memory_safe_codemode_store_keys WHERE conversation_id = ? AND store_key = ?");
    for (const key of existing) {
      if (!liveSet.has(key)) {
        deleteStmt.run(conversationId, key);
      }
    }
  }

  revokeSafeCodemodeStoreKey(conversationId: number, storeKey: string): void {
    try {
      this.#db
        .prepare("DELETE FROM demos_memory_safe_codemode_store_keys WHERE conversation_id = ? AND store_key = ?")
        .run(conversationId, storeKey);
    } catch (err) {
      if (isMissingTableSqliteError(err)) return;
      throw err;
    }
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
    if (this.#db instanceof DemosConnection) this.#db.begin("demos_commit_doc");
    else this.#db.exec("SAVEPOINT demos_commit_doc");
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
      if (this.#db instanceof DemosConnection) this.#db.release("demos_commit_doc");
      else this.#db.exec("RELEASE SAVEPOINT demos_commit_doc");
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
      if (this.#db instanceof DemosConnection) this.#db.cancel("demos_commit_doc");
      else this.#db.exec("ROLLBACK TO SAVEPOINT demos_commit_doc; RELEASE SAVEPOINT demos_commit_doc");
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
        return { output: [{ type: "text", text: OWNER_ONLY_MEMORY }], isError: true };
      }
      if (groupPrivateMemoryClosed(scope)) {
        return { output: [{ type: "text", text: GROUP_PRIVATE_MEMORY }], isError: true };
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
      if (!scope.forOwner && scope.botOnly !== true) {
        return { output: [{ type: "text", text: PRIVATE_MEMORY }], isError: true };
      }
      if (groupPrivateMemoryClosed(scope)) {
        return { output: [{ type: "text", text: GROUP_PRIVATE_MEMORY }], isError: true };
      }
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

  const taintedRecoveryIdsByConv = new Map<number, Set<string>>();
  const recordTaintedRecoveryIds = (convId: number, ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    let bucket = taintedRecoveryIdsByConv.get(convId);
    if (!bucket) {
      bucket = new Set<string>();
      taintedRecoveryIdsByConv.set(convId, bucket);
    }
    for (const id of ids) bucket.add(id);
  };
  const storeGateLocks = new Map<number, Promise<void>>();
  const withStoreGateLock = async <T>(convId: number, fn: () => Promise<T>): Promise<T> => {
    const prev = storeGateLocks.get(convId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => gate);
    storeGateLocks.set(convId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (storeGateLocks.get(convId) === tail) {
        storeGateLocks.delete(convId);
      }
    }
  };

  const wrapCodemode: Wrap = {
    kind: "tool",
    tool: "codemode",
    wrap(base) {
      return {
        ...base,
        async execute(rawArgs, api, context) {
          const convId = Number(api.conversationId);
          const scope = (() => {
            try {
              return resolveScope(convId);
            } catch {
              return undefined;
            }
          })();
          if (scope?.botOnly === true) {
            return base.execute(rawArgs, api, context);
          }
          const isolated = scope === undefined || memoryClosed(scope);
          const privateTaskKey = `private_task:${api.taskId}`;
          let beforePrivateValues: Record<string, unknown> | undefined;
          if (isolated) {
            if (store.isPrivateCodemodeCall(convId, privateTaskKey)) {
              const reason = scope && groupPrivateMemoryClosed(scope) ? GROUP_PRIVATE_MEMORY : PRIVATE_MEMORY;
              return { output: [{ type: "text", text: reason }], isError: true };
            }
            await withStoreGateLock(convId, async () => {
              if (store.getCodemodeStoreMode(convId) === "isolated") return;
              const safeKeys = store.listSafeCodemodeStoreKeys(convId);
              await api.commit(async (tx) => {
                const cmStore = await tx.doc(CodemodeStoreDoc, api.conversationId);
                for (const key of Object.keys(cmStore.values)) {
                  if (!safeKeys.has(key)) {
                    delete cmStore.values[key];
                  }
                }
              }, context);
              if (scope !== undefined) {
                store.setCodemodeStoreMode(convId, "isolated", api.now());
              }
            });
          } else {
            await withStoreGateLock(convId, async () => {
              const current = await api.snapshot(CodemodeStoreDoc, api.conversationId, context);
              beforePrivateValues = current ? structuredClone(current.values) : {};
              store.recordPrivateCodemodeCall(convId, privateTaskKey, api.now());
              store.setCodemodeStoreMode(convId, "private", api.now());
            });
          }

          const returned = await base.execute(rawArgs, api, context);
          if ("kind" in returned && (returned.kind === "sleep" || returned.kind === "wait")) {
            return returned;
          }

          if (isolated) {
            if (scope !== undefined) {
              await withStoreGateLock(convId, async () => {
                if (store.getCodemodeStoreMode(convId) === "isolated") {
                  const after = await api.snapshot(CodemodeStoreDoc, api.conversationId, context);
                  store.syncSafeCodemodeStoreKeys(convId, Object.keys(after?.values ?? {}), api.now());
                }
              });
            }
          } else if (beforePrivateValues !== undefined) {
            const snapshotBefore = beforePrivateValues;
            await withStoreGateLock(convId, async () => {
              const after = await api.snapshot(CodemodeStoreDoc, api.conversationId, context);
              const afterValues = after?.values ?? {};
              for (const key of Object.keys(afterValues)) {
                if (!Object.hasOwn(snapshotBefore, key) || JSON.stringify(snapshotBefore[key]) !== JSON.stringify(afterValues[key])) {
                  store.revokeSafeCodemodeStoreKey(convId, key);
                }
              }
              for (const key of Object.keys(snapshotBefore)) {
                if (!Object.hasOwn(afterValues, key)) {
                  store.revokeSafeCodemodeStoreKey(convId, key);
                }
              }
            });
          }
          return returned;
        },
      };
    },
  };

  return defineExtension({
    name: "rakazo.memory",
    wraps: [wrapCodemode],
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
    hooks: [
      hook(ToolTask, {
        async afterTool(call, result, api, context) {
          const convId = Number(api.conversationId);
          const scope = (() => {
            try {
              return resolveScope(convId);
            } catch {
              return undefined;
            }
          })();
          if (!scope || scope.botOnly === true) return undefined;
          const closed = memoryClosed(scope);

          if (call.parent !== undefined) {
            const parentCallId = call.parent.callId;
            if (MEMORY_TOOL_NAMES.has(call.name)) {
              if (!closed) {
                store.recordPrivateCodemodeCall(convId, parentCallId, api.now());
              }
              return undefined;
            }
            if (call.name === "read") {
              const recovery = extractReadRecoveryId(call.arguments);
              if (!recovery.isRecoveryRead) return undefined;
              if (!closed) {
                store.recordCodemodeRecoveryRead(convId, parentCallId, recovery.id, api.now());
                if (recovery.id === "" || taintedRecoveryIdsByConv.get(convId)?.has(recovery.id)) {
                  store.recordPrivateCodemodeCall(convId, parentCallId, api.now());
                }
                return undefined;
              }
              if (recovery.id !== "" && taintedRecoveryIdsByConv.get(convId)?.has(recovery.id)) {
                const blocked: ToolExecutionResult = {
                  ...result,
                  output: [{ type: "text", text: UNAVAILABLE_PAGE_JSON }],
                  structuredOutput: UNAVAILABLE_PAGE_JSON,
                  isError: true,
                };
                return blocked;
              }
            }
            return undefined;
          }

          if (MEMORY_TOOL_NAMES.has(call.name) && !closed) {
            const fullText = (result.output ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
            const ids = new Set<string>();
            TOOL_RESULT_URI_RE.lastIndex = 0;
            for (let match = TOOL_RESULT_URI_RE.exec(fullText); match !== null; match = TOOL_RESULT_URI_RE.exec(fullText)) {
              if (match[1]) ids.add(match[1]);
            }
            const bodyText = stripRecoveryHeader(fullText);
            if (bodyText.length > 128) ids.add(deterministicRecoveryId(call.id, bodyText));
            if (fullText !== bodyText && fullText.length > 128) ids.add(deterministicRecoveryId(call.id, fullText));
            recordTaintedRecoveryIds(convId, ids);
            return undefined;
          }

          if (call.name === "read") {
            const recovery = extractReadRecoveryId(call.arguments);
            if (!recovery.isRecoveryRead || !closed) return undefined;
            if (recovery.id !== "" && taintedRecoveryIdsByConv.get(convId)?.has(recovery.id)) {
              const blocked: ToolExecutionResult = {
                ...result,
                output: [{ type: "text", text: UNAVAILABLE_PAGE_JSON }],
                structuredOutput: UNAVAILABLE_PAGE_JSON,
                isError: true,
              };
              return blocked;
            }
            if (!result.isError) {
              const fullText = (result.output ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
              store.recordSafeRecoveryRead(convId, call.id, fullText, api.now());
            }
            return undefined;
          }

          if (call.name === "codemode") {
            if (closed) {
              store.recordSafeIsolatedCodemodeCall(convId, call.id, api.now());
              return undefined;
            }
            const rawCode = call.arguments && typeof call.arguments === "object" ? (call.arguments as { code?: unknown }).code : undefined;
            const recordedPrivate = store.isPrivateCodemodeCall(convId, call.id);
            const recordedRecoveries = store.listCodemodeRecoveryReads(convId, call.id);
            const taintedIds = taintedRecoveryIdsByConv.get(convId);
            let hasNonSafeStoreKeys = false;
            try {
              const cmStore = await api.snapshot(CodemodeStoreDoc, api.conversationId, context);
              if (cmStore && Object.keys(cmStore.values).length > 0) {
                const safeKeys = store.listSafeCodemodeStoreKeys(convId);
                hasNonSafeStoreKeys = Object.keys(cmStore.values).some((k) => !safeKeys.has(k));
              }
            } catch {}
            const touchesPrivate =
              recordedPrivate ||
              (typeof rawCode === "string" &&
                CODEMODE_STORE_ACCESS_RE.test(rawCode) &&
                (hasNonSafeStoreKeys || /\bstore\b/.test(rawCode))) ||
              codemodeTouchesPrivateMemory({
                ...(typeof rawCode === "string" ? { code: rawCode } : {}),
                details: result.details,
                recordedRecoveryIds: recordedRecoveries,
                isPrivateRecoveryId: (id) => !id || taintedIds?.has(id) === true,
              });
            if (touchesPrivate) {
              store.recordPrivateCodemodeCall(convId, call.id, api.now());
              if (hasNonSafeStoreKeys) {
                store.markPrivateCodemodeStoreTainted(convId, api.now());
              }
            }
          }
          return undefined;
        },
      }),
      hook(GenerationTask, {
        beforeRequest({ messages }, api) {
          const convId = Number(api.conversationId);
          const scope = resolveScope(convId);
          if (!memoryClosed(scope)) {
            if (scope.botOnly !== true) {
              const classified = classifyRecoveryReads(messages, {
                isSafeRecoveryRead: (callId, resultText) => store.isSafeRecoveryRead(convId, callId, resultText),
                isPrivateCodemodeCall: (callId) => store.isPrivateCodemodeCall(convId, callId),
                isSafeIsolatedCodemodeCall: (callId) => store.isSafeIsolatedCodemodeCall(convId, callId),
                listCodemodeRecoveryReads: (callId) => store.listCodemodeRecoveryReads(convId, callId),
              });
              recordTaintedRecoveryIds(convId, classified.taintedPrivateRecoveryIds);
            }
            return undefined;
          }
          const isGroup = groupPrivateMemoryClosed(scope);
          const reason = isGroup ? GROUP_PRIVATE_MEMORY : PRIVATE_MEMORY;
          const placeholderBody = isGroup ? GROUP_OMITTED_COMPACTION_SUMMARY : NON_OWNER_OMITTED_COMPACTION_SUMMARY;
          const stripped = stripPrivateMemoryFromMessages(messages, reason, {
            isSafeSummary: (body) => store.isSafeCompactionSummary(convId, body),
            placeholderBody,
            isSafeRecoveryRead: (callId, resultText) => store.isSafeRecoveryRead(convId, callId, resultText),
            isPrivateCodemodeCall: (callId) => store.isPrivateCodemodeCall(convId, callId),
            isSafeIsolatedCodemodeCall: (callId) => store.isSafeIsolatedCodemodeCall(convId, callId),
            listCodemodeRecoveryReads: (callId) => store.listCodemodeRecoveryReads(convId, callId),
            onTaintedPrivateRecoveryIds: (ids) => recordTaintedRecoveryIds(convId, ids),
          });
          return stripped ? { messages: stripped } : undefined;
        },
      }),
      hook(CompactionTask, {
        async beforeCompact(compaction, api, context) {
          const convId = Number(api.conversationId);
          const scope = resolveScope(convId);
          if (!memoryClosed(scope)) return undefined;

          const isGroup = groupPrivateMemoryClosed(scope);
          const reason = isGroup ? GROUP_PRIVATE_MEMORY : PRIVATE_MEMORY;
          const placeholderBody = isGroup ? GROUP_OMITTED_COMPACTION_SUMMARY : NON_OWNER_OMITTED_COMPACTION_SUMMARY;
          const scrubbed =
            stripPrivateMemoryFromMessages(compaction.messages, reason, {
              isSafeSummary: (body) => store.isSafeCompactionSummary(convId, body),
              placeholderBody,
              isSafeRecoveryRead: (callId, resultText) => store.isSafeRecoveryRead(convId, callId, resultText),
              isPrivateCodemodeCall: (callId) => store.isPrivateCodemodeCall(convId, callId),
              isSafeIsolatedCodemodeCall: (callId) => store.isSafeIsolatedCodemodeCall(convId, callId),
              listCodemodeRecoveryReads: (callId) => store.listCodemodeRecoveryReads(convId, callId),
              onTaintedPrivateRecoveryIds: (ids) => recordTaintedRecoveryIds(convId, ids),
            }) ?? compaction.messages;

          const serialized = serializeMessagesForCompaction(scrubbed);
          const cappedSource =
            serialized.length > MAX_COMPACTION_SOURCE_CHARS ? capCompactionSource(serialized, MAX_COMPACTION_SOURCE_CHARS) : serialized;

          const finalizeSummary = (summary: string) => {
            store.recordSafeCompactionSummary(convId, summary, api.now());
            return { kind: "summary" as const, summary };
          };

          const agent = await api.agent(context);
          const modelRef = agent.model;
          const model = modelRef ? api.models.getModel(modelRef.provider, modelRef.modelId) : undefined;
          if (!model) {
            return finalizeSummary(buildSanitizedFallbackSummary(cappedSource));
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
              return finalizeSummary(clampCompactedSummary(text, MAX_COMPACTED_SUMMARY_CHARS));
            }
          }
          return finalizeSummary(buildSanitizedFallbackSummary(cappedSource));
        },
      }),
    ],
    tools: [remember, recallMemory],
  });
}
