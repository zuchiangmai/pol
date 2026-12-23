import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SseDecoder } from "@earendil-works/pi-ai/utils/sse";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  CityServiceHub,
  callAnthropic,
  callOpenAiCompatible,
  defaultCityRoutes,
  memoryLimits,
  meterChat,
  ProviderError,
  Quota,
  QuotaLedger,
  runBillable,
  runTranscription,
} from "../src/index.ts";

const payer = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const city = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
function fixture(amount = 1_000_000) {
  const root = mkdtempSync(join(tmpdir(), "pol-execution-"));
  const ledger = new QuotaLedger(join(root, "quota.db"));
  onTestFinished(() => {
    ledger.close();
    rmSync(root, { recursive: true, force: true });
  });
  const ai = new Quota({ ledger, limits: memoryLimits(), ai: { city, aliases: () => new Map(), roles: () => ["resident"] } }).ai;
  if (!ai) throw new Error("Missing ledger");
  ai.configure({ by: city, key: payer, amount, revision: 0 });
  const billing = { ledger: ai, payer, service: "agent", purpose: "translate", task: "article-3" };
  const bodies: string[] = [];
  const responses: Response[] = [];
  const held: number[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    if (!String(input).match(/chat\/completions|\/messages/)) return Response.json({});
    bodies.push(String(init?.body));
    held.push(ai.balance(payer).held);
    const next = responses.shift();
    if (!next) throw new Error("interrupted");
    return next;
  };
  const hub = new CityServiceHub({
    root,
    city,
    env: { DEEPSEEK_API_KEY: "demo", OPENROUTER_API_KEY: "demo", ANTHROPIC_API_KEY: "demo", OPENAI_API_KEY: "demo", ZHIPU_API_KEY: "demo" },
    fetcher,
  });
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: {
      main: { provider: "deepseek", model: "deepseek-flash" },
      fallbacks: [{ provider: "openrouter", model: "anthropic/claude-sonnet-4.6", zdr: true }],
    },
  });
  const req = { billing, maxTokens: 256, messages: [{ role: "user", content: "shorten this" }] };
  return { hub, bodies, held, responses, billing, ai, req, root, fetcher };
}
const complete = (cost: number, id = "chat-1") =>
  Response.json({
    id,
    usage: {
      prompt_tokens: 30,
      completion_tokens: 8,
      cost,
      cost_usd: cost,
      prompt_tokens_details: { cached_tokens: 11 },
      completion_tokens_details: { reasoning_tokens: 4 },
    },
    choices: [{ message: { content: "ok" } }],
  });
test.each([
  { provider: "anthropic", model: "claude-sonnet-4-6" },
  { provider: "deepseek", model: "deepseek-flash" },
])("stopping an active $provider call cancels transport and only reserves the outstanding attempt", async (main) => {
  const { ai, req, root } = fixture();
  const controller = new AbortController();
  const warn = vi.fn();
  const seen: (AbortSignal | null | undefined)[] = [];
  const hub = new CityServiceHub({
    root,
    city,
    env: { ANTHROPIC_API_KEY: "demo", DEEPSEEK_API_KEY: "demo", OPENROUTER_API_KEY: "demo" },
    warn,
    fetcher: async (_url, init) => {
      seen.push(init?.signal);
      controller.abort();
      init?.signal?.throwIfAborted();
      throw new Error("unexpected request");
    },
  });
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: { main, fallbacks: [{ provider: "openrouter", model: "google/gemini-4-neon" }] },
  });
  const active = { ...req, signal: controller.signal, turnRoutes: new Map() };
  const reason = await hub.chat(active).catch((error) => error);
  expect(controller.signal.aborted).toBe(true);
  expect(reason).toBe(controller.signal.reason);
  await expect(hub.chat(active)).rejects.toBe(controller.signal.reason);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.aborted).toBe(true);
  expect(warn).not.toHaveBeenCalled();
  expect(ai.history(payer).items).toMatchObject([{ state: "pending" }]);
  expect(ai.unresolved()).toMatchObject([main]);
});

test.each([0, 120])("a cancelled direct chat settles %i without emitting stale text or retrying", async (spent) => {
  const { ai, req } = fixture();
  const controller = new AbortController();
  let calls = 0;
  const onDelta = vi.fn();
  const send = () =>
    callOpenAiCompatible({
      providerLabel: "DeepSeek",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
      req: { ...req, signal: controller.signal, onDelta },
      key: "demo",
      timeoutMs: 1000,
      fetcher: async () => {
        calls++;
        controller.abort();
        return spent ? complete(spent / 1e6) : Response.json({ error: { message: "unsupported thinking" } }, { status: 400 });
      },
    });
  const reason = await send().catch((error) => error);
  expect(controller.signal.aborted).toBe(true);
  expect(reason).toBe(controller.signal.reason);
  await expect(send()).rejects.toBe(controller.signal.reason);
  expect(calls).toBe(1);
  expect(ai.history(payer).items).toHaveLength(1);
  expect(onDelta).not.toHaveBeenCalled();
  expect(ai.totals()).toEqual({ used: spent, spent, held: 0, pending: 0 });
});

test.each([undefined, "queued", "processing"])("Soniox %s metadata does not establish a charge before completion", async (status) => {
  const { ai, billing } = fixture();
  await expect(
    runTranscription({
      billing: { ...billing, service: "stt", purpose: "transcribe" },
      target: { provider: "soniox", model: "stt-async-v5" },
      microsPerSecond: 30,
      maxSeconds: 3,
      async execute(report) {
        report({ id: "accepted", status, audio_duration_ms: 1200 });
        throw new ProviderError("Soniox", 404);
      },
      durationMs: () => undefined,
    }),
  ).rejects.toThrow();
  expect(ai.history(payer).items).toMatchObject([{ state: "pending", ceiling: 90 }]);
  expect(ai.totals()).toEqual({ held: 0, pending: 90, spent: 0, used: 90 });
});

test("reported Soniox usage survives a failed job and a synchronous speech response needs no status", async () => {
  const { ai, billing } = fixture();
  const base = {
    billing: { ...billing, service: "stt", purpose: "transcribe" },
    microsPerSecond: 30,
    maxSeconds: 5,
    durationMs: () => undefined,
  };
  await expect(
    runTranscription({
      ...base,
      target: { provider: "soniox", model: "stt-async-v5" },
      async execute(report) {
        report({ id: "accepted", status: "queued", audio_duration_ms: 5000 });
        report({ status: "failed", usage: { seconds: 1.2 } });
        throw new ProviderError("Soniox", 502);
      },
    }),
  ).rejects.toThrow();
  await runTranscription({
    ...base,
    target: { provider: "openai", model: "whisper-1" },
    async execute(report) {
      report({ duration: 2.1 });
      return "ok";
    },
  });
  expect(ai.history(payer).items).toMatchObject([
    { state: "settled", units: 3, cost: 90 },
    { state: "settled", failed: true, units: 2, cost: 60 },
  ]);
});

test("a failed charge, compatibility retry and fallback have separate reserves within the same request", async () => {
  const { hub, bodies, held, responses, ai, req } = fixture();
  responses.push(
    Response.json({ error: { message: "unsupported thinking" } }, { status: 400 }),
    Response.json(
      { id: "charged-failure", error: { message: "busy" }, usage: { cost_usd: 0.00005, prompt_tokens: 5, completion_tokens: 2 } },
      { status: 503 },
    ),
    complete(0.00012),
  );
  const result = await hub.chat(req);
  expect(result.text).toBe("ok");
  expect(bodies).toHaveLength(3);
  expect(held.every((n) => n > 0)).toBe(true);
  expect(bodies.join("")).not.toMatch(/article-3|did:zu|billing|ledger/);
  const { items } = ai.history(payer);
  expect(items.map((r) => [r.reason, r.state, r.cost])).toEqual([
    ["fallback", "settled", 120],
    ["compatibility", "settled", 50],
    ["initial", "void", 0],
  ]);
  expect(new Set(items.map((r) => r.group)).size).toBe(1);
  expect(items[0]).toMatchObject({ input: 30, output: 8, read: 11, reasoning: 4, task: "article-3" });
  expect(items[1]).toMatchObject({ failed: true, input: 5 });
  expect(ai.totals()).toEqual({ spent: 170, pending: 0, held: 0, used: 170 });
  expect(ai.balance(city).spent).toBe(0);
});
test("direct Astra keeps the requested cap through billing without a legacy max_tokens field", async () => {
  const { req, fetcher, responses, bodies, ai } = fixture();
  responses.push(complete(0.00021));
  await callOpenAiCompatible({
    req: { ...req, maxTokens: 1000, think: false, temperature: 0.5 },
    providerId: "openai",
    providerLabel: "OpenAI",
    model: "gpt-6.3-astra",
    baseUrl: "https://api.openai.com/v1",
    fetcher,
    key: "demo",
    timeoutMs: 1000,
  });
  const [body] = bodies.map((b) => JSON.parse(b));
  expect(body).toMatchObject({ max_completion_tokens: 1000, reasoning_effort: "low" });
  expect(body.max_tokens).toBeUndefined();
  expect(body.temperature).toBeUndefined();
  expect(ai.balance(payer)).toMatchObject({ held: 0, spent: 210 });
});

test("native Claude keeps images in the tool result they came from", async () => {
  const { hub, req, responses, bodies } = fixture();
  hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: { provider: "anthropic", model: "claude-sonnet-5-5" }, fallbacks: [] } });
  responses.push(
    Response.json({ content: [{ type: "text", text: "chart" }], stop_reason: "end_turn", usage: { input_tokens: 2000, output_tokens: 2 } }),
  );
  await hub.chat({
    ...req,
    turnRoutes: new Map(),
    messages: [
      { role: "user", content: "Look" },
      { role: "assistant", content: "", tool_calls: [{ id: "read", type: "function", function: { name: "read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "read", content: "chart.png", images: ["data:image/png;base64,QUJD"] },
    ],
  });
  const last = JSON.parse(bodies[0] ?? "{}").messages.at(-1);
  expect(last.content).toEqual([
    {
      type: "tool_result",
      tool_use_id: "read",
      cache_control: { type: "ephemeral" },
      content: [
        { type: "text", text: "chart.png" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } },
      ],
    },
  ]);
});

test("Claude 5.5 never receives a manual thinking budget or an inflated output cap", async () => {
  const { hub, req, bodies, responses } = fixture();
  for (const model of ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"]) {
    hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: { provider: "anthropic", model }, fallbacks: [] } });
    for (const think of [true, false]) {
      responses.push(
        Response.json({
          content: [{ type: "text", text: "done" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
      );
      await hub.chat({ ...req, maxTokens: 6000, think });
    }
  }
  const sent = bodies.map((s) => JSON.parse(s));
  expect(sent.map((s) => s.max_tokens)).toEqual(Array(6).fill(6000));
  expect(sent.every((s) => s.thinking?.budget_tokens === undefined)).toBe(true);
  expect(sent[1].thinking).toEqual({ type: "between_tools" });
  expect(sent[3].thinking).toEqual({ type: "disabled" });
  expect(sent[5].output_config).toMatchObject({ effort: "low" });
});

test.each([
  ["gemini", "gemini-4-hydrogen"],
  ["groq", "openai/gpt-oss-20b"],
])("a direct %s fast call uses supported low effort", async (providerId, model) => {
  const { req, fetcher, responses, bodies } = fixture();
  responses.push(complete(0.00002));
  await callOpenAiCompatible({
    providerId,
    providerLabel: providerId,
    model,
    req: { ...req, think: false },
    baseUrl: "https://example.invalid",
    fetcher,
    key: "demo",
    timeoutMs: 1000,
  });
  expect(bodies.map((b) => JSON.parse(b))).toMatchObject([{ model, reasoning_effort: "low", max_tokens: 256 }]);
});

test.each([
  ["openrouter", "openai/gpt-6.3-astra"],
  ["openai", "gpt-6-luna"],
  ["openai", "gpt-6.3-astra"],
  ["zhipu", "glm-4.6v-flash"],
])("%s/%s accepts five screenshots without billing their encoded bytes as text", async (provider, model) => {
  const { hub, billing, responses, ai, bodies, held } = fixture();
  const main = { provider, model };
  hub.saveRoutes({ ...defaultCityRoutes(), ai: { main, vision: main, fallbacks: [] } });
  const image = `data:image/png;base64,${"AAAA".repeat(23_700)}`;
  responses.push(complete(provider === "zhipu" ? 0 : 0.000175));
  const req = {
    messages: [{ role: "user", content: "Read", images: Array<string>(5).fill(image) }],
    billing: { ...billing, purpose: "vision" },
    slot: "vision" as const,
    turnRoutes: new Map(),
    maxTokens: 512,
  };
  const result = await hub.chat(req);
  expect(result.tokens).toBe(38);
  expect(bodies).toHaveLength(1);
  const images = JSON.parse(bodies[0] ?? "{}").messages[0].content.slice(1);
  expect(images.map((part: { image_url: unknown }) => part.image_url)).toEqual(
    Array(5).fill(provider === "zhipu" ? { url: image } : { url: image, detail: "high" }),
  );
  expect(held[0]).toBeLessThan(300_000);
  expect(ai.balance(payer)).toMatchObject({ spent: provider === "zhipu" ? 0 : 175, pending: 0, held: 0 });
  expect(ai.history(payer).items[0]?.imageBytes).toBe(5 * image.length);
  const estimate = meterChat(main, req, "done", undefined).usage;
  expect(estimate.estimated).toBe(true);
  expect(estimate.inputTokens).toBeLessThan(70_000);
});

test("large inline images count towards transport bytes but not text tokens, even across a failover", async () => {
  const { hub, billing, responses, ai, held, bodies } = fixture(25_000);
  const main = defaultCityRoutes().ai.main;
  const neon = { provider: "openrouter", model: "google/gemini-4-neon", zdr: true };
  hub.saveRoutes({ ...defaultCityRoutes(), ai: { main, vision: neon, fallbacks: [neon] } });
  const image = `data:image/png;base64,${"AAAA".repeat(830_000)}`;
  const req = {
    messages: [{ role: "user", content: "Read", images: [image] }],
    billing: { ...billing, purpose: "vision" },
    slot: "vision" as const,
    turnRoutes: new Map(),
    maxTokens: 512,
  };
  responses.push(Response.json({ error: { message: "busy" } }, { status: 429 }), complete(0.000175));
  const result = await hub.chat(req);
  expect(result.tokens).toBe(38);
  expect(bodies.map((b) => JSON.parse(b).model)).toEqual([neon.model, main.model]);
  expect(held[0]).toBeGreaterThanOrEqual(2240 * 3 + 512 * 15);
  expect(held[0]).toBeLessThan(20_000);
  expect(held[1]).toBeLessThan(2_000);
  expect(ai.balance(payer)).toMatchObject({ spent: 175, pending: 0, held: 0 });
  expect(ai.history(payer).items.map((row) => row.imageBytes)).toEqual([image.length, image.length]);
  const missing = meterChat(neon, req, "done", undefined);
  expect(missing.usage).toMatchObject({ estimated: true });
  expect(missing.usage.inputTokens).toBeGreaterThanOrEqual(1120);
  expect(missing.usage.inputTokens).toBeLessThan(1300);
  await expect(hub.chat({ ...req, messages: [{ role: "user", content: "a".repeat(image.length) }] })).rejects.toMatchObject({
    word: "big",
  });
  expect(bodies).toHaveLength(2);
});

test("a direct Luna tool call uses non-reasoning Chat Completions with and without billing", async () => {
  const { req, fetcher, responses, bodies } = fixture();
  const tools = [{ type: "function", function: { name: "inspect", parameters: { type: "object" } } }];
  const { billing, ...base } = req;
  for (const account of [{ billing }, {}]) {
    responses.push(complete(0.00001));
    await callOpenAiCompatible({
      req: { ...base, ...account, think: true, tools },
      providerId: "openai",
      providerLabel: "OpenAI",
      model: "gpt-6-luna",
      baseUrl: "https://api.openai.com/v1",
      fetcher,
      key: "demo",
      timeoutMs: 1000,
    });
  }
  for (const body of bodies.map((b) => JSON.parse(b))) {
    expect(body).toMatchObject({ max_completion_tokens: 256, reasoning_effort: "none" });
    expect(body.max_tokens).toBeUndefined();
  }
});

test("a repeated Neon vision fallback can use the city Flash model with the same image and payer", async () => {
  const { hub, billing, responses, bodies, ai } = fixture();
  const main = defaultCityRoutes().ai.main;
  const neon = { provider: "openrouter", model: "google/gemini-4-neon", zdr: true };
  const image = "data:image/png;base64,QUJD";
  hub.saveRoutes({ ...defaultCityRoutes(), ai: { main, assistant: neon, vision: neon, fallbacks: [neon] } });
  expect(hub.aiChain("vision")).toEqual([neon, main]);
  responses.push(Response.json({ error: { message: "busy" } }, { status: 429 }), complete(0.000103));
  const result = await hub.chat({
    messages: [{ role: "user", content: "Read", images: [image] }],
    turnRoutes: new Map(),
    billing: { ...billing, purpose: "vision" },
    slot: "vision",
    maxTokens: 256,
  });
  expect(result.model).toBe(main.model);
  const sent = bodies.map((b) => JSON.parse(b));
  expect(sent.map((s) => s.model)).toEqual([neon.model, main.model]);
  expect(sent[0].provider).toMatchObject({ zdr: true, data_collection: "deny" });
  expect(sent.map((s) => s.messages[0].content[1].image_url.url)).toEqual([image, image]);
  const attempts = ai.history(payer).items;
  expect(attempts).toMatchObject([
    { reason: "fallback", purpose: "vision", cost: 103 },
    { reason: "initial", state: "void" },
  ]);
  expect(attempts[0]?.group).toBe(attempts[1]?.group);
  expect(ai.balance(payer)).toMatchObject({ held: 0, pending: 0, spent: 103 });
});

test("zero budget stops requests before sending and unknown prices never bypass it", async () => {
  const { hub, bodies, req } = fixture(0);
  await expect(hub.chat(req)).rejects.toMatchObject({ word: "full" });
  expect(bodies).toHaveLength(0);
  const f = fixture();
  await expect(
    callOpenAiCompatible({
      req: f.req,
      model: "no-price",
      baseUrl: "https://example.invalid",
      providerLabel: "custom",
      fetcher: f.fetcher,
      timeoutMs: 500,
      key: "",
    }),
  ).rejects.toThrow(/price/);
  expect(f.bodies).toHaveLength(0);
});
test("a cut or empty response can cost money even if the next route completes", async () => {
  const { hub, req, responses, ai } = fixture();
  responses.push(
    Response.json({
      id: "first",
      usage: { cost_usd: 0.00007, prompt_tokens: 30, completion_tokens: 1 },
      choices: [{ message: { content: "" } }],
    }),
    complete(0.0001),
  );
  await hub.chat({ ...req, turnRoutes: new Map() });
  expect(ai.balance(payer).spent).toBe(170);
  expect(ai.history(payer).items.map((r) => r.reason)).toEqual(["fallback", "initial"]);
});
test("Anthropic thinking compatibility attempts are separate with cache-aware usage", async () => {
  const { hub, req, responses, ai, bodies } = fixture();
  hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: { provider: "anthropic", model: "claude-sonnet-4-6" }, fallbacks: [] } });
  responses.push(
    Response.json({ error: { message: "thinking rejected" } }, { status: 400 }),
    Response.json({
      id: "abc",
      content: [{ type: "text", text: "done" }],
      usage: { input_tokens: 7, output_tokens: 2, cache_read_input_tokens: 10, cache_creation_input_tokens: 4 },
    }),
  );
  await hub.chat({ ...req, think: true, maxTokens: 4096 });
  expect(bodies).toHaveLength(2);
  expect(ai.history(payer).items.map((r) => [r.reason, r.cost])).toEqual([
    ["compatibility", 69],
    ["initial", 0],
  ]);
});
test("an interrupted attempt stays accountable, blocks an unaffordable follow-up and can be reconciled", async () => {
  const { billing, ai } = fixture(100);
  const quote = { ceiling: 80, provider: "demo", price: "per-image:80" };
  let sent = 0;
  const send = () =>
    runBillable(
      billing,
      quote,
      async () => {
        sent++;
        throw new ProviderError("demo", 0);
      },
      () => undefined,
    );
  await expect(send()).rejects.toBeInstanceOf(ProviderError);
  expect(ai.balance(payer)).toMatchObject({ held: 0, pending: 80, available: 20 });
  await expect(send()).rejects.toMatchObject({ word: "full", issue: { kind: "budget", scope: "personal", status: "pending" } });
  expect(sent).toBe(1);
  const attempt = ai.history(payer).items[0];
  if (!attempt) throw new Error("Missing attempt");
  ai.settle(attempt.id, { source: "reconciled", receipt: "supplier-receipt", cost: 41 });
  expect(ai.balance(payer)).toMatchObject({ held: 0, pending: 0, available: 59, spent: 41 });
});
test("a native Anthropic error settles its final usage once, including when the error crosses reads", async () => {
  const { req, ai, bodies, fetcher, responses } = fixture();
  const decoder = vi.spyOn(SseDecoder.prototype, "push");
  onTestFinished(() => {
    decoder.mockRestore();
  });
  const chunks = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"partial","usage":{"input_tokens":30}}}\n\n',
    'event: error\ndata: {"type":"error","error":{"code":529,"message":"busy"},"usa',
    'ge":{"output_tokens":8,"cost_usd":0.00009}}\n\n',
  ];
  responses.push(
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    ),
  );
  await expect(
    callAnthropic({
      baseUrl: "https://example.invalid",
      key: "demo",
      model: "claude-sonnet-4-6",
      timeoutMs: 1_000,
      fetcher,
      req: { ...req, onPiAiEvent: () => {} },
    }),
  ).rejects.toMatchObject({ status: 529, said: "busy" });
  expect(decoder.mock.calls.reduce((total, [chunk]) => total + chunk.byteLength, 0)).toBe(Buffer.byteLength(chunks.join("")));
  expect(bodies).toHaveLength(1);
  expect(ai.history(payer).items).toMatchObject([{ state: "settled", failed: true, cost: 90, input: 30, output: 8 }]);
});
test("a known stream charge survives a fault and duplicate usage snapshots are not added", async () => {
  const { hub, req, responses, ai } = fixture();
  const frames = [
    { id: "sse", choices: [{ delta: { content: "incomplete" } }] },
    { usage: { prompt_tokens: 30, completion_tokens: 6, cost_usd: 0.00003 } },
    { error: { code: 503, message: "interrupted" }, usage: { prompt_tokens: 30, completion_tokens: 8, cost_usd: 0.00009 } },
  ];
  responses.push(
    new Response(frames.map((row) => `data: ${JSON.stringify(row)}\n\n`).join(""), {
      headers: { "content-type": "text/event-stream" },
    }),
    complete(0.00012),
  );
  await hub.chat({ ...req, turnRoutes: new Map(), onDelta: () => {} });
  expect(ai.history(payer).items.map((r) => [r.state, r.cost, r.output])).toEqual([
    ["settled", 120, 8],
    ["settled", 90, 8],
  ]);
});
test("unconfirmed usage retains a separate estimate, receipt and reserve until the supplier confirms", async () => {
  const { hub, req, responses, ai } = fixture();
  responses.push(Response.json({ id: "incomplete-receipt", choices: [{ message: { content: "done" } }] }));
  await hub.chat(req);
  const row = ai.history(payer).items[0];
  if (!row) throw new Error("Missing AI attempt");
  expect(row.state).toBe("pending");
  expect(row.estimatedCost).toBeGreaterThanOrEqual(0);
  expect(row.cost).toBeUndefined();
  const item = ai.unresolved()[0];
  expect(item?.receipt).toBe("incomplete-receipt");
  expect(ai.balance(payer).used).toBe(row.ceiling);
  ai.settle(row.id, { cost: 5, receipt: "incomplete-receipt", source: "reconciled" });
  expect(ai.balance(payer).used).toBe(5);
  expect(ai.unresolved()).toHaveLength(0);
});
test("stale holds enter review on recovery and remain unavailable without financial evidence", () => {
  const { ai } = fixture();
  ai.reserve({ id: "lost", payer, service: "agent", purpose: "write", provider: "demo", ceiling: 45 });
  expect(ai.recover()).toBe(0);
  expect(ai.recover(Date.now() + 16 * 60 * 1000)).toBe(1);
  expect(ai.recover(Date.now() + 17 * 60 * 1000)).toBe(0);
  expect(ai.totals(payer)).toEqual({ spent: 0, held: 0, pending: 45, used: 45 });
  ai.settle("lost", { source: "waived", cost: 0 });
  expect(ai.totals(payer).used).toBe(0);
});
test("an affordable backup is selected without contacting an unaffordable primary", async () => {
  const { hub, req, bodies, responses, ai } = fixture(800);
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: { main: { provider: "anthropic", model: "claude-sonnet-4-6" }, fallbacks: [{ provider: "deepseek", model: "deepseek-flash" }] },
  });
  responses.push(complete(0.00001));
  await hub.chat(req);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toContain("deepseek-flash");
  expect(ai.totals(payer).spent).toBe(10);
});

test("a late timestamp cannot reprice the same preflighted request", async () => {
  const { hub, req, responses, ai } = fixture();

  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 12, 1, 30)));
    responses.push(
      Response.json({
        created: Date.UTC(2026, 11, 11, 2) / 1000,
        usage: { prompt_tokens: 100, completion_tokens: 100 },
        choices: [{ message: { content: "done" } }],
      }),
    );
    await hub.chat(req);
    expect(ai.totals(payer).spent).toBe(75);
  } finally {
    vi.useRealTimers();
  }
});

test("each provider attempt measures the payload without sending or retaining its account context", async () => {
  const { billing, hub, ai, bodies, responses } = fixture();
  const tools = [{ type: "function", function: { name: "index", description: "List", parameters: { type: "object" } } }];
  const result = "选中的正文 🪷";
  responses.push(Response.json({ error: { message: "busy" } }, { status: 429 }), complete(0.000012));
  await hub.chat({
    billing: { ...billing, bot: "content" },
    maxTokens: 128,
    tools,
    messages: [
      { role: "user", content: "川" },
      { role: "assistant", content: "", tool_calls: [{ id: "a", type: "function", function: { name: "index", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "a", content: result },
    ],
  });
  expect(bodies).toHaveLength(2);
  const { items } = ai.history(payer);
  expect(items).toHaveLength(2);
  for (const [i, row] of [...items].reverse().entries()) {
    const body = bodies[i] ?? "";
    expect(row).toMatchObject({
      bot: "content",
      requestBytes: Buffer.byteLength(body),
      resultBytes: Buffer.byteLength(result),
      imageBytes: 0,
      definitionBytes: Buffer.byteLength(JSON.stringify(JSON.parse(body).tools)),
    });
    expect(row.messageBytes).toBeGreaterThanOrEqual(3);
    expect(body).not.toContain('"bot":"content"');
  }
  expect(JSON.stringify(items)).not.toContain(result);
  expect(ai.totals(payer).spent).toBe(12);
});

test("a denied preflight preserves the responsible budget or missing quote through the billing adapter", async () => {
  const { ai, billing } = fixture(100);
  const execute = vi.fn(async () => "ok");
  const reserve = (ceiling?: number, who = payer) =>
    runBillable({ ...billing, payer: who }, { provider: "Mock", ceiling }, execute, () => undefined);
  await expect(reserve()).rejects.toMatchObject({ word: "busy", issue: { kind: "price" } });
  await expect(reserve(101)).rejects.toMatchObject({ word: "full", issue: { kind: "budget", scope: "personal", status: "insufficient" } });
  ai.configure({ key: city, amount: 0, revision: ai.revision(), by: payer });
  await expect(reserve(1, city)).rejects.toMatchObject({ word: "full", issue: { kind: "budget", scope: "city", status: "paused" } });
  ai.configure({ key: "total", amount: 50, revision: ai.revision(), by: city });
  await expect(reserve(51)).rejects.toMatchObject({ word: "full", issue: { kind: "budget", scope: "total", status: "insufficient" } });
  expect(execute).not.toHaveBeenCalled();
  expect(ai.history(payer).items).toEqual([]);
});

test("post-report transcription failures settle reported usage while rethrowing the original Error or 4xx status untouched", async () => {
  const { ai, billing } = fixture();
  const sttBilling = { ...billing, service: "stt", purpose: "transcribe" };
  const timingError = new Error("The recording needs timestamped speech.");
  const caughtNonProvider = await runTranscription({
    billing: sttBilling,
    target: { provider: "groq", model: "whisper-large-v3-turbo" },
    microsPerSecond: 10,
    maxSeconds: 10,
    async execute(report) {
      report({ duration: 3.2 });
      throw timingError;
    },
    durationMs: () => undefined,
  }).catch((err) => err);
  expect(caughtNonProvider).toBe(timingError);
  expect(caughtNonProvider).not.toBeInstanceOf(ProviderError);

  const caught400 = await runTranscription({
    billing: sttBilling,
    target: { provider: "openai", model: "whisper-1" },
    microsPerSecond: 10,
    maxSeconds: 10,
    async execute(report) {
      report({ usage: { cost_usd: 0.00004 } });
      throw new ProviderError("OpenAI", 400, "invalid audio container");
    },
    durationMs: () => undefined,
  }).catch((err) => err);
  expect(caught400).toBeInstanceOf(ProviderError);
  expect(caught400).toMatchObject({ provider: "OpenAI", status: 400, said: "invalid audio container" });
  expect(ai.history(payer).items).toMatchObject([
    { state: "settled", failed: true, cost: 40 },
    { state: "settled", failed: true, units: 10, cost: 100 },
  ]);
});
