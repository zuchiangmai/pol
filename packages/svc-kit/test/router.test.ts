import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, test } from "vitest";
import {
  AI_CAPABILITY_PROFILES,
  AI_QUERYABLE_PLUGINS,
  AI_SUB_CAPABILITIES,
  type AiSlot,
  CityServiceHub,
  callAnthropic,
  callOpenAiCompatible,
  canonicalProviderId,
  defaultCityRoutes,
  type ModelTarget,
  meterChat,
  modelMetadata,
  narrowAiCapabilityUses,
  PROVIDER_CATALOG,
  ProviderError,
  parseCityRoutes,
  type RoutedToolCallDelta,
  resolveAiCapabilityProfile,
  resolveAiChain,
  resolveArtChain,
  resolveSttChain,
} from "../src/index.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-svc-hub-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe("Provider catalog & Hermes auto-chain routing", () => {
  test("canonicalProviderId normalizes legacy service and echo key names", () => {
    expect(canonicalProviderId("ai")).toBe("deepseek");
    expect(canonicalProviderId("stt")).toBe("soniox");
    expect(canonicalProviderId("farcaster")).toBe("neynar");
    expect(canonicalProviderId("farcaster.apiKey")).toBe("neynar");
    expect(canonicalProviderId("echo.neynar")).toBe("neynar");
    expect(canonicalProviderId("echo.brave")).toBe("brave");
    expect(canonicalProviderId("echo.ai")).toBe("deepseek");
    expect(canonicalProviderId("openrouter")).toBe("openrouter");
  });

  test("auto-chain lights up AI, Art, and Echo when only OpenRouter key is configured", () => {
    const routes = defaultCityRoutes();
    const hasKey = (p: string) => p === "openrouter";

    const mainChain = resolveAiChain(routes, "main", hasKey);
    expect(mainChain.length).toBeGreaterThan(0);
    expect(mainChain[0]).toEqual({ provider: "openrouter", model: "google/gemini-4-neon", zdr: true });

    const fastChain = resolveAiChain(routes, "fast", hasKey);
    expect(fastChain[0]?.provider).toBe("openrouter");

    const visionChain = resolveAiChain(routes, "vision", hasKey);
    expect(visionChain[0]?.provider).toBe("openrouter");

    const artChain = resolveArtChain(routes, hasKey);
    expect(artChain).toEqual([{ provider: "openrouter", model: "openai/gpt-image-2.5-sunburst" }]);
  });

  test("built-in suggestions have current defaults and provider-specific prices, limits and input types", () => {
    const retired = new Set(["deepseek-chat", "deepseek-reasoner", "stt-async-v5", "llama-3.1-8b-instant", "llama-3.3-70b-versatile"]);
    for (const { id: provider, models } of PROVIDER_CATALOG) {
      for (const [purpose, list] of Object.entries(models ?? {})) {
        expect(new Set(list).size).toBe(list.length);
        for (const model of list) {
          const name = model.split("/").at(-1) ?? model;
          expect(retired.has(name) || name.startsWith("gemini-2.5-"), model).toBe(false);
          if (purpose === "art" || purpose === "stt") continue;
          const info = modelMetadata({ provider, model });
          expect(info.cost, model).toBeDefined();
          expect(info.contextWindow, model).toBeGreaterThan(0);
          expect(info.maxTokens, model).toBeGreaterThan(0);
          if (purpose === "vision") expect(info.input, model).toContain("image");
        }
      }
    }
    const routes = defaultCityRoutes();
    expect(routes.stt).toEqual({ provider: "soniox", model: "stt-async-v6" });
    expect(resolveSttChain(routes, (id) => id === "soniox")).toEqual([routes.stt]);
    expect(resolveAiChain(routes, "vision", (id) => id === "deepseek")).toEqual([routes.ai.main]);
    expect(resolveAiChain(routes, "vision", (id) => id === "groq")).toEqual([]);
    expect(resolveAiChain(routes, "fast", (id) => id === "openrouter")[0]?.model).toBe("google/gemini-4-hydrogen");
    expect(modelMetadata({ provider: "openrouter", model: "google/gemini-2.5-pro" }).cost).toBeDefined();
  });

  test("long-context prices keep the provider's threshold", () => {
    const haiku = { provider: "anthropic", model: "claude-haiku-5-5" };
    const astra = { provider: "openai", model: "gpt-6.3-astra" };
    expect(modelMetadata(haiku, undefined, 100000).cost?.input).toBe(0.1);
    expect(modelMetadata(haiku, undefined, 100001).cost).toMatchObject({ input: 0.5, output: 2.5, cacheRead: 0.05 });
    expect(modelMetadata(astra, undefined, 272000).cost?.output).toBe(40);
    expect(modelMetadata(astra, undefined, 272001).cost).toMatchObject({ input: 16, output: 60, cacheRead: 0.8 });
  });

  test("image routing uses a supported OpenAI default and respects a saved choice", () => {
    const hasKey = (p: string) => p === "openai";
    const routes = defaultCityRoutes();
    const target = { provider: "openai", model: "gpt-image-2.5-sunburst" };
    expect(resolveArtChain(routes, hasKey)).toEqual([target]);
    expect(PROVIDER_CATALOG.find((p) => p.id === "openai")?.models?.art?.[0]).toBe(target.model);
    const art = { provider: "openai", model: "gpt-image-1" };
    expect(resolveArtChain({ ...routes, art }, hasKey)).toEqual([art, target]);
    const legacy = { provider: "openrouter", model: "google/gemini-2.5-flash-image" };
    expect(resolveArtChain({ ...routes, art: legacy }, () => true)).toEqual([legacy, routes.art, target]);
    const privateArt = { ...routes.art, zdr: true };
    expect(resolveArtChain({ ...routes, art: privateArt }, () => true)).toEqual([privateArt]);
    expect(resolveArtChain({ ...routes, art: privateArt }, hasKey)).toEqual([]);
  });

  test("vision slot skips text-only DeepSeek main target and falls through to multimodal provider", () => {
    const routes = defaultCityRoutes();
    const hasKey = (p: string) => p === "deepseek" || p === "gemini";
    const text = { provider: "deepseek", model: "deepseek-v4-pro" };
    const visionChain = resolveAiChain(
      { ...routes, ai: { main: text, fallbacks: [{ provider: "gemini", model: "gemini-4-neon" }] } },
      "vision",
      hasKey,
    );
    expect(visionChain.every((t) => t.provider !== "deepseek")).toBe(true);
    expect(visionChain[0]?.provider).toBe("gemini");
  });

  test("property: resolveAiChain never emits duplicate targets or unkeyed providers", () => {
    const ids = PROVIDER_CATALOG.map((p) => p.id);
    fc.assert(
      fc.property(fc.constantFrom("main" as const, "fast" as const, "vision" as const), fc.subarray(ids), (slot, enabledList) => {
        const enabled = new Set<string>(enabledList);
        const chain = resolveAiChain(defaultCityRoutes(), slot, (p) => enabled.has(p));
        const sigs = new Set<string>();
        for (const item of chain) {
          expect(enabled.has(item.provider)).toBe(true);
          const sig = `${item.provider}:${item.model}`;
          expect(sigs.has(sig)).toBe(false);
          sigs.add(sig);
        }
      }),
    );
  });

  test("resolveSttChain orders configured STT provider ahead of Whisper fallbacks", () => {
    const chain = resolveSttChain(defaultCityRoutes(), (p) => p === "groq" || p === "soniox");
    expect(chain.map((c) => c.provider)).toEqual(["soniox", "groq"]);
  });
});

describe("CityServiceHub unified vault & multi-provider failover", () => {
  test("unifies Neynar credential across Farcaster publishing and Echo discovery", async () => {
    const root = makeTempDir();
    const hub = new CityServiceHub({
      root,
      city: "did:zu:testcity",
      env: {},
    });

    await hub.setCredentials("neynar", { key: "neynar-secret-1" });
    expect(hub.keyOf("neynar")).toBe("neynar-secret-1");
    expect(hub.keyStore.read("farcaster.apiKey")).toBe("neynar-secret-1");
    expect(hub.keyStore.read("echo.neynar")).toBe("neynar-secret-1");

    const snap = hub.providerSnapshot("neynar");
    expect(snap.status).toBe("unknown");
    expect(snap.from).toBe("city");
    expect(snap.powers).toEqual(["social", "echo"]);
  });

  test("default routes never silently cross-bill OpenRouter when DeepSeek is keyed and fails", async () => {
    const root = makeTempDir();
    const calls: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("api.deepseek.com/chat/completions")) {
        return new Response(JSON.stringify({ error: { message: "Insufficient Balance" } }), { status: 402 });
      }
      if (url.includes("api.deepseek.com/user/balance")) {
        return new Response(JSON.stringify({ is_available: false, balance_infos: [{ total_balance: "0.00", currency: "CNY" }] }), {
          status: 200,
        });
      }
      return new Response("{}", { status: 200 });
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:zuchiangmai",
      env: {
        DEEPSEEK_API_KEY: "ds-host-key",
        OPENROUTER_API_KEY: "or-badge-key",
      },
      fetcher: fakeFetch,
    });

    expect(hub.aiChain("main")).toEqual([{ provider: "deepseek", model: "deepseek-flash" }]);
    await expect(hub.chat({ messages: [{ role: "user", content: "Summarize" }] })).rejects.toThrow();
    expect(hub.providerSnapshot("deepseek").status).toBe("empty");
    expect(hub.hasUsableKey("deepseek")).toBe(false);
    expect(hub.hasConfiguredKey("deepseek")).toBe(true);
    expect(hub.aiChain("main")).toEqual([]);
    await expect(hub.chat({ messages: [{ role: "user", content: "Retry" }] })).rejects.toMatchObject({
      message: expect.stringMatching(/no balance/i),
      issue: { kind: "provider", status: 402 },
    });
    expect(calls.some((u) => u.includes("openrouter.ai"))).toBe(false);
  });

  test("fails over from exhausted primary provider (402) when coordinator explicitly configures a fallback", async () => {
    const root = makeTempDir();
    const calls: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("api.deepseek.com/chat/completions")) {
        return new Response(JSON.stringify({ error: { message: "Insufficient Balance" } }), { status: 402 });
      }
      if (url.includes("openrouter.ai/api/v1/chat/completions")) {
        return new Response(
          JSON.stringify({
            model: "anthropic/claude-sonnet-4.6",
            choices: [{ message: { content: "fallback succeeded" }, finish_reason: "stop" }],
            usage: { total_tokens: 42 },
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:testcity",
      env: {
        DEEPSEEK_API_KEY: "ds-host-key",
        OPENROUTER_API_KEY: "or-host-key",
      },
      fetcher: fakeFetch,
    });
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "deepseek", model: "deepseek-flash" },
        fallbacks: [{ provider: "openrouter", model: "anthropic/claude-sonnet-4.6", zdr: true }],
      },
    });

    const answer = await hub.chat({
      messages: [{ role: "user", content: "Summarize event" }],
    });

    expect(answer.text).toBe("fallback succeeded");
    expect(answer.provider).toBe("OpenRouter");
    expect(hub.providerSnapshot("deepseek").status).toBe("empty");
    expect(hub.providerSnapshot("openrouter").status).toBe("ok");
    expect(hub.aiChain("main")).toEqual([{ provider: "openrouter", model: "anthropic/claude-sonnet-4.6", zdr: true }]);
  });

  test("startProbes populates startup balances for configured providers and re-probes topped-up empty keys", async () => {
    const root = makeTempDir();
    let dsAvailable = false;
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("api.deepseek.com/user/balance")) {
        return new Response(
          JSON.stringify({
            is_available: dsAvailable,
            balance_infos: [{ total_balance: dsAvailable ? "68.69" : "0.00", currency: "CNY" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("openrouter.ai/api/v1/key")) {
        return new Response(JSON.stringify({ data: { limit_remaining: 1.994392 } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:zuchiangmai",
      probeMs: 60_000,
      env: {
        DEEPSEEK_API_KEY: "ds-host-key",
        OPENROUTER_API_KEY: "or-badge-key",
      },
      fetcher: fakeFetch,
    });

    const stop = hub.startProbes();
    try {
      await new Promise((r) => setTimeout(r, 30));
      expect(hub.providerSnapshot("deepseek")).toMatchObject({ status: "empty", balance: "0.00", currency: "CNY" });
      expect(hub.providerSnapshot("openrouter")).toMatchObject({ status: "ok", balance: "1.994392", currency: "USD" });
      expect(hub.hasUsableKey("deepseek")).toBe(false);

      dsAvailable = true;
      await hub.probe();
      expect(hub.providerSnapshot("deepseek")).toMatchObject({ status: "ok", balance: "68.69", currency: "CNY" });
      expect(hub.hasUsableKey("deepseek")).toBe(true);
    } finally {
      stop();
    }
  });

  test("sends DeepSeek user_id and retries with reasoning_effort fallback when thinking is rejected with 400", async () => {
    const root = makeTempDir();
    const bodies: Array<Record<string, unknown>> = [];
    const fakeFetch: typeof fetch = async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bodies.push(parsed);
      if (bodies.length === 1) {
        return new Response(JSON.stringify({ error: { message: "unknown field thinking" } }), { status: 400 });
      }
      return new Response(
        JSON.stringify({
          model: "deepseek-flash",
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          usage: { total_tokens: 10 },
        }),
        { status: 200 },
      );
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:testcity",
      env: { DEEPSEEK_API_KEY: "ds-key" },
      fetcher: fakeFetch,
    });

    const ans = await hub.chat({ messages: [{ role: "user", content: "hi" }], user: "anon-hash-1" });
    expect(ans.text).toBe("ok");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.user_id).toBe("anon-hash-1");
    expect(bodies[0]?.user).toBeUndefined();
    expect(bodies[0]?.thinking).toEqual({ type: "disabled" });
    expect(bodies[1]?.user_id).toBe("anon-hash-1");
    expect(bodies[1]?.thinking).toBeUndefined();
    expect(bodies[1]?.reasoning_effort).toBe("low");
  });

  test("supports custom OpenAI-compatible endpoints persisted in routes without exposing raw keys", async () => {
    const root = makeTempDir();
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://gateway.example/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "qwen-max" }] }), { status: 200 });
      }
      if (url === "https://gateway.example/v1/chat/completions") {
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer custom-secret");
        return new Response(
          JSON.stringify({
            model: "qwen-max",
            choices: [{ message: { content: "custom ok" }, finish_reason: "stop" }],
            usage: { total_tokens: 15 },
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const hub = new CityServiceHub({ root, city: "did:zu:testcity", env: {}, fetcher: fakeFetch });
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "custom:gw", model: "qwen-max" },
        fallbacks: [],
      },
      customProviders: [{ id: "gw", label: "Self Gateway", baseUrl: "https://gateway.example/v1", models: ["qwen-max"] }],
    });

    const snap = await hub.setCredentials("custom:gw", { key: "custom-secret" });
    expect(snap.status).toBe("ok");
    expect(snap.custom).toBe(true);
    expect(JSON.stringify(snap)).not.toContain("custom-secret");

    const out = await hub.chat({ messages: [{ role: "user", content: "ping" }] });
    expect(out.text).toBe("custom ok");
    expect(out.provider).toBe("Self Gateway");
  });

  test("Instagram marks configured with Unified login configId reusing Facebook Meta app credentials", async () => {
    const root = makeTempDir();
    const hub = new CityServiceHub({ root, city: "did:zu:testcity", env: {} });

    expect(hub.providerSnapshot("ins").status).toBe("missing");
    await hub.setCredentials("ins", { configId: "cfg-ig-99" });
    expect(hub.providerSnapshot("ins").status).toBe("missing");

    await hub.setCredentials("fb", { appId: "fb-app-1", appSecret: "fb-sec-1" });
    expect(hub.providerSnapshot("ins").status).toBe("ok");
    expect(hub.hasConfiguredKey("ins")).toBe(true);

    await hub.setCredentials("ins", { appId: "ins-only-id" });
    expect(hub.providerSnapshot("ins").status).toBe("missing");

    await hub.setCredentials("ins", { appSecret: "ins-only-secret" });
    expect(hub.providerSnapshot("ins").status).toBe("ok");

    await hub.setCredentials("ins", { configId: "", appId: "", appSecret: "" });
    expect(hub.providerSnapshot("ins").status).toBe("ok");
    expect(hub.hasConfiguredKey("ins")).toBe(true);
  });

  test("exe.xyz sandbox credential stores under exe key and probes POST /exec", async () => {
    const root = makeTempDir();
    let seenAuth = "";
    let seenBody = "";
    let nextStatus = 200;
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://exe.dev/exec") {
        seenAuth = new Headers(init?.headers).get("authorization") ?? "";
        seenBody = typeof init?.body === "string" ? init.body : "";
        return new Response("vm-list\n", { status: nextStatus });
      }
      return new Response("not found", { status: 404 });
    };

    const hub = new CityServiceHub({ root, city: "did:zu:testcity", env: {}, fetcher: fakeFetch });
    expect(hub.providerSnapshot("exe").status).toBe("missing");

    writeFileSync(join(root, "exe-agent.token"), "exe1_disk_token\n", { mode: 0o600 });
    hub.reloadKeys();
    const diskSnap = hub.providerSnapshot("exe");
    expect(diskSnap.from).toBe("host");
    expect(diskSnap.fields[0]?.set).toBe(true);
    expect(hub.keyOf("exe")).toBe("exe1_disk_token");

    const okSnap = await hub.setCredentials("exe", { key: "exe1_embassy_token" });
    expect(okSnap.status).toBe("ok");
    expect(okSnap.from).toBe("city");
    expect(okSnap.powers).toEqual(["agent"]);
    expect(hub.keyStore.read("exe")).toBe("exe1_embassy_token");
    expect(seenAuth).toBe("Bearer exe1_embassy_token");
    expect(seenBody).toBe("ls");

    nextStatus = 401;
    const badSnap = await hub.setCredentials("exe", { key: "exe1_bad_token" });
    expect(badSnap.status).toBe("invalid");
  });

  test("DeepSeek balance probe selects funded CNY bucket when USD is listed first at 0.00", async () => {
    const root = makeTempDir();
    const fakeFetch: typeof fetch = async (input) => {
      if (String(input).includes("api.deepseek.com/user/balance")) {
        return new Response(
          JSON.stringify({
            is_available: true,
            balance_infos: [
              { currency: "USD", total_balance: "0.00", granted_balance: "0.00", topped_up_balance: "0.00" },
              { currency: "CNY", total_balance: "284.11", granted_balance: "0.00", topped_up_balance: "284.11" },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:zuchiangmai",
      env: { DEEPSEEK_API_KEY: "ds-cny-key" },
      fetcher: fakeFetch,
    });
    await hub.probe("deepseek");
    expect(hub.providerSnapshot("deepseek")).toMatchObject({
      status: "ok",
      balance: "284.11",
      currency: "CNY",
    });
  });
});

function sseResponse(chunks: readonly (string | Uint8Array)[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of chunks) {
        controller.enqueue(typeof piece === "string" ? encoder.encode(piece) : piece);
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

describe("Upstream LLM SSE streaming & web sub-capability profiles", () => {
  test("OpenAI-compatible SSE streams UTF-8 deltas live, assembles chunked tool_calls, and estimates tokens when usage is omitted", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const deltas: string[] = [];
    const utf8Greeting = new TextEncoder().encode('data: {"model":"deepseek-chat","choices":[{"delta":{"content":"你好，祖城"}}]}\n\n');
    const splitAt = utf8Greeting.length - 9;

    const fakeFetch: typeof fetch = async (_input, init) => {
      seenBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return sseResponse([
        ": keep-alive\n\n",
        utf8Greeting.subarray(0, splitAt),
        utf8Greeting.subarray(splitAt),
        'data: {"choices":[{"delta":{"content":"！"}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_web_1","type":"function","function":{"name":"search_web","arguments":"{\\"q\\":"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"zuzalu\\"}"}},{"index":1,"id":"call_read_2","type":"function","function":{"name":"read_page","arguments":"{\\"url\\":\\"https://zuzalu.city\\"}"}}]},"finish_reason":"length"}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    };

    const result = await callOpenAiCompatible({
      providerLabel: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openai/gpt-5.4",
      key: "or-key",
      timeoutMs: 10_000,
      fetcher: fakeFetch,
      req: {
        messages: [{ role: "user", content: "Search Zuzalu" }],
        onDelta: (d) => deltas.push(d),
      },
    });

    expect(seenBodies[0]?.stream).toBe(true);
    expect(deltas).toEqual(["你好，祖城", "！"]);
    expect(result.text).toBe("你好，祖城！");
    expect(result.model).toBe("deepseek-chat");
    expect(result.cut).toBe(true);
    expect(result.tokens).toBeGreaterThanOrEqual(1);
    expect(result.usage?.estimated).toBe(true);
    expect(result.calls).toEqual([
      {
        id: "call_web_1",
        type: "function",
        function: { name: "search_web", arguments: '{"q":"zuzalu"}' },
      },
      {
        id: "call_read_2",
        type: "function",
        function: { name: "read_page", arguments: '{"url":"https://zuzalu.city"}' },
      },
    ]);
  });

  test("OpenAI-compatible streaming captures final chunk usage.total_tokens and falls back to JSON when proxy answers application/json", async () => {
    const sseDeltas: string[] = [];
    let streamOptions: unknown;
    const sseRes = await callOpenAiCompatible({
      providerLabel: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5.4-mini",
      key: "oa-key",
      timeoutMs: 10_000,
      fetcher: async (_input, init) => {
        streamOptions = JSON.parse(String(init?.body)).stream_options;
        return sseResponse([
          'data: {"model":"gpt-5.4-mini-2026-03-17","choices":[{"delta":{"content":"Part A "}}]}\r\n\r\n',
          'data: {"choices":[{"delta":{"content":"Part B"},"finish_reason":"stop"}]}\r\n\r\n',
          'data: {"choices":[],"usage":{"prompt_tokens":30,"completion_tokens":12,"total_tokens":42}}\r\n\r\n',
          "data: [DONE]\r\n\r\n",
        ]);
      },
      req: {
        messages: [{ role: "user", content: "Hello" }],
        onDelta: (d) => sseDeltas.push(d),
      },
    });
    expect(streamOptions).toEqual({ include_usage: true });
    expect(sseDeltas).toEqual(["Part A ", "Part B"]);
    expect(sseRes).toEqual({
      text: "Part A Part B",
      provider: "OpenAI",
      model: "gpt-5.4-mini-2026-03-17",
      tokens: 42,
      usage: {
        inputTokens: 30,
        outputTokens: 12,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        estimated: false,
        costMicros: 77,
        costSource: "catalog",
      },
      cut: false,
    });

    const jsonDeltas: string[] = [];
    const jsonFallback = await callOpenAiCompatible({
      providerLabel: "Self Gateway",
      baseUrl: "https://gw.example/v1",
      model: "qwen-plus",
      key: "gw-key",
      timeoutMs: 10_000,
      fetcher: async () =>
        new Response(
          JSON.stringify({
            model: "qwen-plus",
            choices: [{ message: { content: "Non-stream proxy response" }, finish_reason: "stop" }],
            usage: { total_tokens: 19 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      req: {
        messages: [{ role: "user", content: "Ping" }],
        onDelta: (d) => jsonDeltas.push(d),
      },
    });
    expect(jsonDeltas).toEqual(["Non-stream proxy response"]);
    expect(jsonFallback.text).toBe("Non-stream proxy response");
    expect(jsonFallback.tokens).toBe(19);
    expect(jsonFallback.usage?.estimated).toBe(true);
    expect(jsonFallback.usage?.costMicros).toBeUndefined();
  });

  test("Anthropic SSE streams text_delta live, assembles input_json_delta tool_use blocks, and falls back cleanly on application/json", async () => {
    const root = makeTempDir();
    const seenBodies: Array<Record<string, unknown>> = [];
    let returnJson = false;

    const fakeFetch: typeof fetch = async (_input, init) => {
      seenBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      if (returnJson) {
        return new Response(
          JSON.stringify({
            model: "claude-sonnet-4-6",
            stop_reason: "end_turn",
            usage: { input_tokens: 15, output_tokens: 5 },
            content: [{ type: "text", text: "Anthropic JSON fallback" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-opus-4-6","usage":{"input_tokens":110,"output_tokens":1,"cache_read_input_tokens":20,"cache_creation_input_tokens":4}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Checking "}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"sources."}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_web_9","name":"read_public_web","input":{}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"url\\":\\"https://"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"zuzalu.city/archive\\"}"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":64}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:testcity",
      env: { ANTHROPIC_API_KEY: "ant-key" },
      fetcher: fakeFetch,
    });
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "anthropic", model: "claude-opus-4-6" },
        fallbacks: [],
      },
    });

    const deltas: string[] = [];
    const streamed = await hub.chat({
      messages: [{ role: "user", content: "Read Zuzalu archive" }],
      tools: [
        {
          type: "function",
          function: {
            name: "read_public_web",
            parameters: { type: "object", properties: { url: { type: "string" } } },
          },
        },
      ],
      onDelta: (d) => deltas.push(d),
    });

    expect(seenBodies[0]?.stream).toBe(true);
    expect(deltas).toEqual(["Checking ", "sources."]);
    expect(streamed).toEqual({
      text: "Checking sources.",
      calls: [
        {
          id: "toolu_web_9",
          type: "function",
          function: {
            name: "read_public_web",
            arguments: '{"url":"https://zuzalu.city/archive"}',
          },
        },
      ],
      provider: "Anthropic",
      model: "claude-opus-4-6",
      tokens: 198,
      usage: {
        inputTokens: 134,
        outputTokens: 64,
        cacheReadTokens: 20,
        cacheWriteTokens: 4,
        estimated: false,
        costMicros: 2185,
        costSource: "catalog",
      },
      cut: true,
    });

    returnJson = true;
    const jsonDeltas: string[] = [];
    const fallbackAns = await hub.chat({
      messages: [{ role: "user", content: "Fallback test" }],
      onDelta: (d) => jsonDeltas.push(d),
    });
    expect(jsonDeltas).toEqual(["Anthropic JSON fallback"]);
    expect(fallbackAns.text).toBe("Anthropic JSON fallback");
    expect(fallbackAns.tokens).toBe(20);
    expect(fallbackAns.usage).toMatchObject({ inputTokens: 15, outputTokens: 5, costMicros: 120, costSource: "catalog" });
    expect(fallbackAns.cut).toBe(false);
  });

  test("web sub-capability defaults on for writing/assistant/curation, ceiling-only for operations, and narrows monotonically", () => {
    expect(AI_SUB_CAPABILITIES).toContain("web");

    for (const id of ["writing", "assistant", "curation"] as const) {
      expect(AI_CAPABILITY_PROFILES[id].defaultUses.capabilities).toContain("web");
      expect(AI_CAPABILITY_PROFILES[id].defaultUses.maxCapabilities).toContain("web");
    }
    expect(AI_CAPABILITY_PROFILES.operations.defaultUses.capabilities).not.toContain("web");
    expect(AI_CAPABILITY_PROFILES.operations.defaultUses.maxCapabilities).toContain("web");

    const defaultOps = resolveAiCapabilityProfile(defaultCityRoutes(), "operations", () => true);
    expect(defaultOps.capabilities).toEqual(["records", "blobs"]);
    expect(narrowAiCapabilityUses(defaultOps, ["records", "web"]).capabilities).toEqual(["records"]);

    const optedInOps = resolveAiCapabilityProfile(
      {
        ...defaultCityRoutes(),
        profiles: {
          operations: {
            capabilities: ["records", "web", "art"],
          },
        },
      },
      "operations",
      () => true,
    );
    expect(optedInOps.capabilities).toEqual(["records", "web"]);
    expect(narrowAiCapabilityUses(optedInOps, ["WEB"]).capabilities).toEqual(["web"]);
  });
});

describe("Routed model usage", () => {
  test("routes by provider as well as model, without guessing a custom endpoint's limits or prices", () => {
    const main = defaultCityRoutes().ai.main;
    expect(modelMetadata(main)).toMatchObject({ contextWindow: 1_000_000, maxTokens: 393_216, reasoning: true, input: ["text", "image"] });
    expect(modelMetadata({ provider: "custom:proxy", model: main.model })).toEqual({});
    expect(modelMetadata({ provider: "deepseek", model: "unknown" })).toEqual({});
    expect(modelMetadata({ provider: "openai", model: "gpt-4.1-mini" })).toMatchObject({ reasoning: false, maxTokens: 32_768 });
  });

  test("DeepSeek cache hits are included in input, with off-peak and peak USD estimates", async () => {
    const call = async (created: number) =>
      callOpenAiCompatible({
        providerLabel: "DeepSeek",
        model: "deepseek-flash",
        baseUrl: "https://api.deepseek.com",
        key: "",
        timeoutMs: 1000,
        req: { messages: [{ role: "user", content: "ping" }] },
        fetcher: async () =>
          Response.json({
            created,
            choices: [{ message: { content: "pong" } }],
            usage: { prompt_tokens: 2000, prompt_cache_hit_tokens: 1000, prompt_cache_miss_tokens: 1000, completion_tokens: 100 },
          }),
      });
    const weekend = await call(Date.UTC(2026, 11, 12, 2) / 1000);
    expect(weekend.tokens).toBe(2100);
    expect(weekend.usage).toEqual({
      inputTokens: 2000,
      outputTokens: 100,
      cacheReadTokens: 1000,
      cacheWriteTokens: 0,
      estimated: false,
      costMicros: 213,
      costSource: "catalog",
    });
    expect((await call(Date.UTC(2026, 11, 11, 2) / 1000)).usage?.costMicros).toBe(426);
  });

  test.each([0, 0.0034])("OpenRouter cost %d beats catalog estimates and cached prompt details survive SSE", async (cost) => {
    const usage = { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 31, cache_write_tokens: 9 }, cost };
    const result = await callOpenAiCompatible({
      providerLabel: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openai/gpt-5.4",
      key: "",
      timeoutMs: 1000,
      req: { messages: [{ role: "user", content: "ping" }], onDelta: () => {} },
      fetcher: async () =>
        new Response(`data: ${JSON.stringify({ usage, choices: [] })}\n\ndata: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        }),
    });
    expect(result.tokens).toBe(107);
    expect(result.usage).toEqual({
      inputTokens: 100,
      outputTokens: 7,
      cacheReadTokens: 31,
      cacheWriteTokens: 9,
      estimated: false,
      costSource: "provider",
      costMicros: Math.round(cost * 1_000_000),
    });
  });
});

describe("automatic agent model selection", () => {
  const primary = { provider: "deepseek", model: "deepseek-flash" };
  const backup = { provider: "openrouter", model: "openai/gpt-4.1-mini", zdr: true };
  function routed(fetcher: typeof fetch, main: ModelTarget = primary, other: ModelTarget = backup) {
    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { DEEPSEEK_API_KEY: "ds", OPENROUTER_API_KEY: "or" },
      fetcher,
    });
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main, fallbacks: [other] } });
    return hub;
  }
  function success() {
    return Response.json({
      choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 11, completion_tokens: 5 },
    });
  }
  const messages = [{ role: "user", content: "Prepare the agenda" }];

  test("usage separates cache hits and reasoning already included in totals", () => {
    const req = { messages };
    for (const [target, raw] of [
      [
        primary,
        {
          prompt_tokens: 1000,
          completion_tokens: 200,
          prompt_tokens_details: { cached_tokens: 600 },
          completion_tokens_details: { reasoning_tokens: 60 },
        },
      ],
      [
        { provider: "anthropic", model: "claude-haiku-4-5-20251001" },
        { input_tokens: 400, cache_read_input_tokens: 600, output_tokens: 200, output_tokens_details: { thinking_tokens: 60 } },
      ],
      [
        backup,
        {
          input_tokens: 1000,
          input_tokens_details: { cached_tokens: 600 },
          output_tokens: 200,
          output_tokens_details: { reasoning_tokens: 60 },
        },
      ],
    ] as const) {
      expect(meterChat(target, req, "text", undefined, raw)).toMatchObject({
        tokens: 1200,
        usage: { cacheReadTokens: 600, inputTokens: 1000, outputTokens: 200, reasoningTokens: 60, estimated: false },
      });
    }
  });

  test("never sends a prompt larger than every available window", async () => {
    let calls = 0;
    const hub = routed(async () => {
      calls++;
      return success();
    });
    await expect(
      hub.chat({ messages: [{ role: "user", content: "文".repeat(1_100_000) }], maxTokens: 8192, turnRoutes: new Map() }),
    ).rejects.toMatchObject({ word: "big" });
    expect(calls).toBe(0);
  });

  test("an empty provider answer does not end a turn when a backup is available", async () => {
    let calls = 0;
    const hub = routed(async () =>
      ++calls === 1
        ? Response.json({
            choices: [{ message: { content: "" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 4, completion_tokens: 0 },
          })
        : success(),
    );
    expect((await hub.chat({ messages, maxTokens: 512, turnRoutes: new Map() })).text).toBe("Done");
    expect(calls).toBe(2);
  });

  test("automatic agent work pins the step-1 route across a turn without overriding dedicated slots or the fast lane", async () => {
    const neon = { provider: "openrouter", model: "google/gemini-4-neon", zdr: true };
    const calls: string[] = [];
    const hub = routed(async (_, init) => {
      calls.push(JSON.parse(String(init?.body)).model);
      return success();
    });
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: primary, assistant: neon, writing: neon, fallbacks: [neon] } });
    const req = { messages, turnRoutes: new Map<AiSlot, ModelTarget>(), maxTokens: 1024, think: false };
    const tools = [
      { role: "tool", content: "one" },
      { role: "tool", content: "two" },
    ];
    const simple = { ...req, slot: "operations" as const };
    await hub.chat(simple);
    await hub.chat({ ...simple, messages: [...messages, ...tools] });
    await hub.chat({ ...simple, messages: [...messages, ...tools, { role: "tool", content: "x".repeat(40_000) }] });
    await hub.chat({ ...simple, turnRoutes: new Map(), messages: [{ role: "user", content: "a".repeat(20_000) }] });
    await hub.chat({ ...req, slot: "curation", think: true });
    await hub.chat({ ...req, slot: "assistant" });
    await hub.chat({ ...req, slot: "writing" });
    await hub.chat({ ...req, slot: "fast", think: true });
    await hub.chat({ messages, slot: "operations", think: true });
    expect(calls).toEqual([
      primary.model,
      primary.model,
      primary.model,
      neon.model,
      neon.model,
      neon.model,
      neon.model,
      primary.model,
      primary.model,
    ]);
    expect(hub.aiChain("operations")).toEqual([primary, neon]);
  });

  test("turnRoutes pins the selected model on step 1 and only switches mid-turn on actual provider failure", async () => {
    const neon = { provider: "openrouter", model: "google/gemini-4-neon", zdr: true };
    const calls: string[] = [];
    let failPrimary = false;
    const hub = routed(async (_, init) => {
      const model = JSON.parse(String(init?.body)).model;
      calls.push(model);
      if (failPrimary && model === primary.model) {
        return Response.json({ error: { message: "Overloaded" } }, { status: 503 });
      }
      return success();
    });
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: primary, fallbacks: [neon] } });

    const turn = new Map<AiSlot, ModelTarget>();
    await hub.chat({ slot: "operations", messages, turnRoutes: turn, maxTokens: 1024, think: false });
    expect(turn.get("operations")).toEqual(primary);
    await hub.chat({
      slot: "operations",
      messages: [
        ...messages,
        { role: "assistant", content: "", tool_calls: [{ id: "t1", type: "function", function: { name: "q", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "t1", content: "y".repeat(40_000) },
      ],
      turnRoutes: turn,
      maxTokens: 1024,
      think: true,
    });
    expect(turn.get("operations")).toEqual(primary);

    failPrimary = true;
    await hub.chat({ slot: "operations", messages, turnRoutes: turn, maxTokens: 1024, think: false });
    expect(turn.get("operations")).toEqual(neon);
    failPrimary = false;
    await hub.chat({ slot: "operations", messages, turnRoutes: turn, maxTokens: 1024, think: false });
    expect(calls).toEqual([primary.model, primary.model, primary.model, neon.model, neon.model]);
  });

  test("complex step 1 pins the upgraded model across subsequent steps of the same turn", async () => {
    const neon = { provider: "openrouter", model: "google/gemini-4-neon", zdr: true };
    const calls: string[] = [];
    const hub = routed(async (_, init) => {
      calls.push(JSON.parse(String(init?.body)).model);
      return success();
    });
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: primary, fallbacks: [neon] } });

    const turn = new Map<AiSlot, ModelTarget>();
    await hub.chat({
      slot: "curation",
      messages: [{ role: "user", content: "a".repeat(16_384) }],
      turnRoutes: turn,
      maxTokens: 1024,
      think: false,
    });
    expect(turn.get("curation")).toEqual(neon);
    await hub.chat({
      slot: "curation",
      messages: [{ role: "user", content: "short follow-up" }],
      turnRoutes: turn,
      maxTokens: 1024,
      think: false,
    });
    expect(calls).toEqual([neon.model, neon.model]);
  });

  test("an unavailable automatic upgrade is attempted only once per job and true pins keep their priority", async () => {
    const neon = { provider: "openrouter", model: "google/gemini-4-neon", zdr: true };
    const calls: string[] = [];
    const hub = routed(async (_, init) => {
      const model = JSON.parse(String(init?.body)).model;
      calls.push(model);
      return model === neon.model ? Response.json({ error: { message: "Busy" } }, { status: 429 }) : success();
    });
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: primary, assistant: primary, fallbacks: [neon] } });
    const req = { messages, turnRoutes: new Map<AiSlot, ModelTarget>(), slot: "curation" as const, think: true };
    await hub.chat(req);
    await hub.chat(req);
    await hub.chat({ ...req, slot: "assistant" });
    await hub.chat({ ...req, turnRoutes: new Map() });
    expect(calls).toEqual([neon.model, primary.model, primary.model, primary.model, neon.model, primary.model]);
  });

  test.each([401, 402, 403])("an assistant rechecks Neon after a %i even while Flash is available", async (status) => {
    const neon = { provider: "openrouter", model: "google/gemini-4-neon", zdr: true };
    let now = 1_000;
    const calls: string[] = [];
    let available = false;
    const warnings: string[] = [];
    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      now: () => now,
      env: { DEEPSEEK_API_KEY: "ds", OPENROUTER_API_KEY: "private-key" },
      warn: (line) => warnings.push(line),
      fetcher: async (url, init) => {
        if (String(url).endsWith("/key")) {
          calls.push("probe");
          return Response.json({ data: { limit_remaining: available ? 1 : 0 } });
        }
        const body = JSON.parse(String(init?.body));
        calls.push(body.model);
        if (body.model === neon.model && !available) return Response.json({ error: { message: "private detail" } }, { status });
        return success();
      },
    });
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: primary, assistant: neon, fallbacks: [neon] } });
    const request = { slot: "assistant" as const, messages };
    expect((await hub.chat(request)).model).toBe(primary.model);
    now += 59_999;
    await hub.chat(request);
    expect(calls).toEqual([neon.model, primary.model, primary.model]);
    now += 1;
    await hub.chat(request);
    await hub.chat(request);
    expect(calls.slice(3)).toEqual(["probe", primary.model, primary.model]);
    available = true;
    now += 60_000;
    expect((await hub.chat(request)).model).toBe(neon.model);
    expect(calls.slice(6)).toEqual(["probe", neon.model]);
    expect(warnings.join(" ")).toContain(String(status));
    expect(warnings.join(" ")).not.toMatch(/private-key|private detail|Prepare the agenda/);
  });

  test("shared assistant, writing and vision routes retain Neon images and provider privacy settings", async () => {
    const neon = { provider: "openrouter", model: "google/gemini-4-neon", zdr: true };
    const src = "data:image/png;base64,QUJD";
    const calls: string[] = [];
    const hub = routed(async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body.model);
      expect(body.provider).toMatchObject({ zdr: true, data_collection: "deny" });
      expect(body.messages[0].content[1].image_url.url).toBe(src);
      return success();
    });
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: primary, assistant: neon, writing: neon, vision: neon, fallbacks: [] } });
    const slots: AiSlot[] = ["assistant", "writing", "vision"];
    for (const slot of slots) {
      await hub.chat({ slot, messages: [{ role: "user", content: "Read", images: [src] }], turnRoutes: new Map(), maxTokens: 256 });
    }
    expect(calls).toEqual([neon.model, neon.model, neon.model]);
    expect(hub.aiChain("main")[0]).toEqual(primary);
    expect(modelMetadata(neon)).toMatchObject({ contextWindow: 1_048_576, maxTokens: 943_718, input: ["text", "image"] });
  });

  test("Neon gets supported reasoning levels and a truncated result never becomes the preferred route", async () => {
    const neon = { provider: "openrouter", model: "google/gemini-4-neon", zdr: true };
    const bodies: Record<string, unknown>[] = [];
    const hub = routed(async (_, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (bodies.length > 1) return success();
      return Response.json({
        choices: [{ message: { content: "" }, finish_reason: "length" }],
        usage: { prompt_tokens: 128_000, completion_tokens: 16_384, completion_tokens_details: { reasoning_tokens: 16_384 } },
      });
    });
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: neon, fallbacks: [primary] } });
    const turnRoutes = new Map<AiSlot, ModelTarget>();
    const req = { turnRoutes, messages, maxTokens: 16_384 };
    expect((await hub.chat({ ...req, think: true })).cut).toBe(true);
    expect(turnRoutes.size).toBe(0);
    expect((await hub.chat({ ...req, think: false })).text).toBe("Done");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ model: neon.model, reasoning: { effort: "medium" }, max_tokens: 16_384 });
    expect(bodies[1]).toMatchObject({ model: neon.model, reasoning: { effort: "low" }, provider: { zdr: true, data_collection: "deny" } });
    expect(turnRoutes.get("main")).toMatchObject(neon);
  });

  test("image input routes past a text-only model with the image intact", async () => {
    const src = "data:image/png;base64,QUJD";
    const calls: string[] = [];
    const hub = routed(
      async (_input, init) => {
        const body = JSON.parse(String(init?.body));
        calls.push(body.model);
        expect(body.messages[0].content[1].image_url.url).toBe(src);
        return success();
      },
      { provider: "deepseek", model: "deepseek-v4-pro" },
    );
    await hub.chat({ messages: [{ role: "user", content: "Read", images: [src] }], turnRoutes: new Map(), maxTokens: 256 });
    expect(calls).toEqual([backup.model]);
  });

  test("provider deadlines still trigger fallback with a live caller signal", async () => {
    const caller = new AbortController();
    const seen: string[] = [];
    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { DEEPSEEK_API_KEY: "ds", OPENROUTER_API_KEY: "or" },
      timeoutMs: 10,
      fetcher: async (_url, init) => {
        const model = JSON.parse(String(init?.body)).model;
        seen.push(model);
        if (model === backup.model) return success();
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        });
      },
    });
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: primary, fallbacks: [backup] } });
    expect((await hub.chat({ messages, signal: caller.signal })).text).toBe("Done");
    expect(caller.signal.aborted).toBe(false);
    expect(seen).toEqual([primary.model, backup.model]);
  });

  test("a busy primary is tried once per turn, and a fallback gets its own output limit", async () => {
    const seen: Record<string, unknown>[] = [];
    const hub = routed(async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      seen.push(body);
      if (body.model === primary.model) return Response.json({ error: { message: "Busy" } }, { status: 429 });
      return success();
    });
    const turnRoutes = new Map<AiSlot, ModelTarget>();
    const req = { messages, maxTokens: 120_000, turnRoutes, think: true };
    await hub.chat(req);
    await hub.chat(req);
    await hub.chat({ ...req, turnRoutes: new Map() });
    expect(seen.map((v) => v.model)).toEqual([primary.model, backup.model, backup.model, primary.model, backup.model]);
    expect(seen[1]).toMatchObject({ max_tokens: 32768, provider: { zdr: true } });
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: primary, fallbacks: [] } });
    await expect(hub.chat(req)).rejects.toMatchObject({ message: expect.stringMatching(/429/), issue: { kind: "provider", status: 429 } });
    expect(seen.at(-1)?.model).toBe(primary.model);
  });

  test("prefers a configured long-context route before sending a large tool transcript", async () => {
    const selected: string[] = [];
    const hub = routed(
      async (_input, init) => {
        selected.push(JSON.parse(String(init?.body)).model);
        return success();
      },
      { provider: "openrouter", model: "deepseek/deepseek-chat", zdr: true },
      primary,
    );
    await hub.chat({ messages: [{ role: "user", content: "a".repeat(600_000) }], turnRoutes: new Map(), maxTokens: 8192 });
    expect(selected).toEqual([primary.model]);
  });

  test("a context rejection skips the reasoning retry and never exposes the upstream payload", async () => {
    const calls: string[] = [];
    const hub = routed(async (_input, init) => {
      const model = JSON.parse(String(init?.body)).model;
      calls.push(model);
      if (model === primary.model)
        return Response.json({ error: { message: "maximum context length exceeded, private content" } }, { status: 400 });
      return success();
    });
    expect((await hub.chat({ messages, turnRoutes: new Map() })).text).toBe("Done");
    expect(calls).toEqual([primary.model, backup.model]);
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: primary, fallbacks: [] } });
    await expect(hub.chat({ messages, turnRoutes: new Map() })).rejects.toMatchObject({
      word: "big",
      message: "Context length exceeded.",
      issue: { kind: "context" },
    });
  });

  function stream(...chunks: string[]) {
    return new Response(chunks.map((chunk) => `data: ${chunk}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  const first = '{"choices":[{"delta":{"content":"Hello"}}]}';
  const lost = '{"error":{"message":"stream lost","code":502}}';

  test("live drafts publish each chunk of the primary before completion even with backups configured", async () => {
    const events: string[] = [];
    const hub = routed(async () => stream(first, '{"choices":[{"delta":{"content":" there"}}]}', "[DONE]"));
    const answer = await hub.chat({
      messages,
      turnRoutes: new Map(),
      liveDraft: true,
      onAttempt: (phase) => events.push(phase),
      onDelta: (text) => events.push(text),
    });
    expect(answer.text).toBe("Hello there");
    expect(events).toEqual(["start", "headers", "body", "Hello", " there", "success"]);
  });

  test("Pi and compatibility hooks receive only the selected provider's thoughts and tool arguments", async () => {
    const hooks: string[] = [];
    const native: string[] = [];
    const partials = new Set<unknown>();
    const heartbeats: number[] = [];
    let calls = 0;
    const hub = routed(async () => {
      const name = ++calls === 1 ? "discard" : "keep";
      const tool_calls = [{ index: 0, id: name, function: { name, arguments: "{}" } }];
      return stream(
        JSON.stringify({ choices: [{ delta: { reasoning_content: name } }] }),
        JSON.stringify({ choices: [{ delta: { tool_calls } }] }),
        calls === 1 ? lost : "[DONE]",
      );
    });
    const result = await hub.chat({
      messages,
      turnRoutes: new Map(),
      liveDraft: true,
      onActivity: () => heartbeats.push(calls),
      onThinkingDelta: (text) => hooks.push(text),
      onToolCallDelta: (delta) => hooks.push(delta.name || delta.argumentsDelta || ""),
      onPiAiEvent: (event) => {
        if ("partial" in event) partials.add(event.partial);
        if (event.type === "thinking_delta") native.push(event.delta);
        if (event.type === "toolcall_end") native.push(event.toolCall.name);
      },
    });
    expect(result.calls).toHaveLength(1);
    expect(heartbeats).toContain(1);
    expect(heartbeats).toContain(2);
    expect(partials.size).toBe(1);
    expect(native).toEqual(["keep", "keep"]);
    expect(hooks).toEqual(["keep", "keep", "{}"]);
  });

  test("an observer failure after settlement cannot trigger another provider request", async () => {
    let calls = 0;
    const hub = routed(async () => {
      calls++;
      return success();
    });
    const failure = new ProviderError("Observer", 502, "failed after settlement");
    await expect(
      hub.chat({
        messages,
        turnRoutes: new Map(),
        onPiAiEvent: (event) => {
          if (event.type === "done") throw failure;
        },
      }),
    ).rejects.toMatchObject({ word: "busy" });
    expect(calls).toBe(1);
  });

  test("reasoning, whitespace and errors before a visible draft can fall back cleanly", async () => {
    const events: string[] = [];
    let calls = 0;
    const hub = routed(async () =>
      ++calls === 1 ? stream('{"choices":[{"delta":{"content":"  ","reasoning_content":"hidden"}}]}', lost) : success(),
    );
    const answer = await hub.chat({
      messages,
      turnRoutes: new Map(),
      liveDraft: true,
      onAttempt: (phase) => events.push(phase),
      onDelta: (text) => events.push(text),
    });
    expect(answer.text).toBe("Done");
    expect(events).toEqual(["start", "headers", "failed", "start", "headers", "body", "Done", "success"]);
  });

  test.each([lost, "", '{"error":{"message":"thinking mismatch","code":400}}'])(
    "an interrupted visible draft cannot retry or splice streams (%s)",
    async (tail) => {
      const events: string[] = [];
      let calls = 0;
      const hub = routed(async () => (++calls === 1 ? stream(first, tail) : success()));
      await expect(
        hub.chat({
          messages,
          turnRoutes: new Map(),
          liveDraft: true,
          onAttempt: (phase) => events.push(phase),
          onDelta: (text) => events.push(text),
        }),
      ).rejects.toThrow(/interrupted/i);
      expect(calls).toBe(1);
      expect(events).toEqual(["start", "headers", "body", "Hello", "failed"]);
    },
  );

  test("cancelling a live draft ends the attempt and suppresses remaining chunks", async () => {
    const events: string[] = [];
    const controller = new AbortController();
    const hub = routed(async () => stream(first, first, "[DONE]"));
    await expect(
      hub.chat({
        messages,
        signal: controller.signal,
        turnRoutes: new Map(),
        liveDraft: true,
        onAttempt: (phase) => events.push(phase),
        onDelta: (text) => {
          events.push(text);
          controller.abort();
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(events).toEqual(["start", "headers", "body", "Hello", "cancelled"]);
  });

  test("a tool-only stream has no first body event", async () => {
    const events: string[] = [];
    const hub = routed(async () =>
      stream('{"choices":[{"delta":{"tool_calls":[{"function":{"name":"read","arguments":"{}"}}]}}]}', "[DONE]"),
    );
    const result = await hub.chat({
      messages,
      turnRoutes: new Map(),
      liveDraft: true,
      onAttempt: (phase) => events.push(phase),
      onDelta: (text) => events.push(text),
    });
    expect(result.calls).toHaveLength(1);
    expect(events).toEqual(["start", "headers", "success"]);
  });

  test("partial text from a broken stream never enters the next answer", async () => {
    const deltas: string[] = [];
    const hub = routed(async (_input, init) => {
      if (JSON.parse(String(init?.body)).model !== primary.model) return success();
      return new Response(
        'data: {"choices":[{"delta":{"content":"discard"}}]}\n\ndata: {"error":{"message":"stream lost","code":502}}\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const result = await hub.chat({ messages, turnRoutes: new Map(), onDelta: (text) => deltas.push(text) });
    expect(result.text).toBe("Done");
    expect(deltas.join("")).toBe("Done");
  });
});

function countCacheControls(value: unknown): number {
  if (!value || typeof value !== "object") return 0;
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + countCacheControls(item), 0);
  let total = 0;
  for (const [key, nested] of Object.entries(value)) {
    if (key === "cache_control") total += 1;
    else total += countCacheControls(nested);
  }
  return total;
}

describe("Prompt caching breakpoints", () => {
  test("native Anthropic attaches up to 3 ephemeral cache_control breakpoints on system, last tool, and latest user/tool_result block", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { ANTHROPIC_API_KEY: "ant-key" },
      fetcher: async (_input, init) => {
        seenBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return Response.json({
          model: "claude-sonnet-4-6",
          stop_reason: "end_turn",
          usage: { input_tokens: 50, output_tokens: 10 },
          content: [{ type: "text", text: "ok" }],
        });
      },
    });
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: { main: { provider: "anthropic", model: "claude-sonnet-4-6" }, fallbacks: [] },
    });

    await hub.chat({
      messages: [
        { role: "system", content: "You are a city assistant." },
        { role: "user", content: "First question" },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "search_records", arguments: "{}" } },
            { id: "call_2", type: "function", function: { name: "read_record", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "result one" },
        { role: "tool", tool_call_id: "call_2", content: "result two" },
      ],
      tools: [
        { type: "function", function: { name: "search_records", parameters: { type: "object", properties: {} } } },
        { type: "function", function: { name: "read_record", parameters: { type: "object", properties: {} } } },
      ],
    });

    const first = seenBodies[0];
    expect(first).toBeDefined();
    expect(countCacheControls(first)).toBe(3);
    expect(first?.system).toEqual([{ type: "text", text: "You are a city assistant.", cache_control: { type: "ephemeral" } }]);
    const tools = first?.tools as Array<Record<string, unknown>>;
    expect(tools[0]?.cache_control).toBeUndefined();
    expect(tools[1]?.cache_control).toEqual({ type: "ephemeral" });
    const sentMessages = first?.messages as Array<{ role: string; content: unknown }>;
    expect(sentMessages[0]).toEqual({ role: "user", content: "First question" });
    expect(sentMessages[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "call_1", content: "result one" },
        { type: "tool_result", tool_use_id: "call_2", content: "result two", cache_control: { type: "ephemeral" } },
      ],
    });

    await hub.chat({
      messages: [
        { role: "system", content: "   " },
        { role: "user", content: "" },
      ],
    });
    const emptyReq = seenBodies[1];
    expect(emptyReq?.system).toBeUndefined();
    expect(emptyReq?.messages).toEqual([{ role: "user", content: "" }]);
    expect(countCacheControls(emptyReq)).toBe(0);

    await hub.chat({
      messages: [
        { role: "user", content: "Summarize" },
        { role: "assistant", content: "Sure:" },
      ],
    });
    const prefillReq = seenBodies[2];
    expect(countCacheControls(prefillReq)).toBe(1);
    expect(prefillReq?.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Summarize", cache_control: { type: "ephemeral" } }] },
      { role: "assistant", content: "Sure:" },
    ]);
  });

  test("OpenRouter Anthropic and Google models attach cache_control and session_id while OpenAI on OpenRouter emits only session_id and other providers emit neither", async () => {
    const seen: Array<{ model: string; body: Record<string, unknown> }> = [];
    const fakeFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seen.push({ model: String(body.model), body });
      return Response.json({
        model: body.model,
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 5 },
      });
    };

    const longUser = `sess-${"x".repeat(300)}`;
    for (const model of ["Anthropic/claude-sonnet-4.6", "google/gemini-4-neon"] as const) {
      await callOpenAiCompatible({
        providerId: "openrouter",
        providerLabel: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        model,
        key: "or-key",
        timeoutMs: 1000,
        fetcher: fakeFetch,
        req: {
          user: longUser,
          messages: [
            { role: "system", content: "Sys A" },
            { role: "system", content: "Sys B" },
            { role: "system", content: "Sys C" },
            { role: "user", content: "Earlier prompt" },
            { role: "assistant", content: "Earlier answer" },
            { role: "user", content: "Latest prompt" },
            { role: "tool", tool_call_id: "c1", content: "Tool text" },
            { role: "user", content: "   " },
          ],
        },
      });

      const body = seen.at(-1)?.body;
      expect(body).toBeDefined();
      expect(countCacheControls(body)).toBe(3);
      expect(body?.user).toBe(longUser);
      expect(body?.session_id).toBe(longUser.slice(0, 256));
      expect(String(body?.session_id)).toHaveLength(256);
      const orMessages = body?.messages as Array<{ role: string; content: unknown }>;
      expect(orMessages[0]).toEqual({ role: "system", content: "Sys A" });
      expect(orMessages[1]).toEqual({
        role: "system",
        content: [{ type: "text", text: "Sys B", cache_control: { type: "ephemeral" } }],
      });
      expect(orMessages[2]).toEqual({
        role: "system",
        content: [{ type: "text", text: "Sys C", cache_control: { type: "ephemeral" } }],
      });
      expect(orMessages[3]).toEqual({ role: "user", content: "Earlier prompt" });
      expect(orMessages[4]).toEqual({ role: "assistant", content: "Earlier answer" });
      expect(orMessages[5]).toEqual({
        role: "user",
        content: [{ type: "text", text: "Latest prompt", cache_control: { type: "ephemeral" } }],
      });
      expect(orMessages[6]).toEqual({ role: "tool", tool_call_id: "c1", content: "Tool text" });
      expect(orMessages[7]).toEqual({ role: "user", content: "   " });
    }

    await callOpenAiCompatible({
      providerId: "openrouter",
      providerLabel: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openai/gpt-5.4",
      key: "or-key",
      timeoutMs: 1000,
      fetcher: fakeFetch,
      req: {
        user: "sticky-user-1",
        messages: [
          { role: "system", content: "System" },
          { role: "user", content: "Hello" },
        ],
      },
    });
    const orOpenAi = seen.at(-1)?.body;
    expect(countCacheControls(orOpenAi)).toBe(0);
    expect(orOpenAi?.user).toBe("sticky-user-1");
    expect(orOpenAi?.session_id).toBe("sticky-user-1");
    expect(orOpenAi?.messages).toEqual([
      { role: "system", content: "System" },
      { role: "user", content: "Hello" },
    ]);

    for (const [providerId, providerLabel, baseUrl, model] of [
      ["deepseek", "DeepSeek", "https://api.deepseek.com", "deepseek-flash"],
      ["openai", "OpenAI", "https://api.openai.com/v1", "gpt-5.4-mini"],
      ["gemini", "Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-4-neon"],
      ["groq", "Groq", "https://api.groq.com/openai/v1", "openai/gpt-oss-20b"],
    ] as const) {
      await callOpenAiCompatible({
        providerId,
        providerLabel,
        baseUrl,
        model,
        key: "k",
        timeoutMs: 1000,
        fetcher: fakeFetch,
        req: {
          user: "non-or-user",
          messages: [
            { role: "system", content: "System" },
            { role: "user", content: "Hello" },
          ],
        },
      });
      const latest = seen.at(-1)?.body;
      expect(countCacheControls(latest)).toBe(0);
      expect(latest?.session_id).toBeUndefined();
      expect(latest?.messages).toEqual([
        { role: "system", content: "System" },
        { role: "user", content: "Hello" },
      ]);
    }
  });
});

describe("Queryable city plugin catalog & capability profiles", () => {
  test("includes all 18 semantic market plugins across catalog, profile ceilings, and persisted routes", () => {
    const expected = [
      "events",
      "spaces",
      "archive",
      "bulletin",
      "who",
      "embassy",
      "post",
      "role",
      "live",
      "garden",
      "podcast",
      "poap",
      "curate",
      "plaza",
      "card",
      "echo",
      "sola",
      "zutalk",
    ];
    expect(AI_QUERYABLE_PLUGINS).toEqual(expected);
    expect(new Set(AI_QUERYABLE_PLUGINS).size).toBe(18);
    expect(AI_CAPABILITY_PROFILES.assistant.defaultUses.plugins).toEqual(expected);
    expect(AI_CAPABILITY_PROFILES.assistant.defaultUses.maxPlugins).toEqual(expected);
    expect(AI_CAPABILITY_PROFILES.operations.defaultUses.maxPlugins).toEqual(expected);
    for (const id of ["writing", "assistant", "curation", "operations"] as const) {
      const { plugins, maxPlugins } = AI_CAPABILITY_PROFILES[id].defaultUses;
      expect(new Set(maxPlugins).size).toBe(maxPlugins.length);
      for (const p of plugins) expect(maxPlugins).toContain(p);
    }
    expect(AI_CAPABILITY_PROFILES.writing.defaultUses.maxPlugins).toEqual(
      expect.arrayContaining(["garden", "podcast", "curate", "plaza", "echo", "zutalk"]),
    );
    expect(AI_CAPABILITY_PROFILES.curation.defaultUses.maxPlugins).toEqual(
      expect.arrayContaining(["garden", "podcast", "curate", "plaza", "card", "echo", "zutalk"]),
    );

    const parsed = parseCityRoutes({
      ...defaultCityRoutes(),
      profiles: {
        assistant: { plugins: [...AI_QUERYABLE_PLUGINS] },
        operations: { plugins: [...AI_QUERYABLE_PLUGINS] },
      },
    });
    expect(parsed).toBeDefined();
    if (!parsed) return;
    expect(parsed.profiles?.assistant?.plugins).toEqual(expected);
    expect(parsed.profiles?.operations?.plugins).toEqual(expected);
    expect(resolveAiCapabilityProfile(parsed, "assistant", () => true).plugins).toEqual(expected);
    expect(resolveAiCapabilityProfile(parsed, "operations", () => true).plugins).toEqual(expected);

    const legacyFullAssistant = parseCityRoutes({
      ...defaultCityRoutes(),
      profiles: {
        assistant: {
          plugins: ["events", "spaces", "archive", "bulletin", "who", "embassy", "post", "role", "live"],
        },
      },
    });
    expect(legacyFullAssistant).toBeDefined();
    if (!legacyFullAssistant) return;
    expect(legacyFullAssistant.profiles?.assistant?.plugins).toBeUndefined();
    expect(resolveAiCapabilityProfile(legacyFullAssistant, "assistant", () => true).plugins).toEqual(expected);

    const narrowedAssistant = parseCityRoutes({
      ...defaultCityRoutes(),
      profiles: {
        assistant: {
          plugins: ["events", "archive"],
        },
      },
    });
    expect(narrowedAssistant?.profiles?.assistant?.plugins).toEqual(["events", "archive"]);
  });
});

describe("pi-ai driver ThinkingContent round-trip & ordinal toolcall deltas", () => {
  test("streams ordinal toolcall deltas without duplicating tool names and round-trips Anthropic redacted_thinking and OpenAI reasoning_details", async () => {
    const anthropicWireBodies: Array<Record<string, unknown>> = [];
    const anthropicToolDeltas: RoutedToolCallDelta[] = [];
    const anthropicThinkingDeltas: string[] = [];
    let antTurn = 0;

    const antHub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { ANTHROPIC_API_KEY: "ant-key" },
      fetcher: async (_url, init) => {
        antTurn += 1;
        anthropicWireBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        if (antTurn === 1) {
          return sseResponse([
            'event: message_start\ndata: {"type":"message_start","message":{"id":"m_rt_1","model":"claude-sonnet-4-6","usage":{"input_tokens":20,"output_tokens":1}}}\n\n',
            'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Step A"}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_rt_1"}}\n\n',
            'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
            'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"redacted_thinking","data":"redacted_blob_9"}}\n\n',
            'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
            'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"text","text":""}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"text_delta","text":"Calling tools"}}\n\n',
            'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
            'event: content_block_start\ndata: {"type":"content_block_start","index":3,"content_block":{"type":"tool_use","id":"tu_0","name":"first_tool","input":{}}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":3,"delta":{"type":"input_json_delta","partial_json":"{\\"a\\":"}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":3,"delta":{"type":"input_json_delta","partial_json":"1}"}}\n\n',
            'event: content_block_stop\ndata: {"type":"content_block_stop","index":3}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":15}}\n\n',
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
          ]);
        }
        return Response.json({
          model: "claude-sonnet-4-6",
          stop_reason: "end_turn",
          usage: { input_tokens: 30, output_tokens: 5 },
          content: [{ type: "text", text: "Completed." }],
        });
      },
    });
    antHub.saveRoutes({
      ...defaultCityRoutes(),
      ai: { main: { provider: "anthropic", model: "claude-sonnet-4-6" }, fallbacks: [] },
    });

    const first = await antHub.chat({
      messages: [{ role: "user", content: "Run tool" }],
      onThinkingDelta: (d) => anthropicThinkingDeltas.push(d),
      onToolCallDelta: (d) => anthropicToolDeltas.push(d),
    });

    expect(anthropicThinkingDeltas).toEqual(["Step A"]);
    expect(anthropicToolDeltas).toEqual([
      { index: 0, id: "tu_0", name: "first_tool" },
      { index: 0, argumentsDelta: '{"a":' },
      { index: 0, argumentsDelta: "1}" },
    ]);
    expect(first.thinking).toEqual([
      { type: "thinking", thinking: "Step A", thinkingSignature: "sig_rt_1" },
      { type: "thinking", thinking: "", thinkingSignature: "redacted_blob_9", redacted: true },
    ]);

    await antHub.chat({
      messages: [
        { role: "user", content: "Run tool" },
        {
          role: "assistant",
          content: first.text,
          ...(first.thinking ? { thinking: first.thinking } : {}),
          tool_calls: first.calls,
        },
        { role: "tool", tool_call_id: "tu_0", content: '{"ok":true}' },
      ],
    });

    const replayedAssistant = (anthropicWireBodies[1]?.messages as Array<Record<string, unknown>> | undefined)?.[1];
    expect(replayedAssistant).toEqual({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Step A", signature: "sig_rt_1" },
        { type: "redacted_thinking", data: "redacted_blob_9" },
        { type: "text", text: "Calling tools" },
        { type: "tool_use", id: "tu_0", name: "first_tool", input: { a: 1 } },
      ],
    });

    const orBodies: Array<Record<string, unknown>> = [];
    const orToolDeltas: RoutedToolCallDelta[] = [];
    let orTurn = 0;
    const orFirst = await callOpenAiCompatible({
      providerId: "openrouter",
      providerLabel: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "google/gemini-4-neon",
      key: "or-key",
      timeoutMs: 5_000,
      fetcher: async (_url, init) => {
        orTurn += 1;
        orBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        if (orTurn === 1) {
          return sseResponse([
            "data: \n\n",
            'data: {"id":"or_1","model":"google/gemini-4-neon","choices":[{"index":0,"delta":{"reasoning":"Think OR","reasoning_details":[{"type":"reasoning.encrypted","data":"enc_or_1","format":"google-gemini-v1"}]}}]}\n\n',
            'data: {"id":"or_1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c_or_1","type":"function","function":{"name":"search","arguments":"{\\"q\\":"}}]}}]}\n\n',
            'data: {"id":"or_1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"zu\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        }
        return Response.json({
          model: "google/gemini-4-neon",
          choices: [{ message: { content: "OR done" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 4 },
        });
      },
      req: {
        messages: [{ role: "user", content: "Search zu" }],
        onToolCallDelta: (d) => orToolDeltas.push(d),
      },
    });

    expect(orToolDeltas).toEqual([
      { index: 0, id: "c_or_1", name: "search" },
      { index: 0, argumentsDelta: '{"q":' },
      { index: 0, argumentsDelta: '"zu"}' },
    ]);
    expect(orFirst.thinking).toHaveLength(1);
    expect(orFirst.thinking?.[0]?.thinking).toBe("Think OR");

    await callOpenAiCompatible({
      providerId: "openrouter",
      providerLabel: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "google/gemini-4-neon",
      key: "or-key",
      timeoutMs: 5_000,
      fetcher: async (_url, init) => {
        orBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return Response.json({
          model: "google/gemini-4-neon",
          choices: [{ message: { content: "OR done" }, finish_reason: "stop" }],
        });
      },
      req: {
        messages: [
          { role: "user", content: "Search zu" },
          {
            role: "assistant",
            content: "",
            ...(orFirst.thinking ? { thinking: orFirst.thinking } : {}),
            tool_calls: orFirst.calls,
          },
          { role: "tool", tool_call_id: "c_or_1", content: "found" },
        ],
      },
    });

    const orReplayed = (orBodies[1]?.messages as Array<Record<string, unknown>> | undefined)?.[1];
    expect(orReplayed?.reasoning_details).toEqual([{ type: "reasoning.encrypted", data: "enc_or_1", format: "google-gemini-v1" }]);
  });

  test("preserves mid-stream SSE error frame status on ProviderError and retries Anthropic 400 budget_tokens rejections", async () => {
    await expect(
      callOpenAiCompatible({
        providerId: "openrouter",
        providerLabel: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        model: "openai/gpt-5.4",
        key: "or-key",
        timeoutMs: 5_000,
        fetcher: async () =>
          sseResponse([
            'data: {"id":"err_1","choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n',
            'data: {"error":{"code":429,"message":"rate limit mid-stream"}}\n\n',
          ]),
        req: {
          messages: [{ role: "user", content: "Hello" }],
          onDelta: () => {},
        },
      }),
    ).rejects.toMatchObject({
      name: "ProviderError",
      status: 429,
      said: "rate limit mid-stream",
    } satisfies Partial<ProviderError>);

    await expect(
      callAnthropic({
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-4-6",
        key: "ant-key",
        timeoutMs: 5_000,
        fetcher: async () =>
          sseResponse([
            'event: message_start\ndata: {"type":"message_start","message":{"id":"m_err","model":"claude-sonnet-4-6","usage":{"input_tokens":5}}}\n\n',
            'event: error\ndata: {"type":"error","error":{"code":529,"message":"Overloaded mid-stream"}}\n\n',
          ]),
        req: {
          messages: [{ role: "user", content: "Hello" }],
          onDelta: () => {},
        },
      }),
    ).rejects.toMatchObject({
      name: "ProviderError",
      status: 529,
      said: "Overloaded mid-stream",
    } satisfies Partial<ProviderError>);

    const anthropicAttempts: Array<Record<string, unknown>> = [];
    const retried = await callAnthropic({
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-6",
      key: "ant-key",
      timeoutMs: 5_000,
      fetcher: async (_url, init) => {
        anthropicAttempts.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        if (anthropicAttempts.length === 1) {
          return Response.json({ error: { message: "budget_tokens not supported" } }, { status: 400 });
        }
        return sseResponse([
          'event: message_start\ndata: {"type":"message_start","message":{"id":"m_retry","model":"claude-sonnet-4-6","usage":{"input_tokens":12}}}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Recovered"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      },
      req: {
        messages: [{ role: "user", content: "Think then retry" }],
        think: true,
        maxTokens: 4_096,
        onDelta: () => {},
      },
    });
    expect(retried.text).toBe("Recovered");
    expect(anthropicAttempts).toHaveLength(2);
    expect(anthropicAttempts[0]?.thinking).toEqual({ type: "enabled", budget_tokens: 2_048 });
    expect(anthropicAttempts[0]?.max_tokens).toBe(6_144);
    expect(anthropicAttempts[1]?.thinking).toBeUndefined();
    expect(anthropicAttempts[1]?.max_tokens).toBe(4_096);
  });

  test("forwards onPiAiEvent during live streaming and buffers isolateStream fallback events when liveDraft is false", async () => {
    const events: string[] = [];
    const textDeltas: string[] = [];
    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { OPENROUTER_API_KEY: "or-key", ANTHROPIC_API_KEY: "ant-key" },
      fetcher: async (url) => {
        if (String(url).includes("openrouter.ai")) {
          return sseResponse([
            'data: {"id":"or_fail","choices":[{"index":0,"delta":{"content":"BAD_PARTIAL"}}]}\n\n',
            'data: {"error":{"code":502,"message":"bad gateway mid-stream"}}\n\n',
          ]);
        }
        return sseResponse([
          'event: message_start\ndata: {"type":"message_start","message":{"id":"m_fb","model":"claude-sonnet-4-6","usage":{"input_tokens":8}}}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Clean fallback"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":4}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      },
    });
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "openrouter", model: "openai/gpt-5.4" },
        fallbacks: [{ provider: "anthropic", model: "claude-sonnet-4-6" }],
      },
    });

    const ans = await hub.chat({
      messages: [{ role: "user", content: "Hello" }],
      onPiAiEvent: (ev) => {
        events.push(ev.type);
        if (ev.type === "text_delta") textDeltas.push(ev.delta);
      },
    });
    expect(ans.text).toBe("Clean fallback");
    expect(textDeltas).toEqual(["Clean fallback"]);
    expect(events).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
  });

  test("liveDraft with only onPiAiEvent locks failover on visible text and discards pre-commit events on pre-visible failover or empty-answer retry", async () => {
    let lockedCalls = 0;
    const lockedPhases: string[] = [];
    const lockedEvents: string[] = [];
    const lockedDeltas: string[] = [];
    const lockedHub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { OPENROUTER_API_KEY: "or-key", DEEPSEEK_API_KEY: "ds-key" },
      fetcher: async (url) => {
        lockedCalls += 1;
        if (String(url).includes("openrouter.ai")) {
          return sseResponse([
            'data: {"id":"or_lock","choices":[{"index":0,"delta":{"content":"  "}}]}\n\n',
            'data: {"id":"or_lock","choices":[{"index":0,"delta":{"content":"BAD_PARTIAL"}}]}\n\n',
            'data: {"error":{"code":502,"message":"bad gateway mid-stream"}}\n\n',
          ]);
        }
        return sseResponse([
          'data: {"id":"ds_unreached","choices":[{"index":0,"delta":{"content":"Should not run"},"finish_reason":"stop"}]}\n\n',
          "data: [DONE]\n\n",
        ]);
      },
    });
    lockedHub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "openrouter", model: "openai/gpt-5.4" },
        fallbacks: [{ provider: "deepseek", model: "deepseek-flash" }],
      },
    });

    await expect(
      lockedHub.chat({
        messages: [{ role: "user", content: "Hello" }],
        liveDraft: true,
        onAttempt: (phase) => lockedPhases.push(phase),
        onPiAiEvent: (ev) => {
          lockedEvents.push(ev.type);
          if (ev.type === "text_delta") lockedDeltas.push(ev.delta);
        },
      }),
    ).rejects.toMatchObject({
      word: "busy",
      message: "The reply was interrupted.",
    });
    expect(lockedCalls).toBe(1);
    expect(lockedPhases).toEqual(["start", "headers", "body", "failed"]);
    expect(lockedDeltas).toEqual(["  ", "BAD_PARTIAL"]);
    expect(lockedEvents).toEqual(["start", "text_start", "text_delta", "text_delta"]);

    let failoverMode: "mid_stream_502" | "empty_turn_route" = "mid_stream_502";
    const seenEvents: Array<{ type: string; text?: string; thinking?: string; toolName?: string }> = [];
    const seenPhases: string[] = [];
    const failoverHub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { OPENROUTER_API_KEY: "or-key", DEEPSEEK_API_KEY: "ds-key" },
      fetcher: async (url) => {
        if (String(url).includes("openrouter.ai")) {
          if (failoverMode === "mid_stream_502") {
            return sseResponse([
              'data: {"id":"or_pre","choices":[{"index":0,"delta":{"reasoning":"discarded reasoning"}}]}\n\n',
              'data: {"id":"or_pre","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"bad_tc","type":"function","function":{"name":"bad_tool","arguments":"{\\"x\\":"}}]}}]}\n\n',
              'data: {"id":"or_pre","choices":[{"index":0,"delta":{"content":"   \\n"}}]}\n\n',
              'data: {"error":{"code":502,"message":"upstream dropped before visible text"}}\n\n',
            ]);
          }
          return sseResponse([
            'data: {"id":"or_empty","choices":[{"index":0,"delta":{"reasoning":"empty thought"}}]}\n\n',
            'data: {"id":"or_empty","choices":[{"index":0,"delta":{"content":"   "},"finish_reason":"stop"}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        }
        return sseResponse([
          'data: {"id":"ds_ok","model":"deepseek-flash","choices":[{"index":0,"delta":{"content":"Clean live fallback"},"finish_reason":"stop"}]}\n\n',
          "data: [DONE]\n\n",
        ]);
      },
    });
    failoverHub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "openrouter", model: "openai/gpt-5.4" },
        fallbacks: [{ provider: "deepseek", model: "deepseek-flash" }],
      },
    });

    const recovered = await failoverHub.chat({
      messages: [{ role: "user", content: "Hello" }],
      liveDraft: true,
      turnRoutes: new Map(),
      onAttempt: (phase) => seenPhases.push(phase),
      onPiAiEvent: (ev) => {
        const block = "contentIndex" in ev ? ev.partial.content[ev.contentIndex] : undefined;
        seenEvents.push({
          type: ev.type,
          ...(ev.type === "text_delta" ? { text: ev.delta } : {}),
          ...(ev.type === "thinking_delta" ? { thinking: ev.delta } : {}),
          ...(block?.type === "toolCall" ? { toolName: block.name } : {}),
        });
      },
    });
    expect(recovered.text).toBe("Clean live fallback");
    expect(seenPhases).toEqual(["start", "headers", "failed", "start", "headers", "body", "success"]);
    expect(seenEvents).toEqual([
      { type: "start" },
      { type: "text_start" },
      { type: "text_delta", text: "Clean live fallback" },
      { type: "text_end" },
      { type: "done" },
    ]);

    seenEvents.length = 0;
    failoverMode = "empty_turn_route";
    const recoveredFromEmpty = await failoverHub.chat({
      messages: [{ role: "user", content: "Hello again" }],
      liveDraft: true,
      turnRoutes: new Map(),
      onPiAiEvent: (ev) => {
        seenEvents.push({
          type: ev.type,
          ...(ev.type === "text_delta" ? { text: ev.delta } : {}),
          ...(ev.type === "thinking_delta" ? { thinking: ev.delta } : {}),
        });
      },
    });
    expect(recoveredFromEmpty.text).toBe("Clean live fallback");
    expect(seenEvents).toEqual([
      { type: "start" },
      { type: "text_start" },
      { type: "text_delta", text: "Clean live fallback" },
      { type: "text_end" },
      { type: "done" },
    ]);
  });
});

describe("vision slot fallback for image-bearing non-vision turns", () => {
  const sampleImage = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";

  function okReply(model: string, text = "Verified draft") {
    return Response.json({
      model,
      choices: [{ message: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 24, completion_tokens: 8, total_tokens: 32 },
    });
  }

  test("assistant slot with text-only main uses main for text turns, routes image turns to explicit routes.ai.vision, and re-probes stale vision keys", async () => {
    let now = 10_000;
    let visionFunded = true;
    const calls: string[] = [];
    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      now: () => now,
      env: {
        DEEPSEEK_API_KEY: "ds-key",
        OPENROUTER_API_KEY: "or-key",
      },
      fetcher: async (input, init) => {
        const url = String(input);
        if (url.endsWith("/key")) {
          calls.push("probe:openrouter");
          return Response.json({ data: { limit_remaining: visionFunded ? 5 : 0 } });
        }
        const body = JSON.parse(String(init?.body ?? "{}"));
        calls.push(`${url.includes("openrouter.ai") ? "openrouter" : "deepseek"}:${body.model}`);
        if (url.includes("openrouter.ai")) {
          if (!visionFunded) {
            return Response.json({ error: { message: "Insufficient credits" } }, { status: 402 });
          }
          expect(body.messages[0].content[1].image_url.url).toBe(sampleImage);
        }
        return okReply(String(body.model));
      },
    });
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "deepseek", model: "deepseek-v4-pro" },
        vision: { provider: "openrouter", model: "google/gemini-4-neon", zdr: true },
        fallbacks: [],
      },
    });

    const textAns = await hub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Summarize draft" }],
      turnRoutes: new Map(),
    });
    expect(textAns.model).toBe("deepseek-v4-pro");

    const imgAns = await hub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Verify draft layout", images: [sampleImage] }],
      turnRoutes: new Map(),
    });
    expect(imgAns.model).toBe("google/gemini-4-neon");
    expect(calls).toEqual(["deepseek:deepseek-v4-pro", "openrouter:google/gemini-4-neon"]);

    calls.length = 0;
    visionFunded = false;
    await expect(
      hub.chat({
        slot: "assistant",
        messages: [{ role: "user", content: "Verify again", images: [sampleImage] }],
        turnRoutes: new Map(),
      }),
    ).rejects.toMatchObject({ issue: { status: 402 } });
    expect(hub.providerSnapshot("openrouter").status).toBe("empty");

    visionFunded = true;
    now += 59_999;
    await expect(
      hub.chat({
        slot: "assistant",
        messages: [{ role: "user", content: "Too early for recheck", images: [sampleImage] }],
        turnRoutes: new Map(),
      }),
    ).rejects.toMatchObject({ word: "busy", message: "No configured route accepts images." });
    expect(calls).toEqual(["openrouter:google/gemini-4-neon"]);

    now += 1;
    const recovered = await hub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Recheck after cooldown", images: [sampleImage] }],
      turnRoutes: new Map(),
    });
    expect(recovered.model).toBe("google/gemini-4-neon");
    expect(calls).toEqual(["openrouter:google/gemini-4-neon", "probe:openrouter", "openrouter:google/gemini-4-neon"]);
  });

  test("assistant slot with vision-capable assistant or main prefers slot chain first and uses routes.ai.vision only on failure", async () => {
    let failPrimary = false;
    const calls: string[] = [];
    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: {
        DEEPSEEK_API_KEY: "ds-key",
        OPENAI_API_KEY: "oa-key",
        OPENROUTER_API_KEY: "or-key",
      },
      fetcher: async (input, init) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? "{}"));
        const tag = url.includes("api.openai.com") ? "openai" : url.includes("openrouter.ai") ? "openrouter" : "deepseek";
        calls.push(`${tag}:${body.model}`);
        if (failPrimary && tag !== "openrouter") {
          return Response.json({ error: { message: "Upstream overloaded" } }, { status: 503 });
        }
        return okReply(String(body.model));
      },
    });

    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "deepseek", model: "deepseek-flash" },
        vision: { provider: "openrouter", model: "google/gemini-4-neon", zdr: true },
        fallbacks: [],
      },
    });

    const fromMain = await hub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Inspect screenshot", images: [sampleImage] }],
      turnRoutes: new Map(),
    });
    expect(fromMain.model).toBe("deepseek-flash");
    expect(calls).toEqual(["deepseek:deepseek-flash"]);

    calls.length = 0;
    failPrimary = true;
    const fromVisionFallback = await hub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Inspect screenshot", images: [sampleImage] }],
      turnRoutes: new Map(),
    });
    expect(fromVisionFallback.model).toBe("google/gemini-4-neon");
    expect(calls).toEqual(["deepseek:deepseek-flash", "openrouter:google/gemini-4-neon"]);

    calls.length = 0;
    failPrimary = false;
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "deepseek", model: "deepseek-v4-pro" },
        assistant: { provider: "openai", model: "gpt-6-luna" },
        vision: { provider: "openrouter", model: "google/gemini-4-neon", zdr: true },
        fallbacks: [],
      },
    });

    const fromAssistant = await hub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Inspect screenshot", images: [sampleImage] }],
      turnRoutes: new Map(),
    });
    expect(fromAssistant.model).toBe("gpt-6-luna");
    expect(calls).toEqual(["openai:gpt-6-luna"]);

    calls.length = 0;
    failPrimary = true;
    const assistantFallbackToVision = await hub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Inspect screenshot", images: [sampleImage] }],
      turnRoutes: new Map(),
    });
    expect(assistantFallbackToVision.model).toBe("google/gemini-4-neon");
    expect(calls).toEqual(["openai:gpt-6-luna", "openrouter:google/gemini-4-neon"]);
  });

  test("assistant slot with text-only main and unset routes.ai.vision auto-discovers vision model on image turns without text-turn provider drift", async () => {
    const orCalls: string[] = [];
    const orHub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: {
        DEEPSEEK_API_KEY: "ds-key",
        OPENROUTER_API_KEY: "or-key",
      },
      fetcher: async (input, init) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? "{}"));
        orCalls.push(`${url.includes("openrouter.ai") ? "openrouter" : "deepseek"}:${body.model}`);
        return okReply(String(body.model));
      },
    });
    orHub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "deepseek", model: "deepseek-v4-pro" },
        fallbacks: [],
      },
    });

    await orHub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Plain text question" }],
      turnRoutes: new Map(),
    });
    await orHub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Question with screenshot", images: [sampleImage] }],
      turnRoutes: new Map(),
    });
    expect(orCalls).toEqual(["deepseek:deepseek-v4-pro", "openrouter:google/gemini-4-neon"]);

    const oaCalls: string[] = [];
    const oaHub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: {
        GROQ_API_KEY: "gq-key",
        OPENAI_API_KEY: "oa-key",
      },
      fetcher: async (input, init) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? "{}"));
        oaCalls.push(`${url.includes("api.openai.com") ? "openai" : "groq"}:${body.model}`);
        return okReply(String(body.model));
      },
    });
    oaHub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "groq", model: "openai/gpt-oss-120b" },
        fallbacks: [],
      },
    });

    await oaHub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Plain text question" }],
      turnRoutes: new Map(),
    });
    await oaHub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Question with screenshot", images: [sampleImage] }],
      turnRoutes: new Map(),
    });
    expect(oaCalls).toEqual(["groq:openai/gpt-oss-120b", "openai:gpt-6-luna"]);

    const dsCalls: string[] = [];
    const dsHub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { DEEPSEEK_API_KEY: "ds-only" },
      fetcher: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        dsCalls.push(`deepseek:${body.model}`);
        return okReply(String(body.model));
      },
    });
    dsHub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "deepseek", model: "deepseek-v4-pro" },
        fallbacks: [],
      },
    });
    await dsHub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Plain text question" }],
      turnRoutes: new Map(),
    });
    await dsHub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Question with screenshot", images: [sampleImage] }],
      turnRoutes: new Map(),
    });
    expect(dsCalls).toEqual(["deepseek:deepseek-v4-pro", "deepseek:deepseek-flash"]);
  });

  test("assistant slot with text-only main and no vision-capable provider keys throws SvcFailure for image requests", async () => {
    const calls: string[] = [];
    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { GROQ_API_KEY: "gq-only" },
      fetcher: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        calls.push(String(body.model));
        return okReply(String(body.model));
      },
    });
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "groq", model: "openai/gpt-oss-120b" },
        fallbacks: [],
      },
    });

    const textAns = await hub.chat({
      slot: "assistant",
      messages: [{ role: "user", content: "Text turn still works" }],
      turnRoutes: new Map(),
    });
    expect(textAns.model).toBe("openai/gpt-oss-120b");
    expect(calls).toEqual(["openai/gpt-oss-120b"]);

    await expect(
      hub.chat({
        slot: "assistant",
        messages: [{ role: "user", content: "Check this screenshot", images: [sampleImage] }],
        turnRoutes: new Map(),
      }),
    ).rejects.toMatchObject({
      name: "SvcFailure",
      word: "busy",
      message: "No configured route accepts images.",
      issue: { kind: "images" },
    });
    expect(calls).toEqual(["openai/gpt-oss-120b"]);
  });

  test("writing slot retries once without reasoning fields when OpenRouter or an OpenAI-compatible endpoint rejects reasoning with 400", async () => {
    const orBodies: Array<Record<string, unknown>> = [];
    const orHub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { OPENROUTER_API_KEY: "or-key" },
      fetcher: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        orBodies.push(body);
        if (orBodies.length === 1) {
          return Response.json({ error: { message: "Provider returned error: reasoning is not supported" } }, { status: 400 });
        }
        return okReply("google/gemini-4-neon", "OpenRouter recap ok");
      },
    });
    orHub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "openrouter", model: "google/gemini-4-neon", zdr: true },
        writing: { provider: "openrouter", model: "google/gemini-4-neon", zdr: true },
        fallbacks: [],
      },
    });

    const orAns = await orHub.chat({
      slot: "writing",
      think: true,
      messages: [{ role: "user", content: "Draft event recap" }],
    });
    expect(orAns.text).toBe("OpenRouter recap ok");
    expect(orBodies).toHaveLength(2);
    expect(orBodies[0]?.reasoning).toEqual({ effort: "medium" });
    expect(orBodies[1]?.reasoning).toBeUndefined();
    expect(orBodies[1]?.reasoning_effort).toBeUndefined();
    expect(orBodies[1]?.thinking).toBeUndefined();

    const compatBodies: Array<Record<string, unknown>> = [];
    const compatHub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:testcity",
      env: { GEMINI_API_KEY: "gm-key" },
      fetcher: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        compatBodies.push(body);
        if (compatBodies.length % 2 === 1) {
          return Response.json({ error: { message: "Invalid parameter: reasoning_effort is not supported" } }, { status: 400 });
        }
        return okReply("gemini-4-neon", "OpenAI-compat recap ok");
      },
    });
    compatHub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "gemini", model: "gemini-4-neon" },
        writing: { provider: "gemini", model: "gemini-4-neon" },
        fallbacks: [],
      },
    });

    const compatWriting = await compatHub.chat({
      slot: "writing",
      think: true,
      messages: [{ role: "user", content: "Draft event recap" }],
    });
    expect(compatWriting.text).toBe("OpenAI-compat recap ok");
    expect(compatBodies).toHaveLength(2);
    expect(compatBodies[0]?.reasoning_effort).toBe("medium");
    expect(compatBodies[1]?.reasoning_effort).toBeUndefined();
    expect(compatBodies[1]?.reasoning).toBeUndefined();

    const compatNoThink = await compatHub.chat({
      slot: "assistant",
      think: false,
      messages: [{ role: "user", content: "Quick reply" }],
    });
    expect(compatNoThink.text).toBe("OpenAI-compat recap ok");
    expect(compatBodies).toHaveLength(4);
    expect(compatBodies[2]?.reasoning_effort).toBe("low");
    expect(compatBodies[3]?.reasoning_effort).toBeUndefined();

    const anthropicBodies: Array<Record<string, unknown>> = [];
    const anthropicAns = await callAnthropic({
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-5-5",
      key: "ant-key",
      timeoutMs: 5_000,
      fetcher: async (_url, init) => {
        anthropicBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        if (anthropicBodies.length === 1) {
          return Response.json({ error: { message: "output_config is not supported" } }, { status: 400 });
        }
        return Response.json({
          model: "claude-sonnet-5-5",
          stop_reason: "end_turn",
          usage: { input_tokens: 10, output_tokens: 4 },
          content: [{ type: "text", text: "Anthropic 5.5 ok" }],
        });
      },
      req: {
        think: false,
        messages: [{ role: "user", content: "Check adaptive compatibility" }],
      },
    });
    expect(anthropicAns.text).toBe("Anthropic 5.5 ok");
    expect(anthropicBodies).toHaveLength(2);
    expect(anthropicBodies[0]?.output_config).toEqual({ effort: "low" });
    expect(anthropicBodies[0]?.thinking).toEqual({ type: "between_tools" });
    expect(anthropicBodies[1]?.output_config).toBeUndefined();
    expect(anthropicBodies[1]?.thinking).toBeUndefined();
  });

  test("hub.chat aborts a primary stream emitting only keep-alive comments with 0 model events and fails over cleanly", async () => {
    const root = makeTempDir();
    let primaryCancelled = false;
    const hub = new CityServiceHub({
      root,
      city: "did:zu:city",
      env: {
        DEEPSEEK_API_KEY: "sk-ds",
        OPENROUTER_API_KEY: "sk-or",
      },
      fetcher: async (url) => {
        const href = String(url);
        if (href.includes("deepseek")) {
          const encoder = new TextEncoder();
          let timer: ReturnType<typeof setInterval> | undefined;
          return new Response(
            new ReadableStream<Uint8Array>({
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
                primaryCancelled = true;
              },
            }),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return sseResponse([
          'data: {"model":"openai/gpt-5.4","choices":[{"delta":{"content":"Recovered on backup."},"finish_reason":"stop"}],"usage":{"prompt_tokens":6,"completion_tokens":4,"total_tokens":10}}\n\n',
          "data: [DONE]\n\n",
        ]);
      },
    });
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "deepseek", model: "deepseek-flash" },
        fallbacks: [{ provider: "openrouter", model: "openai/gpt-5.4" }],
      },
    });

    const answer = await hub.chat({
      slot: "main",
      idleTimeoutMs: 45,
      messages: [{ role: "user", content: "Hello" }],
    });
    expect(primaryCancelled).toBe(true);
    expect(answer.text).toBe("Recovered on backup.");
  });
});
