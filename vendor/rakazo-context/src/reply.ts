import { sliceWellFormed } from "./text-boundary.ts";

export const USER_PROGRESS_MESSAGE_MAX_LENGTH = 500;

export function runReplyMode(trigger: string, botReplyMode: string, disabled?: ReadonlySet<string>): "chat" | "messages" {
  return botReplyMode === "messages" && ["user", "follow_up", "messaging", "helper_result"].includes(trigger) && !disabled?.has("message_user") ? "messages" : "chat";
}

export function clampUserProgressMessage(
  text: string,
  maxLength = USER_PROGRESS_MESSAGE_MAX_LENGTH,
): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (trimmed.length <= maxLength) return trimmed;
  return `${sliceWellFormed(trimmed, maxLength - 1).trimEnd()}…`;
}

export function isProgressMessageTruncated(
  text: string,
  maxLength = USER_PROGRESS_MESSAGE_MAX_LENGTH,
): boolean {
  return text.trim().length > maxLength;
}

export function midTaskMessagePrompt(text: string, canMessageUser: boolean, tool = "message_user"): string {
  const next = canMessageUser
    ? `If it asks something or changes the plan, answer briefly with ${tool}, then continue the task.`
    : "Take it into account and continue the task.";
  return `The person sent this while you were working:\n\n${text}\n\n${next}`;
}

const LONG_AS_PAGE =
  "Something long they asked for, such as a trip plan or a comparison, goes on a page with save_page, and you text what it holds; a short draft or list goes in a message whole.";
const LONG_AS_MESSAGES =
  "Something long they asked for, such as a draft or a plan, may be longer; send its parts, such as each day of a plan, as separate messages.";

export function messagesModeReplyGuidance(canSavePage = true): string {
  return `Reply like a text message: one to three short sentences, with no headings or bold labels. Leave out what they didn't ask for and offer more instead of writing it. ${canSavePage ? LONG_AS_PAGE : LONG_AS_MESSAGES} To send more than one message, call message_user for each but the last, which is your final text after your last tool call. Never repeat a message. They see only those messages; text you write while working is private. If your answer will take more than a moment, such as a search or a plan to write, first send a quick message with message_user saying you're on it.`;
}
