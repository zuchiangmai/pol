import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const COORD = "did:zu:cooooooooooooooooooooooo";
const CURATOR = "did:zu:cuuuuuuuuuuuuuuuuuuuuuuu";
const RESIDENT = "did:zu:rrrrrrrrrrrrrrrrrrrrrrrr";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-writing-profile-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

test("writing capability profile enforces Embassy standing, routes to writing slot, widens attachment preview, and monotonically narrows tools and plugins", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({ sandboxEnabled: true, sandboxAutoApprove: true });
  const quota = memoryQuota(() => 500_000);
  const { meter } = quota.register(agentMeter(cfg));

  const seenRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
  let callIndex = 0;
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    seenRequests.push({ url, body });
    callIndex += 1;
    if (callIndex === 1) {
      return new Response(
        JSON.stringify({
          model: "anthropic/claude-opus-4.6",
          usage: { total_tokens: 1500 },
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: "",
                tool_calls: [
                  {
                    id: "try_art",
                    type: "function",
                    function: { name: "draw_illustration", arguments: JSON.stringify({ prompt: "brain", aspect: "16:9" }) },
                  },
                  {
                    id: "try_embassy",
                    type: "function",
                    function: { name: "query_plugin", arguments: JSON.stringify({ plugin: "embassy" }) },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        model: "anthropic/claude-opus-4.6",
        usage: { total_tokens: 2400 },
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: "Completed editorial recap.",
            },
          },
        ],
      }),
      { status: 200 },
    );
  };

  const hub = new CityServiceHub({
    root: dir,
    city: CITY,
    env: {
      DEEPSEEK_API_KEY: "ds-main-key",
      OPENROUTER_API_KEY: "or-writing-key",
    },
    fetcher: fakeFetch,
  });

  hub.saveRoutes({
    ai: {
      main: { provider: "deepseek", model: "deepseek-chat" },
      fallbacks: [],
      writing: { provider: "openrouter", model: "anthropic/claude-opus-4.6", zdr: true },
    },
    art: { provider: "openrouter", model: "google/gemini-2.5-flash-image" },
    stt: { provider: "soniox", model: "stt-async-v5" },
    customProviders: [],
    profiles: {
      writing: {
        who: "curator",
        think: true,
        capabilities: ["records", "blobs", "vision"],
        plugins: ["events", "archive", "who", "post"],
      },
    },
  });

  const fakeSandbox: SandboxBackend = {
    name: "fake-sandbox",
    exec: async () => ({ stdout: "", stderr: "", exitCode: 0, timedOut: false }),
  };

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => fakeSandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
      drawIllustration: async () => ({ bytes: new Uint8Array([1, 2, 3]), mime: "image/png" }),
    }),
  );

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("ds-main-key"),
    hub,
    meter,
    completer: {
      provider: "Mock",
      model: "unused",
      chat: async () => ({ text: "unused", model: "unused", tokens: 1, cut: false }),
    },
    getSandbox: () => fakeSandbox,
    is: (asker, who) => {
      if (who === "anyone") return true;
      if (who === "resident") return asker === RESIDENT || asker === CURATOR || asker === COORD;
      if (who === "curator") return asker === CURATOR || asker === COORD;
      if (who === "coordinator") return asker === COORD;
      return false;
    },
    now: () => 20_000,
  });

  try {
    await expect(
      provider.call(
        "start",
        {
          profile: "writing",
          ask: "Polish this transcript.",
        },
        { asker: RESIDENT, to: CITY },
      ),
    ).rejects.toMatchObject({ word: "deny" });

    const longTranscript = `${"A".repeat(48_000)}UNIQUE_TAIL_MARKER_53KB`;
    const started = await provider.call(
      "start",
      {
        profile: "writing",
        uses: ["records", "blobs", "vision", "art", "sandbox"],
        plugins: ["events", "who", "embassy"],
        sandbox: true,
        ask: "Polish this 55-minute talk.",
        attachments: [{ name: "talk.md", mime: "text/markdown", text: longTranscript }],
      },
      { asker: CURATOR, to: CITY },
    );

    expect(started.profile).toBe("writing");
    expect(started.role).toBe("editor");

    const jobId = String(started.job);
    let snap = await provider.call("get", { job: jobId }, { asker: CURATOR, to: CITY });
    for (let i = 0; i < 40 && snap.state !== "done" && snap.state !== "failed"; i++) {
      await new Promise((r) => setTimeout(r, 15));
      snap = await provider.call("get", { job: jobId }, { asker: CURATOR, to: CITY });
    }

    expect(snap.state).toBe("done");
    expect(snap.model).toBe("anthropic/claude-opus-4.6");
    expect(seenRequests.length).toBe(2);

    const firstReq = seenRequests[0]!;
    expect(firstReq.url).toContain("openrouter.ai/api/v1/chat/completions");
    expect(firstReq.body.model).toBe("anthropic/claude-opus-4.6");
    expect(firstReq.body.max_tokens).toBe(16_384);

    const sentTools = (firstReq.body.tools as Array<{ function: { name: string } }>).map((t) => t.function.name);
    expect(sentTools).toContain("deliver_draft");
    expect(sentTools).toContain("query_plugin");
    expect(sentTools).not.toContain("draw_illustration");
    expect(sentTools).not.toContain("sandbox_exec");

    const sentMessages = firstReq.body.messages as Array<{ role: string; content: string }>;
    const userPrompt = sentMessages.find((m) => m.role === "user")?.content ?? "";
    expect(userPrompt).toContain("UNIQUE_TAIL_MARKER_53KB");

    const secondReqMessages = seenRequests[1]!.body.messages as Array<{ role: string; content: string; tool_call_id?: string }>;
    const artToolReply = secondReqMessages.find((m) => m.role === "tool" && m.tool_call_id === "try_art");
    const embassyToolReply = secondReqMessages.find((m) => m.role === "tool" && m.tool_call_id === "try_embassy");
    expect(artToolReply?.content).toContain("draw_illustration is disabled by this job's capability profile");
    expect(embassyToolReply?.content).toContain("plugin embassy is not granted");
  } finally {
    runner.dispose();
    store.close();
    storage.close();
  }
});

test("assistant profile uses its pinned model and the Embassy capability ceiling", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({ sandboxEnabled: false });
  const quota = memoryQuota(() => 500_000);
  const { meter } = quota.register(agentMeter(cfg));
  let seenModel = "";
  let seenTools: string[] = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as { model?: string; tools?: Array<{ function: { name: string } }> }) : {};
    seenModel = body.model ?? "";
    seenTools = (body.tools ?? []).map((tool) => tool.function.name);
    return new Response(
      JSON.stringify({
        model: body.model,
        usage: { total_tokens: 20 },
        choices: [{ finish_reason: "stop", message: { content: "Answered." } }],
      }),
      { status: 200 },
    );
  };
  const hub = new CityServiceHub({
    root: dir,
    city: CITY,
    env: { DEEPSEEK_API_KEY: "ds-main-key" },
    fetcher: fakeFetch,
  });
  hub.saveRoutes({
    ai: {
      main: { provider: "deepseek", model: "deepseek-chat" },
      fallbacks: [],
      assistant: { provider: "deepseek", model: "deepseek-reasoner" },
    },
    art: { provider: "openrouter", model: "google/gemini-2.5-flash-image" },
    stt: { provider: "soniox", model: "stt-async-v5" },
    customProviders: [],
    profiles: {
      assistant: { who: "resident", think: false, capabilities: ["records"], plugins: ["events"] },
    },
  });
  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: false,
      drawIllustration: async () => ({ bytes: new Uint8Array([1]), mime: "image/png" }),
    }),
  );
  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("ds-main-key"),
    hub,
    meter,
    completer: { provider: "Mock", model: "unused", chat: async () => ({ text: "unused", model: "unused", tokens: 1, cut: false }) },
    getSandbox: () => undefined,
    is: (_asker, who) => who === "anyone" || who === "resident",
    now: () => 20_000,
  });
  try {
    const started = await provider.call(
      "start",
      { profile: "assistant", uses: ["records", "art", "sandbox"], plugins: ["events", "embassy"], ask: "Answer briefly." },
      { asker: RESIDENT, to: CITY },
    );
    const jobId = String(started.job);
    let snap = await provider.call("get", { job: jobId }, { asker: RESIDENT, to: CITY });
    for (let i = 0; i < 40 && snap.state !== "done" && snap.state !== "failed"; i++) {
      await new Promise((r) => setTimeout(r, 15));
      snap = await provider.call("get", { job: jobId }, { asker: RESIDENT, to: CITY });
    }
    expect(snap.state).toBe("done");
    expect(seenModel).toBe("deepseek-reasoner");
    expect(seenTools).not.toContain("draw_illustration");
    expect(seenTools).toContain("search_records");
  } finally {
    runner.dispose();
    store.close();
    storage.close();
  }
});

test("role-only Demos dispatches auto-map to Embassy's 4 AI profiles, preserve device commandBus plugins, and allow coordinator on curator-gated operations", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({ sandboxEnabled: true, sandboxAutoApprove: true });
  const quota = memoryQuota(() => 500_000);
  const { meter } = quota.register(agentMeter(cfg));

  const seenModels: string[] = [];
  const seenToolsByCall: string[][] = [];
  const fakeFetch: typeof fetch = async (_input, init) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as { model?: string; tools?: Array<{ function: { name: string } }> }) : {};
    seenModels.push(body.model ?? "");
    seenToolsByCall.push((body.tools ?? []).map((tool) => tool.function.name));
    return new Response(
      JSON.stringify({
        model: body.model,
        usage: { total_tokens: 25 },
        choices: [
          {
            finish_reason: "stop",
            message: { content: "Completed role-routed task." },
          },
        ],
      }),
      { status: 200 },
    );
  };

  const hub = new CityServiceHub({
    root: dir,
    city: CITY,
    env: {
      DEEPSEEK_API_KEY: "ds-main-key",
      OPENROUTER_API_KEY: "or-key",
    },
    fetcher: fakeFetch,
  });
  hub.saveRoutes({
    ai: {
      main: { provider: "deepseek", model: "deepseek-chat" },
      fallbacks: [],
      writing: { provider: "openrouter", model: "anthropic/claude-opus-4.6" },
      assistant: { provider: "openrouter", model: "anthropic/claude-sonnet-4.6" },
      curation: { provider: "openrouter", model: "google/gemini-2.5-pro" },
      operations: { provider: "deepseek", model: "deepseek-reasoner" },
    },
    art: { provider: "openrouter", model: "google/gemini-2.5-flash-image" },
    stt: { provider: "soniox", model: "stt-async-v5" },
    customProviders: [],
    profiles: {
      assistant: {
        who: "resident",
        think: false,
        capabilities: ["records", "sandbox"],
        plugins: ["events"],
      },
      operations: {
        who: "curator",
        think: false,
        capabilities: ["records"],
        plugins: ["bulletin", "events"],
      },
    },
  });

  const fakeSandbox: SandboxBackend = {
    name: "fake-sandbox",
    exec: async () => ({ stdout: "", stderr: "", exitCode: 0, timedOut: false }),
  };

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => fakeSandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
    }),
  );

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("ds-main-key"),
    hub,
    meter,
    completer: { provider: "Mock", model: "unused", chat: async () => ({ text: "unused", model: "unused", tokens: 1, cut: false }) },
    getSandbox: () => fakeSandbox,
    is: (asker, who) => {
      if (who === "anyone") return true;
      if (who === "resident") return asker === RESIDENT || asker === COORD;
      if (who === "curator") return asker === CURATOR;
      if (who === "coordinator") return asker === COORD;
      return false;
    },
    now: () => 30_000,
  });

  try {
    const generalStart = await provider.call(
      "start",
      { role: "general", plugins: ["events", "embassy", "notes"], ask: "Plan my week." },
      { asker: RESIDENT, to: CITY },
    );
    expect(generalStart.profile).toBe("assistant");
    await runner.drain();
    expect(seenModels[0]).toBe("anthropic/claude-sonnet-4.6");
    expect(seenToolsByCall[0]).toContain("sandbox_exec");
    expect(store.getJob(String(generalStart.job))?.plugins).toEqual(["events", "notes"]);

    await expect(
      provider.call("start", { role: "clerk", ask: "Draft weekly bulletin." }, { asker: RESIDENT, to: CITY }),
    ).rejects.toMatchObject({ word: "deny" });

    const coordClerkStart = await provider.call(
      "start",
      { role: "clerk", owner: CITY, ask: "Draft weekly bulletin." },
      { asker: COORD, to: CITY },
    );
    expect(coordClerkStart.profile).toBe("operations");
    await runner.drain();
    expect(seenModels[1]).toBe("deepseek-reasoner");
    expect(seenToolsByCall[1]).not.toContain("sandbox_exec");

    const editorStart = await provider.call("start", { role: "editor", ask: "Draft essay." }, { asker: RESIDENT, to: CITY });
    expect(editorStart.profile).toBe("writing");
    await runner.drain();
    expect(seenModels[2]).toBe("anthropic/claude-opus-4.6");

    const curatorStart = await provider.call("start", { role: "curator", ask: "Catalog slides." }, { asker: RESIDENT, to: CITY });
    expect(curatorStart.profile).toBe("curation");
    await runner.drain();
    expect(seenModels[3]).toBe("google/gemini-2.5-pro");
  } finally {
    runner.dispose();
    store.close();
    storage.close();
  }
});
