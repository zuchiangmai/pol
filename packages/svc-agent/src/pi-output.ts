// Pi repeats the whole transcript in progress events. Send only the terminal
// message and bounded native tool traces across the VM output boundary.
export const PI_OUTPUT_FILTER = String.raw`
import { createInterface } from "node:readline";

let last;
let remaining = 128000;
for await (let line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let event;
  try { event = JSON.parse(line); } catch { continue; }
  if (event?.type === "message_end" && event.message?.role === "assistant") last = event.message;
  if (event?.type === "agent_end" && Array.isArray(event.messages)) {
    last = event.messages.findLast(m => m?.role === "assistant") ?? last;
  }
  if ((event?.type === "tool_execution_start" || event?.type === "tool_execution_end") &&
      typeof event.toolName === "string" && !event.toolName.startsWith("pol_")) {
    if (Buffer.byteLength(line) > 8192) {
      const { type, toolName, toolCallId, isError } = event;
      const summary = "[large tool trace omitted]";
      line = JSON.stringify({ type, toolName, toolCallId, isError, args: { summary }, result: { content: summary } });
    }
    const bytes = Buffer.byteLength(line) + 1;
    if (bytes <= remaining) {
      remaining -= bytes;
      process.stdout.write(line + "\n");
    }
  }
}
if (last) {
  const { role, stopReason, errorMessage } = last;
  const content = Array.isArray(last.content)
    ? last.content.filter(c => c?.type === "text" || typeof c === "string")
    : last.content;
  console.log(JSON.stringify({ type: "message_end", message: { role, stopReason, errorMessage, content } }));
}
`;
