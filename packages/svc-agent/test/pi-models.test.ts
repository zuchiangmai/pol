import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessageEvent, Message } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { asObject } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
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

test("exposes real pi-ai providers without fake pol-chat and preserves ThinkingContent signatures and live toolcall_delta across turns", async () => {
  const requests: AgentChatRequest[] = [];
  let turn = 0;
  const models = createPolPiModels({
    async invoke(req) {
      requests.push(req);
      turn += 1;
      if (turn === 1) {
        req.onThinkingDelta?.("Checking ", "sig_turn1");
        req.onThinkingDelta?.("records.");
        req.onDelta?.("Looking up...");
        req.onToolCallDelta?.({ index: 0, id: "tc_1", name: "pol_search_records", argumentsDelta: '{"type":' });
        req.onToolCallDelta?.({ index: 0, argumentsDelta: '"evt/item"}' });
        return {
          text: "Looking up...",
          thinking: [
            { type: "thinking", thinking: "Checking records.", thinkingSignature: "sig_turn1" },
            { type: "thinking", thinking: "", thinkingSignature: "redacted_payload_1", redacted: true },
          ],
          calls: [{ id: "tc_1", type: "function", function: { name: "pol_search_records", arguments: '{"type":"evt/item"}' } }],
          model: "claude-sonnet-5-5",
          tokens: 45,
          cut: false,
        };
      }
      return { text: "Found 2 events.", model: "claude-sonnet-5-5", tokens: 20, cut: false };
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
});

test("direct pi-ai mode streams natively via openai-completions reliableModelStream and replays reasoning_content across turns", async () => {
  const wireBodies: Array<Record<string, unknown>> = [];
  let callNum = 0;
  const models = createPolPiModels({
    resolveApiKey: () => "sk-direct",
    timeoutMs: 45,
    idleTimeoutMs: 150,
    fetcher: async (_url, init) => {
      callNum += 1;
      if (typeof init?.body === "string") {
        wireBodies.push(JSON.parse(init.body) as Record<string, unknown>);
      }
      await delay(5);
      const encoder = new TextEncoder();
      const chunks =
        callNum === 1
          ? [
              'data: {"id":"c1","model":"deepseek-flash","choices":[{"index":0,"delta":{"reasoning_content":"First "}}]}\n\n',
              'data: {"id":"c1","model":"deepseek-flash","choices":[{"index":0,"delta":{"reasoning_content":"reasoning."}}]}\n\n',
              'data: {"id":"c1","model":"deepseek-flash","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"lookup","arguments":"{\\"q\\":\\"zu\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
              "data: [DONE]\n\n",
            ]
          : [
              'data: {"id":"c2","model":"deepseek-flash","choices":[{"index":0,"delta":{"content":"All done."},"finish_reason":"stop"}]}\n\n',
              "data: [DONE]\n\n",
            ];
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          for (const chunk of chunks) {
            await delay(20);
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  });

  const model = models.getModel("deepseek", "deepseek-flash");
  if (!model) throw new Error("Missing deepseek-flash");
  const turn1 = await models
    .streamSimple(
      model,
      {
        systemPrompt: "Direct stream test.",
        tools: [
          { name: "lookup", description: "Lookup", parameters: { type: "object", required: ["q"], properties: { q: { type: "string" } } } },
        ],
        messages: [{ role: "user", content: "Search zu", timestamp: 1 }],
      },
      { reasoning: "high" },
    )
    .result();
  expect(turn1.stopReason).toBe("toolUse");
  expect(turn1.content).toEqual([
    { type: "thinking", thinking: "First reasoning.", thinkingSignature: "reasoning_content" },
    { type: "toolCall", id: "call_1", name: "lookup", arguments: { q: "zu" } },
  ]);

  const turn2 = await models
    .streamSimple(
      model,
      {
        systemPrompt: "Direct stream test.",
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
  const wireMessages = (wireBodies[1]?.messages ?? []) as Array<Record<string, unknown>>;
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
          inputTokens: 60,
          outputTokens: 25,
          cacheReadTokens: 5,
          cacheWriteTokens: 0,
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
    input: 60,
    output: 25,
    cacheRead: 5,
    cacheWrite: 0,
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
