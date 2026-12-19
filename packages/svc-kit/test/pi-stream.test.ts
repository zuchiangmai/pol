import { setTimeout as delay } from "node:timers/promises";
import { type Model, normalizeContext } from "@earendil-works/pi-ai";
import { stream as streamAnthropic, streamSimple as streamSimpleAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as streamOpenAI, streamSimple as streamSimpleOpenAI } from "@earendil-works/pi-ai/api/openai-completions";
import { expect, test } from "vitest";
import {
  callAnthropic,
  callOpenAiCompatible,
  chatParameters,
  createNodeModelStreamDispatcher,
  isNodeFetch,
  MODEL_STREAM_AGENT_TIMEOUTS,
  MODEL_STREAM_HEADER_TIMEOUT_MESSAGE,
  MODEL_STREAM_IDLE_TIMEOUT_MESSAGE,
  modelMetadata,
  type ProviderError,
  REASONING_MODEL_MAX_TOKENS,
  reliableProviderStreams,
  resolveCompletionMaxTokens,
} from "../src/index.ts";

function makeTimedSseResponse(chunks: readonly { readonly waitMs: number; readonly data: string }[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const item of chunks) {
        if (item.waitMs > 0) await delay(item.waitMs);
        controller.enqueue(encoder.encode(item.data));
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

test("active SSE streams running longer than header timeoutMs succeed without status=0 abort in OpenAI, Anthropic, and pi-ai reliableModelStream", async () => {
  const openAiDeltas: string[] = [];
  const openAiThinking: string[] = [];
  const openAiAnswer = await callOpenAiCompatible({
    providerLabel: "DeepSeek",
    providerId: "deepseek",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    key: "sk-test",
    timeoutMs: 50,
    req: {
      messages: [{ role: "user", content: "Explain deeply." }],
      think: true,
      idleTimeoutMs: 150,
      onThinkingDelta: (d) => openAiThinking.push(d),
      onDelta: (d) => openAiDeltas.push(d),
    },
    fetcher: async () => {
      await delay(5);
      return makeTimedSseResponse([
        { waitMs: 20, data: 'data: {"model":"deepseek-flash","choices":[{"delta":{"reasoning_content":"Step 1. "}}]}\n\n' },
        { waitMs: 20, data: ": keep-alive\n\n" },
        { waitMs: 20, data: 'data: {"model":"deepseek-flash","choices":[{"delta":{"reasoning_content":"Step 2."}}]}\n\n' },
        { waitMs: 20, data: 'data: {"model":"deepseek-flash","choices":[{"delta":{"content":"Final "}}]}\n\n' },
        {
          waitMs: 20,
          data: 'data: {"model":"deepseek-flash","choices":[{"delta":{"content":"answer."},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":34,"total_tokens":46}}\n\n',
        },
        { waitMs: 5, data: "data: [DONE]\n\n" },
      ]);
    },
  });

  expect(openAiAnswer.text).toBe("Final answer.");
  expect(openAiDeltas.join("")).toBe("Final answer.");
  expect(openAiThinking.join("")).toBe("Step 1. Step 2.");
  expect(openAiAnswer.thinking).toEqual([{ type: "thinking", thinking: "Step 1. Step 2.", thinkingSignature: "reasoning_content" }]);
  expect(openAiAnswer.tokens).toBe(46);

  const anthropicThinking: string[] = [];
  const anthropicAnswer = await callAnthropic({
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-5-5",
    key: "sk-ant",
    timeoutMs: 50,
    req: {
      messages: [{ role: "user", content: "Think carefully." }],
      think: true,
      idleTimeoutMs: 150,
      onThinkingDelta: (d) => anthropicThinking.push(d),
    },
    fetcher: async () => {
      await delay(5);
      return makeTimedSseResponse([
        {
          waitMs: 20,
          data: 'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-5-5","usage":{"input_tokens":10}}}\n\n',
        },
        {
          waitMs: 20,
          data: 'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
        },
        {
          waitMs: 20,
          data: 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Deep thought"}}\n\n',
        },
        {
          waitMs: 20,
          data: 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_ant_123"}}\n\n',
        },
        {
          waitMs: 5,
          data: 'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        },
        {
          waitMs: 5,
          data: 'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
        },
        {
          waitMs: 20,
          data: 'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Claude reply"}}\n\n',
        },
        {
          waitMs: 5,
          data: 'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        },
        {
          waitMs: 20,
          data: 'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":15}}\n\n',
        },
        {
          waitMs: 5,
          data: 'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        },
      ]);
    },
  });

  expect(anthropicAnswer.text).toBe("Claude reply");
  expect(anthropicThinking.join("")).toBe("Deep thought");
  expect(anthropicAnswer.thinking).toEqual([{ type: "thinking", thinking: "Deep thought", thinkingSignature: "sig_ant_123" }]);

  const piModel: Model<"openai-completions"> = {
    id: "deepseek-flash",
    name: "DeepSeek Flash",
    api: "openai-completions",
    provider: "deepseek",
    baseUrl: "https://api.deepseek.com",
    reasoning: true,
    input: ["text"],
    cost: { input: 0.3, output: 0.5, cacheRead: 0.03, cacheWrite: 0 },
    contextWindow: 131_072,
    maxTokens: 32_768,
  };
  const wrapped = reliableProviderStreams(
    { stream: streamOpenAI, streamSimple: streamSimpleOpenAI },
    {
      timeoutMs: 45,
      idleTimeoutMs: 150,
      maxRetries: 0,
      fetcher: async () => {
        await delay(5);
        return makeTimedSseResponse([
          {
            waitMs: 20,
            data: 'data: {"id":"cmpl-1","model":"deepseek-flash","choices":[{"index":0,"delta":{"reasoning_content":"Pi "}}]}\n\n',
          },
          {
            waitMs: 20,
            data: 'data: {"id":"cmpl-1","model":"deepseek-flash","choices":[{"index":0,"delta":{"reasoning_content":"thought"}}]}\n\n',
          },
          {
            waitMs: 20,
            data: 'data: {"id":"cmpl-1","model":"deepseek-flash","choices":[{"index":0,"delta":{"content":"Pi ok"},"finish_reason":"stop"}]}\n\n',
          },
          { waitMs: 5, data: "data: [DONE]\n\n" },
        ]);
      },
    },
  );
  const piResult = await wrapped
    .streamSimple(piModel, normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }] }), {
      apiKey: "sk-pi",
      reasoning: "high",
    })
    .result();
  expect(piResult.stopReason).toBe("stop");
  expect(piResult.content).toEqual([
    { type: "thinking", thinking: "Pi thought", thinkingSignature: "reasoning_content" },
    { type: "text", text: "Pi ok" },
  ]);
});

test("stalled initial headers past timeoutMs and silent SSE body past idleTimeoutMs abort cleanly", async () => {
  await expect(
    callOpenAiCompatible({
      providerLabel: "DeepSeek",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
      key: "sk-test",
      timeoutMs: 35,
      req: {
        messages: [{ role: "user", content: "Stall before headers" }],
        idleTimeoutMs: 200,
      },
      fetcher: async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason ?? new Error("aborted"));
          });
        }),
    }),
  ).rejects.toMatchObject({
    name: "ProviderError",
    status: 0,
    message: expect.stringContaining(MODEL_STREAM_HEADER_TIMEOUT_MESSAGE),
  } satisfies Partial<ProviderError>);

  await expect(
    callOpenAiCompatible({
      providerLabel: "DeepSeek",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
      key: "sk-test",
      timeoutMs: 200,
      req: {
        messages: [{ role: "user", content: "Go silent mid-stream" }],
        idleTimeoutMs: 40,
        onDelta: () => {},
      },
      fetcher: async () => {
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode('data: {"model":"deepseek-flash","choices":[{"delta":{"content":"first"}}]}\n\n'));
            await delay(120);
            try {
              controller.close();
            } catch {}
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    }),
  ).rejects.toMatchObject({
    name: "ProviderError",
    status: 0,
    message: expect.stringContaining(MODEL_STREAM_IDLE_TIMEOUT_MESSAGE),
  } satisfies Partial<ProviderError>);
});

test("Node built-in undici dispatcher disables default 5m timers while custom test fetcher receives clean RequestInit", async () => {
  expect(MODEL_STREAM_AGENT_TIMEOUTS).toEqual({
    headersTimeout: 0,
    bodyTimeout: 0,
    allowH2: false,
  });
  const dispatcher = createNodeModelStreamDispatcher();
  expect(dispatcher).toBeDefined();
  await dispatcher?.close?.();

  expect(isNodeFetch(globalThis.fetch)).toBe(true);
  let capturedInit: RequestInit | undefined;
  const fakeFetcher: typeof fetch = async (_url, init) => {
    capturedInit = init;
    return new Response(
      JSON.stringify({
        model: "deepseek-flash",
        choices: [{ message: { content: "clean" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  expect(isNodeFetch(fakeFetcher)).toBe(false);
  await callOpenAiCompatible({
    providerLabel: "DeepSeek",
    providerId: "deepseek",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    key: "sk-test",
    timeoutMs: 1_000,
    req: { messages: [{ role: "user", content: "Check init" }] },
    fetcher: fakeFetcher,
  });
  expect(capturedInit).toBeDefined();
  expect("dispatcher" in (capturedInit ?? {})).toBe(false);
});

test("DeepSeek metadata defines thinkingLevelMap and resolveCompletionMaxTokens allocates 32768 for reasoning", () => {
  for (const model of ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-pro"]) {
    const meta = modelMetadata({ provider: "deepseek", model });
    expect(meta.thinkingLevelMap).toEqual({ off: "low", high: "high" });
    expect(chatParameters({ provider: "deepseek", model }, { think: true })).toEqual({
      thinking: { type: "enabled" },
      reasoning_effort: "high",
    });
  }
  expect(REASONING_MODEL_MAX_TOKENS).toBe(32_768);
  expect(resolveCompletionMaxTokens(32_768, undefined, undefined, true, 131_072)).toBe(32_768);
});

test("reliableProviderStreams adapts non-SSE Anthropic JSON proxy responses with thinking, redacted_thinking, text, and tool_use", async () => {
  const anthropicModel: Model<"anthropic-messages"> = {
    id: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    api: "anthropic-messages",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    reasoning: true,
    input: ["text"],
    cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    contextWindow: 200_000,
    maxTokens: 32_768,
    compat: { supportsMessageThreads: false },
  };
  const wrapped = reliableProviderStreams(
    { stream: streamAnthropic, streamSimple: streamSimpleAnthropic },
    {
      timeoutMs: 100,
      idleTimeoutMs: 200,
      maxRetries: 0,
      fetcher: async () =>
        new Response(
          JSON.stringify({
            id: "msg_json_proxy_1",
            type: "message",
            model: "claude-sonnet-4-6",
            stop_reason: "tool_use",
            usage: { input_tokens: 25, output_tokens: 18 },
            content: [
              { type: "thinking", thinking: "Plan search", signature: "sig_proxy_1" },
              { type: "redacted_thinking", data: "enc_proxy_redacted" },
              { type: "text", text: "Searching archive." },
              { type: "tool_use", id: "toolu_1", name: "lookup", input: { q: "zuzalu" } },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    },
  );
  const msg = await wrapped
    .streamSimple(
      anthropicModel,
      normalizeContext({
        tools: [{ name: "lookup", description: "Lookup", parameters: { type: "object", properties: { q: { type: "string" } } } }],
        messages: [{ role: "user", content: "Find zuzalu", timestamp: 1 }],
      }),
      { apiKey: "sk-ant-proxy", reasoning: "high" },
    )
    .result();

  expect(msg.stopReason).toBe("toolUse");
  expect(msg.responseId).toBe("msg_json_proxy_1");
  expect(msg.content).toEqual([
    { type: "thinking", thinking: "Plan search", thinkingSignature: "sig_proxy_1" },
    { type: "thinking", thinking: "[Reasoning redacted]", thinkingSignature: "enc_proxy_redacted", redacted: true },
    { type: "text", text: "Searching archive." },
    { type: "toolCall", id: "toolu_1", name: "lookup", arguments: { q: "zuzalu" } },
  ]);
});
