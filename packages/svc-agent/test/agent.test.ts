import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { CityServiceHub, cityKeys, KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { createVolatile, updateVolatile } from "cordis";
import { expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../src/loop.ts";
import { AGENT_ROLE_IDS, buildRoleSystemPrompt } from "../src/roles.ts";
import { exeDevSandbox, type SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm, GATE_URL, type PiVm } from "../src/testing.ts";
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

interface HarnessOptions {
  readonly piInstalled?: boolean;
  readonly sandbox?: (vm: PiVm) => SandboxBackend | undefined;
  readonly gateUrl?: () => string | undefined;
}

function makeHarness(
  dir: string,
  script: (req: AgentChatRequest) => Promise<AgentChatAnswer> | AgentChatAnswer,
  opts: HarnessOptions = {},
) {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-agent-vms-"));
  const vm = createPiVm(vmRoot, opts.piInstalled === undefined ? {} : { piInstalled: opts.piInstalled });
  const sandbox = opts.sandbox ? opts.sandbox(vm) : vm.sandbox();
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
    tools,
    keys,
    completer,
    meter,
    getSandbox: () => sandbox,
    getPublicGateUrl: opts.gateUrl ?? vm.getPublicGateUrl,
    is: (asker, who) => who === "anyone" || asker === ALICE || asker === BOB,
    now: () => 10_000,
  });
  vm.attach(gate);
  return {
    storage,
    store,
    cfg,
    tools,
    provider,
    runner,
    vm,
    sandbox,
    cleanup: () => {
      runner.dispose();
      store.close();
      storage.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(vmRoot, { recursive: true, force: true });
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
    const resumedSandbox = h.vm.sandbox();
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
      getSandbox: () => resumedSandbox,
      getPublicGateUrl: h.vm.getPublicGateUrl,
      is: (asker) => asker === ALICE,
      now: () => 11_000,
    });
    h.vm.attach(resumedHarness.gate);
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

test("mid-run say() steers the in-VM pi run, bash runs inside the cloud computer, and the operator switch pauses new jobs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-steer-"));
  let releaseStep1!: () => void;
  const step1Gate = new Promise<void>((r) => {
    releaseStep1 = r;
  });
  let callCount = 0;
  const seenUserMessages: string[] = [];
  let bashOutput = "";

  const h = makeHarness(dir, async (req) => {
    callCount++;
    for (const m of req.messages) {
      if (m.role === "user") seenUserMessages.push(m.content);
    }
    if (callCount === 1) {
      await step1Gate;
      return {
        text: "Running calculation in the cloud computer",
        model: "mock-model",
        tokens: 60,
        cut: false,
        calls: [{ id: "c_sbx", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "echo $((6*7))" }) } }],
      };
    }
    if (callCount === 2) {
      bashOutput = req.messages.filter((m) => m.role === "tool").at(-1)?.content ?? "";
    }
    return { text: "Result is 42", model: "mock-model", tokens: 40, cut: false };
  });

  try {
    const started = await h.provider.call("start", { ask: "Compute 6*7" }, { asker: ALICE, to: CITY });
    await Promise.resolve();
    await h.provider.call("say", { job: String(started.job), text: "Also mention units" }, { asker: ALICE, to: CITY });
    releaseStep1();
    await h.runner.drain();

    const final = await h.provider.call("get", { job: String(started.job), after: 0 }, { asker: ALICE, to: CITY });
    expect(final.state).toBe("done");
    expect(bashOutput.trim()).toBe("42");
    expect(seenUserMessages).toContain("Also mention units");
    expect(h.vm.piRuns.map((r) => r.prompt)).toEqual(["Compute 6*7", "Also mention units"]);

    updateVolatile(h.cfg.enabled, createVolatile(false));
    await expect(h.provider.call("start", { ask: "Blocked while paused" }, { asker: ALICE, to: CITY })).rejects.toMatchObject({
      word: "busy",
    });
  } finally {
    h.cleanup();
  }
});

test.each(AGENT_ROLE_IDS)("the %s role runs in a cloud computer even when no apps are granted", (role) => {
  const restricted = buildRoleSystemPrompt(role, { plugins: [], attachmentPaths: ["/workspace/inputs/deck.pdf"] });
  expect(restricted).toContain("cloud computer");
  expect(restricted).not.toMatch(/without (requiring )?a sandbox/);
  expect(restricted).toContain("inspect_deck");
  expect(restricted).toContain("No plugins are granted");
  expect(restricted).not.toContain("pol --list");
  expect(buildRoleSystemPrompt(role, { plugins: ["spaces"] })).toContain("pol --list --json");
});

test.each(["create", "init", "network"])("a cloud computer %s failure hides provider details in the job and events", async (phase) => {
  const sandbox = exeDevSandbox({
    baseUrl: "https://example.test",
    token: "test",
    image: "test",
    egress: "none",
    fetcher: async (_, init) => {
      if (phase === "network") throw new Error("private provider details");
      const command = String(init?.body);
      if (command.startsWith(phase === "create" ? "new " : "ssh ")) {
        return new Response("private provider details", { status: 503 });
      }
      return new Response("ok");
    },
  });
  const h = makeHarness(
    mkdtempSync(join(tmpdir(), "pol-agent-cloud-")),
    () => {
      throw new Error("Unexpected model call");
    },
    { sandbox: () => sandbox },
  );
  try {
    const started = await h.provider.call("start", { ask: "Hello" }, { asker: ALICE, to: CITY });
    await h.runner.drain();
    const failed = await h.provider.call("get", { job: String(started.job), after: 0 }, { asker: ALICE, to: CITY });
    expect(failed.state).toBe("failed");
    expect(failed.error).toBe("Couldn’t start the cloud computer. Try again.");
    expect(JSON.stringify(failed.events)).not.toContain("private provider details");
  } finally {
    h.cleanup();
    await sandbox.dispose?.();
  }
});

test("jobs fail fast without a cloud computer and fail clearly when the VM has no pi", async () => {
  const answer = (): AgentChatAnswer => ({ text: "unused", model: "mock-model", tokens: 1, cut: false });
  const cases: ReadonlyArray<{ readonly opts: HarnessOptions; readonly message: string }> = [
    { opts: { sandbox: () => undefined }, message: "The assistant needs a cloud computer: this city has no exe.dev key." },
    { opts: { gateUrl: () => undefined }, message: "The assistant needs a cloud computer: this city has no public site URL." },
    {
      opts: { gateUrl: () => "http://127.0.0.1:8080/.well-known/pol-agent-gate" },
      message: "The assistant needs a cloud computer: this city's site URL is not a public https address.",
    },
  ];
  for (const c of cases) {
    const h = makeHarness(mkdtempSync(join(tmpdir(), "pol-agent-nocloud-")), answer, c.opts);
    try {
      expect(h.runner.isReady()).toBe(false);
      expect(h.runner.cloudComputerProblem()).toBe(c.message);
      await expect(h.provider.call("start", { ask: "Hello" }, { asker: ALICE, to: CITY })).rejects.toMatchObject({
        word: "busy",
      });
      expect(() => h.runner.start(ALICE, { ask: "Hello" })).toThrow(c.message);
      expect(h.runner.list(ALICE)).toEqual([]);
    } finally {
      h.cleanup();
    }
  }

  const h = makeHarness(mkdtempSync(join(tmpdir(), "pol-agent-nopi-")), answer, { piInstalled: false });
  try {
    expect(h.runner.isReady()).toBe(true);
    const started = await h.provider.call("start", { ask: "Hello" }, { asker: ALICE, to: CITY });
    await h.runner.drain();
    const failed = await h.provider.call("get", { job: String(started.job) }, { asker: ALICE, to: CITY });
    expect(failed.state).toBe("failed");
    expect(failed.error).toBe("The assistant's cloud computer has no pi agent installed.");
    expect(h.vm.piRuns).toEqual([]);
  } finally {
    h.cleanup();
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
    getPublicGateUrl: () => GATE_URL,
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
