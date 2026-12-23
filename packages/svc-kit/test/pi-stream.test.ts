import { setTimeout as delay } from "node:timers/promises";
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

test("active SSE streams running longer than header timeoutMs succeed without status=0 abort in OpenAI and Anthropic", async () => {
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

test("the native Anthropic reader still distinguishes a silent transport from an invalid reply", async () => {
  let cancelled = false;
  await expect(
    callAnthropic({
      baseUrl: "https://example.invalid",
      model: "claude-sonnet-4-6",
      key: "demo",
      timeoutMs: 1_000,
      req: { messages: [{ role: "user", content: "Hello" }], idleTimeoutMs: 40, onPiAiEvent: () => {} },
      fetcher: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(": ping\r\n\r\n"));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    }),
  ).rejects.toMatchObject({ status: 0, said: MODEL_STREAM_IDLE_TIMEOUT_MESSAGE });
  expect(cancelled).toBe(true);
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

test("callAnthropic adapts non-SSE Anthropic JSON proxy responses with thinking, redacted_thinking, text, and tool_use", async () => {
  const seenEvents: string[] = [];
  const answer = await callAnthropic({
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-6",
    key: "sk-ant-proxy",
    timeoutMs: 100,
    idleTimeoutMs: 200,
    req: {
      messages: [{ role: "user", content: "Find zuzalu" }],
      tools: [{ type: "function", function: { name: "lookup", description: "Lookup", parameters: { type: "object" } } }],
      think: true,
      onPiAiEvent: (ev) => seenEvents.push(ev.type),
    },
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
  });

  expect(answer.text).toBe("Searching archive.");
  expect(answer.thinking).toEqual([
    { type: "thinking", thinking: "Plan search", thinkingSignature: "sig_proxy_1" },
    { type: "thinking", thinking: "", thinkingSignature: "enc_proxy_redacted", redacted: true },
  ]);
  expect(answer.calls).toEqual([{ id: "toolu_1", type: "function", function: { name: "lookup", arguments: '{"q":"zuzalu"}' } }]);
  expect(seenEvents).toEqual([
    "start",
    "thinking_start",
    "thinking_delta",
    "thinking_end",
    "thinking_start",
    "thinking_end",
    "text_start",
    "text_delta",
    "text_end",
    "toolcall_start",
    "toolcall_delta",
    "toolcall_end",
    "done",
  ]);
});

test("a proxy can split empty heartbeats and the last [DONE] across transport reads", async () => {
  const chunks = [
    "da",
    `ta: ${" ".repeat(32)}`,
    "\r\n\r\n",
    "da",
    'ta: \r\n\r\ndata: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: ',
    "\n\ndata: [DO",
    "NE]\n\n",
  ];
  const answer = await callOpenAiCompatible({
    providerId: "openrouter",
    providerLabel: "OpenRouter",
    baseUrl: "https://example.invalid",
    model: "openai/gpt-5.4",
    key: "demo",
    timeoutMs: 1_000,
    req: { messages: [{ role: "user", content: "Hello" }], liveDraft: true, onDelta: () => {} },
    fetcher: async () => makeTimedSseResponse(chunks.map((data) => ({ waitMs: 0, data }))),
  });
  expect(answer.text).toBe("ok");
});

test("an error split across transport reads keeps its upstream status", async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n\ndata: {"err',
    'or":{"code":429,',
    '"message":"busy"}}\n\ndata: {"error":null}\n\n',
  ];
  await expect(
    callOpenAiCompatible({
      providerId: "openrouter",
      providerLabel: "OpenRouter",
      baseUrl: "https://example.invalid",
      model: "openai/gpt-5.4",
      key: "demo",
      timeoutMs: 1_000,
      req: { messages: [{ role: "user", content: "Hello" }], onPiAiEvent: () => {} },
      fetcher: async () => makeTimedSseResponse(chunks.map((data) => ({ waitMs: 0, data }))),
    }),
  ).rejects.toMatchObject({ status: 429, said: "busy" });
});

test("failure of a draft consumer releases an idle upstream stream", async () => {
  let ended = false;
  await expect(
    callOpenAiCompatible({
      providerId: "openai",
      providerLabel: "OpenAI",
      baseUrl: "https://example.invalid",
      model: "gpt-5.4",
      key: "demo",
      timeoutMs: 1000,
      req: {
        messages: [{ role: "user", content: "Hello" }],
        liveDraft: true,
        onDelta: () => {
          throw new Error("closed");
        },
      },
      fetcher: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'));
            },
            cancel() {
              ended = true;
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    }),
  ).rejects.toMatchObject({ word: "busy" });
  expect(ended).toBe(true);
});

test("event-level idle watchdog aborts comment-only keep-alive SSE streams emitting zero model events", async () => {
  let openAiCancelled = false;
  const makeKeepAliveOnlyResponse = (onCancel: () => void) => {
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(": keep-alive\n\n"));
        timer = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(": keep-alive\n\n"));
          } catch {
            clearInterval(timer);
          }
        }, 10);
        timer.unref?.();
      },
      cancel() {
        clearInterval(timer);
        onCancel();
      },
    });
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };

  await expect(
    callOpenAiCompatible({
      providerLabel: "DeepSeek",
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
      key: "sk-test",
      timeoutMs: 500,
      req: {
        messages: [{ role: "user", content: "Stream only SSE comments" }],
        idleTimeoutMs: 45,
      },
      fetcher: async () =>
        makeKeepAliveOnlyResponse(() => {
          openAiCancelled = true;
        }),
    }),
  ).rejects.toMatchObject({
    name: "ProviderError",
    status: 0,
    said: MODEL_STREAM_IDLE_TIMEOUT_MESSAGE,
  } satisfies Partial<ProviderError>);
  expect(openAiCancelled).toBe(true);

  let anthropicCancelled = false;
  await expect(
    callAnthropic({
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-6",
      key: "sk-ant",
      timeoutMs: 500,
      req: {
        messages: [{ role: "user", content: "Stream only SSE comments" }],
        idleTimeoutMs: 45,
      },
      fetcher: async () =>
        makeKeepAliveOnlyResponse(() => {
          anthropicCancelled = true;
        }),
    }),
  ).rejects.toMatchObject({
    name: "ProviderError",
    status: 0,
    said: MODEL_STREAM_IDLE_TIMEOUT_MESSAGE,
  } satisfies Partial<ProviderError>);
  expect(anthropicCancelled).toBe(true);
});
