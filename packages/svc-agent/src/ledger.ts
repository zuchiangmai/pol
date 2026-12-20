import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  type ConversationId,
  type EntryId,
  type EntryRecord,
  type Storage,
  ToolResultEntry,
} from "@earendil-works/pi-durable";
import { asObject, SvcFailure } from "@pol/svc-kit";
import { clampUserProgressMessage } from "rakazo-context/reply";
import { PolSessionMetaDoc } from "./pi-extensions.ts";
import type { AgentEventRow, AgentJobRow } from "./store.ts";

export type TextRef = { readonly conversationId: number; readonly entryId: number };

export function isTextRef(value: unknown): value is { conversationId: ConversationId; entryId: EntryId } {
  const ref = asObject(value);
  return (
    !!ref &&
    typeof ref.conversationId === "number" &&
    Number.isSafeInteger(ref.conversationId) &&
    ref.conversationId > 0 &&
    typeof ref.entryId === "number" &&
    Number.isSafeInteger(ref.entryId) &&
    ref.entryId > 0
  );
}

export function isPrivateMemoryTool(name: string): boolean {
  return name === "personal_memory" || name === "pol_personal_memory";
}

export function extractAssistantText(msg: AssistantMessage): string {
  return msg.content
    .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
    .join("\n")
    .trim();
}

export function parseToolResult(rawResultText: string, isError: boolean): unknown {
  try {
    return JSON.parse(rawResultText.replace(/^Tool call blocked:\s*/, ""));
  } catch {
    return isError ? { error: rawResultText } : { output: rawResultText };
  }
}

export function isShortTextTool(name: unknown) {
  return name === "message_user" || name === "pol_message_user";
}

export function toolResultReference(entry: EntryRecord, synced?: Set<string>, callEntryId?: number) {
  const msg = entry.model?.[0];
  if (!ToolResultEntry.is(entry) || msg?.role !== "toolResult" || isPrivateMemoryTool(msg.toolName)) return;
  return {
    durableConversation: Number(entry.conversationId),
    entryId: Number(entry.id),
    callId: msg.toolCallId,
    tool: msg.toolName,
    ...(callEntryId && isShortTextTool(msg.toolName) && !msg.isError ? { callEntryId } : {}),
    ...(msg.isError ? { isError: true } : {}),
    ...(synced?.delete(msg.toolCallId) ? { memorySynced: true } : {}),
    ...(asObject(toolResultPayload(entry))?.published === true ? { published: true } : {}),
  };
}

function toolResultPayload(entry: EntryRecord): unknown {
  const msg = entry.model?.[0];
  if (!ToolResultEntry.is(entry) || msg?.role !== "toolResult") throw new SvcFailure("none", "Tool result unavailable.");
  if (isPrivateMemoryTool(msg.toolName)) return { ok: !msg.isError };
  const diagnostics = entry.data?.diagnostics ?? [];
  const output = diagnostics.length ? msg.content.slice(0, -1) : msg.content;
  const text = output.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  return parseToolResult(
    text ||
      diagnostics
        .map((d) => d.message)
        .filter(Boolean)
        .join("\n"),
    msg.isError,
  );
}

function assistant(entry: EntryRecord): AssistantMessage {
  const message = entry.model?.[0];
  if (!AssistantEntry.is(entry) || message?.role !== "assistant") throw new SvcFailure("none", "Assistant reply unavailable.");
  return message;
}

export async function readTranscript(
  job: AgentJobRow,
  rows: readonly AgentEventRow[],
  storage: Storage,
): Promise<{ job: AgentJobRow; events: AgentEventRow[] }> {
  let authorized: ConversationId | undefined;
  let last: EntryRecord | undefined;
  const read = async (ref: unknown) => {
    if (!isTextRef(ref)) throw new SvcFailure("bad", "Invalid conversation reference.");
    const { conversationId, entryId } = ref;
    if (authorized === conversationId && last?.id === entryId) return last;
    if (authorized !== conversationId) {
      const record = await storage.findDocument(
        { kind: PolSessionMetaDoc.definition.kind, scope: { kind: "conversation", conversationId } },
        "current",
        BACKGROUND_CONTEXT,
      );
      const meta = record && (await storage.document(record.id, "current", BACKGROUND_CONTEXT))?.value;
      if (!meta || meta.jobId !== job.id || meta.city !== job.city || meta.owner !== job.owner)
        throw new SvcFailure("deny", "Conversation unavailable.");
      authorized = conversationId;
    }
    const entry = (await storage.entry(conversationId, entryId, BACKGROUND_CONTEXT))?.entry;
    if (!entry || entry.conversationId !== conversationId || entry.id !== entryId)
      throw new SvcFailure("none", "Conversation entry unavailable.");
    last = entry;
    return entry;
  };
  const events: AgentEventRow[] = [];
  for (const event of rows) {
    if (event.kind !== "assistant" && event.kind !== "tool_call" && event.kind !== "tool_result") {
      events.push(event);
      continue;
    }
    const payload = asObject(JSON.parse(event.data));
    if (!payload || payload.durableConversation === undefined) {
      events.push(event);
      continue;
    }
    const { durableConversation, entryId, published, callEntryId, ...fields } = payload;
    const entry = await read({ conversationId: durableConversation, entryId });
    if (event.kind === "tool_result") {
      const msg = entry.model?.[0];
      if (msg?.role !== "toolResult" || msg.toolCallId !== fields.callId || msg.toolName !== fields.tool)
        throw new SvcFailure("none", "Tool result unavailable.");
      const result = toolResultPayload(entry);
      let visibleMessage: string | undefined;
      if (isShortTextTool(msg.toolName) && callEntryId !== undefined && !msg.isError && asObject(result)?.ok === true) {
        const original = await read({ conversationId: durableConversation, entryId: callEntryId });
        const invocation = assistant(original).content.find(
          (part) => part.type === "toolCall" && part.id === msg.toolCallId && part.name === msg.toolName,
        );
        if (invocation?.type !== "toolCall" || typeof invocation.arguments.message !== "string")
          throw new SvcFailure("none", "Message unavailable.");
        visibleMessage = clampUserProgressMessage(invocation.arguments.message);
      }
      events.push({ ...event, data: JSON.stringify({ ...fields, result, ...(visibleMessage ? { visibleMessage } : {}) }) });
      continue;
    }
    const message = assistant(entry);
    if (event.kind === "assistant") {
      events.push({ ...event, data: JSON.stringify({ ...fields, entryId, text: extractAssistantText(message) }) });
    } else {
      const call = message.content.find((part) => part.type === "toolCall" && part.id === fields.callId && part.name === fields.tool);
      if (call?.type !== "toolCall") throw new SvcFailure("none", "Tool call unavailable.");
      const input = isPrivateMemoryTool(call.name) || isShortTextTool(call.name) ? {} : call.arguments;
      events.push({ ...event, data: JSON.stringify({ ...fields, input }) });
    }
  }
  const { textRef, ...metadata } = job;
  return { job: textRef ? { ...metadata, text: extractAssistantText(assistant(await read(textRef))) } : metadata, events };
}
