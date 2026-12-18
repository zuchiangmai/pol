import { createHash } from "node:crypto";
import type { Api, Context, Message, Model } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  type AgentRunRequest,
  ContextCacheTracker,
  createRuntimeContextPolicy,
  estimateContextTokens,
  estimatePiImageTokens,
  estimateTextTokens,
  expireToolResultNotice,
  historyAnchor,
  isThinkingSignatureMismatch,
  ModelImageLimitError,
  OMITTED_AFTER_USE,
  OMITTED_BEFORE_USE,
  parseReportedContextWindow,
  providerContextPrefix,
  pruneComputerScreenshotContext,
  pruneStalePageStateContext,
  READ_TOOL_RESULT,
  REBUILD_HEADROOM,
  readToolResult,
  rebuildPaysOff,
  reportedContextWindow,
  SCREENSHOT_REMOVED_NOTE,
  selectContext,
  shortenMcpEnvelope,
  shortenStructuredResult,
  shortenToolResultPage,
  shortenToolResultText,
  sliceWellFormed,
  STALE_PAGE_STATE_NOTE,
  TOOL_IMAGE_REMOVED_NOTE,
  TOOL_RESULT_BAD_OFFSET,
  TOOL_RESULT_UNAVAILABLE,
  ToolResultRecovery,
  textBoundary,
  withoutThinkingBlocks,
  withoutThinkingFrom,
} from "../src/index.ts";

const syntheticModel = {
  id: "synthetic-model",
  name: "Synthetic Model",
  api: "anthropic-messages",
  provider: "synthetic-provider",
  baseUrl: "https://synthetic.invalid",
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: true,
  contextWindow: 200_000,
  maxTokens: 4096,
} as Model<Api>;

type SimStep =
  | { tool: "shell"; text: string }
  | { tool: "browser_snapshot"; text: string }
  | { tool: "computer_observe"; screenshot: true }
  | { steer: string };

function makeRequest(overrides: Partial<AgentRunRequest> = {}, historyCount = 12): AgentRunRequest {
  return {
    botId: "bot",
    threadId: `thread-${Math.random().toString(36).slice(2)}`,
    runId: "run",
    instructions: "Stable instructions",
    prompt: "Current objective",
    history: Array.from({ length: historyCount }, (_, index) => ({
      id: `message-${index}`,
      createdAt: "2026-01-01T00:00:00Z",
      role: index % 2 ? ("assistant" as const) : ("user" as const),
      content: `Original discussion ${index}: ${"synthetic history ".repeat(20)}`,
    })),
    tools: [],
    model: { provider: "synthetic-provider", id: "synthetic-model" },
    ...overrides,
  };
}

function makeInitialMessages(input: AgentRunRequest): Message[] {
  return [
    ...input.history.map(
      (item): Message =>
        ({
          role: "user",
          content: item.role === "assistant" ? `Assistant: ${item.content}` : item.content,
          timestamp: 0,
          rakazoHistory: true,
          rakazoMessageId: item.id,
        }) as unknown as Message,
    ),
    { role: "user", content: input.prompt, timestamp: 1 },
  ];
}

function prefixSignature(context: Context, count: number): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        providerContextPrefix(
          context.systemPrompt ?? "",
          context.tools ?? [],
          context.messages.slice(0, count),
        ),
      ),
    )
    .digest("hex");
}

function staleThinkingIndexes(context: Context): number[] {
  return context.messages.flatMap((message, index) =>
    message.role === "assistant" &&
    message.content.some(
      (part) =>
        part.type === "thinking" && part.thinkingSignature !== prefixSignature(context, index),
    )
      ? [index]
      : [],
  );
}

function extendsPrevious(previous: Context, next: Context): boolean {
  return (
    previous.systemPrompt === next.systemPrompt &&
    JSON.stringify(previous.tools ?? []) === JSON.stringify(next.tools ?? []) &&
    next.messages.length >= previous.messages.length &&
    JSON.stringify(next.messages.slice(0, previous.messages.length)) ===
      JSON.stringify(previous.messages)
  );
}

function makeAssistantToolCall(
  id: string,
  toolName: string,
  thinking: { text: string; signature?: string; redacted?: boolean } | null = null,
  timestamp = 1000,
): Message {
  return {
    role: "assistant",
    api: "anthropic-messages",
    provider: "synthetic-provider",
    model: "synthetic-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp,
    content: [
      ...(thinking
        ? [
            {
              type: "thinking" as const,
              thinking: thinking.text,
              ...(thinking.signature !== undefined ? { thinkingSignature: thinking.signature } : {}),
              ...(thinking.redacted ? { redacted: true } : {}),
            },
          ]
        : []),
      { type: "toolCall" as const, id, name: toolName, arguments: {} },
    ],
  };
}

function makeToolResult(
  id: string,
  toolName: string,
  content: Extract<Message, { role: "toolResult" }>["content"],
  extra: Partial<Pick<Extract<Message, { role: "toolResult" }>, "details" | "isError">> = {},
  timestamp = 1000,
): Extract<Message, { role: "toolResult" }> {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName,
    content,
    isError: extra.isError ?? false,
    ...(extra.details !== undefined ? { details: extra.details } : {}),
    timestamp,
  };
}

function makePngBuffer(width: number, height: number, apng?: { frames: number; withFcTL: boolean }): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4, "ascii");
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8;
  ihdr[17] = 2;

  const chunks: Buffer[] = [sig, ihdr];
  if (apng) {
    const actl = Buffer.alloc(20);
    actl.writeUInt32BE(8, 0);
    actl.write("acTL", 4, "ascii");
    actl.writeUInt32BE(apng.frames, 8);
    chunks.push(actl);
    if (apng.withFcTL) {
      const fctl = Buffer.alloc(38);
      fctl.writeUInt32BE(26, 0);
      fctl.write("fcTL", 4, "ascii");
      chunks.push(fctl);
    }
  }
  const idat = Buffer.alloc(16);
  idat.writeUInt32BE(4, 0);
  idat.write("IDAT", 4, "ascii");
  chunks.push(idat);
  return Buffer.concat(chunks);
}

function makeGifBuffer(canvasWidth: number, canvasHeight: number, frameCount: number): Buffer {
  const header = Buffer.alloc(13);
  header.write("GIF89a", 0, "ascii");
  header.writeUInt16LE(canvasWidth, 6);
  header.writeUInt16LE(canvasHeight, 8);
  header[10] = 0x00;

  const frames: Buffer[] = [];
  for (let i = 0; i < frameCount; i++) {
    const frame = Buffer.alloc(14);
    frame[0] = 0x2c;
    frame.writeUInt16LE(0, 1);
    frame.writeUInt16LE(0, 3);
    frame.writeUInt16LE(Math.min(16, canvasWidth), 5);
    frame.writeUInt16LE(Math.min(16, canvasHeight), 7);
    frame[9] = 0x00;
    frame[10] = 2;
    frame[11] = 1;
    frame[12] = 0x44;
    frame[13] = 0x00;
    frames.push(frame);
  }
  return Buffer.concat([header, ...frames, Buffer.from([0x3b])]);
}

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function makeWebpVp8xBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(22, 4);
  buf.write("WEBP", 8, "ascii");
  buf.write("VP8X", 12, "ascii");
  buf.writeUInt32LE(10, 16);
  buf[20] = 0x00;
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

function makeJpegBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(13);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xc0;
  buf.writeUInt16BE(9, 4);
  buf[6] = 8;
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  buf[11] = 0xff;
  buf[12] = 0xd9;
  return buf;
}

describe("intra-run append-only preservation", () => {
  const tenStepRun: SimStep[] = [
    { tool: "shell", text: `first log line ${"synthetic shell output ".repeat(150)}` },
    { tool: "browser_snapshot", text: `page one ${"node ".repeat(300)}` },
    { tool: "computer_observe", screenshot: true },
    { tool: "shell", text: "synthetic shell output ".repeat(150) },
    { tool: "browser_snapshot", text: `page two ${"node ".repeat(300)}` },
    { tool: "computer_observe", screenshot: true },
    { steer: "Also check the second dashboard" },
    { tool: "browser_snapshot", text: `page three ${"node ".repeat(300)}` },
    { tool: "computer_observe", screenshot: true },
    { tool: "browser_snapshot", text: `page four ${"node ".repeat(300)}` },
  ];

  it.each(["current", "retrieval", "snapshots", "cache-aware"] as const)(
    "preserves the exact prefix with zero rewrites over a 10-step %s run",
    (contextStrategy) => {
      const input = makeRequest({ contextStrategy });
      const policy = createRuntimeContextPolicy(input, undefined, {
        cacheTracker: new ContextCacheTracker(() => 1000),
      });
      const messages = makeInitialMessages(input);
      const sent: Context[] = [];

      for (let step = 0; step <= tenStepRun.length; step++) {
        const prepared = policy.prepareContext(
          { systemPrompt: input.instructions, tools: [], messages: [...messages] },
          syntheticModel,
        );
        sent.push(prepared);
        policy.onUsage({ inputTokens: 1000, outputTokens: 20, cacheReadTokens: 800 });
        if (step === tenStepRun.length) break;

        const action = tenStepRun[step]!;
        if ("steer" in action) {
          messages.push({ role: "user", content: action.steer, timestamp: 1000 + step });
        } else {
          const callId = `call-${step}`;
          messages.push(
            makeAssistantToolCall(
              callId,
              action.tool,
              { text: `Plan ${step}`, signature: prefixSignature(prepared, prepared.messages.length) },
              1000 + step,
            ),
          );
          messages.push(
            makeToolResult(
              callId,
              action.tool,
              "screenshot" in action
                ? [{ type: "image", data: `frame-${step}`, mimeType: "image/png" }]
                : [{ type: "text", text: action.text }],
              "screenshot" in action ? { details: { frameId: `frame-${step}` } } : {},
              1000 + step,
            ),
          );
        }
      }

      expect(sent).toHaveLength(11);
      for (let i = 1; i < sent.length; i++) {
        expect(extendsPrevious(sent[i - 1]!, sent[i]!)).toBe(true);
      }
      for (const ctx of sent) {
        expect(staleThinkingIndexes(ctx)).toEqual([]);
      }
      const finalSerialized = JSON.stringify(sent.at(-1));
      expect(finalSerialized).toContain("first log line");
      expect(finalSerialized).toContain("page one");
      expect(finalSerialized).not.toContain(STALE_PAGE_STATE_NOTE);
      expect(finalSerialized).not.toContain(SCREENSHOT_REMOVED_NOTE);
    },
  );
});

describe("rebuildPaysOff, rebuildWithHeadroom, and withoutThinkingFrom", () => {
  it("triggers rebuild only when stale savings justify breaking the cache", () => {
    expect(rebuildPaysOff({ tokens: 30_000, images: 2 }, { tokens: 20_000, images: 2 }, 15_000, 15_000, 4)).toBe(false);
    expect(rebuildPaysOff({ tokens: 80_000, images: 2 }, { tokens: 20_000, images: 2 }, 10_000, 10_000, 9)).toBe(true);
    expect(rebuildPaysOff({ tokens: 20_000, images: 10 }, { tokens: 19_000, images: 2 }, 15_000, 15_000, 5)).toBe(true);
    expect(rebuildPaysOff({ tokens: 10_000, images: 0 }, { tokens: 6_500, images: 0 }, 5_000, 5_000, 1, true)).toBe(true);
    expect(rebuildPaysOff({ tokens: 10_000, images: 0 }, { tokens: 7_500, images: 0 }, 5_000, 5_000, 1, true)).toBe(false);
  });

  it("rebuilds with 25% headroom on window overflow and preserves earlier signed thinking before firstChange", () => {
    expect(REBUILD_HEADROOM).toBe(0.25);
    const smallModel: Model<Api> = {
      ...syntheticModel,
      contextWindow: 12_000,
      maxTokens: 2_000,
    };
    const input = makeRequest({ contextStrategy: "retrieval" }, 0);
    const policy = createRuntimeContextPolicy(input, undefined, {
      cacheTracker: new ContextCacheTracker(() => 1000),
    });
    const messages: Message[] = [{ role: "user", content: input.prompt, timestamp: 1 }];

    const step0 = policy.prepareContext(
      { systemPrompt: input.instructions, tools: [], messages: [...messages] },
      smallModel,
    );
    policy.onUsage({ inputTokens: 200, outputTokens: 20, cacheReadTokens: 0 });

    // Step 0 assistant has signed thinking + small tool call that will NEVER be rewritten.
    const sig0 = prefixSignature(step0, step0.messages.length);
    messages.push(
      makeAssistantToolCall("call-0", "shell", { text: "Keep this signed thought", signature: sig0 }, 10),
    );
    messages.push(makeToolResult("call-0", "shell", [{ type: "text", text: "short ok" }], {}, 10));

    let rebuiltIndex = -1;
    let rebuiltContext: Context | undefined;

    for (let step = 1; step <= 8; step++) {
      const prepared = policy.prepareContext(
        { systemPrompt: input.instructions, tools: [], messages: [...messages] },
        smallModel,
      );
      policy.onUsage({ inputTokens: 4000, outputTokens: 20, cacheReadTokens: 3000 });
      if (step > 1 && rebuiltIndex < 0 && JSON.stringify(prepared).includes(STALE_PAGE_STATE_NOTE)) {
        rebuiltIndex = step;
        rebuiltContext = prepared;
        // Headroom rebuild leaves ~25% of (12_000 - 2_000 = 10_000) free (<= 7500 tokens).
        expect(policy.getDecision()!.estimatedInputTokens).toBeLessThanOrEqual(7_500 + 200);
        break;
      }
      const sig = prefixSignature(prepared, prepared.messages.length);
      messages.push(
        makeAssistantToolCall(`snap-${step}`, "browser_snapshot", { text: `Thought ${step}`, signature: sig }, 100 + step),
      );
      messages.push(
        makeToolResult(
          `snap-${step}`,
          "browser_snapshot",
          [{ type: "text", text: `Snapshot ${step}: ` + "dom-element-node ".repeat(260) }],
          {},
          100 + step,
        ),
      );
    }

    expect(rebuiltIndex).toBeGreaterThan(1);
    expect(rebuiltContext).toBeDefined();
    // Signed thinking on step 0 precedes the first changed snapshot and stays intact.
    const firstAssistant = rebuiltContext!.messages.find((m) => m.role === "assistant");
    expect(firstAssistant?.role).toBe("assistant");
    if (firstAssistant?.role === "assistant") {
      expect(firstAssistant.content.some((p) => p.type === "thinking" && p.thinkingSignature === sig0)).toBe(true);
    }
    // Zero stale signed thinking blocks survive after the rebuild.
    expect(staleThinkingIndexes(rebuiltContext!)).toEqual([]);
  });

  it("strips only signed/redacted thinking at or after firstChangeIndex while keeping unsigned reasoning", () => {
    const messages: Message[] = [
      { role: "user", content: "hi", timestamp: 0 },
      makeAssistantToolCall("c1", "shell", { text: "early signed", signature: "sig-1" }, 1),
      makeToolResult("c1", "shell", [{ type: "text", text: "ok" }], {}, 2),
      makeAssistantToolCall("c2", "shell", { text: "later signed", signature: "sig-2" }, 3),
      makeToolResult("c2", "shell", [{ type: "text", text: "ok" }], {}, 4),
      makeAssistantToolCall("c3", "shell", { text: "plain reasoning", signature: "reasoning_content" }, 5),
      makeAssistantToolCall("c4", "shell", { text: "redacted", signature: "opaque", redacted: true }, 6),
    ];

    const stripped = withoutThinkingFrom(messages, 3);
    const thinkingAt = (list: Message[], idx: number) => {
      const msg = list[idx]!;
      return msg.role === "assistant" ? msg.content.filter((p) => p.type === "thinking") : [];
    };
    expect(thinkingAt(stripped, 1)).toHaveLength(1);
    expect(thinkingAt(stripped, 3)).toHaveLength(0);
    expect(thinkingAt(stripped, 5)).toHaveLength(1);
    expect(thinkingAt(stripped, 6)).toHaveLength(0);

    expect(withoutThinkingFrom(messages, messages.length)).toBe(messages);

    const transcript = { messages } as unknown as Parameters<typeof withoutThinkingBlocks>[0];
    const allStripped = withoutThinkingBlocks(transcript);
    expect(thinkingAt(allStripped.messages, 1)).toHaveLength(0);
    expect(thinkingAt(allStripped.messages, 5)).toHaveLength(1);

    expect(isThinkingSignatureMismatch("Invalid `signature` in `thinking` block")).toBe(true);
    expect(isThinkingSignatureMismatch("invalid_encrypted_content")).toBe(true);
    expect(isThinkingSignatureMismatch("rate limit exceeded")).toBe(false);
  });
});

describe("ToolResultRecovery UTF-16 paging, bounds, redaction, and expiry", () => {
  it("pages through multi-kilobyte surrogate-pair text safely in 4 KB UTF-8 chunks", () => {
    expect(READ_TOOL_RESULT).toBe("read_tool_result");
    expect(readToolResult.name).toBe("read_tool_result");

    const recovery = new ToolResultRecovery(["my-secret-value"]);
    const chunk = "prefix-🧪🚀-";
    const original = `${chunk.repeat(600)} secret=my-secret-value`;
    recovery.offer("call-emoji", original);
    const notice = recovery.notice("call-emoji", original);
    expect(notice).toBeDefined();
    const id = /id "([^"]+)"/.exec(notice ?? "")?.[1];
    expect(id).toBeDefined();

    let offset: number | undefined = 0;
    let reconstructed = "";
    let pageCount = 0;
    while (offset !== undefined) {
      const raw = recovery.read({ id, offset });
      expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(4_096);
      const parsed = JSON.parse(raw) as {
        untrusted: boolean;
        text: string;
        offset: number;
        nextOffset?: number;
      };
      expect(parsed.untrusted).toBe(true);
      expect(parsed.offset).toBe(offset);
      expect(isWellFormedUtf16(parsed.text)).toBe(true);
      reconstructed += parsed.text;
      offset = parsed.nextOffset;
      pageCount += 1;
      expect(pageCount).toBeLessThan(20);
    }

    expect(pageCount).toBeGreaterThan(2);
    expect(reconstructed).toBe(`${chunk.repeat(600)} secret=[redacted]`);

    // Mid-surrogate offset is rejected cleanly.
    const emojiStart = reconstructed.indexOf("🧪");
    expect(textBoundary(reconstructed, emojiStart + 1)).toBe(emojiStart);
    expect(sliceWellFormed("a🧪b", 2)).toBe("a");
    expect(JSON.parse(recovery.read({ id, offset: emojiStart + 1 })).error).toBe(
      TOOL_RESULT_BAD_OFFSET,
    );
    expect(JSON.parse(recovery.read({ id, offset: reconstructed.length })).error).toBe(
      TOOL_RESULT_BAD_OFFSET,
    );
    expect(JSON.parse(recovery.read({ id: "missing" })).error).toBe(TOOL_RESULT_UNAVAILABLE);

    // shortenToolResultPage keeps cursor aligned when shrunk further.
    const page0 = recovery.read({ id, offset: 0 });
    const shrunk = shortenToolResultPage(page0, 256);
    expect(shrunk).toBeDefined();
    expect(Buffer.byteLength(shrunk!, "utf8")).toBeLessThanOrEqual(256);
    const shrunkParsed = JSON.parse(shrunk!) as { text: string; nextOffset: number };
    expect(shrunkParsed.nextOffset).toBe(shrunkParsed.text.length);
  });

  it("enforces 1 MB per-result and 4 MB per-attempt UTF-8 limits and expires notices", () => {
    const recovery = new ToolResultRecovery();
    const overSingle = "🧪".repeat(250_001);
    recovery.offer("too-big", overSingle);
    expect(recovery.notice("too-big", overSingle)).toBeUndefined();

    const exactOneMb = "🧪".repeat(250_000);
    for (const callId of ["r1", "r2", "r3", "r4", "r5"]) {
      recovery.offer(callId, exactOneMb);
      recovery.notice(callId, exactOneMb);
    }
    const activeNotice = recovery.notice("r1");
    expect(activeNotice).toBeDefined();
    expect(recovery.notice("r4")).toBeDefined();
    expect(recovery.notice("r5")).toBeUndefined();

    const expired = expireToolResultNotice(`${activeNotice}\npreview`);
    expect(expired).toContain("now unavailable");
    expect(expired).toContain("\npreview");
    expect(expired).not.toContain("read_tool_result");
    expect(expireToolResultNotice("normal output")).toBe("normal output");
  });
});

describe("structured shortening, MCP envelopes, indivisible groups, and historyAnchor", () => {
  it("preserves id/cursor/token/url/path/name/status/type/query keys and valid JSON", () => {
    const payload = {
      id: "evt_" + "9".repeat(180),
      nextCursor: "cur_" + "a".repeat(180),
      pageToken: "tok_" + "b".repeat(180),
      url: "https://example.com/" + "segment/".repeat(25),
      filePath: "/workspace/reports/" + "nested/".repeat(25) + "output.json",
      name: "report_" + "x".repeat(180),
      status: "completed_" + "y".repeat(150),
      type: "document_" + "z".repeat(150),
      query: "find all records matching " + "term ".repeat(40),
      rawBlob: `${"QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo".repeat(40)}=`,
      body: "Readable narrative content. ".repeat(200),
      nested: {
        detail: "Deep nested prose that should be trimmed first. ".repeat(150),
      },
    };
    const shortened = shortenStructuredResult(JSON.stringify(payload), 2_200, OMITTED_BEFORE_USE);
    expect(shortened).toBeDefined();
    const parsed = JSON.parse(shortened!) as typeof payload & { contextTruncated: boolean };
    expect(parsed.contextTruncated).toBe(true);
    expect(parsed.id).toBe(payload.id);
    expect(parsed.nextCursor).toBe(payload.nextCursor);
    expect(parsed.pageToken).toBe(payload.pageToken);
    expect(parsed.url).toBe(payload.url);
    expect(parsed.filePath).toBe(payload.filePath);
    expect(parsed.name).toBe(payload.name);
    expect(parsed.status).toBe(payload.status);
    expect(parsed.type).toBe(payload.type);
    expect(parsed.query).toBe(payload.query);
    expect(parsed.rawBlob).toBe(OMITTED_BEFORE_USE);
    expect(parsed.nested.detail).toContain(OMITTED_BEFORE_USE);

    const afterUse = shortenToolResultText(JSON.stringify(payload), 2_200, {}, { afterUse: true });
    expect(afterUse).toContain(OMITTED_AFTER_USE);
    expect(afterUse).not.toContain(OMITTED_BEFORE_USE);
  });

  it("preserves inner JSON control keys inside MCP envelopes", () => {
    const inner = {
      id: "mcp_item_" + "1".repeat(150),
      cursor: "mcp_cur_" + "2".repeat(150),
      url: "https://mcp.example/" + "p/".repeat(80),
      summary: "Long MCP text evidence. ".repeat(200),
    };
    const envelope = JSON.stringify({
      content: [{ type: "text", text: JSON.stringify(inner) }],
    });
    const shortened = shortenMcpEnvelope(envelope, 1_200, OMITTED_BEFORE_USE);
    expect(shortened).toBeDefined();
    const parsed = JSON.parse(shortened!) as {
      contextTruncated: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(parsed.contextTruncated).toBe(true);
    const parsedInner = JSON.parse(parsed.content[0]!.text) as typeof inner;
    expect(parsedInner.id).toBe(inner.id);
    expect(parsedInner.cursor).toBe(inner.cursor);
    expect(parsedInner.url).toBe(inner.url);
    expect(parsedInner.summary).toContain(OMITTED_BEFORE_USE);
  });

  it("keeps tool-call groups indivisible and anchors history deterministically at ~1-in-4", () => {
    expect(estimateTextTokens("hello world")).toBeGreaterThan(0);
    expect(estimateContextTokens({ role: "user", content: "hello" })).toBeGreaterThan(16);

    // Reject orphaned/missing tool results.
    expect(() =>
      selectContext(
        [{ role: "toolResult", toolCallId: "orphan", content: [{ type: "text", text: "x" }] }],
        {
          budget: { contextWindow: 8000, outputReserve: 1000, systemPrompt: "", tools: [] },
          strategy: "retrieval",
        },
      ),
    ).toThrow("Orphaned tool result");

    // 1-in-4 SHA-256 historyAnchor rate & non-user exclusion.
    let anchorHits = 0;
    for (let i = 0; i < 400; i++) {
      const msg = { role: "user", content: "x", rakazoMessageId: `msg-${i}` };
      if (historyAnchor(msg)) anchorHits += 1;
      expect(historyAnchor({ role: "assistant", content: "x", rakazoMessageId: `msg-${i}` })).toBe(
        false,
      );
    }
    expect(anchorHits).toBeGreaterThan(70);
    expect(anchorHits).toBeLessThan(130);
  });
});

describe("context pruning for screenshots and stale page states", () => {
  it("keeps the newest 2 tool screenshots and never drops user images", () => {
    const userImg = { type: "image" as const, data: "user-photo", mimeType: "image/png" };
    const messages: Message[] = [
      { role: "user", content: [{ type: "text", text: "look" }, userImg], timestamp: 0 },
      makeAssistantToolCall("s1", "computer_observe"),
      makeToolResult("s1", "computer_observe", [{ type: "image", data: "shot-1", mimeType: "image/png" }], {
        details: { frameId: "f1" },
      }),
      makeAssistantToolCall("s2", "fetch_chart"),
      makeToolResult("s2", "fetch_chart", [{ type: "image", data: "chart-2", mimeType: "image/png" }]),
      makeAssistantToolCall("s3", "computer_observe"),
      makeToolResult("s3", "computer_observe", [{ type: "image", data: "shot-3", mimeType: "image/png" }], {
        details: { frameId: "f3" },
      }),
      makeAssistantToolCall("s4", "computer_observe"),
      makeToolResult("s4", "computer_observe", [{ type: "image", data: "shot-4", mimeType: "image/png" }], {
        details: { frameId: "f4" },
      }),
    ];

    const pruned = pruneComputerScreenshotContext(messages);
    // User image untouched.
    expect(pruned[0]).toBe(messages[0]);
    // Oldest screenshot gets SCREENSHOT_REMOVED_NOTE.
    expect(pruned[2]!.content).toEqual([{ type: "text", text: SCREENSHOT_REMOVED_NOTE }]);
    // Non-screenshot tool image gets TOOL_IMAGE_REMOVED_NOTE.
    expect(pruned[4]!.content).toEqual([{ type: "text", text: TOOL_IMAGE_REMOVED_NOTE }]);
    // Newest 2 screenshots kept verbatim.
    expect(pruned[6]).toBe(messages[6]);
    expect(pruned[8]).toBe(messages[8]);

    // When maxImagesPerPrompt is 1 and user already has 1 image, all tool images are pruned, user image stays.
    const tight = pruneComputerScreenshotContext(messages, 1);
    expect(tight[0]).toBe(messages[0]);
    expect(tight[8]!.content).toEqual([{ type: "text", text: SCREENSHOT_REMOVED_NOTE }]);

    // When user images exceed maxImagesPerPrompt, throws ModelImageLimitError instead of dropping them.
    expect(() =>
      pruneComputerScreenshotContext(
        [{ role: "user", content: [userImg, userImg], timestamp: 0 }],
        1,
      ),
    ).toThrow(ModelImageLimitError);
  });

  it("keeps the newest 3 large page snapshots and ignores small receipts and errors", () => {
    const big = (label: string) => `${label}: ${"x".repeat(1_200)}`;
    const messages: Message[] = [
      makeToolResult("p1", "browser_snapshot", [{ type: "text", text: big("page-1") }]),
      makeToolResult("p2", "computer_observe", [{ type: "text", text: big("page-2") }]),
      makeToolResult("err", "browser_snapshot", [{ type: "text", text: big("error-trace") }], {
        isError: true,
      }),
      makeToolResult("p3", "browser_snapshot", [{ type: "text", text: big("page-3") }]),
      makeToolResult("p4", "browser_act", [{ type: "text", text: big("page-4") }]),
      makeToolResult("small", "browser_navigate", [{ type: "text", text: "navigated ok" }]),
      makeToolResult("p5", "browser_snapshot", [{ type: "text", text: big("page-5") }]),
    ];

    const pruned = pruneStalePageStateContext(messages);
    expect(pruned[0]!.content).toEqual([{ type: "text", text: STALE_PAGE_STATE_NOTE }]);
    expect(pruned[1]!.content).toEqual([{ type: "text", text: STALE_PAGE_STATE_NOTE }]);
    // Error and small receipt are untouched and didn't push p3/p4/p5 out.
    expect(pruned[2]).toBe(messages[2]);
    expect(pruned[3]).toBe(messages[3]);
    expect(pruned[4]).toBe(messages[4]);
    expect(pruned[5]).toBe(messages[5]);
    expect(pruned[6]).toBe(messages[6]);
  });
});

describe("ContextCacheTracker O(N) prefix prediction and reuse observation", () => {
  it("predicts warm hits for matching & extended prefixes and observes cacheReadTokens", () => {
    let clock = 1_000;
    const tracker = new ContextCacheTracker(() => clock, 4);
    const capabilities = {
      scope: "connection" as const,
      retentionMs: 60_000,
      minimumTokens: 1_024,
      retentionMode: "short" as const,
    };

    const baseMessages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `turn-${i}`,
    }));
    const req1 = tracker.stamp({
      accountScope: "acct-1",
      connectionId: "conn-1",
      modelId: "claude-sonnet",
      prefix: providerContextPrefix("sys", [], baseMessages),
      prefixTokens: 2_000,
      capabilities,
    });

    expect(tracker.predict(req1)).toBe("likely-cold");
    expect(tracker.record(req1, 0)).toEqual({ observedReuse: false });
    expect(tracker.predict(req1)).toBe("likely-warm");

    // Extending the recorded prefix by appending messages hits via streaming SHA-256 prefix matching.
    clock += 10_000;
    const extendedReq = tracker.stamp({
      ...req1,
      prefix: providerContextPrefix("sys", [], [
        ...baseMessages,
        { role: "user", content: "follow-up 1" },
        { role: "assistant", content: "reply 1" },
      ]),
      prefixTokens: 2_400,
    });
    expect(tracker.predict(extendedReq)).toBe("likely-warm");
    expect(tracker.record(extendedReq, 1_900)).toEqual({ observedReuse: true });
    expect(tracker.record(extendedReq, null)).toEqual({ observedReuse: null });

    // Below minimum tokens, retentionMode="none", missing retentionMs, and expired retention.
    expect(tracker.predict({ ...extendedReq, prefixTokens: 512 })).toBe("likely-cold");
    expect(
      tracker.predict({ ...extendedReq, capabilities: { ...capabilities, retentionMode: "none" } }),
    ).toBe("likely-cold");
    expect(tracker.predict({ ...extendedReq, capabilities: { scope: "connection" } })).toBe(
      "unknown",
    );

    clock += 60_000;
    expect(tracker.predict(extendedReq)).toBe("likely-cold");
  });
});

describe("estimatePiImageTokens and reported context window parsing", () => {
  it("estimates tokens from PNG, APNG, multi-frame GIF, and JPEG headers without full decode", () => {
    const png640 = makePngBuffer(640, 480);
    expect(
      estimatePiImageTokens({ type: "image", data: png640.toString("base64"), mimeType: "image/png" }),
    ).toBe(1024);

    const png1024 = makePngBuffer(1024, 1024);
    expect(
      estimatePiImageTokens({
        type: "image",
        data: png1024.toString("base64"),
        mimeType: "image/png",
      }),
    ).toBe(1399);

    const png2048 = makePngBuffer(2048, 2048);
    expect(
      estimatePiImageTokens({
        type: "image",
        data: png2048.toString("base64"),
        mimeType: "image/png",
      }),
    ).toBe(5593);

    // APNG: 2 animation frames + separate default IDAT = 3 frames; with fcTL before IDAT = 2 frames.
    const apngDefault = makePngBuffer(640, 480, { frames: 2, withFcTL: false });
    expect(
      estimatePiImageTokens({
        type: "image",
        data: apngDefault.toString("base64"),
        mimeType: "image/png",
      }),
    ).toBe(3072);
    const apngWithFctl = makePngBuffer(640, 480, { frames: 2, withFcTL: true });
    expect(
      estimatePiImageTokens({
        type: "image",
        data: apngWithFctl.toString("base64"),
        mimeType: "image/png",
      }),
    ).toBe(2048);

    // Single-frame and multi-frame GIF headers.
    const gif1 = makeGifBuffer(640, 480, 1);
    const gif3 = makeGifBuffer(640, 480, 3);
    expect(
      estimatePiImageTokens({ type: "image", data: gif1.toString("base64"), mimeType: "image/gif" }),
    ).toBe(1024);
    expect(
      estimatePiImageTokens({ type: "image", data: gif3.toString("base64"), mimeType: "image/gif" }),
    ).toBe(3072);
    // Truncated GIF without 0x3b trailer fails closed to undefined.
    expect(
      estimatePiImageTokens({
        type: "image",
        data: gif3.subarray(0, -1).toString("base64"),
        mimeType: "image/gif",
      }),
    ).toBeUndefined();

    // WebP VP8X header.
    const webp1024 = makeWebpVp8xBuffer(1024, 1024);
    expect(
      estimatePiImageTokens({
        type: "image",
        data: webp1024.toString("base64"),
        mimeType: "image/webp",
      }),
    ).toBe(1399);

    // JPEG SOF0 header.
    const jpeg4k = makeJpegBuffer(4000, 3000);
    expect(
      estimatePiImageTokens({
        type: "image",
        data: jpeg4k.toString("base64"),
        mimeType: "image/jpeg",
      }),
    ).toBe(4195);
  });

  it("parses reported context windows across OpenAI-compatible servers", () => {
    const samples = [
      `400: ${JSON.stringify({ type: "exceed_context_size_error", n_ctx: 2048 })}`,
      "400: This model's maximum context length is 2048 tokens.",
      "400: Input exceeds the model's context length (2048 tokens).",
      "400: Requested token count exceeds the model's maximum context length of 2048 tokens.",
      "400: Model is loaded with context length of only 2048 tokens.",
    ];
    for (const err of samples) {
      expect(parseReportedContextWindow(err)).toBe(2048);
      expect(reportedContextWindow("openai-compatible", err, 262_144)).toBe(1740);
      expect(reportedContextWindow("openrouter", err, 262_144)).toBeUndefined();
    }
    expect(reportedContextWindow("openai-compatible", samples[0], 1740)).toBeUndefined();
    expect(parseReportedContextWindow(samples[1]!.padEnd(16_384, " x"))).toBe(2048);
    expect(parseReportedContextWindow(samples[1]!.padEnd(16_385, " x"))).toBeUndefined();
    expect(parseReportedContextWindow(undefined)).toBeUndefined();
    expect(parseReportedContextWindow("unrelated error")).toBeUndefined();
  });
});
