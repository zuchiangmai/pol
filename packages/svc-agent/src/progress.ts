import { createHash } from "node:crypto";
import { asArray, asObject, type RoutedChatMessage } from "@pol/svc-kit";
import { inputDigest } from "./inbox.ts";

const MAX_PERIOD = 3;

function argumentsOf(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function recentRounds(messages: readonly RoutedChatMessage[]): string[] {
  const rounds: string[] = [];
  let end = messages.length;
  while (end > 0 && rounds.length < MAX_PERIOD * 3) {
    const results = new Map<string, string>();
    while (messages[end - 1]?.role === "tool") {
      const message = messages[--end];
      if (!message?.tool_call_id || message.images?.length || results.has(message.tool_call_id)) return rounds;
      results.set(message.tool_call_id, createHash("sha256").update(message.content).digest("hex"));
    }
    const assistant = messages[--end];
    if (assistant?.role !== "assistant" || !results.size) break;
    const calls = asArray(assistant.tool_calls);
    if (!calls || calls.length !== results.size) break;
    const batch: string[] = [];
    for (const item of calls) {
      const call = asObject(item);
      const fn = asObject(call?.function);
      if (typeof fn?.name !== "string" || typeof call?.id !== "string" || !results.has(call.id)) return rounds;
      batch.push(inputDigest({ name: fn.name, args: argumentsOf(fn.arguments), result: results.get(call.id) }));
      results.delete(call.id);
    }
    rounds.push(batch.sort().join(","));
  }
  return rounds;
}

export function toolProgress(messages: readonly RoutedChatMessage[]): "continue" | "redirect" | "stop" {
  const rounds = recentRounds(messages);
  for (let period = 1; period <= MAX_PERIOD && period * 2 <= rounds.length; period++) {
    const repeated = (offset: number) => rounds.slice(0, period).every((round, index) => rounds[index + offset] === round);
    if (!repeated(period)) continue;
    return repeated(2 * period) ? "stop" : "redirect";
  }
  return "continue";
}
