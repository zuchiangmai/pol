import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "@pol/app-kit/testing";
import { PolLoader } from "@pol/boot";
import { type CallContext, Storage, SvcRegistry } from "@pol/host";
import { asArray, asObject, CityServiceHub, cityKeys, defaultCityRoutes, KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, retOf, secretKeySigner, signRecord, type ValueMap, valueProblem } from "@pol/zu";
import { Context, createVolatile, Service, updateVolatile } from "cordis";
import { expect, test, vi } from "vitest";
import * as demos from "../../../market/demos/src/index.ts";
import type { DemosModel } from "../../../market/demos/src/model.ts";
import * as svcAgent from "../src/agent.ts";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { MemoryCheckpointStore } from "../src/checkpoints.ts";
import { buildSystemPrompt } from "../src/roles.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../src/runner.ts";
import { exeDevSandbox, type SandboxBackend } from "../src/sandbox.ts";
import { SandboxCapacityError } from "../src/sandbox-capacity.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm, GATE_URL, type PiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const listWorkspace = { id: "inspect", type: "function", function: { name: "ls", arguments: "{}" } };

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
  readonly checkpoints?: MemoryCheckpointStore;
  readonly hub?: CityServiceHub;
  readonly now?: () => number;
  readonly sandbox?: (vm: PiVm) => SandboxBackend | undefined;
  readonly eligible?: () => boolean;
  readonly gateUrl?: () => string | undefined;
}

async function makeHarness(
  dir: string,
  script: (req: AgentChatRequest) => Promise<AgentChatAnswer> | AgentChatAnswer,
  opts: HarnessOptions = {},
) {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-agent-vms-"));
  const vm = createPiVm(vmRoot);
  const sandbox = opts.sandbox ? opts.sandbox(vm) : vm.sandbox();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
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
    ...(opts.hub ? { hub: opts.hub } : {}),
    ...(opts.checkpoints ? { checkpoints: opts.checkpoints } : {}),
    meter,
    getSandbox: () => sandbox,
    getPublicGateUrl: opts.gateUrl ?? vm.getPublicGateUrl,
    is: (asker, who) => (opts.eligible?.() ?? true) && (who === "anyone" || asker === ALICE || asker === BOB),
    now: opts.now ?? (() => 10_000),
  });
  vm.attach(gate);
  return {
    storage,
    store,
    meter,
    cfg,
    tools,
    provider,
    runner,
    vm,
    sandbox,
    cleanup: async () => {
      runner.dispose();
      await store.close();
      storage.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(vmRoot, { recursive: true, force: true });
    },
  };
}

test("async loop returns job id immediately, inherits record permissions, pauses for approval, and resumes across restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-loop-"));
  let turn = 0;
  const h = await makeHarness(dir, (req) => {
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
    const proposal = JSON.parse(String(asObject(paused.pending)?.input));
    expect(proposal).not.toHaveProperty("draft");
    expect(proposal).toHaveProperty("body");
    await expect(h.provider.call("get", { job: String(started.job) }, { asker: BOB, to: CITY })).rejects.toMatchObject({ word: "none" });

    h.runner.dispose();
    await h.store.close();

    const store2 = await AgentStore.open(agentDbPath(dir));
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
      await store2.close();
    }
  } finally {
    await h.cleanup();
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

  const h = await makeHarness(dir, async (req) => {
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
    expect(callCount).toBe(2);

    updateVolatile(h.cfg.enabled, createVolatile(false));
    await expect(h.provider.call("start", { ask: "Blocked while paused" }, { asker: ALICE, to: CITY })).rejects.toMatchObject({
      word: "busy",
    });
  } finally {
    await h.cleanup();
  }
});

test("one assistant keeps the active app boundaries without preloading workflows", () => {
  const restricted = buildSystemPrompt({ plugins: [], attachmentPaths: ["/workspace/inputs/deck.pdf"] });
  expect(restricted).toContain("cloud computer");
  expect(restricted).not.toMatch(/without (requiring )?a sandbox/);
  expect(restricted).toContain("/workspace/inputs/deck.pdf");
  expect(restricted).toContain("No plugins are granted");
  expect(restricted).not.toContain("pol --list");
  expect(buildSystemPrompt({ plugins: ["spaces"] })).toContain("pol --list --json");
  expect(buildSystemPrompt({ plugins: ["spaces"] })).not.toContain("pol archive");
  expect(buildSystemPrompt({ plugins: ["archive"], uses: ["web"] })).not.toContain("pol archive");
  const prompt = buildSystemPrompt({ plugins: ["archive"], uses: ["records"] });
  expect(prompt).not.toContain("pol archive index");
  expect(prompt).not.toContain("readRange");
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
  const h = await makeHarness(
    mkdtempSync(join(tmpdir(), "pol-agent-cloud-")),
    () => ({ text: "", model: "mock-model", tokens: 1, cut: false, calls: [listWorkspace] }),
    { sandbox: () => sandbox },
  );
  try {
    const started = await h.provider.call("start", { ask: "List files" }, { asker: ALICE, to: CITY });
    await h.runner.drain();
    const failed = await h.provider.call("get", { job: String(started.job), after: 0 }, { asker: ALICE, to: CITY });
    expect(failed.state).toBe("failed");
    expect(failed.error).toBe("Couldn’t start the cloud computer. Try again.");
    expect(JSON.stringify(failed.events)).not.toContain("private provider details");
  } finally {
    await h.cleanup();
    await sandbox.dispose?.();
  }
});

test("only the owner's personal chat carries draft selection across messages", async () => {
  const h = await makeHarness(mkdtempSync(join(tmpdir(), "pol-agent-chat-")), () => ({
    text: "Done.",
    model: "mock-model",
    tokens: 10,
    cut: false,
  }));
  const ctx = { asker: ALICE, to: CITY };
  const read = async (job: string, after = 0, caller: CallContext = ctx) => {
    const result = await h.provider.call("get", { job, after }, caller);
    return (asArray(result.events) ?? [])
      .map(asObject)
      .filter((ev) => ev?.kind === "user")
      .map((ev) => asObject(JSON.parse(String(ev?.data)))?.inChat);
  };
  try {
    const request = { bot: "pol", owner: ALICE, ask: "Build a personal site." };
    const job = String((await h.provider.call("start", request, ctx)).job);
    await h.runner.drain();
    expect(await read(job)).toEqual([true]);
    const cursor = h.store.maxEventSeq(job);
    await h.provider.call("say", { job, text: "Update the title." }, ctx);
    await h.runner.drain();
    expect(await read(job, cursor)).toEqual([true]);
    await expect(read(job, cursor, { ...ctx, holder: BOB, cap: "delegated" })).rejects.toMatchObject({ word: "deny" });
    await expect(h.provider.call("get", { job }, { asker: BOB, to: CITY })).rejects.toMatchObject({ word: "none" });
    h.store.appendEvent(job, "user", { text: "Excluded", inChat: false }, 10_000);
    expect(await read(job)).toEqual([true, true, false]);
    const stored = { ...request, city: CITY, asker: ALICE, slot: "main", think: false, now: 10_000 };
    for (const source of [{ asker: BOB }, { holder: BOB }, { cap: "delegated" }]) {
      const { job: other } = h.store.createJob({ ...stored, ...source });
      expect(await read(other.id)).toEqual([false]);
    }
    const background = h.runner.start(ALICE, request, { kind: "routine", eventPayload: {} });
    await h.runner.drain();
    expect(await read(background.job)).not.toContain(true);
  } finally {
    await h.cleanup();
  }
});

test("a writing bot can finish a large task and reuse an exhausted home job without erasing its history", async () => {
  let calls = 0;
  const routes: string[] = [];
  let lastUserHistory: string[] = [];
  const h = await makeHarness(mkdtempSync(join(tmpdir(), "pol-agent-home-")), (req) => {
    routes.push(`${req.slot}:${req.think}`);
    lastUserHistory = req.messages.filter((m) => m.role === "user").map((m) => m.content);
    calls++;
    if (calls <= 4) {
      return {
        text: "Inspecting the workspace",
        model: "mock-model",
        tokens: 85_000,
        cut: false,
        calls: [
          {
            id: `read_${calls}`,
            type: "function",
            function: { name: "read", arguments: JSON.stringify({ path: ".pol/SYSTEM.md", offset: calls, limit: 1 }) },
          },
        ],
      };
    }
    return { text: `Draft ${calls}`, model: "mock-model", tokens: 100, cut: false };
  });
  const ctx = { asker: ALICE, to: CITY };
  const bot = { bot: "content", continueBot: true, owner: ALICE, profile: "writing", maxSteps: 5 };
  try {
    const started = await h.provider.call("start", { ...bot, ask: "Prepare a draft" }, ctx);
    const job = String(started.job);
    await h.runner.drain();
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({ state: "done", steps: 5, tokens: 340_100 });
    h.store.updateJob(job, { state: "stopped", stopReason: "token limit reached", tokensUsed: 496_610, updatedAt: 10_000 });
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({
      state: "stopped",
      stopReason: expect.stringMatching(/processing limit.*new message/i),
    });
    const again = await h.provider.call("start", { ...bot, ask: "Revise the draft", slot: "main", think: true }, ctx);
    expect(again.job).toBe(job);
    await h.runner.drain();
    const afterRevise = await h.provider.call("get", { job }, ctx);
    expect(afterRevise).toMatchObject({
      state: "done",
      owner: ALICE,
      profile: "writing",
      steps: 6,
      tokens: 496_710,
    });
    await h.provider.call("say", { job, text: "Polish" }, ctx);
    await h.runner.drain();
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({ state: "done", steps: 7, tokens: 496_810 });
    expect(routes.slice(-2)).toEqual(["main:true", "main:true"]);
    expect(lastUserHistory).toEqual(["Prepare a draft", "Revise the draft", "Polish"]);
  } finally {
    await h.cleanup();
  }
});

test("a new message replaces a parked question without supplying an answer or resuming an obsolete choice", async () => {
  let calls = 0;
  const h = await makeHarness(mkdtempSync(join(tmpdir(), "pol-question-switch-")), () => {
    if (++calls === 1) {
      return {
        text: "Choose a format",
        model: "mock-model",
        tokens: 24,
        cut: false,
        calls: [
          { id: "format", type: "function", function: { name: "ask_owner", arguments: '{"prompt":"Choose","options":["Brief","Table"]}' } },
        ],
      };
    }
    return { text: "New topic delivered", model: "mock-model", tokens: 36, cut: false };
  });
  const ctx = { asker: ALICE, to: CITY };
  try {
    const conversation = { bot: "pol", owner: ALICE, continueBot: true };
    const initial = await h.provider.call("start", { ...conversation, ask: "Ask me which format to use" }, ctx);
    const job = String(initial.job);
    await h.runner.drain();
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({ state: "waiting_approval", question: { callId: "format" } });
    await h.provider.call("say", { job, text: "Supplement the next answer with examples" }, ctx);
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({ state: "waiting_approval", question: { callId: "format" } });
    const skip = { job, callId: "format", allow: false, input: JSON.stringify({ skip: true }) };
    await expect(h.provider.call("approve", { ...skip, callId: "stale" }, ctx)).rejects.toThrow(/does not match/);
    expect(await h.provider.call("approve", skip, ctx)).toMatchObject({ job, state: "stopped" });
    await h.runner.drain();
    expect(calls).toBe(1);
    const nextRequest = { ...conversation, id: "new-topic", ask: "Tell me about room booking instead" };
    expect(await h.provider.call("start", nextRequest, ctx)).toMatchObject({ job });
    expect(await h.provider.call("start", nextRequest, ctx)).toMatchObject({ job });
    await h.runner.drain();
    const current = await h.provider.call("get", { job, after: 0 }, ctx);
    expect(current.state).toBe("done");
    expect(current.question).toBeUndefined();
    expect(current.pending).toBeUndefined();
    expect(current.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "approval_res", data: expect.stringContaining('"skipped":true') }),
        expect.objectContaining({ kind: "user", data: expect.stringContaining("Tell me about room booking instead") }),
      ]),
    );
    await expect(h.provider.call("approve", { job, callId: "format", allow: true }, ctx)).rejects.toThrow(/not waiting/);
    expect(calls).toBe(2);
  } finally {
    await h.cleanup();
  }
});

test("an explicit token limit applies to each turn, including writing, and survives an approval", async () => {
  let calls = 0;
  const h = await makeHarness(mkdtempSync(join(tmpdir(), "pol-agent-cap-")), () => {
    calls++;
    if (calls === 2) {
      return {
        text: "Ask for confirmation",
        model: "mock-model",
        tokens: 1_000,
        cut: false,
        calls: [{ id: "confirm", type: "function", function: { name: "ask_owner", arguments: '{"prompt":"Continue?"}' } }],
      };
    }
    return { text: "Finished", model: "mock-model", tokens: 400, cut: false };
  });
  const ctx = { asker: ALICE, to: CITY };
  try {
    updateVolatile(h.cfg.maxTokensPerJob, createVolatile(1_000));
    const started = await h.provider.call("start", { ask: "Prepare", profile: "writing" }, ctx);
    const job = String(started.job);
    await h.runner.drain();
    await h.provider.call("say", { job, text: "Check with me" }, ctx);
    await h.runner.drain();
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({ state: "waiting_approval", tokens: 1_400 });
    await h.provider.call("approve", { job, callId: "confirm", allow: true }, ctx);
    await h.runner.drain();
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({
      state: "stopped",
      tokens: 1_400,
      stopReason: expect.stringMatching(/processing limit.*new message/i),
    });
    await h.provider.call("say", { job, text: "Try again" }, ctx);
    await h.runner.drain();
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({ state: "done", steps: 3, tokens: 1_800 });
  } finally {
    await h.cleanup();
  }
});

test("steering shares the current step allowance while a checkpoint follow-up starts a fresh turn", async () => {
  const h = await makeHarness(mkdtempSync(join(tmpdir(), "pol-agent-steer-cap-")), () => ({
    text: "Finished",
    model: "mock-model",
    tokens: 200,
    cut: false,
  }));
  const ctx = { asker: ALICE, to: CITY };
  try {
    const started = await h.provider.call("start", { ask: "Begin", maxSteps: 1 }, ctx);
    const job = String(started.job);
    await h.runner.drain();
    await h.provider.call("say", { job, text: "Follow up" }, ctx);
    await h.provider.call("say", { job, text: "Also check this" }, ctx);
    await h.runner.drain();
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({
      state: "stopped",
      stopReason: expect.stringMatching(/step limit.*new message/i),
      steps: 2,
    });
    await h.provider.call("restore", { job, seq: 1, ask: "Try another way" }, ctx);
    await h.runner.drain();
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({ state: "done", steps: 3, tokens: 600 });
  } finally {
    await h.cleanup();
  }
});

test("a turn keeps its working model after a fallback and starts a new route on follow-up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-route-"));
  const hub = new CityServiceHub({ root: dir, city: CITY, env: { DEEPSEEK_API_KEY: "mock" } });
  const selected: string[] = [];
  const fallback = { provider: "deepseek", model: "working" } as const;
  const chat = vi.spyOn(hub, "chat").mockImplementation(async ({ turnRoutes, slot = "main" }) => {
    selected.push(turnRoutes?.get(slot)?.model ?? "primary");
    turnRoutes?.set(slot, fallback);
    return {
      provider: "mock",
      model: "working",
      text: "Checked",
      tokens: 25,
      cut: false,
      ...(selected.length === 1
        ? { calls: [{ id: "check", type: "function", function: { name: "search_records", arguments: '{"query":"agenda"}' } }] }
        : {}),
    };
  });
  const h = await makeHarness(
    dir,
    () => {
      throw new Error("Expected a routed call");
    },
    { hub },
  );
  const ctx = { asker: ALICE, to: CITY };
  try {
    const job = String((await h.provider.call("start", { ask: "Find the agenda" }, ctx)).job);
    await h.runner.drain();
    await h.provider.call("say", { job, text: "New question" }, ctx);
    await h.runner.drain();
    expect(selected).toEqual(["primary", "working", "primary"]);
  } finally {
    chat.mockRestore();
    await h.cleanup();
  }
});

test("a long turn saves completed steps before the next model request and keeps its time limit", async () => {
  let now = 10_000;
  let calls = 0;
  let saved = false;
  const h = await makeHarness(
    mkdtempSync(join(tmpdir(), "pol-agent-progress-")),
    async (req) => {
      calls++;
      if (calls === 2) saved = h.store.getJob(req.user)?.checkpoints.length === 1;
      if (calls === 3) {
        await new Promise<void>((resolve) => req.signal?.addEventListener("abort", () => resolve(), { once: true }));
      }
      now += 250;
      return {
        model: "mock",
        tokens: 5,
        cut: false,
        text: "",
        calls: [
          {
            id: `step_${calls}`,
            type: "function",
            function: { name: "update_plan", arguments: JSON.stringify({ steps: [{ title: `Step ${calls}`, status: "done" }] }) },
          },
        ],
      };
    },
    { now: () => now },
  );
  try {
    updateVolatile(h.cfg.wallTimeMs, createVolatile(400));
    const { job } = h.runner.start(ALICE, { ask: "Prepare a draft" });
    await h.runner.drain();
    expect(saved).toBe(true);
    expect(calls).toBe(3);
    expect(h.store.getJob(job)).toMatchObject({ state: "stopped", stopReason: "wall time limit reached", plan: [{ title: "Step 2" }] });
    expect(h.store.getCheckpointState(job, 1)?.plan).toEqual([{ title: "Step 1", status: "done" }]);
    expect(h.store.getCheckpointState(job, 2)?.plan).toEqual([{ title: "Step 2", status: "done" }]);
  } finally {
    await h.cleanup();
  }
});

test("the wall deadline cancels the live request, saves work before stopping and resumes the same task", async () => {
  let requests = 0;
  let cancelled = false;
  let resumedWithProgress = false;
  const h = await makeHarness(mkdtempSync(join(tmpdir(), "pol-agent-timeout-")), async (req) => {
    requests++;
    const response = { model: "mock-model", text: "Finished", tokens: 20, cut: false };
    if (requests === 1)
      return {
        ...response,
        calls: [
          {
            id: "progress",
            type: "function",
            function: {
              name: "update_plan",
              arguments: JSON.stringify({
                steps: [
                  { title: "Inspect", status: "done" },
                  { title: "Draft", status: "in_progress" },
                ],
              }),
            },
          },
        ],
      };
    if (requests === 2) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2_000);
        req.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            cancelled = true;
            resolve();
          },
          { once: true },
        );
      });
      return {
        ...response,
        calls: [
          {
            id: "late",
            type: "function",
            function: { name: "update_plan", arguments: JSON.stringify({ steps: [{ title: "Late", status: "done" }] }) },
          },
        ],
      };
    }
    resumedWithProgress = req.messages.some((m) => m.role === "tool" && m.content.includes("Inspect"));
    return response;
  });
  const ctx = { asker: ALICE, to: CITY };
  try {
    updateVolatile(h.cfg.wallTimeMs, createVolatile(1_000));
    const job = String((await h.provider.call("start", { ask: "Review the agenda" }, ctx)).job);
    await h.runner.drain();
    const stopped = h.store.getJob(job);
    const events = h.store.eventsAfter(job, 0);
    expect(cancelled).toBe(true);
    expect(stopped).toMatchObject({
      state: "stopped",
      stopReason: "wall time limit reached",
      plan: [{ title: "Inspect" }, { title: "Draft" }],
    });
    expect(events.slice(-2).map((e) => e.kind)).toEqual(["checkpoint", "stopped"]);
    expect(h.store.getCheckpointState(job, h.store.selectedWorkspace(job) ?? 0)).toMatchObject({
      workspaceArchive: false,
      workspaceSeq: null,
      plan: stopped?.plan,
    });
    h.runner.say(ALICE, job, "/resume " + events.at(-1)?.seq);
    await h.runner.drain();
    expect(h.store.getJob(job)).toMatchObject({ taskId: stopped?.taskId, state: "done" });
    expect(resumedWithProgress).toBe(true);
    expect(requests).toBe(3);
    expect(h.store.eventsAfter(job, 0).some((e) => e.data.includes("Late"))).toBe(false);
  } finally {
    await h.cleanup();
  }
});

test("storage errors during a timeout still leave a terminal event and keep the last recovery point", async () => {
  const checkpoints = new MemoryCheckpointStore();
  const h = await makeHarness(
    mkdtempSync(join(tmpdir(), "pol-agent-full-")),
    async (req) => {
      if (req.messages.some((m) => m.content === "Continue"))
        await new Promise<void>((resolve) => req.signal?.addEventListener("abort", () => resolve(), { once: true }));
      return { text: "Ready", model: "mock", tokens: 10, cut: false };
    },
    { checkpoints },
  );
  try {
    const { job } = h.runner.start(ALICE, { ask: "Begin" });
    await h.runner.drain();
    expect(h.store.selectedWorkspace(job)).toBe(1);
    vi.spyOn(checkpoints, "save").mockImplementation(() => {
      throw new Error("disk full");
    });
    updateVolatile(h.cfg.wallTimeMs, createVolatile(1_000));
    h.runner.say(ALICE, job, "Continue");
    await h.runner.drain();
    expect(h.store.getJob(job)).toMatchObject({ state: "stopped", stopReason: expect.stringMatching(/couldn’t be saved/) });
    expect(h.store.selectedWorkspace(job)).toBe(1);
    expect(h.store.eventsAfter(job, 0).at(-1)?.kind).toBe("stopped");
  } finally {
    await h.cleanup();
  }
});

test("a timeout while saving an approval cannot leave a stopped conversation waiting for an answer", async () => {
  let saves = 0;
  const h = await makeHarness(
    mkdtempSync(join(tmpdir(), "pol-agent-approval-timeout-")),
    () => ({
      model: "mock-model",
      tokens: 10,
      cut: false,
      text: "",
      calls: [
        listWorkspace,
        { id: "late_approval", type: "function", function: { name: "ask_owner", arguments: '{"prompt":"Continue?"}' } },
      ],
    }),
    {
      sandbox: (vm) => {
        const sandbox = vm.sandbox();
        const save = sandbox.exportWorkspace;
        if (!save) throw new Error("Expected workspace export support");
        return {
          ...sandbox,
          async exportWorkspace(...args) {
            if (++saves === 1) await new Promise((resolve) => setTimeout(resolve, 1200));
            return save(...args);
          },
        };
      },
    },
  );
  try {
    updateVolatile(h.cfg.wallTimeMs, createVolatile(1_000));
    const { job } = h.runner.start(ALICE, { ask: "Check before proceeding" });
    await h.runner.drain();
    expect(saves).toBeGreaterThan(0);
    expect(h.store.getJob(job)?.state).toBe("stopped");
    expect(h.store.getJob(job)?.pending).toBeUndefined();
    const events = h.store.eventsAfter(job, 0);
    expect(events.some((e) => e.kind === "approval_req")).toBe(false);
    expect(events.at(-1)?.kind).toBe("stopped");
  } finally {
    await h.cleanup();
  }
});

test("an approval pause excludes owner wait time and active steps after approval complete cleanly", async () => {
  let now = 10_000;
  let calls = 0;
  const h = await makeHarness(
    mkdtempSync(join(tmpdir(), "pol-agent-deadline-")),
    () => {
      calls++;
      now += 5_000;
      if (calls >= 3) {
        return {
          text: "Completed after owner approvals.",
          model: "mock-model",
          tokens: 100,
          cut: false,
        };
      }
      return {
        text: "Waiting",
        model: "mock-model",
        tokens: 100,
        cut: false,
        calls: [{ id: `confirm_${calls}`, type: "function", function: { name: "ask_owner", arguments: '{"prompt":"Continue?"}' } }],
      };
    },
    { now: () => now },
  );
  const ctx = { asker: ALICE, to: CITY };
  try {
    updateVolatile(h.cfg.wallTimeMs, createVolatile(300));
    const started = await h.provider.call("start", { ask: "Begin" }, ctx);
    const job = String(started.job);
    await h.runner.drain();
    await new Promise((resolve) => setTimeout(resolve, 420));
    now += 60_000;
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({ state: "waiting_approval", steps: 1 });
    await h.provider.call("approve", { job, callId: "confirm_1", allow: true }, ctx);
    await h.runner.drain();
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({ state: "waiting_approval", steps: 2 });
    await h.provider.call("approve", { job, callId: "confirm_2", allow: true }, ctx);
    await h.runner.drain();
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({
      state: "done",
      text: "Completed after owner approvals.",
      steps: 3,
    });
  } finally {
    await h.cleanup();
  }
});

test("a follow-up during checkpoint export waits for the finished turn and reaches pi", async () => {
  let markSaving!: () => void;
  let finishSaving!: () => void;
  const saving = new Promise<void>((resolve) => {
    markSaving = resolve;
  });
  const waitForSave = new Promise<void>((resolve) => {
    finishSaving = resolve;
  });
  const seenTurns: string[][] = [];
  const h = await makeHarness(
    mkdtempSync(join(tmpdir(), "pol-agent-queue-")),
    (req) => {
      if (!req.messages.some((m) => m.role === "tool"))
        return { text: "", model: "mock-model", tokens: 1, cut: false, calls: [listWorkspace] };
      seenTurns.push(req.messages.filter((m) => m.role === "user").map((m) => m.content));
      return { text: "Finished", model: "mock-model", tokens: 25, cut: false };
    },
    {
      sandbox: (vm) => {
        const sandbox = vm.sandbox();
        const save = sandbox.exportWorkspace;
        if (!save) throw new Error("Expected workspace export support");
        return {
          ...sandbox,
          async exportWorkspace(...args) {
            markSaving();
            await waitForSave;
            return save(...args);
          },
        };
      },
    },
  );
  const ctx = { asker: ALICE, to: CITY };
  try {
    const started = await h.provider.call("start", { ask: "Begin", maxSteps: 2 }, ctx);
    const job = String(started.job);
    await saving;
    const next = await h.provider.call("say", { job, text: "Follow up" }, ctx);
    finishSaving();
    await h.runner.drain();
    expect(next.state).toBe("queued");
    expect(seenTurns).toEqual([["Begin"], ["Begin", "Follow up"]]);
    expect(await h.provider.call("get", { job }, ctx)).toMatchObject({ state: "done", steps: 3, tokens: 51 });
  } finally {
    finishSaving();
    await h.cleanup();
  }
});

test("the agent preserves provider usage and cache details returned by the city hub", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-usage-"));
  const hub = new CityServiceHub({ root: dir, city: CITY, env: { DEEPSEEK_API_KEY: "mock" } });
  const usage = { inputTokens: 165, outputTokens: 35, cacheReadTokens: 80, cacheWriteTokens: 0, estimated: false };
  const answer = { provider: "mock", model: "mock-model", text: "Finished", tokens: 200, cut: false, usage };
  const chat = vi.spyOn(hub, "chat").mockResolvedValue(answer);
  const h = await makeHarness(
    dir,
    () => {
      throw new Error("Expected a routed call");
    },
    { hub },
  );
  try {
    const result = await h.runner.callModelForJob("test", {
      messages: [{ role: "user", content: "Check" }],
      slot: "main",
      maxTokens: 500,
      think: false,
      user: "test",
    });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ tokens: 200, usage });
  } finally {
    chat.mockRestore();
    await h.cleanup();
  }
});

test.each([true, false])("chat needs no computer, configured = %s", async (configured) => {
  const requests: AgentChatRequest[] = [];
  const h = await makeHarness(
    mkdtempSync(join(tmpdir(), "pol-agent-nocloud-")),
    (req) => {
      requests.push(req);
      return { text: "Hello!", model: "mock-model", tokens: 1, cut: false };
    },
    configured ? {} : { sandbox: () => undefined },
  );
  try {
    expect(h.runner.isReady()).toBe(true);
    expect(Boolean(h.runner.cloudComputerProblem())).toBe(!configured);
    const started = await h.provider.call("start", { ask: "Hello" }, { asker: ALICE, to: CITY });
    await h.runner.drain();
    expect((await h.runner.get(ALICE, String(started.job))).job).toMatchObject({ state: "done", text: "Hello!" });
    expect(requests).toHaveLength(1);
    expect(h.vm.rawCommands).toEqual([]);
    expect(h.vm.createdVms).toEqual([]);
    const names = requests[0]?.tools?.map((t) => t.function.name) ?? [];
    for (const tool of ["read", "write", "bash", "edit", "ls"]) expect(names.includes(tool)).toBe(configured);
    if (!configured) expect(requests[0]?.messages[0]?.content).not.toContain("/workspace");
  } finally {
    await h.cleanup();
  }
});

test("an authorized inline image and a routine ask no computer, then the first file tool sees the current files", async () => {
  const requests: AgentChatRequest[] = [];
  const h = await makeHarness(mkdtempSync(join(tmpdir(), "pol-on-demand-")), (req) => {
    requests.push(req);
    const answer = { text: "Ready.", model: "mock-model", tokens: 1, cut: false };
    if (req.messages.at(-1)?.content === "List files") return { ...answer, text: "", calls: [listWorkspace] };
    return answer;
  });
  try {
    const portrait = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
    const { job } = h.runner.start(ALICE, {
      bot: "editor",
      ask: "Describe this image",
      attachments: [{ name: "picture.webp", mime: "image/webp", base64: portrait }],
    });
    await h.runner.drain();
    expect(requests[0]?.messages.some((m) => m.images?.length)).toBe(true);
    const schedule = h.runner.start(ALICE, { bot: "helper", ask: "Remind me" }, { kind: "routine", eventPayload: {} });
    await h.runner.drain();
    expect(h.store.getJob(schedule.job)?.state).toBe("done");
    expect(h.vm.rawCommands).toEqual([]);
    h.runner.say(ALICE, job, "List files");
    await h.runner.drain();
    expect(h.store.getJob(job)?.state).toBe("done");
    expect(h.vm.createdVms).toHaveLength(1);
    expect(requests.at(-1)?.messages.some((m) => m.role === "tool" && m.content.includes("inputs"))).toBe(true);
    const before = h.vm.rawCommands.length;
    h.runner.say(ALICE, job, "Thank you");
    await h.runner.drain();
    expect(h.vm.rawCommands).toHaveLength(before);
    expect(h.store.getCheckpointState(job, 3)?.workspaceSeq).toBe(2);
  } finally {
    await h.cleanup();
  }
});

test.each(["cancel", "revoke"])("during first activation, %s prevents staging and execution", async (mode) => {
  let eligible = true;
  let ready!: () => void;
  let proceed!: () => void;
  const starting = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  const stage = vi.fn();
  const open = vi.fn();
  const h = await makeHarness(
    mkdtempSync(join(tmpdir(), "pol-workspace-access-")),
    () => ({
      text: "",
      model: "mock-model",
      tokens: 1,
      cut: false,
      calls: [listWorkspace],
    }),
    {
      eligible: () => eligible,
      sandbox: (vm) => ({
        ...vm.sandbox(),
        stageFiles: stage,
        openExecutionEnv: open,
        async ensureSession() {
          ready();
          await pending;
        },
      }),
    },
  );
  try {
    const { job } = h.runner.start(ALICE, { bot: "editor", ask: "List files" });
    await starting;
    if (mode === "cancel") h.runner.stop(ALICE, job);
    else eligible = false;
    proceed();
    await h.runner.drain();
    expect(stage).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(h.store.getJob(job)?.state).toBe(mode === "cancel" ? "stopped" : "failed");
  } finally {
    proceed();
    await h.cleanup();
  }
});

test("a busy pool retries only workspace setup without replaying the paid model call", async () => {
  const requests: AgentChatRequest[] = [];
  const h = await makeHarness(mkdtempSync(join(tmpdir(), "pol-retry-workspace-")), (req) => {
    requests.push(req);
    return { text: "ok", model: "mock-model", tokens: 5, cut: false, ...(requests.length === 1 ? { calls: [listWorkspace] } : {}) };
  });
  try {
    if (!h.sandbox) throw new Error("Missing test sandbox");
    const acquire = vi.spyOn(h.sandbox, "ensureSession").mockRejectedValueOnce(new SandboxCapacityError());
    const { job } = h.runner.start(ALICE, { ask: "List files" });
    await h.runner.drain();
    expect(h.store.getJob(job)).toMatchObject({ state: "done", tokensUsed: 10 });
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(2);
    expect(h.vm.createdVms).toHaveLength(1);
    expect(requests[1]?.messages.at(-1)?.role).toBe("tool");
  } finally {
    await h.cleanup();
  }
});

test("state call reflects CityServiceHub AI provider credentials when legacy agent key slot is empty", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-hub-state-"));
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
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
    await store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("apply runs chat turns on demand without a computer, honors bot selection and preserves explicit egress", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-apply-egress-"));
  const storage = new Storage(dir);
  const vm = createPiVm(join(dir, "vms"));
  const quota = memoryQuota(() => 10_000);
  await (await AgentStore.open(agentDbPath(dir), "preserve")).close();
  cityKeys(dir, CITY).write("deepseek", "ds_apply_tok");

  vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    if (url.includes("api.deepseek.com")) {
      return Response.json({
        model: "deepseek-flash",
        usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
        choices:
          String(init?.body).includes('"content":"chat only') || String(init?.body).includes('"role":"tool"')
            ? [{ finish_reason: "stop", message: { content: "ok" } }]
            : [{ finish_reason: "tool_calls", message: { content: "", tool_calls: [listWorkspace] } }],
      });
    }
    return vm.fetcher(input, init);
  });

  const root = new Context();
  const svc = new SvcRegistry(root);
  class TestRecords extends Service {
    readonly storage = storage;
    constructor(ctx: Context) {
      super(ctx, "records");
    }
  }
  class TestCities extends Service {
    constructor(ctx: Context) {
      super(ctx, "cities");
    }
    city() {
      return CITY;
    }
    site() {
      return "https://city.example";
    }
    state() {
      return {
        open: true,
        closed: false,
        name: "Test",
        residents: new Set([ALICE, BOB]),
        roles: new Map([[BOB, new Set(["coordinator"])]]),
        seatDids: new Map(),
        invites: new Map(),
        apps: new Map(),
        keys: [],
      };
    }
    terms() {
      return new Map();
    }
    async put() {
      return { stat: "ok" };
    }
    async putRecord() {
      return { stat: "ok" };
    }
    async remove() {
      return { stat: "ok" };
    }
  }
  class TestQuota extends Service {
    readonly city = {};
    constructor(ctx: Context) {
      super(ctx, "quota");
    }
    meter(spec: Parameters<typeof quota.register>[0]) {
      return quota.register(spec).meter;
    }
  }
  class TestHttp extends Service {
    constructor(ctx: Context) {
      super(ctx, "http");
    }
    mount(route: { readonly handle: (req: Request, rest: string) => Promise<Response> }) {
      vm.attach({
        handle: (req) => {
          const rest = new URL(req.url).pathname.replace(/^\/\.well-known\/pol-agent-gate\/?/, "");
          return route.handle(req, rest);
        },
      });
      return () => undefined;
    }
  }
  new TestRecords(root);
  new TestCities(root);
  new TestQuota(root);
  new TestHttp(root);

  await root.use(PolLoader, { modules: { "@pol/svc-agent": async () => svcAgent } });
  const loader = root.loader;
  const baseCfg = {
    base: "https://api.deepseek.com",
    keyEnv: "POL_TEST_NONE_AI",
    exeBase: "https://exe.example",
    exeTokenEnv: "POL_TEST_NONE_EXE",
  };

  const runJob = async (ask: string, bot?: string): Promise<void> => {
    const provider = svc.services.get(CITY, "agent");
    if (!provider) throw new Error("missing agent provider");
    await expect(provider.call("start", { ask, bot: "pol", continueBot: false }, { asker: ALICE, to: CITY })).rejects.toMatchObject({
      word: "deny",
    });
    const actor = { asker: bot ? BOB : ALICE, to: CITY };
    const started = await provider.call("start", { ask, ...(bot ? { bot } : {}) }, actor);
    const jobId = String(started.job);
    for (let i = 0; i < 60; i++) {
      const snap = await provider.call("get", { job: jobId }, actor);
      if (snap.state === "done" || snap.state === "failed") {
        expect(snap.state).toBe("done");
        return;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("job timed out");
  };

  try {
    await loader.create({ id: "agent", name: "@pol/svc-agent", config: baseCfg });
    await runJob("chat only without a computer", "self-preview");
    expect(vm.rawCommands).toHaveLength(0);
    cityKeys(dir, CITY).write("exe", "exe1_apply_tok");
    root.emit("svc/config", CITY);
    await runJob("chat only with an available computer", "self-preview");
    await runJob("chat only with the default personal Bot", "pol");
    expect(vm.rawCommands).toHaveLength(0);
    vi.stubEnv("POL_AGENT_ON_DEMAND", "self-preview");
    await runJob("chat only with an opted-out Bot", "self-other");
    expect(vm.createdVms).toHaveLength(1);
    vi.unstubAllEnvs();
    await runJob("Default egress with exe key");
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp ")).at(-1)).toContain("--egress=integrations");

    await loader.update("agent", { config: { ...baseCfg, sandboxEgress: "all" } });
    await runJob("Explicit all egress");
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp ")).at(-1)).toContain("--egress=all");

    await loader.update("agent", { config: { ...baseCfg, sandboxEgress: "integrations" } });
    await runJob("Explicit integrations egress");
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp ")).at(-1)).toContain("--egress=integrations");

    await loader.update("agent", { config: { ...baseCfg, sandboxEgress: "none" } });
    await runJob("Explicit none egress");
    expect(vm.rawCommands.filter((cmd) => cmd.startsWith("cp ")).at(-1)).toContain("--egress=integrations");
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await root.fiber.dispose();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("apply upgrades legacy checkpoint stores on non-preview cities by default and honors POL_AGENT_CHECKPOINTS=preserve", async () => {
  const baseCfg = {
    base: "https://api.deepseek.com",
    keyEnv: "POL_TEST_NONE_AI",
    exeBase: "https://exe.example",
    exeTokenEnv: "POL_TEST_NONE_EXE",
  };
  const runApply = async (envMode?: string): Promise<boolean> => {
    const dir = mkdtempSync(join(tmpdir(), "pol-agent-ckpt-default-"));
    const storage = new Storage(dir);
    const quota = memoryQuota(() => 10_000);
    await (await AgentStore.open(agentDbPath(dir), "preserve")).close();
    if (envMode !== undefined) vi.stubEnv("POL_AGENT_CHECKPOINTS", envMode);
    else vi.unstubAllEnvs();
    const root = new Context();
    new SvcRegistry(root);
    class TestRecords extends Service {
      readonly storage = storage;
      constructor(ctx: Context) {
        super(ctx, "records");
      }
    }
    class TestCities extends Service {
      constructor(ctx: Context) {
        super(ctx, "cities");
      }
      city() {
        return CITY;
      }
      site() {
        return "https://city.example";
      }
      state() {
        return {
          open: true,
          closed: false,
          name: "City",
          residents: new Set([ALICE]),
          roles: new Map([[ALICE, new Set(["coordinator"])]]),
          seatDids: new Map(),
          invites: new Map(),
          apps: new Map(),
          keys: [],
        };
      }
      terms() {
        return new Map();
      }
      async put() {
        return { stat: "ok" };
      }
      async putRecord() {
        return { stat: "ok" };
      }
      async remove() {
        return { stat: "ok" };
      }
    }
    class TestQuota extends Service {
      readonly city = {};
      constructor(ctx: Context) {
        super(ctx, "quota");
      }
      meter(spec: Parameters<typeof quota.register>[0]) {
        return quota.register(spec).meter;
      }
    }
    new TestRecords(root);
    new TestCities(root);
    new TestQuota(root);
    try {
      await root.use(PolLoader, { modules: { "@pol/svc-agent": async () => svcAgent } });
      await root.loader.create({ id: "agent", name: "@pol/svc-agent", config: baseCfg });
      await root.fiber.dispose();
      const check = await AgentStore.open(agentDbPath(dir), "preserve");
      const upgraded = check.workspaceReferences;
      check.close();
      return upgraded;
    } finally {
      vi.unstubAllEnvs();
      await root.fiber.dispose().catch(() => undefined);
      storage.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };

  expect(await runApply()).toBe(true);
  expect(await runApply("preserve")).toBe(false);
});

test("Embassy-disabled assistant plugins block waitForApps instead of parking an unresumable Connect Apps card", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-embassy-disabled-"));
  const hub = new CityServiceHub({ root: dir, city: CITY, env: { DEEPSEEK_API_KEY: "mock" } });
  hub.saveRoutes({
    ...defaultCityRoutes(),
    profiles: {
      assistant: {
        plugins: ["events", "who"],
      },
    },
  });
  const systemPrompts: string[] = [];
  const toolMessages: string[] = [];
  let turn = 0;
  vi.spyOn(hub, "chat").mockImplementation(async (req) => {
    systemPrompts.push(
      req.messages
        .filter((m) => m.role === "system" && typeof m.content === "string")
        .map((m) => String(m.content))
        .join("\n"),
    );
    for (const m of req.messages) {
      if (m.role === "tool" && typeof m.content === "string") toolMessages.push(m.content);
    }
    turn += 1;
    if (turn === 1) {
      return {
        provider: "mock",
        text: "",
        model: "mock-model",
        tokens: 12,
        cut: false,
        calls: [
          {
            id: "ask-garden",
            type: "function",
            function: {
              name: "ask_owner",
              arguments: JSON.stringify({
                prompt: "Connect Garden to preview the draft.",
                options: [],
                waitForApps: ["garden"],
              }),
            },
          },
        ],
      };
    }
    return { provider: "mock", text: "A coordinator needs to enable Garden in Embassy.", model: "mock-model", tokens: 10, cut: false };
  });
  const h = await makeHarness(
    dir,
    () => {
      throw new Error("Expected routed call");
    },
    { hub },
  );
  try {
    const started = await h.provider.call(
      "start",
      {
        bot: "garden-bot",
        owner: ALICE,
        continueBot: true,
        plugins: ["events", "who", "garden"],
        uses: ["records", "blobs", "vision"],
        ask: "Submit my Garden preview.",
      },
      { asker: ALICE, to: CITY },
    );
    await h.runner.drain();
    const job = h.store.getJob(String(started.job));
    expect(job?.state).toBe("done");
    expect(job?.pending).toBeUndefined();
    expect(systemPrompts[0]).toContain("Garden websites require Garden enabled for assistants in Embassy.");
    expect(systemPrompts[0]).not.toContain('call pol_ask_owner with waitForApps ["garden"]');
    expect(systemPrompts[0]).toContain("Disabled in Embassy (cannot be connected via pol_ask_owner):");
    expect(toolMessages.join("\n")).toContain("garden is disabled for assistants in Embassy.");
  } finally {
    await h.cleanup();
  }
});

test("liveness watchdog lets an active multi-step turn exceed wallTimeMs and deliver while stopping a single stalled step", async () => {
  let activeStep = 0;
  const h = await makeHarness(mkdtempSync(join(tmpdir(), "pol-agent-liveness-")), async (req) => {
    if (req.messages.some((m) => m.content === "Stall silently")) {
      await new Promise<void>((resolve) => req.signal?.addEventListener("abort", () => resolve(), { once: true }));
      return { text: "Unreachable", model: "mock", tokens: 5, cut: false };
    }
    activeStep += 1;
    await new Promise((resolve) => setTimeout(resolve, 180));
    if (activeStep === 1) {
      return {
        text: "",
        model: "mock",
        tokens: 10,
        cut: false,
        calls: [
          {
            id: "liveness_step_1",
            type: "function",
            function: {
              name: "update_plan",
              arguments: JSON.stringify({
                steps: [
                  { title: "Gather facts", status: "done" },
                  { title: "Deliver draft", status: "in_progress" },
                ],
              }),
            },
          },
        ],
      };
    }
    if (activeStep === 2) {
      return {
        text: "",
        model: "mock",
        tokens: 10,
        cut: false,
        calls: [
          {
            id: "liveness_step_2",
            type: "function",
            function: {
              name: "update_plan",
              arguments: JSON.stringify({
                steps: [
                  { title: "Gather facts", status: "done" },
                  { title: "Deliver draft", status: "done" },
                ],
              }),
            },
          },
        ],
      };
    }
    if (activeStep === 3) {
      return {
        text: "",
        model: "mock",
        tokens: 10,
        cut: false,
        calls: [
          {
            id: "liveness_step_3",
            type: "function",
            function: {
              name: "deliver_draft",
              arguments: JSON.stringify({
                kind: "report",
                title: "Multi-step Report",
                summary: "Completed across four active steps",
                body: { sections: 4 },
              }),
            },
          },
        ],
      };
    }
    return { text: "Multi-step report delivered.", model: "mock", tokens: 10, cut: false };
  });
  try {
    updateVolatile(h.cfg.wallTimeMs, createVolatile(400));
    const startedAt = Date.now();
    const { job: activeJob } = h.runner.start(ALICE, { ask: "Run four active steps" });
    await h.runner.drain();
    const elapsedMs = Date.now() - startedAt;
    expect(elapsedMs).toBeGreaterThanOrEqual(680);
    expect(activeStep).toBe(4);
    expect((await h.runner.get(ALICE, activeJob)).job).toMatchObject({
      state: "done",
      text: "Multi-step report delivered.",
      deliverables: [{ kind: "report", title: "Multi-step Report" }],
    });

    const { job: stalledJob } = h.runner.start(ALICE, { ask: "Stall silently" });
    await h.runner.drain();
    expect(h.store.getJob(stalledJob)).toMatchObject({
      state: "stopped",
      stopReason: "wall time limit reached",
    });
  } finally {
    await h.cleanup();
  }
});

test("a writing follow-up supplies actual child state and supports a live read without resubmitting", async () => {
  const requests: AgentChatRequest[] = [];
  let child = "";
  const h = await makeHarness(mkdtempSync(join(tmpdir(), "pol-agent-recap-progress-")), (req) => {
    requests.push(req);
    const lookup = requests.length === 2;
    const status = requests.length === 3;
    const base = { model: "mock-model", tokens: 15, cut: false };
    if (!lookup && !status) return { ...base, text: "Checked." };
    return {
      ...base,
      text: "",
      calls: [
        {
          id: lookup ? "discover" : "progress",
          type: "function",
          function: lookup
            ? { name: "tool_search", arguments: JSON.stringify({ query: "event_materials" }) }
            : { name: "event_materials", arguments: JSON.stringify({ statusJob: child }) },
        },
      ],
    };
  });
  const ctx = { asker: ALICE, to: CITY };
  try {
    const job = String(
      (
        await h.provider.call(
          "start",
          { ask: "Prepare a Recap", owner: ALICE, bot: "pol", plugins: ["archive", "post"], uses: ["records", "blobs", "vision"] },
          ctx,
        )
      ).job,
    );
    await h.runner.drain();
    child = h.store.createJob({
      asker: ALICE,
      city: CITY,
      owner: ALICE,
      bot: "pol",
      profile: "writing",
      role: "editor",
      slot: "main",
      think: false,
      ask: "Draft",
      now: 10000,
    }).job.id;
    h.store.appendEvent(
      child,
      "routine",
      { manual: true, article: { language: "en", subtitleLanguages: [] }, parentJob: job, recap: { id: "a".repeat(32) } },
      10000,
    );
    h.store.finishJob(child, { state: "failed", word: "busy", error: "private error", kind: "provider" }, 10000);
    const seq = h.store.maxEventSeq(child);
    await h.provider.call("say", { job, text: "Is the article running?" }, ctx);
    await h.runner.drain();
    const context = JSON.stringify(requests[1]?.messages);
    expect(context.includes(child)).toBe(true);
    expect(context.includes("failed")).toBe(true);
    const materials = requests[2]?.tools?.find((t) => t.function.name === "pol_event_materials");
    expect(materials?.function.description).toMatch(/waitingFor.*end the turn.*resumes automatically/i);
    expect(materials?.function.description).toMatch(/never poll statusJob/i);
    const output = JSON.stringify(requests[3]?.messages.at(-1));
    expect(output).toContain(child);
    expect(output).toContain("failed");
    expect(output).not.toContain("private error");
    expect(h.store.maxEventSeq(child)).toBe(seq);
    expect(h.store.getJob(child)?.state).toBe("failed");
  } finally {
    await h.cleanup();
  }
});

test("study-save and study-read persist passive project state across restart and keep DemosModel.learning(create) projects intact", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-study-persist-"));
  const h = await makeHarness(dir, async () => ({
    text: "ok",
    model: "mock",
    tokens: 5,
    cut: false,
  }));
  const ctx = { asker: ALICE, to: CITY };
  const empty = { revision: "", state: "", learned: "[]", pending: false, conflict: false };
  const projectId = "a".repeat(24);
  const studyPayload = JSON.stringify({
    book: {
      revision: "b".repeat(32),
      enabled: true,
      current: projectId,
      areas: [
        { id: "", title: "", brief: "", jobs: [], excluded: [], examples: [], ignored: [], rules: [] },
        {
          id: projectId,
          title: "Course",
          brief: "Write for beginners",
          jobs: [],
          excluded: [],
          examples: [],
          ignored: [],
          rules: [],
        },
      ],
    },
    evidence: [],
  });
  try {
    const initialRead = await h.provider.call("study-read", { bot: "self-reader" }, ctx);
    expect(initialRead).toEqual(empty);
    expect(valueProblem(retOf(svcAgent.description, "study-read"), initialRead)).toBeUndefined();

    await expect(h.provider.call("study-read", { bot: "self-reader" }, { ...ctx, holder: "guest" })).rejects.toMatchObject({
      word: "deny",
    });
    await expect(
      h.provider.call("study-save", { bot: "self-reader", base: "", state: studyPayload }, { ...ctx, cap: "pass" }),
    ).rejects.toMatchObject({ word: "deny" });
    await expect(h.provider.call("study-save", { bot: "self-reader", base: "", state: "{}" }, ctx)).rejects.toMatchObject({
      word: "bad",
    });

    const savedRes = await h.provider.call("study-save", { bot: "self-reader", base: "", state: studyPayload }, ctx);
    expect(valueProblem(retOf(svcAgent.description, "study-save"), savedRes)).toBeUndefined();
    const savedRevision = String(savedRes.revision);
    expect(savedRevision).toMatch(/^[0-9a-f]{32}$/);
    expect(savedRes).toEqual({
      revision: savedRevision,
      state: studyPayload,
      learned: "[]",
      pending: false,
      conflict: false,
    });

    const afterSaveRead = await h.provider.call("study-read", { bot: "self-reader" }, ctx);
    expect(afterSaveRead).toEqual(savedRes);

    const conflictRes = await h.provider.call(
      "study-save",
      {
        bot: "self-reader",
        base: "",
        state: JSON.stringify({
          book: {
            revision: "",
            enabled: true,
            current: "",
            areas: [{ id: "", title: "", brief: "", jobs: [], excluded: [], examples: [], ignored: [], rules: [] }],
          },
          evidence: [],
        }),
      },
      ctx,
    );
    expect(valueProblem(retOf(svcAgent.description, "study-save"), conflictRes)).toBeUndefined();
    expect(conflictRes).toEqual({
      revision: savedRevision,
      state: studyPayload,
      learned: "[]",
      pending: false,
      conflict: true,
    });

    const statusRes = await h.provider.call("bots-status", {}, ctx);
    expect(asArray(statusRes.bots)).toContainEqual(expect.objectContaining({ bot: "self-reader", owner: ALICE, hasStudy: true }));

    h.runner.dispose();
    await h.store.close();

    const store2 = await AgentStore.open(agentDbPath(dir));
    const resumedSandbox = h.vm.sandbox();
    const resumed = agentProvider({
      config: h.cfg,
      city: CITY,
      store: store2,
      tools: h.tools,
      keys: new KeyState("sk-test"),
      completer: {
        provider: "Mock",
        model: "mock-model",
        chat: async () => ({ text: "ok", model: "mock-model", tokens: 5, cut: false }),
      },
      meter: memoryQuota(() => 20_000).register(agentMeter(h.cfg)).meter,
      getSandbox: () => resumedSandbox,
      getPublicGateUrl: h.vm.getPublicGateUrl,
      is: (asker) => asker === ALICE,
      now: () => 20_000,
    });
    h.vm.attach(resumed.gate);
    try {
      const restartedRead = await resumed.provider.call("study-read", { bot: "self-reader" }, ctx);
      expect(restartedRead).toEqual({
        revision: savedRevision,
        state: studyPayload,
        learned: "[]",
        pending: false,
        conflict: false,
      });

      const device = start(demos, {
        city: CITY,
        me: ALICE,
        roles: ["coordinator"],
        services: {
          agent: (call, input) => resumed.provider.call(call, input, ctx) as Promise<ValueMap>,
        },
      });
      try {
        await device.settle();
        const model = device.model<DemosModel>("demos");
        await vi.waitFor(() => {
          expect(model.sources.state.getSnapshot().bots.some((b) => b.id === "self-reader" && b.restored)).toBe(true);
        });
        const rev0 = model.sources.state.getSnapshot().learning?.revision;
        if (!rev0 || !model.learning) throw new Error("Learning unavailable");
        expect(
          await model.learning({ type: "create", title: "Course", brief: "Write for beginners", bot: "pol", revision: rev0 }),
        ).toMatchObject({ ok: true });
        await device.settle();
        expect(model.sources.state.getSnapshot().learning?.projects).toEqual([
          {
            id: expect.stringMatching(/^[0-9a-f]{24}$/),
            title: "Course",
            brief: "Write for beginners",
            jobs: [],
          },
        ]);
      } finally {
        device.dispose();
      }
    } finally {
      resumed.runner.dispose();
      await store2.close();
    }
  } finally {
    await h.cleanup();
  }
});
