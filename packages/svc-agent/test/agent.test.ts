import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { CityServiceHub, cityKeys, KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { Context, createVolatile, updateVolatile } from "cordis";
import { expect, test } from "vitest";
import { AgentHostService, agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../src/loop.ts";
import type { SandboxBackend, SandboxExecRequest } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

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

function makeHarness(dir: string, script: (req: AgentChatRequest) => Promise<AgentChatAnswer> | AgentChatAnswer, sandbox?: SandboxBackend) {
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({});
  const quota = memoryQuota(() => 10_000);
  const { meter } = quota.register(agentMeter(cfg));
  const keys = new KeyState("sk-test");
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    chat: async (req) => script(req),
  };
  let currentSandbox: SandboxBackend | undefined = sandbox;
  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => currentSandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      sandboxAutoApprove: cfg.sandboxAutoApprove,
    }),
  );
  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    tools,
    keys,
    completer,
    meter,
    getSandbox: () => currentSandbox,
    is: (asker, who) => who === "anyone" || asker === ALICE || asker === BOB,
    now: () => 10_000,
  });
  return {
    storage,
    store,
    cfg,
    tools,
    provider,
    runner,
    setSandbox: (next: SandboxBackend | undefined) => {
      currentSandbox = next;
    },
    cleanup: () => {
      runner.dispose();
      store.close();
      storage.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("async loop returns job id immediately, inherits record permissions, pauses for approval, and resumes across restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-loop-"));
  let turn = 0;
  const h = makeHarness(dir, (req) => {
    turn++;
    if (turn === 1) {
      return {
        text: "Let me inspect city notes first.",
        model: "mock-model",
        tokens: 100,
        cut: false,
        calls: [
          { id: "c_search", type: "function", function: { name: "search_records", arguments: JSON.stringify({ query: "secret" }) } },
          {
            id: "c_priv",
            type: "function",
            function: { name: "get_record", arguments: JSON.stringify({ by: BOB, type: "me/diary", key: "k1" }) },
          },
        ],
      };
    }
    if (turn === 2) {
      const toolOutputs = req.messages.filter((m) => m.role === "tool").map((m) => m.content);
      expect(toolOutputs.join("\n")).toContain("public-secret-agenda");
      expect(toolOutputs.join("\n")).not.toContain("bob-private-diary");
      expect(toolOutputs.join("\n")).toContain("private records belong to their writer");
      return {
        text: "I will propose a draft now.",
        model: "mock-model",
        tokens: 120,
        cut: false,
        calls: [
          {
            id: "c_draft",
            type: "function",
            function: {
              name: "propose_draft",
              arguments: JSON.stringify({ type: "note/item", key: "n1", summary: "Publish agenda", body: { text: "Agenda" } }),
            },
          },
        ],
      };
    }
    return {
      text: "Draft approved and ready.",
      model: "mock-model",
      tokens: 80,
      cut: false,
    };
  });

  try {
    await putTestRecord(h.storage, BOB, CITY, "note/item", "pub1", { text: "public-secret-agenda" }, 1_000);
    await putTestRecord(h.storage, BOB, CITY, "me/diary", "k1", { text: "bob-private-diary" }, 1_000);

    const started = await h.provider.call("start", { ask: "Check notes and draft an update" }, { asker: ALICE, to: CITY });
    expect(typeof started.job).toBe("string");
    expect(started.state).toBe("queued");

    await h.runner.drain();

    const paused = await h.provider.call("get", { job: String(started.job), after: 0 }, { asker: ALICE, to: CITY });
    expect(paused.state).toBe("waiting_approval");
    expect(paused.pending).toMatchObject({ callId: "c_draft", tool: "propose_draft" });
    await expect(h.provider.call("get", { job: String(started.job) }, { asker: BOB, to: CITY })).rejects.toMatchObject({ word: "none" });

    h.runner.dispose();
    h.store.close();

    const store2 = new AgentStore(agentDbPath(dir));
    expect(store2.recoverRunning(CITY, 11_000)).toEqual([]);
    const resumedHarness = agentProvider({
      config: h.cfg,
      city: CITY,
      store: store2,
      tools: h.tools,
      keys: new KeyState("sk-test"),
      completer: {
        provider: "Mock",
        model: "mock-model",
        chat: async () => ({ text: "Draft approved after restart.", model: "mock-model", tokens: 50, cut: false }),
      },
      meter: memoryQuota(() => 11_000).register(agentMeter(h.cfg)).meter,
      getSandbox: () => undefined,
      is: (asker) => asker === ALICE,
      now: () => 11_000,
    });
    try {
      const approved = await resumedHarness.provider.call(
        "approve",
        {
          job: String(started.job),
          callId: "c_draft",
          allow: true,
          input: JSON.stringify({ type: "note/item", key: "n1", summary: "Edited agenda", body: { text: "Edited" } }),
        },
        { asker: ALICE, to: CITY },
      );
      expect(approved.state).toBe("queued");
      await resumedHarness.runner.drain();

      const done = await resumedHarness.provider.call("get", { job: String(started.job), after: 0 }, { asker: ALICE, to: CITY });
      expect(done.state).toBe("done");
      expect(done.text).toBe("Draft approved after restart.");
    } finally {
      resumedHarness.runner.dispose();
      store2.close();
    }
  } finally {
    h.cleanup();
  }
});

test("prepareStep injects mid-run steer messages, respects volatile hot config, and runs sandbox_exec when enabled", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-steer-"));
  const executed: SandboxExecRequest[] = [];
  const fakeSandbox: SandboxBackend = {
    name: "fake-exe",
    async exec(req) {
      executed.push(req);
      return { stdout: "42\n", stderr: "", exitCode: 0, sandboxId: "sbx-1" };
    },
  };

  let releaseStep1!: () => void;
  const step1Gate = new Promise<void>((r) => {
    releaseStep1 = r;
  });
  let callCount = 0;
  const seenUserMessages: string[] = [];

  const h = makeHarness(
    dir,
    async (req) => {
      callCount++;
      for (const m of req.messages) {
        if (m.role === "user") seenUserMessages.push(m.content);
      }
      if (callCount === 1) {
        await step1Gate;
        return {
          text: "Running calculation in sandbox",
          model: "mock-model",
          tokens: 60,
          cut: false,
          calls: [
            {
              id: "c_sbx",
              type: "function",
              function: { name: "sandbox_exec", arguments: JSON.stringify({ language: "js", code: "console.log(6*7)" }) },
            },
          ],
        };
      }
      return { text: "Result is 42", model: "mock-model", tokens: 40, cut: false };
    },
    fakeSandbox,
  );

  try {
    updateVolatile(h.cfg.sandboxEnabled, createVolatile(true));
    updateVolatile(h.cfg.sandboxAutoApprove, createVolatile(true));

    const started = await h.provider.call("start", { ask: "Compute 6*7", sandbox: true }, { asker: ALICE, to: CITY });
    await Promise.resolve();
    await h.provider.call("say", { job: String(started.job), text: "Also mention units" }, { asker: ALICE, to: CITY });
    releaseStep1();
    await h.runner.drain();

    const final = await h.provider.call("get", { job: String(started.job), after: 0 }, { asker: ALICE, to: CITY });
    expect(final.state).toBe("done");
    expect(executed.length).toBe(1);
    expect(executed[0]?.language).toBe("js");
    expect(seenUserMessages).toContain("Also mention units");

    updateVolatile(h.cfg.enabled, createVolatile(false));
    await expect(h.provider.call("start", { ask: "Blocked while paused" }, { asker: ALICE, to: CITY })).rejects.toMatchObject({
      word: "busy",
    });
  } finally {
    h.cleanup();
  }
});

test("AgentHostService plugin extension registers custom tools and sandboxes and cleans up on fiber dispose", async () => {
  const root = new Context();
  const tools = new ToolRegistry();
  const defaultSandbox: SandboxBackend = {
    name: "default",
    async exec() {
      return { stdout: "", stderr: "", exitCode: 0 };
    },
  };
  const customSandbox: SandboxBackend = {
    name: "custom",
    async exec() {
      return { stdout: "custom", stderr: "", exitCode: 0 };
    },
  };
  try {
    const svc = new AgentHostService(root, tools, defaultSandbox);
    expect(svc.getSandbox()?.name).toBe("default");

    const child = root.use({
      name: "ext-plugin",
      inject: ["agent"],
      apply(ctx: Context) {
        ctx.agent.registerTool({
          name: "city_ping",
          description: "Ping",
          parameters: { type: "object", properties: {} },
          async execute() {
            return { pong: true };
          },
        });
        ctx.agent.setSandbox(customSandbox);
      },
    });
    await child;

    expect(tools.get("city_ping")).toBeDefined();
    expect(svc.getSandbox()?.name).toBe("custom");

    await child.dispose();
    expect(tools.get("city_ping")).toBeUndefined();
    expect(svc.getSandbox()?.name).toBe("default");
  } finally {
    await root.fiber.dispose();
  }
});

test("state call reflects CityServiceHub AI provider credentials when legacy agent key slot is empty", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-hub-state-"));
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({});
  const quota = memoryQuota(() => 10_000);
  const { meter } = quota.register(agentMeter(cfg));
  const keys = new KeyState(undefined);
  const hub = new CityServiceHub({ root: dir, city: CITY, env: {} });
  const completer: AgentCompleter = {
    provider: "DeepSeek",
    model: "deepseek-flash",
    chat: async () => ({ text: "ok", model: "deepseek-flash", tokens: 1, cut: false }),
  };
  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    tools: new ToolRegistry(),
    keys,
    hub,
    completer,
    meter,
    getSandbox: () => undefined,
    is: (asker, who) => who === "anyone" || asker === ALICE,
    now: () => 10_000,
  });

  try {
    const emptyState = await provider.call("state", {}, { asker: ALICE, to: CITY });
    expect(emptyState.key).toBe("missing");

    cityKeys(dir, CITY).write("ai", "sk-city-deepseek-from-embassy");
    hub.reloadKeys();

    const hubState = await provider.call("state", {}, { asker: ALICE, to: CITY });
    expect(hubState.key).toBe("unknown");
    expect(hubState.from).toBe("city");
    expect(hubState.provider).toBe("DeepSeek");
  } finally {
    runner.dispose();
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
