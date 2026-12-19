import { unescapePromptData } from "./prompt-data.ts";
import { INBOUND_PAYLOAD_TAG } from "./types.ts";

const PAYLOAD_MAX_DEPTH = 32;
const ID_KEY = /^id$|_id$|[a-z]Id$/;

export function runRecallQuery(input: {
  trigger: string;
  taskPrompt: string;
  peerMessageText?: string;
}): string {
  const event =
    input.trigger === "bot_message"
      ? input.peerMessageText?.trim()
      : input.trigger === "webhook"
        ? inboundPayloadText(input.taskPrompt)
        : undefined;
  return event || input.taskPrompt;
}

function inboundPayloadText(taskPrompt: string): string | undefined {
  const open = `<${INBOUND_PAYLOAD_TAG}>`;
  const start = taskPrompt.lastIndexOf(open);
  if (start < 0) return undefined;
  const end = taskPrompt.indexOf(`</${INBOUND_PAYLOAD_TAG}>`, start);
  if (end < 0) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(unescapePromptData(taskPrompt.slice(start + open.length, end)));
  } catch {
    return undefined;
  }
  return textFields(payload, undefined, 0).join("\n");
}

function textFields(value: unknown, key: string | undefined, depth: number): string[] {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text || (key && ID_KEY.test(key))) return [];
    return [key ? `${key}: ${text}` : text];
  }
  if (depth >= PAYLOAD_MAX_DEPTH || !value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((item) => textFields(item, key, depth + 1));
  return Object.entries(value).flatMap(([field, item]) => textFields(item, field, depth + 1));
}
