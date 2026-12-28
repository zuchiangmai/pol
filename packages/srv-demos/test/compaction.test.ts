import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type AssistantMessage,
  type Context,
  createAssistantMessageEventStream,
  createModels,
  createProvider,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  getSystemMessageText,
  type Message,
  type SystemMessage,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { collapseSystemMessages, normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import {
  type ConversationId,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  MemoryStorage,
  section,
} from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { obj, str } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import type { ConversationScope } from "../src/collab.ts";
import {
  buildCompactionSettings,
  COLD_TOOL_RESULT_MAX_CHARS,
  ConversationRecoveryStore,
  capCompactionSource,
  clampCompactedSummary,
  compactionPolicyForWindow,
  createContextPolicyExtension,
  DEFAULT_COMPACTION_TARGET_TOKENS,
  estimateMessagesTokens,
  foldColdMessages,
  MAX_COMPACTED_SUMMARY_CHARS,
  MAX_COMPACTION_SOURCE_CHARS,
  reorderSystemMessageSections,
  stripPrivateMemorySections,
  sumUsageTokens,
} from "../src/context-policy.ts";
import { CHAT_DIGEST_MAX_CHARS, formatChatDigest, formatSenderHeader, stripSenderEnvelope } from "../src/senders.ts";
import { DemosServer } from "../src/server.ts";
import { wrapUntrustedDataFence } from "../src/tool-gate.ts";
import { makeDataDir } from "./support.ts";

function fakeScope(conversationId: number): ConversationScope {
  return {
    conversationId,
    isSubagent: false,
    threadId: `thr_${conversationId}`,
    ownerId: "alice",
    askerId: "alice",
    forOwner: true,
    botId: "demos",
    botOnly: false,
    isGroupThread: false,
  };
}

function makeToolCallPair(
  index: number,
  resultText: string,
  images = 0,
  timestamp = 1_000 + index * 10,
): [AssistantMessage, ToolResultMessage] {
  const callId = `call_${index}`;
  const assistant: AssistantMessage = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: `reasoning step ${index}`, thinkingSignature: `sig_${index}` },
      { type: "toolCall", id: callId, name: "bash", arguments: { command: `step_${index}` } },
    ],
    api: "faux",
    provider: "faux",
    model: "faux-1",
    usage: {
      input: 100,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 150,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp,
  };
  const content: ToolResultMessage["content"] = [{ type: "text", text: resultText }];
  for (let img = 0; img < images; img++) {
    content.push({ type: "image", data: `imgdata_${index}_${img}`, mimeType: "image/png" });
  }
  const toolResult: ToolResultMessage = {
    role: "toolResult",
    toolCallId: callId,
    toolName: "bash",
    content,
    isError: false,
    timestamp: timestamp + 5,
  };
  return [assistant, toolResult];
}

describe("dynamic window compaction policy", () => {
  it("computes exact reserve, keep-recent, and 48k-capped background thresholds across window sizes", () => {
    const cases: readonly {
      readonly window: number;
      readonly reserve: number;
      readonly keepRecent: number;
      readonly backgroundTokens: number;
      readonly expectedBgTrigger: number;
    }[] = [
      { window: 1_000_000, reserve: 32_768, keepRecent: 20_000, backgroundTokens: 919_232, expectedBgTrigger: 48_000 },
      { window: 200_000, reserve: 32_768, keepRecent: 20_000, backgroundTokens: 119_232, expectedBgTrigger: 48_000 },
      { window: 128_000, reserve: 32_000, keepRecent: 20_000, backgroundTokens: 48_000, expectedBgTrigger: 48_000 },
      { window: 65_536, reserve: 16_384, keepRecent: 14_745, backgroundTokens: 19_661, expectedBgTrigger: 29_491 },
      { window: 32_768, reserve: 8_192, keepRecent: 7_372, backgroundTokens: 9_831, expectedBgTrigger: 14_745 },
    ];

    for (const c of cases) {
      const policy = compactionPolicyForWindow(c.window, DEFAULT_COMPACTION_TARGET_TOKENS);
      expect(policy).toEqual({
        enabled: true,
        reserveTokens: c.reserve,
        keepRecentTokens: c.keepRecent,
        backgroundTokens: c.backgroundTokens,
      });
      const blocking = c.window - policy.reserveTokens;
      const bgTrigger = blocking - policy.backgroundTokens;
      expect(bgTrigger).toBe(c.expectedBgTrigger);
      expect(bgTrigger).toBeGreaterThan(0);
      expect(bgTrigger).toBeLessThanOrEqual(DEFAULT_COMPACTION_TARGET_TOKENS);
    }

    const legacyBlocking1M = 1_000_000 - 24_000;
    const legacyBgTrigger1M = legacyBlocking1M - 140_000;
    expect(legacyBgTrigger1M).toBe(836_000);
    const fixed1M = compactionPolicyForWindow(1_000_000);
    expect(1_000_000 - fixed1M.reserveTokens - fixed1M.backgroundTokens).toBe(48_000);
  });

  it("populates modelOverrides for every registered chat model in buildCompactionSettings", () => {
    const models = createModels();
    const p1 = fauxProvider({
      models: [
        { id: "m-1m", contextWindow: 1_000_000, maxTokens: 384_000 },
        { id: "m-64k", contextWindow: 65_536, maxTokens: 8_192 },
      ],
    });
    models.setProvider(p1.provider);
    const settings = buildCompactionSettings(models);
    expect(settings.enabled).toBe(true);
    expect(settings.modelOverrides?.[`${p1.provider.id}/m-1m`]).toEqual(compactionPolicyForWindow(1_000_000));
    expect(settings.modelOverrides?.[`${p1.provider.id}/m-64k`]).toEqual(compactionPolicyForWindow(65_536));
  });

  it("caps compaction source at 160k chars and clamped summaries at 14k chars", () => {
    const huge = `<summary>\nGoal: keep this header\n</summary>\n${"x".repeat(220_000)}\nTAIL_MARKER_END`;
    const capped = capCompactionSource(huge, MAX_COMPACTION_SOURCE_CHARS);
    expect(capped.length).toBeLessThanOrEqual(MAX_COMPACTION_SOURCE_CHARS);
    expect(capped).toContain("Goal: keep this header");
    expect(capped).toContain("TAIL_MARKER_END");

    const longSummary = "S".repeat(20_000);
    const clamped = clampCompactedSummary(longSummary, MAX_COMPACTED_SUMMARY_CHARS);
    expect(clamped.length).toBeLessThanOrEqual(MAX_COMPACTED_SUMMARY_CHARS);
    expect(clamped).toContain("14,000-character limit");
  });

  it("handles oversized compaction in beforeCompact directly and returns a bounded summary", async () => {
    const faux = fauxProvider({
      models: [{ id: "big", contextWindow: 1_000_000, maxTokens: 32_768 }],
    });
    const models = createModels();
    models.setProvider(faux.provider);
    const model = faux.getModel();

    const compactionPrompts: string[] = [];
    let turn = 0;
    const responder = (nextCtx: Context) => {
      faux.appendResponses([responder]);
      const last = nextCtx.messages.at(-1);
      const txt =
        last && typeof last.content !== "string" && "content" in last
          ? last.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n")
          : "";
      if (txt.includes("<conversation>")) {
        compactionPrompts.push(txt);
        return fauxAssistantMessage(fauxText("R".repeat(18_000)));
      }
      turn += 1;
      return fauxAssistantMessage(fauxText(`Huge reply ${turn}: ${"A".repeat(185_000)}`));
    };
    faux.setResponses([responder]);

    const registry = createRegistry();
    registry.install(createCodingTools());
    registry.install(createContextPolicyExtension({ resolveScope: fakeScope }));

    const storage = new MemoryStorage();
    const harness = await Harness.open(
      storage,
      {
        models,
        registry,
        settings: { compaction: buildCompactionSettings(models) },
      },
      BACKGROUND_CONTEXT,
    );
    try {
      const conv = await harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          agent: { model: { provider: model.provider, modelId: model.id }, instructions: "Base prompt." },
        },
        BACKGROUND_CONTEXT,
      );
      await (await conv.submit({ type: "input", content: "Turn 1" }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
      await (await conv.submit({ type: "input", content: "Turn 2" }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);

      const compactTaskId = await conv.compact(undefined, BACKGROUND_CONTEXT);
      await harness.waitForTask(compactTaskId, BACKGROUND_CONTEXT);

      expect(compactionPrompts.length).toBeGreaterThanOrEqual(1);
      const sentSource = compactionPrompts[0] ?? "";
      expect(sentSource.length).toBeLessThanOrEqual(MAX_COMPACTION_SOURCE_CHARS + 1_000);

      const ctxView = await conv.context(BACKGROUND_CONTEXT);
      const summaryMsg = ctxView.messages.find(
        (m) =>
          m.role === "user" && typeof m.content !== "string" && m.content.some((p) => p.type === "text" && p.text.includes("<summary>")),
      );
      expect(summaryMsg).toBeDefined();
      const summaryText =
        summaryMsg && typeof summaryMsg.content !== "string"
          ? summaryMsg.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n")
          : "";
      expect(summaryText.length).toBeLessThanOrEqual(MAX_COMPACTED_SUMMARY_CHARS + 200);
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
  });
});

describe("system prompt static prefix ordering and warm/cold folding", () => {
  it("reorders system sections so static prefixes stay first and dynamic memory stays last", () => {
    const initial: SystemMessage = {
      role: "system",
      content: "",
      sections: {
        codemode: "<codemode>\ncodemode\n</codemode>",
        mcp_connectors: "<mcp_connectors>\nmcp\n</mcp_connectors>",
        skills: "<skills>\nskills\n</skills>",
        memory: "<memory>\nv1\n</memory>",
        senders: "<senders>\nsenders\n</senders>",
        instructions: "<instructions>\nbase\n</instructions>",
      },
      timestamp: 1,
    };
    const updateMemory: SystemMessage = {
      role: "system",
      content: "",
      sections: { memory: "<memory>\nv2 updated\n</memory>" },
      timestamp: 2,
    };

    const [orderedInitial] = reorderSystemMessageSections([initial]);
    expect(Object.keys((orderedInitial as SystemMessage).sections ?? {})).toEqual([
      "instructions",
      "senders",
      "codemode",
      "mcp_connectors",
      "skills",
      "memory",
    ]);

    const collapsedTurn1 = collapseSystemMessages(normalizeContext({ messages: [orderedInitial as Message] }));
    const collapsedTurn2 = collapseSystemMessages(normalizeContext({ messages: [orderedInitial as Message, updateMemory] }));
    const text1 = getSystemMessageText(collapsedTurn1.messages[0] as SystemMessage);
    const text2 = getSystemMessageText(collapsedTurn2.messages[0] as SystemMessage);

    const prefixBeforeMemory1 = text1.slice(0, text1.indexOf("<memory>"));
    const prefixBeforeMemory2 = text2.slice(0, text2.indexOf("<memory>"));
    expect(prefixBeforeMemory1).toBe(prefixBeforeMemory2);
    expect(text2.endsWith("<memory>\nv2 updated\n</memory>")).toBe(true);
  });

  it("keeps warm appends byte-identical and folds older tool results and images on cold wake", async () => {
    let clock = 1_700_000_000_000;
    const faux = fauxProvider({
      models: [{ id: "m-200k", contextWindow: 200_000, maxTokens: 32_768 }],
    });
    const models = createModels();
    models.setProvider(faux.provider);
    const model = faux.getModel();

    const capturedRequests: Message[][] = [];
    let toolCallsIssued = 0;
    const responder = (ctx: Context) => {
      faux.appendResponses([responder]);
      capturedRequests.push(structuredClone(ctx.messages));
      if (ctx.messages.at(-1)?.role === "toolResult") {
        return fauxAssistantMessage(fauxText(`Ack ${toolCallsIssued}`));
      }
      if (toolCallsIssued < 5) {
        toolCallsIssued += 1;
        return fauxAssistantMessage(fauxToolCall("emit_big", { label: `turn_${toolCallsIssued}` }), { stopReason: "toolUse" });
      }
      return fauxAssistantMessage(fauxText("Cold wake answered."));
    };
    faux.setResponses([responder]);

    const emitBig = defineTool({
      name: "emit_big",
      description: "Emit a medium tool output",
      parameters: obj({ label: str() }),
      replay: "safe",
      async execute(args) {
        return {
          output: [{ type: "text", text: JSON.stringify({ id: args.label, payload: `${args.label}_`.repeat(450) }) }],
        };
      },
    });

    const registry = createRegistry();
    registry.install(createCodingTools());
    registry.install(
      defineExtension({
        name: "test.sections",
        tools: [emitBig],
        sections: [section("memory", () => "memory-v1"), section("senders", () => "senders-static")],
      }),
    );
    registry.install(
      createContextPolicyExtension({
        resolveScope: fakeScope,
        warmCacheTtlMs: 300_000,
      }),
    );

    const harness = await Harness.open(
      new MemoryStorage(),
      {
        models,
        registry,
        now: () => clock,
        settings: { compaction: buildCompactionSettings(models) },
      },
      BACKGROUND_CONTEXT,
    );
    try {
      const conv = await harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          agent: { model: { provider: model.provider, modelId: model.id }, instructions: "Static base instructions." },
        },
        BACKGROUND_CONTEXT,
      );

      for (let i = 1; i <= 5; i++) {
        clock += 5_000;
        await (await conv.submit({ type: "input", content: `Warm request ${i}` }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
      }

      const warmBefore = capturedRequests[capturedRequests.length - 2] ?? [];
      const warmLast = capturedRequests[capturedRequests.length - 1] ?? [];
      expect(JSON.stringify(warmLast.slice(0, warmBefore.length))).toBe(JSON.stringify(warmBefore));

      clock += 8 * 60 * 60_000;
      await (await conv.submit({ type: "input", content: "Morning follow-up" }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);

      const coldReq = capturedRequests.at(-1) ?? [];
      const toolResults = coldReq.filter((m): m is ToolResultMessage => m.role === "toolResult");
      const folded = toolResults.filter((m) => m.content.some((p) => p.type === "text" && p.text.includes("tool-result://")));
      expect(folded.length).toBeGreaterThanOrEqual(2);
      for (const m of folded) {
        const txt = m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
        expect(txt.length).toBeLessThanOrEqual(COLD_TOOL_RESULT_MAX_CHARS);
      }

      const sysMsg = coldReq.find((m): m is SystemMessage => m.role === "system");
      const sectionKeys = Object.keys(sysMsg?.sections ?? {});
      expect(sectionKeys.indexOf("instructions")).toBeLessThan(sectionKeys.indexOf("memory"));
      expect(sectionKeys.at(-1)).toBe("memory");
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
  });

  it("prunes older tool images to at most 2 while preserving user images and compares >250k baseline vs candidate cold wake", () => {
    const store = new ConversationRecoveryStore();
    const sys: SystemMessage = {
      role: "system",
      content: "",
      sections: {
        memory: "<memory>\nPersistent preference\n</memory>",
        senders: "<senders>\nStatic sender rules\n</senders>",
        instructions: "<instructions>\nBase durable agent instructions\n</instructions>",
      },
      timestamp: 1,
    };

    const longConversation: Message[] = [
      sys,
      {
        role: "user",
        content: [
          { type: "text", text: "Here is my reference photo and project brief." },
          { type: "image", data: "user_photo_base64", mimeType: "image/jpeg" },
        ],
        timestamp: 100,
      },
    ];

    for (let i = 1; i <= 55; i++) {
      longConversation.push({
        role: "user",
        content: `Turn ${i}: inspect dataset batch ${i} and verify Chinese/English records 记录批次 ${i}.`,
        timestamp: 1_000 + i * 100,
      });
      const payload = JSON.stringify({
        id: `batch_${i}`,
        status: "ok",
        summary: `Detailed telemetry report for batch ${i} 中文说明 `.repeat(260),
      });
      const [assistant, toolResult] = makeToolCallPair(i, payload, i % 10 === 0 ? 1 : 0, 1_000 + i * 100 + 20);
      longConversation.push(assistant, toolResult);
      longConversation.push({
        role: "assistant",
        content: [{ type: "text", text: `Completed analysis for batch ${i} with key metrics verified.` }],
        api: "faux",
        provider: "faux",
        model: "deepseek-flash",
        usage: {
          input: 1_000,
          output: 200,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 1_200,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: 1_000 + i * 100 + 50,
      });
    }
    longConversation.push({
      role: "user",
      content: "Good morning after overnight idle: what were the key findings?",
      timestamp: 9_000_000,
    });

    const baselineColdTokens = estimateMessagesTokens(longConversation);
    expect(baselineColdTokens).toBeGreaterThan(250_000);

    const policy1M = compactionPolicyForWindow(1_000_000);
    const candidateBudget = 1_000_000 - policy1M.reserveTokens - policy1M.backgroundTokens;
    expect(candidateBudget).toBe(48_000);

    const candidate = foldColdMessages(longConversation, {
      conversationId: 77 as ConversationId,
      coldBudget: candidateBudget,
      recoveryStore: store,
    });

    expect(candidate.estimatedTokens).toBeLessThanOrEqual(48_000);
    expect(Math.ceil(candidate.estimatedTokens * 1.15)).toBeLessThan(60_000);
    expect(candidate.foldedToolResults).toBeGreaterThan(0);

    const toolImagesKept = candidate.messages
      .filter((m): m is ToolResultMessage => m.role === "toolResult")
      .reduce((sum, m) => sum + m.content.filter((p) => p.type === "image").length, 0);
    expect(toolImagesKept).toBeLessThanOrEqual(2);

    const userImagesOnlyCase = foldColdMessages(
      [
        sys,
        {
          role: "user",
          content: [
            { type: "text", text: "Keep my image" },
            { type: "image", data: "u1", mimeType: "image/png" },
          ],
          timestamp: 1,
        },
        ...makeToolCallPair(1, "small 1", 1),
        ...makeToolCallPair(2, "small 2", 1),
        ...makeToolCallPair(3, "small 3", 1),
        ...makeToolCallPair(4, "small 4", 1),
        { role: "user", content: "follow up", timestamp: 2000 },
      ],
      { conversationId: 78, coldBudget: 48_000, recoveryStore: store },
    );
    const remainingUserImages = userImagesOnlyCase.messages
      .filter((m) => m.role === "user")
      .reduce((sum, m) => sum + (Array.isArray(m.content) ? m.content.filter((p) => p.type === "image").length : 0), 0);
    const remainingToolImages = userImagesOnlyCase.messages
      .filter((m): m is ToolResultMessage => m.role === "toolResult")
      .reduce((sum, m) => sum + m.content.filter((p) => p.type === "image").length, 0);
    expect(remainingUserImages).toBe(1);
    expect(remainingToolImages).toBe(2);
    expect(userImagesOnlyCase.removedToolImages).toBe(2);

    const firstFoldedTool = candidate.messages.find(
      (m): m is ToolResultMessage =>
        m.role === "toolResult" && m.content.some((p) => p.type === "text" && p.text.includes("tool-result://")),
    );
    expect(firstFoldedTool).toBeDefined();
    const match = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(
      firstFoldedTool?.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n") ?? "",
    );
    expect(match?.[1]).toBeTruthy();
    const page1 = JSON.parse(store.read(77, match?.[1] ?? "", 0)) as { text: string; nextOffset?: number };
    expect(page1.text).toContain("batch_");
  });

  it("sums input, output, cacheRead, and cacheWrite in sumUsageTokens and bounds chat digests in senders.ts", () => {
    expect(
      sumUsageTokens({
        "deepseek/deepseek-flash": { input: 1_000, output: 300, cacheRead: 12_000, cacheWrite: 500 },
        "anthropic/claude-sonnet-4-6": { input: 400, output: 100, cacheRead: 2_000, cacheWrite: 1_000 },
      }),
    ).toBe(17_300);

    const entries = Array.from({ length: 20 }, (_, i) => ({
      author: `user_${i}`,
      kind: "person" as const,
      text: `msg_${i}_${"x".repeat(2_000)}`,
    }));
    const digest = formatChatDigest(entries);
    expect(digest.length).toBeLessThanOrEqual(CHAT_DIGEST_MAX_CHARS);
    expect(digest).toContain("msg_19_");
    expect(digest).toContain("earlier group messages omitted");

    const fenced = wrapUntrustedDataFence("room:thr_1", digest);
    const wire = `${fenced}\n\n${formatSenderHeader({ kind: "person", id: "alice", threadId: "thr_1" })}\nActual question`;
    expect(stripSenderEnvelope(wire)).toBe("Actual question");

    const plainFenceUser = `${wrapUntrustedDataFence("web:example", "External snippet")}\nUser follow up`;
    expect(stripSenderEnvelope(plainFenceUser)).toBe(plainFenceUser);
  });

  it("wires threadTokens with cacheRead+cacheWrite and static-first section order through DemosServer", async () => {
    let clock = 1_710_000_000_000;
    const seenSystemOrders: string[][] = [];
    const seenMaxTokens: (number | undefined)[] = [];
    const modelDef = {
      id: "ds-1m",
      name: "Test 1M",
      api: "test-api" as const,
      provider: "test-cache" as const,
      baseUrl: "http://127.0.0.1",
      reasoning: true,
      input: ["text"] as ("text" | "image")[],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1_000_000,
      maxTokens: 384_000,
    };
    const stream = (_model: typeof modelDef, ctx: Context, opts?: { maxTokens?: number }) => {
      seenMaxTokens.push(opts?.maxTokens);
      const sysMsg = ctx.messages.find((m): m is SystemMessage => m.role === "system");
      if (sysMsg?.sections) seenSystemOrders.push(Object.keys(sysMsg.sections));
      const events = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "Wired reply." }],
        api: modelDef.api,
        provider: modelDef.provider,
        model: modelDef.id,
        usage: {
          input: 500,
          output: 120,
          cacheRead: 9_000,
          cacheWrite: 380,
          totalTokens: 10_000,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: clock,
      };
      queueMicrotask(() => {
        events.push({ type: "start", partial: message });
        events.push({ type: "done", reason: "stop", message });
      });
      return events;
    };
    const models = createModels();
    models.setProvider(
      createProvider({
        id: "test-cache",
        name: "Test Cache",
        auth: { apiKey: { name: "key", resolve: async () => ({ auth: { apiKey: "k" }, source: "test" }) } },
        models: [modelDef],
        api: { stream, streamSimple: stream },
      }),
    );

    const server = await DemosServer.open({
      dataDir: makeDataDir(),
      models,
      defaultModel: { provider: modelDef.provider, modelId: modelDef.id },
      now: () => clock,
      warmCacheTtlMs: 300_000,
    });
    try {
      server.bots.update({
        ownerId: "alice",
        botId: "demos",
        memoryOpsJson: JSON.stringify([{ action: "add", scope: "bot", text: "Always answer concisely." }]),
      });
      const sent = await server.threads.send({ ownerId: "alice", text: "Check cache tokens and sections." });
      expect(await server.waitForThreadIdle(sent.threadId)).toBe("idle");

      expect(await server.engine.threadTokens(sent.threadId)).toBe(10_000);
      const view = await server.threads.get({ threadId: sent.threadId });
      expect(view.thread.tokens).toBe(10_000);

      expect(seenMaxTokens[0]).toBe(32_768);
      const order = seenSystemOrders[0] ?? [];
      expect(order[0]).toBe("instructions");
      expect(order.at(-1)).toBe("memory");
      expect(order.indexOf("senders")).toBeLessThan(order.indexOf("memory"));
      expect(order.indexOf("codemode")).toBeLessThan(order.indexOf("memory"));

      clock += 8 * 60 * 60_000;
      await server.threads.send({ ownerId: "alice", threadId: sent.threadId, text: "Overnight wake check." });
      expect(await server.waitForThreadIdle(sent.threadId)).toBe("idle");
      expect(await server.engine.threadTokens(sent.threadId)).toBe(20_000);
    } finally {
      await server.close();
    }
  });

  it("strips historical memory sections and invalidates warm prefix in context-policy when a private thread upgrades to a group", async () => {
    let clock = 1_720_000_000_000;
    let isGroupThread = false;
    const faux = fauxProvider({
      models: [{ id: "mid-convo-sys", contextWindow: 1_000_000, maxTokens: 32_768 }],
    });
    const models = createModels();
    models.setProvider(faux.provider);
    const model = faux.getModel();

    const captured: Message[][] = [];
    const responder = (ctx: Context) => {
      faux.appendResponses([responder]);
      captured.push(structuredClone(ctx.messages));
      return fauxAssistantMessage(fauxText("Noted."));
    };
    faux.setResponses([responder]);

    const registry = createRegistry();
    registry.install(createCodingTools());
    registry.install(
      defineExtension({
        name: "test.dynamic-mem",
        sections: [section("memory", () => (isGroupThread ? undefined : "OWNER_PRIVATE_BANK_SECRET_42"))],
      }),
    );
    registry.install(
      createContextPolicyExtension({
        resolveScope: (conversationId) => ({
          ...fakeScope(conversationId),
          isGroupThread,
        }),
        warmCacheTtlMs: 300_000,
      }),
    );

    const harness = await Harness.open(
      new MemoryStorage(),
      {
        models,
        registry,
        now: () => clock,
        settings: { compaction: buildCompactionSettings(models) },
      },
      BACKGROUND_CONTEXT,
    );
    try {
      const conv = await harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          agent: { model: { provider: model.provider, modelId: model.id }, instructions: "Base prompt." },
        },
        BACKGROUND_CONTEXT,
      );

      await (await conv.submit({ type: "input", content: "Private DM turn 1" }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
      expect(JSON.stringify(captured[0])).toContain("OWNER_PRIVATE_BANK_SECRET_42");

      isGroupThread = true;
      clock += 5_000;
      await (await conv.submit({ type: "input", content: "Group turn 2 within warm TTL" }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);

      const turn2 = captured[1] ?? [];
      expect(JSON.stringify(turn2)).not.toContain("OWNER_PRIVATE_BANK_SECRET_42");
      const turn2Systems = turn2.filter((m): m is SystemMessage => m.role === "system");
      expect(turn2Systems.every((s) => s.sections?.memory === undefined)).toBe(true);
      expect(stripPrivateMemorySections(turn2)).toEqual(turn2);
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
  });

  it("isolates private memory tool-result:// buckets across afterTool and foldColdMessages while keeping normal non-private 4 KB pagination intact", () => {
    const store = new ConversationRecoveryStore();
    const vaultSecret = "vault_tok_e312_secret_4411";
    const privatePayload = `SYNTH_PRIV_BUCKET_P1_${"p".repeat(5_500)}SYNTH_PRIV_BUCKET_P2_${"q".repeat(7_500)} secret=${vaultSecret}`;
    const normalPayload = `SYNTH_NORM_BUCKET_P1_${"a".repeat(5_500)}SYNTH_NORM_BUCKET_P2_${"b".repeat(7_500)} secret=${vaultSecret}`;

    const privRetained = store.retain(91, "call_priv", privatePayload, [vaultSecret], { privateMemory: true });
    const normRetained = store.retain(91, "call_norm", normalPayload, [vaultSecret], { privateMemory: false });
    expect(privRetained?.id).toBeTruthy();
    expect(normRetained?.id).toBeTruthy();

    const privAllowed = JSON.parse(store.read(91, privRetained?.id ?? "", 0, { allowPrivateMemory: true })) as {
      text?: string;
      nextOffset?: number;
    };
    expect(privAllowed.text).toContain("SYNTH_PRIV_BUCKET_P1_");
    expect(privAllowed.nextOffset).toBeGreaterThan(0);

    const privBlockedP1 = JSON.parse(store.read(91, privRetained?.id ?? "", 0, { allowPrivateMemory: false })) as { error?: string };
    const privBlockedP2 = JSON.parse(
      store.read(91, privRetained?.id ?? "", privAllowed.nextOffset ?? 4_000, { allowPrivateMemory: false }),
    ) as { error?: string };
    const privBlockedBadOffset = JSON.parse(store.read(91, privRetained?.id ?? "", -1, { allowPrivateMemory: false })) as {
      error?: string;
    };
    expect(privBlockedP1.error).toContain("unavailable");
    expect(privBlockedP2.error).toContain("unavailable");
    expect(privBlockedBadOffset.error).toContain("unavailable");

    store.clearPrivateMemory(91);
    const privAfterClear = JSON.parse(store.read(91, privRetained?.id ?? "", 0, { allowPrivateMemory: true })) as { error?: string };
    expect(privAfterClear.error).toContain("unavailable");

    const normPage1Raw = store.read(91, normRetained?.id ?? "", 0, { allowPrivateMemory: false });
    expect(Buffer.byteLength(normPage1Raw, "utf8")).toBeLessThanOrEqual(4_096);
    const normPage1 = JSON.parse(normPage1Raw) as { text: string; nextOffset?: number };
    expect(normPage1.text).toContain("SYNTH_NORM_BUCKET_P1_");
    expect(normPage1.text).not.toContain(vaultSecret);
    expect(normPage1.nextOffset).toBeGreaterThan(0);
    const normPage2Raw = store.read(91, normRetained?.id ?? "", normPage1.nextOffset ?? 0, { allowPrivateMemory: false });
    expect(Buffer.byteLength(normPage2Raw, "utf8")).toBeLessThanOrEqual(4_096);
    expect(normPage2Raw).not.toContain('"error"');

    const foldStore = new ConversationRecoveryStore();
    const foldMessages: Message[] = [
      { role: "system", content: "Base", timestamp: 1 },
      { role: "user", content: "Check memory and tool.", timestamp: 2 },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "tc_fold_mem", name: "recall_memory", arguments: { query: "note" } }],
        api: "faux",
        provider: "faux",
        model: "m",
        usage: {
          input: 10,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 20,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "toolUse",
        timestamp: 3,
      },
      {
        role: "toolResult",
        toolCallId: "tc_fold_mem",
        toolName: "recall_memory",
        content: [{ type: "text", text: `SYNTH_FOLD_MEM_MARKER_${"m".repeat(3_000)}` }],
        isError: false,
        timestamp: 4,
      },
      ...makeToolCallPair(10, `SYNTH_FOLD_NORM_MARKER_${"n".repeat(3_000)}`, 0, 5),
      ...makeToolCallPair(11, "small 1", 0, 6),
      ...makeToolCallPair(12, "small 2", 0, 7),
      ...makeToolCallPair(13, "small 3", 0, 8),
      ...makeToolCallPair(14, "small 4", 0, 9),
      { role: "user", content: "Next turn", timestamp: 10 },
    ];
    const folded = foldColdMessages(foldMessages, {
      conversationId: 92,
      coldBudget: 48_000,
      recoveryStore: foldStore,
      privateMemoryIsolated: false,
    });
    const memFoldedText = folded.messages
      .filter((m): m is ToolResultMessage => m.role === "toolResult" && m.toolName === "recall_memory")
      .flatMap((m) => m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])))
      .join("\n");
    const normFoldedText = folded.messages
      .filter((m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === "call_10")
      .flatMap((m) => m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])))
      .join("\n");
    const memId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(memFoldedText)?.[1] ?? "";
    const normId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(normFoldedText)?.[1] ?? "";
    expect(memId).toBeTruthy();
    expect(normId).toBeTruthy();

    expect(foldStore.read(92, memId, 0, { allowPrivateMemory: true })).toContain("SYNTH_FOLD_MEM_MARKER_");
    expect(foldStore.read(92, memId, 0, { allowPrivateMemory: false })).toContain("unavailable");
    expect(foldStore.read(92, normId, 0, { allowPrivateMemory: false })).toContain("SYNTH_FOLD_NORM_MARKER_");

    const isolatedFoldStore = new ConversationRecoveryStore();
    const isolatedFolded = foldColdMessages(foldMessages, {
      conversationId: 93,
      coldBudget: 48_000,
      recoveryStore: isolatedFoldStore,
      privateMemoryIsolated: true,
    });
    const isolatedMemFoldedText = isolatedFolded.messages
      .filter((m): m is ToolResultMessage => m.role === "toolResult" && m.toolName === "recall_memory")
      .flatMap((m) => m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])))
      .join("\n");
    const isolatedNormFoldedText = isolatedFolded.messages
      .filter((m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === "call_10")
      .flatMap((m) => m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])))
      .join("\n");
    expect(isolatedMemFoldedText).not.toContain("tool-result://");
    expect(isolatedMemFoldedText).not.toContain("SYNTH_FOLD_MEM_MARKER_");
    const isolatedNormId = /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(isolatedNormFoldedText)?.[1] ?? "";
    expect(isolatedNormId).toBeTruthy();
    expect(isolatedFoldStore.read(93, isolatedNormId, 0, { allowPrivateMemory: false })).toContain("SYNTH_FOLD_NORM_MARKER_");
  });

  it("retains cold-folded private toolResult:read pages and private-memory codemode outputs in the private bucket while keeping normal read and codemode results in the normal bucket", () => {
    const store = new ConversationRecoveryStore();
    const vaultSecret = "vault_t23_bucket_secret_771";
    const privRetained = store.retain(94, "tc_recall_1", `SYNTH_T23_PRIV_SRC_${"p".repeat(13_000)}`, [vaultSecret], {
      privateMemory: true,
    });
    const normRetained = store.retain(
      94,
      "tc_read_norm_src",
      `SYNTH_T23_NORM_SRC_secret=${vaultSecret}_${"n".repeat(13_000)}`,
      [vaultSecret],
      { privateMemory: false },
    );
    expect(privRetained?.id).toBeTruthy();
    expect(normRetained?.id).toBeTruthy();
    const privId = privRetained?.id ?? "";
    const normId = normRetained?.id ?? "";

    const assistantUsage = {
      input: 10,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };

    const messages: Message[] = [
      { role: "system", content: "Base", timestamp: 1 },
      { role: "user", content: "Run private and normal tools.", timestamp: 2 },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "tc_recall_1", name: "recall_memory", arguments: { past: true } },
          { type: "toolCall", id: "tc_read_norm_src", name: "read", arguments: { path: "outputs/shared.txt" } },
        ],
        api: "faux",
        provider: "faux",
        model: "m",
        usage: assistantUsage,
        stopReason: "toolUse",
        timestamp: 3,
      },
      {
        role: "toolResult",
        toolCallId: "tc_recall_1",
        toolName: "recall_memory",
        content: [{ type: "text", text: `${privRetained?.notice}\nSYNTH_T23_PRIV_HEAD` }],
        isError: false,
        timestamp: 4,
      },
      {
        role: "toolResult",
        toolCallId: "tc_read_norm_src",
        toolName: "read",
        content: [{ type: "text", text: `${normRetained?.notice}\nSYNTH_T23_NORM_HEAD` }],
        isError: false,
        timestamp: 4,
      },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "tc_read_priv_page", name: "read", arguments: { path: `tool-result://${privId}`, offset: 0 } },
          { type: "toolCall", id: "tc_read_norm_page", name: "read", arguments: { path: `tool-result://${normId}`, offset: 0 } },
          {
            type: "toolCall",
            id: "tc_cm_priv",
            name: "codemode",
            arguments: { code: "const fn = tools['recall_' + 'memory']; return await fn({});" },
          },
          {
            type: "toolCall",
            id: "tc_cm_norm",
            name: "codemode",
            arguments: { code: "return await mcp({ action: 'call', tool: 'notes' });" },
          },
        ],
        api: "faux",
        provider: "faux",
        model: "m",
        usage: assistantUsage,
        stopReason: "toolUse",
        timestamp: 5,
      },
      {
        role: "toolResult",
        toolCallId: "tc_read_priv_page",
        toolName: "read",
        content: [
          { type: "text", text: JSON.stringify({ untrusted: true, text: `SYNTH_T23_CHAINED_PRIV_${"c".repeat(3_200)}`, offset: 0 }) },
        ],
        isError: false,
        timestamp: 6,
      },
      {
        role: "toolResult",
        toolCallId: "tc_read_norm_page",
        toolName: "read",
        content: [
          {
            type: "text",
            text: JSON.stringify({ untrusted: true, text: `SYNTH_T23_CHAINED_NORM_secret=${vaultSecret}_${"d".repeat(3_200)}`, offset: 0 }),
          },
        ],
        isError: false,
        timestamp: 6,
      },
      {
        role: "toolResult",
        toolCallId: "tc_cm_priv",
        toolName: "codemode",
        content: [{ type: "text", text: `SYNTH_T23_CM_PRIV_${"e".repeat(3_200)}` }],
        details: {
          calls: [{ id: 1, name: "recall_memory", args: "{}", status: "ok" }],
        },
        nestedCalls: {
          calls: [{ id: "tc_cm_priv/c1", name: "recall_memory", arguments: {}, status: "ok" }],
          complete: true,
        },
        isError: false,
        timestamp: 6,
      },
      {
        role: "toolResult",
        toolCallId: "tc_cm_norm",
        toolName: "codemode",
        content: [{ type: "text", text: `SYNTH_T23_CM_NORM_secret=${vaultSecret}_${"g".repeat(3_200)}` }],
        details: { calls: [] },
        isError: false,
        timestamp: 6,
      },
      ...makeToolCallPair(21, "small 1", 0, 7),
      ...makeToolCallPair(22, "small 2", 0, 8),
      ...makeToolCallPair(23, "small 3", 0, 9),
      ...makeToolCallPair(24, "small 4", 0, 10),
      { role: "user", content: "Next turn", timestamp: 11 },
    ];

    const folded = foldColdMessages(messages, {
      conversationId: 94,
      coldBudget: 48_000,
      recoveryStore: store,
      secrets: [vaultSecret],
      privateMemoryIsolated: false,
    });

    const extractId = (callId: string) => {
      const text = folded.messages
        .filter((m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === callId)
        .flatMap((m) => m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])))
        .join("\n");
      return /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? "";
    };

    const chainedPrivId = extractId("tc_read_priv_page");
    const chainedNormId = extractId("tc_read_norm_page");
    const cmPrivId = extractId("tc_cm_priv");
    const cmNormId = extractId("tc_cm_norm");
    expect(chainedPrivId).toBeTruthy();
    expect(chainedNormId).toBeTruthy();
    expect(cmPrivId).toBeTruthy();
    expect(cmNormId).toBeTruthy();

    expect(store.hasPrivateEntry(94, chainedPrivId)).toBe(true);
    expect(store.hasNormalEntry(94, chainedPrivId)).toBe(false);
    expect(store.hasPrivateEntry(94, cmPrivId)).toBe(true);
    expect(store.hasNormalEntry(94, cmPrivId)).toBe(false);

    expect(store.hasNormalEntry(94, chainedNormId)).toBe(true);
    expect(store.hasNormalEntry(94, cmNormId)).toBe(true);

    expect(store.read(94, chainedPrivId, 0, { allowPrivateMemory: true })).toContain("SYNTH_T23_CHAINED_PRIV_");
    expect(store.read(94, chainedPrivId, 0, { allowPrivateMemory: false })).toContain("unavailable");
    expect(store.read(94, cmPrivId, 0, { allowPrivateMemory: true })).toContain("SYNTH_T23_CM_PRIV_");
    expect(store.read(94, cmPrivId, 0, { allowPrivateMemory: false })).toContain("unavailable");

    const normChainedPage = store.read(94, chainedNormId, 0, { allowPrivateMemory: false });
    expect(Buffer.byteLength(normChainedPage, "utf8")).toBeLessThanOrEqual(4_096);
    expect(normChainedPage).toContain("SYNTH_T23_CHAINED_NORM_");
    expect(normChainedPage).not.toContain(vaultSecret);

    const cmNormPage = store.read(94, cmNormId, 0, { allowPrivateMemory: false });
    expect(Buffer.byteLength(cmNormPage, "utf8")).toBeLessThanOrEqual(4_096);
    expect(cmNormPage).toContain("SYNTH_T23_CM_NORM_");
    expect(cmNormPage).not.toContain(vaultSecret);

    store.clearPrivateMemory(94);
    expect(store.read(94, chainedPrivId, 0, { allowPrivateMemory: true })).toContain("unavailable");
    expect(store.read(94, cmPrivId, 0, { allowPrivateMemory: true })).toContain("unavailable");
    expect(store.read(94, chainedNormId, 0, { allowPrivateMemory: false })).toContain("SYNTH_T23_CHAINED_NORM_");
    expect(store.read(94, cmNormId, 0, { allowPrivateMemory: false })).toContain("SYNTH_T23_CM_NORM_");
  });

  it("classifies stringified JSON and malformed codemode read args consistently for private vs normal recovery isolation", () => {
    const store = new ConversationRecoveryStore();
    const privRetained = store.retain(95, "tc_priv_src", `SYNTH_PRIV_SRC_${"p".repeat(13_000)}`, [], { privateMemory: true });
    const normRetained = store.retain(95, "tc_norm_src", `SYNTH_NORM_SRC_${"n".repeat(13_000)}`, [], { privateMemory: false });
    expect(privRetained).toBeDefined();
    expect(normRetained).toBeDefined();
    const privId = privRetained?.id ?? "";
    const normId = normRetained?.id ?? "";
    const assistantUsage = {
      input: 10,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };

    const messages: Message[] = [
      { role: "user", content: "Inspect stringified codemode read args", timestamp: 1 },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "tc_cm_json_priv", name: "codemode", arguments: { code: "return await run();" } },
          { type: "toolCall", id: "tc_cm_bad_json_priv", name: "codemode", arguments: { code: "return await run();" } },
          { type: "toolCall", id: "tc_cm_json_norm", name: "codemode", arguments: { code: "return await run();" } },
        ],
        api: "faux",
        provider: "faux",
        model: "m",
        usage: assistantUsage,
        stopReason: "toolUse",
        timestamp: 2,
      },
      {
        role: "toolResult",
        toolCallId: "tc_cm_json_priv",
        toolName: "codemode",
        content: [{ type: "text", text: `SYNTH_JSON_PRIV_${"a".repeat(3_200)}` }],
        details: {
          calls: [{ id: 1, name: "read", args: JSON.stringify({ path: `tool-result://${privId}`, offset: 0 }), status: "ok" }],
        },
        isError: false,
        timestamp: 3,
      },
      {
        role: "toolResult",
        toolCallId: "tc_cm_bad_json_priv",
        toolName: "codemode",
        content: [{ type: "text", text: `SYNTH_BAD_JSON_PRIV_${"b".repeat(3_200)}` }],
        details: {
          calls: [{ id: 2, name: "read", args: `{malformed path tool-result://${privId}`, status: "ok" }],
        },
        isError: false,
        timestamp: 3,
      },
      {
        role: "toolResult",
        toolCallId: "tc_cm_json_norm",
        toolName: "codemode",
        content: [{ type: "text", text: `SYNTH_JSON_NORM_${"c".repeat(3_200)}` }],
        details: {
          calls: [{ id: 3, name: "read", args: JSON.stringify({ path: `tool-result://${normId}`, offset: 0 }), status: "ok" }],
        },
        isError: false,
        timestamp: 3,
      },
      ...makeToolCallPair(31, "small 1", 0, 4),
      ...makeToolCallPair(32, "small 2", 0, 5),
      ...makeToolCallPair(33, "small 3", 0, 6),
      ...makeToolCallPair(34, "small 4", 0, 7),
      { role: "user", content: "Next turn", timestamp: 8 },
    ];

    const folded = foldColdMessages(messages, {
      conversationId: 95,
      coldBudget: 48_000,
      recoveryStore: store,
      privateMemoryIsolated: false,
    });

    const extractId = (callId: string) => {
      const text = folded.messages
        .filter((m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === callId)
        .flatMap((m) => m.content.flatMap((p) => (p.type === "text" ? [p.text] : [])))
        .join("\n");
      return /tool-result:\/\/([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? "";
    };

    const jsonPrivId = extractId("tc_cm_json_priv");
    const badJsonPrivId = extractId("tc_cm_bad_json_priv");
    const jsonNormId = extractId("tc_cm_json_norm");
    expect(jsonPrivId).toBeTruthy();
    expect(badJsonPrivId).toBeTruthy();
    expect(jsonNormId).toBeTruthy();

    expect(store.hasPrivateEntry(95, jsonPrivId)).toBe(true);
    expect(store.hasNormalEntry(95, jsonPrivId)).toBe(false);
    expect(store.hasPrivateEntry(95, badJsonPrivId)).toBe(true);
    expect(store.hasNormalEntry(95, badJsonPrivId)).toBe(false);
    expect(store.hasNormalEntry(95, jsonNormId)).toBe(true);
    expect(store.hasPrivateEntry(95, jsonNormId)).toBe(false);
  });
});
