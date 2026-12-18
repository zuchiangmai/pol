import type { Message } from "@earendil-works/pi-ai";
import { expect, test } from "vitest";
import { type AgentChatRequest, createPolPiModels, POL_PI_PROVIDER_ID } from "../src/pi-models.ts";

test("parallel tool results stay together before their images on the initial request and follow-up", async () => {
  const requests: AgentChatRequest[] = [];
  const calls = ["call", "read", "read"].map((name, index) => ({
    id: `call_${index}`,
    type: "function",
    function: { name, arguments: "{}" },
  }));
  const models = createPolPiModels({
    async invoke(req) {
      requests.push(req);
      return { text: "", calls, model: "pol-main", tokens: 10, cut: false };
    },
  });
  const model = models.getModel(POL_PI_PROVIDER_ID, "assistant");
  if (!model) throw new Error("Missing assistant model");
  const messages: Message[] = [{ role: "user", content: "Prepare an article.", timestamp: 1 }];
  messages.push(await models.complete(model, { messages }));
  for (const call of calls) {
    messages.push({
      role: "toolResult",
      toolName: call.function.name,
      toolCallId: call.id,
      isError: false,
      timestamp: 2,
      content:
        call.function.name === "call"
          ? [{ type: "text", text: "Materials" }]
          : [{ type: "image", mimeType: "image/jpeg", data: call.id === "call_1" ? "YQ==" : "Yg==" }],
    });
  }
  await models.complete(model, { messages });
  messages.push({ role: "user", content: "Include both languages.", timestamp: 3 });
  await models.complete(model, { messages });

  const expected = [
    { role: "tool", tool_call_id: "call_0", content: "Materials" },
    { role: "tool", tool_call_id: "call_1" },
    { role: "tool", tool_call_id: "call_2" },
    { role: "user", images: ["data:image/jpeg;base64,YQ==", "data:image/jpeg;base64,Yg=="] },
  ];
  expect(requests[1]?.messages.slice(2)).toMatchObject(expected);
  expect(requests[2]?.messages.slice(2)).toMatchObject([...expected, { role: "user", content: "Include both languages." }]);
});

test("resolves dynamic contextWindow per slot with clamping and 128_000 fallback", () => {
  const limits = new Map<string, number | undefined>([
    ["main", 1_000_000],
    ["fast", 32_768],
    ["vision", 1_048_576.8],
    ["writing", 250],
    ["assistant", 50_000_000],
    ["curation", 0],
    ["operations", Number.NaN],
  ]);
  const models = createPolPiModels({
    resolveContextWindow: (slot) => limits.get(slot),
    async invoke() {
      return { text: "ok", model: "pol-main", tokens: 1, cut: false };
    },
  });

  expect(models.getModel(POL_PI_PROVIDER_ID, "main")?.contextWindow).toBe(1_000_000);
  expect(models.getModel(POL_PI_PROVIDER_ID, "fast")?.contextWindow).toBe(32_768);
  expect(models.getModel(POL_PI_PROVIDER_ID, "vision")?.contextWindow).toBe(1_048_576);
  expect(models.getModel(POL_PI_PROVIDER_ID, "writing")?.contextWindow).toBe(4_096);
  expect(models.getModel(POL_PI_PROVIDER_ID, "assistant")?.contextWindow).toBe(10_000_000);
  expect(models.getModel(POL_PI_PROVIDER_ID, "curation")?.contextWindow).toBe(128_000);
  expect(models.getModel(POL_PI_PROVIDER_ID, "operations")?.contextWindow).toBe(128_000);

  limits.set("main", 200_000);
  limits.set("fast", -100);
  limits.set("vision", Number.POSITIVE_INFINITY);
  limits.delete("writing");
  expect(models.getModel(POL_PI_PROVIDER_ID, "main")?.contextWindow).toBe(200_000);
  expect(models.getModel(POL_PI_PROVIDER_ID, "fast")?.contextWindow).toBe(128_000);
  expect(models.getModel(POL_PI_PROVIDER_ID, "vision")?.contextWindow).toBe(128_000);
  expect(models.getModel(POL_PI_PROVIDER_ID, "writing")?.contextWindow).toBe(128_000);
});

test("keeps pol_personal_memory tool call arguments byte-identical across follow-up turns", async () => {
  const requests: AgentChatRequest[] = [];
  const callArgs = { action: "recall", kind: "profile" };
  let turn = 0;
  const models = createPolPiModels({
    async invoke(req) {
      requests.push(req);
      turn += 1;
      if (turn === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 10,
          cut: false,
          calls: [{ id: "mem_1", type: "function", function: { name: "personal_memory", arguments: JSON.stringify(callArgs) } }],
        };
      }
      return { text: `Reply ${turn}`, model: "pol-main", tokens: 10, cut: false };
    },
  });
  const model = models.getModel(POL_PI_PROVIDER_ID, "assistant");
  if (!model) throw new Error("Missing assistant model");

  const messages: Message[] = [{ role: "user", content: "What are my preferences?", timestamp: 1 }];
  messages.push(await models.complete(model, { messages }));
  messages.push({
    role: "toolResult",
    toolName: "personal_memory",
    toolCallId: "mem_1",
    isError: false,
    timestamp: 2,
    content: [{ type: "text", text: '{"ok":true}' }],
  });
  messages.push(await models.complete(model, { messages }));
  messages.push({ role: "user", content: "Follow-up question.", timestamp: 3 });
  await models.complete(model, { messages });

  const prefixBeforeFollowUp = requests[1]?.messages;
  const prefixOnFollowUp = requests[2]?.messages.slice(0, prefixBeforeFollowUp?.length ?? 0);
  expect(JSON.stringify(prefixOnFollowUp)).toBe(JSON.stringify(prefixBeforeFollowUp));
  const historicalAssistant = requests[2]?.messages.find(
    (msg) => msg.role === "assistant" && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0,
  );
  const historicalCalls = Array.isArray(historicalAssistant?.tool_calls) ? historicalAssistant.tool_calls : [];
  expect(historicalCalls[0]).toMatchObject({
    id: "mem_1",
    function: {
      name: "pol_personal_memory",
      arguments: JSON.stringify(callArgs),
    },
  });
});
