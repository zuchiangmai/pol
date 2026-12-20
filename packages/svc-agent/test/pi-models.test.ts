import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, AssistantMessageEvent, Message, ToolCall } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { asObject, CityServiceHub, callAnthropic, callOpenAiCompatible, defaultCityRoutes } from "@pol/svc-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { bridgePolToolsToDurable, installPolDurableSuite } from "../src/pi-extensions.ts";
import { type AgentChatRequest, createPolPiModels, DEFAULT_POL_PI_PROVIDER_ID } from "../src/pi-models.ts";
import { PluginAgentTool } from "../src/plugin-tools.ts";
import { type AgentTool, createBuiltinTools, type ToolRunContext } from "../src/tools.ts";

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
  const model = models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "assistant");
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

test("renaming a custom provider refreshes its Pi slot while keeping requested models", () => {
  let label = "First";
  const models = createPolPiModels({
    resolveCustomProviders: () => [{ id: "example", label, baseUrl: "https://example.invalid", models: [] }],
    invoke: vi.fn(),
  });
  expect(models.getModel("custom:example", "extra")?.api).toBe("openai-completions");
  expect(models.getModel("custom:example", "main")?.name).toBe("First (main)");
  label = "Updated";
  expect(models.getProvider("custom:example")?.name).toBe(label);
  expect(models.getModel("custom:example", "main")?.name).toBe("Updated (main)");
  expect(models.getModels("custom:example").filter((model) => model.id === "extra")).toHaveLength(1);
});

test("removing a custom route drops its Pi provider and the former model cannot be streamed", async () => {
  let active = true;
  const invoke = vi.fn();
  const models = createPolPiModels({
    resolveCustomProviders: () => (active ? [{ id: "example", label: "Custom", baseUrl: "https://example.invalid", models: [] }] : []),
    resolveTargets: () => [{ slot: "main", provider: "custom:example", model: "old" }],
    invoke,
  });
  const model = models.getModel("custom:example", "old");
  if (!model) throw new Error("Missing custom model");
  active = false;
  const result = await models.completeSimple(model, { messages: [{ role: "user", content: "Test", timestamp: 1 }] });
  expect(result.stopReason).toBe("error");
  expect(invoke).not.toHaveBeenCalled();
  expect(models.getProvider("custom:example")).toBeUndefined();
  expect(models.getModel("custom:example", "old")).toBeUndefined();
  expect(models.getModels("custom:example")).toEqual([]);
  expect(await models.getAuth("custom:example")).toBeUndefined();
});

test("Pi catalog costs follow model metadata across a tariff change without rebuilding the registry", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const models = createPolPiModels({ invoke: vi.fn() });
  const rate = () => models.getModel("deepseek", "deepseek-flash")?.cost.input;
  vi.setSystemTime(new Date("2026-06-01T03:59:00Z"));
  expect(rate()).toBe(0.3);
  vi.setSystemTime(new Date("2026-06-01T04:00:00Z"));
  expect(rate()).toBe(0.15);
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

  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "main")?.contextWindow).toBe(1_000_000);
  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "fast")?.contextWindow).toBe(32_768);
  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "vision")?.contextWindow).toBe(1_048_576);
  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "writing")?.contextWindow).toBe(4_096);
  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "assistant")?.contextWindow).toBe(10_000_000);
  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "curation")?.contextWindow).toBe(128_000);
  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "operations")?.contextWindow).toBe(128_000);

  limits.set("main", 200_000);
  limits.set("fast", -100);
  limits.set("vision", Number.POSITIVE_INFINITY);
  limits.delete("writing");
  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "main")?.contextWindow).toBe(200_000);
  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "fast")?.contextWindow).toBe(128_000);
  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "vision")?.contextWindow).toBe(128_000);
  expect(models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "writing")?.contextWindow).toBe(128_000);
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
  const model = models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "assistant");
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

test("Pi replays signed thinking only for the original provider, API and model after message edits", async () => {
  const requests: AgentChatRequest[] = [];
  const bodies: string[] = [];
  let turn = 0;
  const encoder = new TextEncoder();
  const models = createPolPiModels({
    async invoke(req) {
      requests.push(req);
      turn += 1;
      return callAnthropic({
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-5-5",
        key: "sk-ant-test",
        req: { ...req, messages: req.messages.map((m) => (m.role === "assistant" ? { ...m, content: "Public reply" } : m)) },
        timeoutMs: 5_000,
        fetcher: async (_url, init) => {
          bodies.push(String(init?.body));
          if (turn === 1) {
            const chunks = [
              'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-sonnet-5-5","usage":{"input_tokens":30}}}\n\n',
              'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Checking "}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"records."}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_turn1"}}\n\n',
              'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
              'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Looking up..."}}\n\n',
              'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
              'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tc_1","name":"pol_search_records","input":{}}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"type\\":"}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"\\"evt/item\\"}"}}\n\n',
              'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
              'event: content_block_start\ndata: {"type":"content_block_start","index":3,"content_block":{"type":"redacted_thinking","data":"redacted_payload_1"}}\n\n',
              'event: content_block_stop\ndata: {"type":"content_block_stop","index":3}\n\n',
              'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":15}}\n\n',
              'event: message_stop\ndata: {"type":"message_stop"}\n\n',
            ];
            return new Response(
              new ReadableStream<Uint8Array>({
                start(c) {
                  for (const chunk of chunks) c.enqueue(encoder.encode(chunk));
                  c.close();
                },
              }),
              { status: 200, headers: { "content-type": "text/event-stream" } },
            );
          }
          return Response.json({
            id: "msg_2",
            type: "message",
            model: "claude-sonnet-5-5",
            stop_reason: "end_turn",
            usage: { input_tokens: 12, output_tokens: 8 },
            content: [{ type: "text", text: "Found 2 events." }],
          });
        },
      });
    },
  });

  expect(models.getProvider("pol")).toBeUndefined();
  expect(models.getModels().some((m) => String(m.api) === "pol-chat" || m.baseUrl.includes("pol.local"))).toBe(false);
  expect(models.getModel("deepseek", "deepseek-flash")?.api).toBe("openai-completions");
  expect(models.getModel("anthropic", "claude-sonnet-5-5")?.api).toBe("anthropic-messages");
  expect(models.getModel("gemini", "gemini-2.5-pro")?.api).toBe("google-generative-ai");

  const anthropicModel = models.getModel("anthropic", "claude-sonnet-5-5");
  if (!anthropicModel) throw new Error("Missing anthropic model");

  const events: AssistantMessageEvent["type"][] = [];
  const stream = models.streamSimple(
    anthropicModel,
    {
      messages: [
        {
          role: "system",
          content: "You are helpful.",
          sections: { policy: "Old instructions" },
          toolsAdded: [{ name: "retired", description: "Retired", parameters: { type: "object" } }],
          timestamp: 0,
        },
        {
          role: "system",
          content: "",
          sections: { policy: "Use current records." },
          toolsRemoved: [{ name: "retired" }],
          toolsAdded: [
            {
              name: "search_records",
              description: "Search records",
              parameters: { type: "object", properties: { type: { type: "string" } } },
            },
          ],
          timestamp: 0,
        },
        { role: "user", content: "List events.", timestamp: 1 },
      ],
    },
    { reasoning: "high" },
  );
  for await (const ev of stream) {
    events.push(ev.type);
  }
  const firstMsg = await stream.result();
  expect(requests[0]?.messages[0]?.content).toBe("You are helpful.\n\nUse current records.");
  expect(requests[0]?.tools?.map((tool) => tool.function.name)).toEqual(["pol_search_records"]);
  expect(requests[0]?.maxTokens).toBe(32_768);
  expect(events).toContain("thinking_start");
  expect(events).toContain("thinking_delta");
  expect(events).toContain("thinking_end");
  expect(events).toContain("toolcall_start");
  expect(events).toContain("toolcall_delta");
  expect(events).toContain("toolcall_end");
  expect(firstMsg.content).toEqual([
    { type: "thinking", thinking: "Checking records.", thinkingSignature: "sig_turn1" },
    { type: "text", text: "Looking up..." },
    { type: "toolCall", id: "tc_1", name: "search_records", arguments: { type: "evt/item" } },
    { type: "thinking", thinking: "", thinkingSignature: "redacted_payload_1", redacted: true },
  ]);

  const transcript: Message[] = [
    { role: "user", content: "List events.", timestamp: 1 },
    firstMsg,
    {
      role: "toolResult",
      toolCallId: "tc_1",
      toolName: "search_records",
      isError: false,
      content: [{ type: "text", text: '{"items":2}' }],
      timestamp: 2,
    },
  ];
  const secondMsg = await models.completeSimple(anthropicModel, { messages: transcript }, { reasoning: "high" });
  expect(secondMsg.stopReason).toBe("stop");
  const replayedAssistant = requests[1]?.messages.find((m) => m.role === "assistant");
  expect(replayedAssistant?.thinking).toEqual([
    { type: "thinking", thinking: "Checking records.", thinkingSignature: "sig_turn1" },
    { type: "thinking", thinking: "", thinkingSignature: "redacted_payload_1", redacted: true },
  ]);
  expect(bodies[1]).toContain("sig_turn1");
  expect(bodies[1]).toContain("redacted_payload_1");
  expect(bodies[1]).toContain("Public reply");
  expect(bodies[1]).not.toContain("Looking up...");
  for (const origin of [{ model: "claude-opus-5-5" }, { provider: "openrouter" }, { api: "openai-completions" }]) {
    const messages = transcript.map((m) => (m.role === "assistant" ? { ...m, ...origin } : m));
    const next = await models.completeSimple(anthropicModel, { messages }, { reasoning: "high" });
    expect(next.stopReason).toBe("stop");
    const body = bodies.at(-1);
    expect(body).toContain("Public reply");
    expect(body).toContain("pol_search_records");
    expect(body).not.toMatch(/Checking records|sig_turn1|redacted_payload_1|Looking up/);
  }
});

test("one SDK request counts cached prompt tokens once and preserves the provider model", async () => {
  const bodies: string[] = [];
  const models = createPolPiModels({
    invoke: (req) =>
      callOpenAiCompatible({
        providerId: "deepseek",
        providerLabel: "DeepSeek",
        baseUrl: "https://example.invalid",
        model: "deepseek-flash",
        key: "mock",
        timeoutMs: 10000,
        req,
        fetcher: async (_url, init) => {
          bodies.push(String(init?.body));
          const frame = {
            id: "x",
            model: "deepseek-flash",
            choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 60, prompt_tokens_details: { cached_tokens: 5 }, completion_tokens: 25, total_tokens: 85 },
          };
          return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
        },
      }),
  });
  const model = models.getModel("deepseek", "deepseek-flash");
  if (!model) throw new Error("Missing model");
  const msg = await models.complete(model, { messages: [{ role: "user", content: "hello", timestamp: 1 }] });
  expect(bodies).toHaveLength(1);
  expect(msg).toMatchObject({
    responseId: "x",
    model: "deepseek-flash",
    content: [{ type: "text", text: "ok" }],
    usage: { input: 55, cacheRead: 5, output: 25, totalTokens: 85 },
  });
});

test("a private compatibility endpoint cannot silently weaken a required Pi tool constraint", async () => {
  const fetcher = vi.fn(async () => Response.json({ choices: [{ message: { content: "unexpected" } }] }));
  const requests: AgentChatRequest[] = [];
  const models = createPolPiModels({
    invoke(req) {
      requests.push(req);
      return callOpenAiCompatible({
        providerId: "custom:private",
        providerLabel: "Private",
        baseUrl: "https://example.invalid",
        model: "private",
        key: "demo",
        timeoutMs: 1_000,
        req,
        fetcher,
      });
    },
  });
  const model = models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "assistant");
  if (!model) throw new Error("Missing model");
  const tool = {
    name: "records",
    description: "Search records",
    parameters: { type: "object", properties: {} },
    constrainedSampling: { type: "json_schema", strict: "require" } as const,
    localLabel: "internal",
  };
  const reply = await models.complete(model, { tools: [tool], messages: [{ role: "user", content: "List records.", timestamp: 1 }] });
  expect(requests[0]?.tools?.[0]?.function).toEqual({
    name: "pol_records",
    description: tool.description,
    parameters: tool.parameters,
    constrainedSampling: tool.constrainedSampling,
  });
  expect(reply).toMatchObject({ stopReason: "error", errorMessage: expect.stringMatching(/strict tools are unsupported/) });
  expect(fetcher).not.toHaveBeenCalled();
});

test("native Pi history retains ordered blocks and tool errors but edited projections discard the original", async () => {
  const bodies: string[] = [];
  const models = createPolPiModels({
    invoke: (req) =>
      callAnthropic({
        baseUrl: "https://example.invalid",
        model: "claude-sonnet-5-5",
        key: "mock",
        timeoutMs: 10000,
        req:
          bodies.length === 0
            ? req
            : {
                ...req,
                messages: req.messages.map((m) =>
                  m.role === "assistant"
                    ? { ...m, content: "Public reply", tool_calls: [] }
                    : m.role === "tool"
                      ? { ...m, content: "Hidden" }
                      : m,
                ),
              },
        fetcher: async (_url, init) => {
          bodies.push(String(init?.body));
          return Response.json({ content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" });
        },
      }),
  });
  const model = models.getModel("anthropic", "claude-sonnet-5-5");
  if (!model) throw new Error("Missing model");
  const messages: Message[] = [
    { role: "user", content: "Find records", timestamp: 1 },
    {
      role: "assistant",
      api: "anthropic-messages",
      provider: "anthropic",
      model: model.id,
      timestamp: 2,
      stopReason: "toolUse",
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      content: [
        { type: "text", text: "First block" },
        { type: "toolCall", id: "a", name: "lookup", arguments: { q: "private-query" } },
        { type: "text", text: "Last block" },
      ],
    },
    {
      role: "toolResult",
      toolCallId: "a",
      toolName: "lookup",
      timestamp: 3,
      isError: true,
      content: [{ type: "text", text: "private-result" }],
    },
  ];
  for (let i = 0; i < 2; i++) expect((await models.complete(model, { messages })).stopReason).toBe("stop");
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toMatch(/First block.*pol_lookup.*Last block/);
  expect(bodies[0]).toContain('"is_error":true');
  expect(bodies[1]).toContain("Public reply");
  expect(bodies[1]).not.toMatch(/private-query|private-result|First block|Last block/);
});

test("routed hub mode forwards real pi-ai events across turns and isolates failed fallback candidates when liveDraft is false", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-routed-pi-events-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  const wireBodies: Array<Record<string, unknown>> = [];
  let callNum = 0;
  const encoder = new TextEncoder();
  const hub = new CityServiceHub({
    root: dir,
    city: "did:zu:city",
    env: { OPENROUTER_API_KEY: "sk-or", DEEPSEEK_API_KEY: "sk-ds" },
    timeoutMs: 100,
    idleTimeoutMs: 200,
    fetcher: async (url, init) => {
      callNum += 1;
      if (typeof init?.body === "string") {
        wireBodies.push(JSON.parse(init.body) as Record<string, unknown>);
      }
      await delay(5);
      if (String(url).includes("openrouter.ai")) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"id":"bad_1","choices":[{"index":0,"delta":{"content":"LEAKED_PARTIAL"}}]}\n\n'));
              controller.enqueue(encoder.encode('data: {"error":{"code":503,"message":"upstream down"}}\n\n'));
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      const chunks =
        callNum === 2
          ? [
              'data: {"id":"c1","model":"deepseek-flash","choices":[{"index":0,"delta":{"reasoning_content":"First "}}]}\n\n',
              'data: {"id":"c1","model":"deepseek-flash","choices":[{"index":0,"delta":{"reasoning_content":"reasoning."}}]}\n\n',
              'data: {"id":"c1","model":"deepseek-flash","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"pol_lookup","arguments":"{\\"q\\":\\"zu\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
              "data: [DONE]\n\n",
            ]
          : [
              'data: {"id":"c2","model":"deepseek-flash","choices":[{"index":0,"delta":{"content":"All done."},"finish_reason":"stop"}]}\n\n',
              "data: [DONE]\n\n",
            ];
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            for (const chunk of chunks) {
              await delay(10);
              controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: {
      main: { provider: "openrouter", model: "openai/gpt-5.4" },
      fallbacks: [{ provider: "deepseek", model: "deepseek-flash" }],
    },
  });

  const models = createPolPiModels({
    idleTimeoutMs: 200,
    invoke: (req) => hub.chat(req),
  });

  const model = models.getModel("deepseek", "deepseek-flash");
  if (!model) throw new Error("Missing deepseek-flash");
  const seenTextDeltas: string[] = [];
  const stream1 = models.streamSimple(
    model,
    {
      systemPrompt: "Routed stream test.",
      tools: [
        { name: "lookup", description: "Lookup", parameters: { type: "object", required: ["q"], properties: { q: { type: "string" } } } },
      ],
      messages: [{ role: "user", content: "Search zu", timestamp: 1 }],
    },
    { reasoning: "high" },
  );
  for await (const ev of stream1) {
    if (ev.type === "text_delta") seenTextDeltas.push(ev.delta);
  }
  const turn1 = await stream1.result();
  expect(seenTextDeltas).toEqual([]);
  expect(turn1.stopReason).toBe("toolUse");
  expect(turn1).toMatchObject({ responseId: "c1", rawStopReason: "tool_calls", provider: "deepseek" });
  expect(turn1.content).toEqual([
    { type: "thinking", thinking: "First reasoning.", thinkingSignature: "reasoning_content" },
    { type: "toolCall", id: "call_1", name: "lookup", arguments: { q: "zu" } },
  ]);

  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: {
      main: { provider: "deepseek", model: "deepseek-flash" },
      fallbacks: [],
    },
  });

  const turn2 = await models
    .streamSimple(
      model,
      {
        systemPrompt: "Routed stream test.",
        tools: [
          { name: "lookup", description: "Lookup", parameters: { type: "object", required: ["q"], properties: { q: { type: "string" } } } },
        ],
        messages: [
          { role: "user", content: "Search zu", timestamp: 1 },
          turn1,
          {
            role: "toolResult",
            toolCallId: "call_1",
            toolName: "lookup",
            isError: false,
            content: [{ type: "text", text: "ok" }],
            timestamp: 2,
          },
        ],
      },
      { reasoning: "high" },
    )
    .result();
  expect(turn2.stopReason).toBe("stop");
  expect(callNum).toBe(3);
  const wireMessages = (wireBodies[2]?.messages ?? []) as Array<Record<string, unknown>>;
  const wireAssistant = wireMessages.find((m) => m.role === "assistant");
  expect(wireAssistant?.reasoning_content).toBe("First reasoning.");
});

test("bridgePolToolsToDurable preserves real tool parameter schemas for tool_search, codemode, and argument validation", async () => {
  const builtin = createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 5_000 });
  const bridged = bridgePolToolsToDurable({
    tools: builtin,
    deferPredicate: (t) => t.name === "garden_design",
    buildContext: (sessionKey, _convId, callId, _approved, _meta, _now, signal): ToolRunContext => ({
      city: "did:zu:city",
      asker: "did:zu:alice",
      jobId: sessionKey,
      signal: signal ?? new AbortController().signal,
      publication: { kind: "foreground", callId },
    }),
  });

  const gardenBridged = bridged.find((t) => t.name === "garden_design");
  expect(asObject(gardenBridged?.parameters)).toMatchObject({
    type: "object",
    required: ["brief", "materials"],
    additionalProperties: false,
  });
  const deliverBridged = bridged.find((t) => t.name === "deliver_draft");
  expect(asObject(asObject(deliverBridged?.parameters)?.properties)?.kind).toMatchObject({
    type: "string",
    enum: ["post_article", "archive_batch", "bulletin_notice", "report"],
  });

  const dir = mkdtempSync(join(tmpdir(), "pol-real-schemas-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  const seenToolsPerStep: Array<readonly unknown[]> = [];
  let step = 0;
  const models = createPolPiModels({
    async invoke(req) {
      step += 1;
      seenToolsPerStep.push(req.tools ?? []);
      if (step === 1) {
        return {
          text: "",
          model: "deepseek-flash",
          tokens: 15,
          cut: false,
          calls: [{ id: "ts_1", type: "function", function: { name: "tool_search", arguments: '{"query":"garden_design"}' } }],
        };
      }
      return { text: "Schema verified.", model: "deepseek-flash", tokens: 10, cut: false };
    },
  });

  const registry = createRegistry();
  installPolDurableSuite({
    registry,
    enableCodemode: true,
    enableToolSearch: true,
    extraExtensions: [defineExtension({ name: "pol.tools", tools: bridged })],
  });
  const storage = await openNodeSqliteStorage(join(dir, "schemas.sqlite"), { prefix: "pi_" });
  const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
  try {
    const conv = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "deepseek-flash" } },
      },
      BACKGROUND_CONTEXT,
    );
    const settled = await (await conv.submit({ type: "input", content: "Discover garden_design schema." }, BACKGROUND_CONTEXT)).wait(
      BACKGROUND_CONTEXT,
    );
    expect(settled.status).toBe("done");
    const step2Tools = seenToolsPerStep[1] as Array<{ function: { name: string; parameters: Record<string, unknown> } }>;
    const discoveredGarden = step2Tools.find((t) => t.function.name === "pol_garden_design");
    expect(discoveredGarden?.function.parameters).toMatchObject({
      type: "object",
      required: ["brief", "materials"],
      additionalProperties: false,
    });
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});

test("marks read-only Pol and plugin tools replay-safe while keeping mutating tools unsafe, and omits guessed 70/30 token splits", async () => {
  const builtin = createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 5_000 });
  const readPlugin = new PluginAgentTool("did:zu:city", {
    plugin: "events",
    name: "events_upcoming",
    who: "anyone",
    capability: "records",
    command: {
      doc: "List upcoming events.",
      effect: "read",
      args: { type: "map", fields: {} },
      async run() {
        return { ok: true, data: [] };
      },
    },
  });
  const writePlugin = new PluginAgentTool("did:zu:city", {
    plugin: "events",
    name: "events_rsvp",
    who: "resident",
    capability: "records",
    command: {
      doc: "RSVP to an event.",
      effect: "write",
      args: { type: "map", fields: {} },
      async run() {
        return { ok: true, data: null };
      },
    },
  });
  const confirmPredicateReadTool: AgentTool & { effect: "read"; confirm: () => { title: string } } = {
    name: "custom_confirm_read",
    description: "Read tool gated by a confirmation predicate.",
    parameters: { type: "object", properties: {} },
    effect: "read",
    confirm: () => ({ title: "Confirm read" }),
    async execute() {
      return {};
    },
  };
  const bridged = bridgePolToolsToDurable({
    tools: [...builtin, readPlugin, writePlugin, confirmPredicateReadTool],
    buildContext: (sessionKey, _convId, callId, _approved, _meta, _now, signal): ToolRunContext => ({
      city: "did:zu:city",
      asker: "did:zu:alice",
      jobId: sessionKey,
      signal: signal ?? new AbortController().signal,
      publication: { kind: "foreground", callId },
    }),
  });

  const replayOf = (name: string) => bridged.find((t) => t.name === name)?.replay;
  for (const safeName of [
    "ls",
    "apps",
    "describe",
    "call",
    "search_records",
    "get_record",
    "list_services",
    "web_search",
    "web_fetch",
    "events_upcoming",
  ]) {
    expect(replayOf(safeName)).toBe("safe");
  }
  for (const unsafeName of [
    "event_materials",
    "deliver_draft",
    "garden_design",
    "propose_actions",
    "publish_city_notice",
    "publish_city_archive",
    "draw_illustration",
    "events_rsvp",
    "custom_confirm_read",
  ]) {
    expect(replayOf(unsafeName)).toBeUndefined();
  }

  let reported = false;
  const models = createPolPiModels({
    async invoke() {
      if (!reported) {
        reported = true;
        return { text: "fallback tokens only", model: "deepseek-flash", tokens: 100, cut: false };
      }
      return {
        text: "exact breakdown",
        model: "deepseek-flash",
        tokens: 90,
        usage: {
          inputTokens: 65,
          outputTokens: 25,
          cacheReadTokens: 5,
          cacheWriteTokens: 3,
          estimated: false,
          costMicros: 1200,
          costSource: "provider",
        },
        cut: false,
      };
    },
  });
  const model = models.getModel(DEFAULT_POL_PI_PROVIDER_ID, "deepseek-flash");
  if (!model) throw new Error("Missing model");
  const fallbackMsg = await models.complete(model, { messages: [{ role: "user", content: "hi", timestamp: 1 }] });
  expect(fallbackMsg.usage).toMatchObject({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 100 });
  const reportedMsg = await models.complete(model, { messages: [{ role: "user", content: "hi", timestamp: 2 }] });
  expect(reportedMsg.usage).toMatchObject({
    input: 57,
    output: 25,
    cacheRead: 5,
    cacheWrite: 3,
    totalTokens: 90,
    cost: { total: 0.0012, totalFromProvider: true },
  });

  const dir = mkdtempSync(join(tmpdir(), "pol-replay-safe-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "replay.sqlite");

  let searchAttempts = 0;
  let notifyInFlight: (() => void) | undefined;
  const inFlight = new Promise<void>((resolve) => {
    notifyInFlight = resolve;
  });

  const makeReplayHarness = async (crashDuringFirstCall: boolean) => {
    const searchTool: AgentTool = {
      name: "search_records",
      description: "Search public records.",
      parameters: { type: "object", properties: { query: { type: "string" } } },
      async execute(input, ctx) {
        searchAttempts += 1;
        if (crashDuringFirstCall && searchAttempts === 1) {
          notifyInFlight?.();
          await new Promise<void>((_, reject) => {
            ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason ?? new Error("aborted")), { once: true });
          });
        }
        return { items: [{ title: `Hit for ${String(input.query ?? "")}` }] };
      },
    };
    const registry = createRegistry();
    installPolDurableSuite({
      registry,
      enableCodemode: false,
      enableToolSearch: false,
      extraExtensions: [
        defineExtension({
          name: "pol.replay-test",
          tools: bridgePolToolsToDurable({
            tools: [searchTool],
            buildContext: (sessionKey, _convId, callId, _approved, _meta, _now, signal): ToolRunContext => ({
              city: "did:zu:city",
              asker: "did:zu:alice",
              jobId: sessionKey,
              signal: signal ?? new AbortController().signal,
              publication: { kind: "foreground", callId },
            }),
          }),
        }),
      ],
    });
    const harnessModels = createPolPiModels({
      async invoke(req) {
        const toolMsg = req.messages.find((m) => m.role === "tool");
        if (toolMsg) {
          return { text: `Recovered: ${toolMsg.content}`, model: "deepseek-flash", tokens: 12, cut: false };
        }
        return {
          text: "",
          model: "deepseek-flash",
          tokens: 15,
          cut: false,
          calls: [{ id: "sr_1", type: "function", function: { name: "search_records", arguments: '{"query":"salon"}' } }],
        };
      },
    });
    const storage = await openNodeSqliteStorage(dbPath, { prefix: "pi_" });
    return Harness.open(storage, { models: harnessModels, registry }, BACKGROUND_CONTEXT);
  };

  const h1 = await makeReplayHarness(true);
  const conv1 = await h1.createConversation(
    {
      ownership: { kind: "ownerless" },
      agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "deepseek-flash" } },
    },
    BACKGROUND_CONTEXT,
  );
  await conv1.submit({ type: "input", content: "Find salon records." }, BACKGROUND_CONTEXT);
  await inFlight;
  await h1.close(BACKGROUND_CONTEXT);
  expect(searchAttempts).toBe(1);

  const h2 = await makeReplayHarness(false);
  try {
    await h2.waitForIdle(BACKGROUND_CONTEXT);
    expect(searchAttempts).toBe(2);
    const conv2 = await h2.conversation(conv1.id, BACKGROUND_CONTEXT);
    const entries = await conv2?.entries({ order: "ascending" }, 20, undefined, BACKGROUND_CONTEXT);
    expect(JSON.stringify(entries?.items)).toContain("Hit for salon");
  } finally {
    await h2.close(BACKGROUND_CONTEXT);
  }
});

test.each([
  [{ edits: '{"oldText":"one","newText":"two"}' }, { edits: [{ oldText: "one", newText: "two" }] }],
  [{ edits: { oldText: "one", newText: "two" } }, { edits: [{ oldText: "one", newText: "two" }] }],
  [{ oldText: "keep this" }, { oldText: "keep this" }],
])("edit uses Pi preparation without inferring a deletion for %j", async (args, expected) => {
  const models = createPolPiModels({
    invoke: async () => ({
      text: "",
      tokens: 8,
      cut: false,
      model: "deepseek-flash",
      calls: [{ type: "function", id: "one", function: { name: "pol_edit", arguments: JSON.stringify({ path: "notes", ...args }) } }],
    }),
  });
  const model = models.getModel("deepseek", "deepseek-flash");
  if (!model) throw new Error("Missing model");
  const answer = await models.completeSimple(model, {
    tools: [{ name: "edit", description: "Edit", parameters: { type: "object", properties: {} } }],
    messages: [{ role: "user", content: "Change notes", timestamp: 1 }],
  });
  expect(answer.content).toEqual([{ type: "toolCall", name: "edit", id: "one", arguments: { path: "notes", ...expected } }]);
});

test("liveDraft routed stream discards pre-visible failover candidates, locks after visible text, and normalizes single-edit partial snapshots and closeOpenBlocks without mutating upstream blocks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-livedraft-pi-events-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  const encoder = new TextEncoder();
  let mode: "pre_visible_failover" | "post_visible_lock" = "pre_visible_failover";
  let deepseekCalls = 0;

  const hub = new CityServiceHub({
    root: dir,
    city: "did:zu:city",
    env: { OPENROUTER_API_KEY: "sk-or", DEEPSEEK_API_KEY: "sk-ds" },
    timeoutMs: 200,
    idleTimeoutMs: 200,
    fetcher: async (url) => {
      if (String(url).includes("openrouter.ai")) {
        if (mode === "pre_visible_failover") {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                c.enqueue(encoder.encode('data: {"id":"or_1","choices":[{"index":0,"delta":{"reasoning":"dead candidate thought"}}]}\n\n'));
                c.enqueue(
                  encoder.encode(
                    'data: {"id":"or_1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"dead_call","type":"function","function":{"name":"read","arguments":"{\\"path\\":"}}]}}]}\n\n',
                  ),
                );
                c.enqueue(encoder.encode('data: {"id":"or_1","choices":[{"index":0,"delta":{"content":"   "}}]}\n\n'));
                c.enqueue(encoder.encode('data: {"error":{"code":502,"message":"bad gateway before visible text"}}\n\n'));
                c.close();
              },
            }),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(encoder.encode('data: {"id":"or_2","choices":[{"index":0,"delta":{"content":"Visible draft"}}]}\n\n'));
              c.enqueue(encoder.encode('data: {"error":{"code":502,"message":"bad gateway mid-draft"}}\n\n'));
              c.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }

      deepseekCalls += 1;
      const chunks = [
        'data: {"id":"ds_1","model":"deepseek-flash","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"edit_1","type":"function","function":{"name":"edit","arguments":"{\\"path\\":\\"notes.md\\","}}]}}]}\n\n',
        'data: {"id":"ds_1","model":"deepseek-flash","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"oldText\\":\\"draft\\",\\"newText\\":\\"published\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        "data: [DONE]\n\n",
      ];
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(c) {
            for (const chunk of chunks) {
              await delay(5);
              c.enqueue(encoder.encode(chunk));
            }
            c.close();
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    },
  });

  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: {
      main: { provider: "openrouter", model: "openai/gpt-5.4" },
      fallbacks: [{ provider: "deepseek", model: "deepseek-flash" }],
    },
  });

  const models = createPolPiModels({
    invoke: (req) => hub.chat({ ...req, liveDraft: true }),
  });
  const model = models.getModel("deepseek", "deepseek-flash");
  if (!model) throw new Error("Missing deepseek-flash");

  const streamedEvents: AssistantMessageEvent[] = [];
  const s1 = models.streamSimple(model, {
    tools: [
      {
        name: "edit",
        description: "Edit a file",
        parameters: { type: "object", properties: { path: { type: "string" }, edits: { type: "array" } } },
      },
    ],
    messages: [{ role: "user", content: "Update notes.md", timestamp: 1 }],
  });
  for await (const ev of s1) streamedEvents.push(ev);
  const res1 = await s1.result();

  expect(deepseekCalls).toBe(1);
  expect(streamedEvents.some((ev) => ev.type === "thinking_start" || ev.type === "thinking_delta" || ev.type === "text_delta")).toBe(false);
  const deltaSnapshots = streamedEvents.flatMap((ev) =>
    ev.type === "toolcall_delta" && ev.partial.content[ev.contentIndex]?.type === "toolCall"
      ? [(ev.partial.content[ev.contentIndex] as ToolCall).arguments]
      : [],
  );
  expect(deltaSnapshots.at(-1)).toEqual({
    path: "notes.md",
    edits: [{ oldText: "draft", newText: "published" }],
  });
  const endEvent = streamedEvents.find((ev) => ev.type === "toolcall_end");
  expect(endEvent && endEvent.type === "toolcall_end" ? endEvent.toolCall : undefined).toEqual({
    type: "toolCall",
    id: "edit_1",
    name: "edit",
    arguments: {
      path: "notes.md",
      edits: [{ oldText: "draft", newText: "published" }],
    },
  });
  expect(res1.content).toEqual([
    {
      type: "toolCall",
      id: "edit_1",
      name: "edit",
      arguments: {
        path: "notes.md",
        edits: [{ oldText: "draft", newText: "published" }],
      },
    },
  ]);

  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: {
      main: { provider: "openrouter", model: "openai/gpt-5.4" },
      fallbacks: [{ provider: "deepseek", model: "deepseek-flash" }],
    },
  });
  mode = "post_visible_lock";
  deepseekCalls = 0;
  const s2 = models.streamSimple(model, {
    messages: [{ role: "user", content: "Write summary", timestamp: 2 }],
  });
  const res2 = await s2.result();
  expect(deepseekCalls).toBe(0);
  expect(res2.stopReason).toBe("error");
  expect(res2.errorMessage).toBe("The reply was interrupted.");

  const upstreamBlock: ToolCall = {
    type: "toolCall",
    id: "",
    name: "pol_edit",
    arguments: { path: "todo.md", oldText: "v1", newText: "v2" },
  };
  const upstreamPartial: AssistantMessage = {
    role: "assistant",
    content: [upstreamBlock],
    api: "openai-completions",
    provider: "deepseek",
    model: "deepseek-flash",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "pending",
    timestamp: 1,
  };
  const openBlockModels = createPolPiModels({
    async invoke(req) {
      req.onPiAiEvent?.({ type: "start", partial: { ...upstreamPartial, content: [] } });
      req.onPiAiEvent?.({
        type: "toolcall_start",
        contentIndex: 0,
        partial: { ...upstreamPartial, content: [{ ...upstreamBlock, arguments: {} }] },
      });
      req.onPiAiEvent?.({
        type: "toolcall_delta",
        contentIndex: 0,
        delta: '{"path":"todo.md","oldText":"v1","newText":"v2"}',
        partial: upstreamPartial,
      });
      return {
        text: "",
        calls: [{ id: "ignored", type: "function", function: { name: "pol_edit", arguments: "{}" } }],
        model: "deepseek-flash",
        tokens: 8,
        cut: false,
      };
    },
  });
  const openModel = openBlockModels.getModel("deepseek", "deepseek-flash");
  if (!openModel) throw new Error("Missing openModel");
  const openEvents: AssistantMessageEvent[] = [];
  const s3 = openBlockModels.streamSimple(openModel, {
    tools: [
      {
        name: "edit",
        description: "Edit a file",
        parameters: { type: "object", properties: { path: { type: "string" }, edits: { type: "array" } } },
      },
    ],
    messages: [{ role: "user", content: "Patch todo.md", timestamp: 3 }],
  });
  for await (const ev of s3) openEvents.push(ev);
  const res3 = await s3.result();

  expect(upstreamBlock).toEqual({
    type: "toolCall",
    id: "",
    name: "pol_edit",
    arguments: { path: "todo.md", oldText: "v1", newText: "v2" },
  });
  const deltaEv = openEvents.find((ev) => ev.type === "toolcall_delta");
  expect(deltaEv && "partial" in deltaEv ? deltaEv.partial.content[0] : undefined).toEqual({
    type: "toolCall",
    id: "",
    name: "edit",
    arguments: {
      path: "todo.md",
      edits: [{ oldText: "v1", newText: "v2" }],
    },
  });
  const closedEndEv = openEvents.find((ev) => ev.type === "toolcall_end");
  expect(closedEndEv && closedEndEv.type === "toolcall_end" ? closedEndEv.toolCall : undefined).toEqual({
    type: "toolCall",
    id: "call_0",
    name: "edit",
    arguments: {
      path: "todo.md",
      edits: [{ oldText: "v1", newText: "v2" }],
    },
  });
  expect(res3.content).toEqual([
    {
      type: "toolCall",
      id: "call_0",
      name: "edit",
      arguments: {
        path: "todo.md",
        edits: [{ oldText: "v1", newText: "v2" }],
      },
    },
  ]);
});
