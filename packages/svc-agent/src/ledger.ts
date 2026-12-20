import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AssistantEntry, type ConversationId, type EntryId, type Storage } from "@earendil-works/pi-durable";
import { asObject, SvcFailure } from "@pol/svc-kit";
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

export async function readTranscript(
  job: AgentJobRow,
  rows: readonly AgentEventRow[],
  open: () => Promise<Storage>,
): Promise<{ job: AgentJobRow; events: AgentEventRow[] }> {
  let authorized: ConversationId | undefined;
  let last: { id: EntryId; message: AssistantMessage } | undefined;
  const read = async (ref: unknown) => {
    if (!isTextRef(ref)) throw new SvcFailure("bad", "Invalid conversation reference.");
    const { conversationId, entryId } = ref;
    if (authorized === conversationId && last?.id === entryId) return last.message;
    const storage = await open();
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
    const message = entry?.model?.[0];
    if (!AssistantEntry.is(entry) || entry.conversationId !== conversationId || message?.role !== "assistant")
      throw new SvcFailure("none", "Assistant reply unavailable.");
    last = { id: entryId, message };
    return message;
  };
  const events: AgentEventRow[] = [];
  for (const event of rows) {
    if (event.kind !== "assistant" && event.kind !== "tool_call") {
      events.push(event);
      continue;
    }
    const payload = asObject(JSON.parse(event.data));
    if (!payload || payload.durableConversation === undefined) {
      events.push(event);
      continue;
    }
    const { durableConversation, entryId, ...fields } = payload;
    const message = await read({ conversationId: durableConversation, entryId });
    if (event.kind === "assistant") {
      events.push({ ...event, data: JSON.stringify({ ...fields, entryId, text: extractAssistantText(message) }) });
    } else {
      const call = message.content.find((part) => part.type === "toolCall" && part.id === fields.callId && part.name === fields.tool);
      if (call?.type !== "toolCall") throw new SvcFailure("none", "Tool call unavailable.");
      const input = isPrivateMemoryTool(call.name) ? {} : call.arguments;
      events.push({ ...event, data: JSON.stringify({ ...fields, input }) });
    }
  }
  const { textRef, ...metadata } = job;
  return { job: textRef ? { ...metadata, text: extractAssistantText(await read(textRef)) } : metadata, events };
}
