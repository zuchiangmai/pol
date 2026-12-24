import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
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

test("writing capability profile enforces Embassy standing, routes to writing slot, stages attachments in the cloud computer, and monotonically narrows tools and plugins", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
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
                  { id: "read", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "inputs/talk.md" }) } },
                  {
                    id: "try_art",
                    type: "function",
                    function: { name: "draw_illustration", arguments: JSON.stringify({ prompt: "brain", aspect: "16:9" }) },
                  },
                  {
                    id: "try_embassy",
                    type: "function",
                    function: {
                      name: "propose_actions",
                      arguments: JSON.stringify({
                        title: "Outside grants",
                        summary: "Check access",
                        actions: [{ app: "embassy", command: "list", args: {} }],
                      }),
                    },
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

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      drawIllustration: async () => ({ bytes: new Uint8Array([1, 2, 3]), mime: "image/png" }),
    }),
  );

  const { provider, runner, gate } = agentProvider({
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
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    is: (asker, who) => {
      if (who === "anyone") return true;
      if (who === "resident") return asker === RESIDENT || asker === CURATOR || asker === COORD;
      if (who === "curator") return asker === CURATOR || asker === COORD;
      if (who === "coordinator") return asker === COORD;
      return false;
    },
    now: () => 20_000,
  });
  vm.attach(gate);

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
        uses: ["records", "blobs", "vision", "art"],
        plugins: ["events", "who", "embassy"],
        ask: "Polish this 55-minute talk.",
        attachments: [{ name: "talk.md", mime: "text/markdown", text: longTranscript }],
      },
      { asker: CURATOR, to: CITY },
    );

    expect(started.profile).toBe("writing");
    expect(started.role).toBe("editor");

    const jobId = String(started.job);
    let snap = await provider.call("view", { job: jobId }, { asker: CURATOR, to: CITY });
    for (let i = 0; i < 40 && snap.meta.state !== "done" && snap.meta.state !== "failed"; i++) {
      await new Promise((r) => setTimeout(r, 15));
      snap = await provider.call("view", { job: jobId }, { asker: CURATOR, to: CITY });
    }

    expect(snap.meta.state).toBe("done");
    expect(snap.meta.model).toBe("anthropic/claude-opus-4.6");
    expect(seenRequests.length).toBe(2);

    const firstReq = seenRequests[0]!;
    expect(firstReq.url).toContain("openrouter.ai/api/v1/chat/completions");
    expect(firstReq.body.model).toBe("anthropic/claude-opus-4.6");
    expect(firstReq.body.max_tokens).toBe(32_768);

    const sentTools = (firstReq.body.tools as Array<{ function: { name: string } }>).map((t) => t.function.name);
    expect(sentTools).toContain("pol_deliver_draft");
    expect(sentTools).not.toContain("pol_query_plugin");
    expect(sentTools).not.toContain("pol_draw_illustration");

    const [workspace] = [...vm.vmDirs.values()].map((d) => d.workspace);
    expect(readFileSync(join(workspace ?? "", "bots", `.task-${jobId}`, "inputs", "talk.md"), "utf8")).toContain("UNIQUE_TAIL_MARKER_53KB");

    const secondReqMessages = seenRequests[1]!.body.messages as Array<{ role: string; content: unknown; tool_call_id?: string }>;
    const artToolReply = secondReqMessages.find((m) => m.role === "tool" && m.tool_call_id === "try_art");
    const embassyToolReply = secondReqMessages.find((m) => m.role === "tool" && m.tool_call_id === "try_embassy");
    expect(sentTools).not.toContain("pol_draw_illustration");
    expect(artToolReply?.content).toMatch(/Tool draw_illustration (not found|is not available)/);
    expect(embassyToolReply?.content).toEqual([
      { type: "text", text: expect.stringContaining("plugin embassy is not granted"), cache_control: { type: "ephemeral" } },
    ]);
    expect(vm.shellCommands).toEqual([]);
  } finally {
    runner.dispose();
    await store.close();
    storage.close();
  }
});

test("assistant profile uses its pinned model and the Embassy capability ceiling", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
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
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      drawIllustration: async () => ({ bytes: new Uint8Array([1]), mime: "image/png" }),
    }),
  );
  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("ds-main-key"),
    hub,
    meter,
    completer: { provider: "Mock", model: "unused", chat: async () => ({ text: "unused", model: "unused", tokens: 1, cut: false }) },
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    is: (_asker, who) => who === "anyone" || who === "resident",
    now: () => 20_000,
  });
  vm.attach(gate);
  try {
    const started = await provider.call(
      "start",
      { profile: "assistant", uses: ["records", "art"], plugins: ["events", "embassy"], ask: "Answer briefly." },
      { asker: RESIDENT, to: CITY },
    );
    const jobId = String(started.job);
    let snap = await provider.call("view", { job: jobId }, { asker: RESIDENT, to: CITY });
    for (let i = 0; i < 40 && snap.meta.state !== "done" && snap.meta.state !== "failed"; i++) {
      await new Promise((r) => setTimeout(r, 15));
      snap = await provider.call("view", { job: jobId }, { asker: RESIDENT, to: CITY });
    }
    expect(snap.meta.state).toBe("done");
    expect(seenModel).toBe("deepseek-reasoner");
    expect(seenTools).not.toContain("pol_draw_illustration");
    expect(seenTools).toContain("pol_search_records");
  } finally {
    runner.dispose();
    await store.close();
    storage.close();
  }
});

test("role-only Demos dispatches auto-map to Embassy's 4 AI profiles, preserve device commandBus plugins, and allow coordinator on curator-gated operations", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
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
        capabilities: ["records", "web"],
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

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
    }),
  );

  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("ds-main-key"),
    hub,
    meter,
    completer: { provider: "Mock", model: "unused", chat: async () => ({ text: "unused", model: "unused", tokens: 1, cut: false }) },
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    is: (asker, who) => {
      if (who === "anyone") return true;
      if (who === "resident") return asker === RESIDENT || asker === COORD;
      if (who === "curator") return asker === CURATOR;
      if (who === "coordinator") return asker === COORD;
      return false;
    },
    now: () => 30_000,
  });
  vm.attach(gate);

  try {
    const generalStart = await provider.call(
      "start",
      { role: "general", plugins: ["events", "embassy", "notes"], ask: "Plan my week." },
      { asker: RESIDENT, to: CITY },
    );
    expect(generalStart.profile).toBe("assistant");
    await runner.drain();
    expect(seenModels[0]).toBe("anthropic/claude-sonnet-4.6");
    expect(seenToolsByCall[0]).toContain("pol_web_search");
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
    expect(seenToolsByCall[1]).not.toContain("pol_web_search");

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
    await store.close();
    storage.close();
  }
});

test("writing offers pictures on demand, respecting the current task, city and available routes", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const config = Config({});
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const offered: string[][] = [];
  const env = { OPENROUTER_API_KEY: "fixture", DEEPSEEK_API_KEY: "test" };
  const hub = new CityServiceHub({
    root: dir,
    city: CITY,
    env,
    fetcher: async (_url, init) => {
      const req: { tools: { function: { name: string } }[] } = JSON.parse(String(init?.body));
      offered.push(req.tools.map((tool) => tool.function.name));
      return Response.json({
        choices: [{ message: { content: "I'll prepare a draft." }, finish_reason: "stop" }],
        usage: { prompt_tokens: 17, completion_tokens: 9 },
      });
    },
  });
  const defaults = { ...hub.routes(), ai: { main: { provider: "deepseek", model: "deepseek-flash" }, fallbacks: [] } };
  hub.saveRoutes(defaults);
  const { runner, gate } = agentProvider({
    city: CITY,
    storage,
    store,
    config,
    hub,
    meter: memoryQuota(() => 500_000).register(agentMeter(config)).meter,
    tools: new ToolRegistry(
      createBuiltinTools({ storage, store, hub, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
    ),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    keys: new KeyState("test"),
    completer: {
      provider: "Test",
      model: "unused",
      async chat() {
        throw new Error("Use city routes.");
      },
    },
    is: () => true,
  });
  vm.attach(gate);
  async function start(ask: string, uses?: string[]) {
    const before = offered.length;
    const started = runner.start(COORD, {
      id: "run-" + before,
      bot: "content",
      continueBot: true,
      role: "editor",
      owner: COORD,
      ask,
      ...(uses ? { uses } : {}),
    });
    await runner.drain();
    expect(offered.length).toBe(before + 1);
    return { job: started.job, draw: offered.at(-1)?.includes("pol_draw_illustration") };
  }
  try {
    const first = await start("Draft an article about a garden.");
    expect(first.draw).toBe(true);
    const next = await start("从最近的演讲里选三场，写成图文稿，附出处，先给我审");
    expect(next).toEqual({ job: first.job, draw: true });
    expect((await start("Draft an illustrated article for review.", ["records", "blobs"])).draw).toBe(false);
    expect((await start("Draft an illustrated article for review.")).draw).toBe(true);
    hub.saveRoutes({ ...defaults, profiles: { writing: { capabilities: ["records", "blobs", "vision"] } } });
    expect((await start("写一篇图文稿。", ["records", "art"])).draw).toBe(false);
    hub.saveRoutes(defaults);
    expect((await start("写一篇图文稿。")).draw).toBe(true);
    env.OPENROUTER_API_KEY = "";
    expect((await start("写一篇图文稿。")).draw).toBe(false);
    expect(offered).toHaveLength(7);
    expect(vm.shellCommands).toEqual([]);
  } finally {
    runner.dispose();
    await store.close();
    storage.close();
  }
});
