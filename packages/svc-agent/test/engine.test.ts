import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { expect, test } from "vitest";
import { polLanguageModel } from "../src/engine.ts";
import type { AgentChatRequest } from "../src/pi-models.ts";

async function drain(stream: ReadableStream<LanguageModelV4StreamPart>) {
  const parts: LanguageModelV4StreamPart[] = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

const base = { slot: "main" as const, maxTokens: 512, think: false, user: "did:zu:payer" };

test("the Pol model maps the SDK prompt to hub messages and streams deltas, tool calls and usage back", async () => {
  const sent: AgentChatRequest[] = [];
  const model = polLanguageModel(
    "pol-hub",
    async (req) => {
      sent.push(req);
      req.onDelta?.("Looking");
      return {
        text: "Looking",
        model: "deepseek-flash",
        tokens: 30,
        usage: { inputTokens: 21, outputTokens: 9, cacheReadTokens: 4, cacheWriteTokens: 0, estimated: false },
        cut: false,
        calls: [
          { id: "c2", type: "function", function: { name: "list_events", arguments: '{"limit":2}' } },
          { id: "bad", type: "function", function: { arguments: "{}" } },
          { type: "function", function: { name: "post_note", arguments: { text: "hi" } } },
        ],
      };
    },
    base,
  );
  const { stream } = await model.doStream({
    prompt: [
      { role: "system", content: "Be brief." },
      { role: "user", content: [{ type: "text", text: "What is on?" }] },
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName: "list_events", input: { limit: 1 } }] },
      {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "c1", toolName: "list_events", output: { type: "json", value: { n: 1 } } }],
      },
    ],
    tools: [{ type: "function", name: "list_events", description: "List events.", inputSchema: { type: "object" } }],
  });
  const parts = await drain(stream);
  expect(sent[0]?.messages).toEqual([
    { role: "system", content: "Be brief." },
    { role: "user", content: "What is on?" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "c1", type: "function", function: { name: "list_events", arguments: '{"limit":1}' } }],
    },
    { role: "tool", tool_call_id: "c1", content: '{"n":1}' },
  ]);
  expect(sent[0]?.tools).toEqual([
    { type: "function", function: { name: "list_events", description: "List events.", parameters: { type: "object" } } },
  ]);
  expect(parts.map((p) => p.type)).toEqual([
    "stream-start",
    "text-start",
    "text-delta",
    "text-end",
    "tool-call",
    "tool-call",
    "response-metadata",
    "finish",
  ]);
  expect(parts.filter((p) => p.type === "tool-call")).toEqual([
    { type: "tool-call", toolCallId: "c2", toolName: "list_events", input: '{"limit":2}' },
    { type: "tool-call", toolCallId: "call_2", toolName: "post_note", input: '{"text":"hi"}' },
  ]);
  expect(parts.at(-1)).toMatchObject({
    usage: { inputTokens: { total: 21, cacheRead: 4 }, outputTokens: { total: 9 } },
    finishReason: { unified: "tool-calls" },
  });
});

test("the Pol model ends its stream with an abort error as soon as the step is stopped", async () => {
  const ctl = new AbortController();
  const model = polLanguageModel("pol-hub", () => new Promise(() => {}), base);
  const { stream } = await model.doStream({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }], abortSignal: ctl.signal });
  const reading = drain(stream);
  ctl.abort();
  await expect(reading).rejects.toMatchObject({ name: "AbortError" });
});
