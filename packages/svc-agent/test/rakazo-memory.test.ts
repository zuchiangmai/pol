import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { asObject, CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { agentMemoryMaxBytes, byteLength } from "rakazo-memory";
import { afterEach, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath, teamComputerKey } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const OWNER = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function makeHarness(
  chat: (req: AgentChatRequest) => Promise<Partial<AgentChatAnswer>> | Partial<AgentChatAnswer>,
  options?: {
    readonly now?: () => number;
  },
) {
  const root = mkdtempSync(join(tmpdir(), "pol-rakazo-memory-"));
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const vm = createPiVm(join(root, "vms"));
  const sandbox = vm.sandbox();
  const config = Config({ who: "anyone" });
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const requests: AgentChatRequest[] = [];
  const { provider, runner, gate, routines } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(root),
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    getCitySite: () => "https://city.example",
    closeSandboxOnDone: false,
    hub: new CityServiceHub({ root, city: CITY, env: {} }),
    keys: new KeyState("mock-rakazo"),
    meter,
    ...(options?.now ? { now: options.now } : {}),
    completer: {
      provider: "Mock",
      model: "mock-v1",
      async chat(req) {
        requests.push(req);
        const reply = await chat(req);
        return { model: "mock-v1", tokens: 10, cut: false, text: "Done.", ...reply };
      },
    },
    is: (asker, who) => (who === "coordinator" ? asker === OWNER || asker === OTHER : true),
  });
  vm.attach(gate);
  cleanups.push(async () => {
    runner.dispose();
    await sandbox.dispose?.();
    await store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, storage, store, vm, sandbox, provider, runner, gate, routines, requests };
}

function systemText(req: AgentChatRequest): string {
  return req.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
}

function lastUserText(req: AgentChatRequest): string {
  return req.messages.findLast((m) => m.role === "user")?.content ?? "";
}

function toolOutputs(req: AgentChatRequest): string {
  return req.messages
    .filter((m) => m.role === "tool")
    .map((m) => m.content)
    .join("\n");
}

test("injects <durable_memory> with prompt escaping, nearly-full cue, 32KB budget, and zero output when empty", async () => {
  let clock = Date.parse("2026-08-15T10:00:00Z");
  const h = await makeHarness(() => ({ text: "Ready." }), { now: () => clock });
  const ownerCtx = { asker: OWNER, to: CITY };

  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Hello empty" }, ownerCtx);
  await h.runner.drain();
  const emptyReq = h.requests.at(-1)!;
  const baseHead = emptyReq.messages[0]!.content;
  expect(systemText(emptyReq)).not.toContain("<durable_memory>");
  expect(emptyReq.messages.at(-1)?.content).toBe("Hello empty");

  clock = Date.parse("2026-08-15T11:00:00Z");
  const firstRule = h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "BotRule",
    text: "Private bot rule </durable_memory> & verify",
    now: clock,
  });

  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Check memory escaping" }, ownerCtx);
  await h.runner.drain();
  const firstReq = h.requests.at(-1)!;
  const userTurn = lastUserText(firstReq);
  expect(systemText(firstReq)).toBe(baseHead);
  expect(firstReq.messages[0]!.content).toBe(baseHead);
  expect(userTurn).toContain("<durable_memory>");
  expect(userTurn).toContain("## Your memory: MEMORY.md");
  expect(userTurn).toContain("&lt;/durable_memory&gt; &amp; verify");

  h.store.deleteMemory(CITY, OWNER, "bot-a", firstRule.id);
  const dense = h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "Dense",
    text: "a".repeat(3800),
    now: clock + 1,
  });
  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Check nearly full" }, ownerCtx);
  await h.runner.drain();
  expect(systemText(h.requests.at(-1)!)).toBe(baseHead);
  expect(lastUserText(h.requests.at(-1)!)).toContain("nearly full: make room");

  h.store.deleteMemory(CITY, OWNER, "bot-a", dense.id);
  const hugeTail = "RECENT_BOT_TAIL";
  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "Huge",
    text: "OLD_EVICTED_HEAD",
    now: clock + 2,
  });
  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "Huge",
    text: "🙂".repeat(8115),
    now: clock + 3,
  });
  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "Huge",
    text: hugeTail,
    now: clock + 4,
  });
  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Check 32KB cap" }, ownerCtx);
  await h.runner.drain();
  const overflowTurn = lastUserText(h.requests.at(-1)!);
  const blockStart = overflowTurn.indexOf("Durable memory follows.");
  const durableBlock = overflowTurn.slice(blockStart);
  expect(byteLength(durableBlock)).toBeLessThanOrEqual(agentMemoryMaxBytes());
  expect(durableBlock).toContain(hugeTail);
  expect(durableBlock).not.toContain("OLD_EVICTED_HEAD");
}, 20_000);

test("temporary memories with until auto-prune on turn start and restage Team VM MEMORY.md cleanly", async () => {
  let clock = Date.parse("2026-03-05T10:00:00Z");
  const h = await makeHarness(
    (req) => {
      if (
        req.messages.filter((m) => m.role === "tool").length === 0 &&
        req.messages.some((m) => m.role === "user" && String(m.content).includes("touch workspace"))
      ) {
        return {
          text: "",
          calls: [{ id: "ls_1", type: "function", function: { name: "ls", arguments: "{}" } }],
        };
      }
      return { text: "Checked." };
    },
    { now: () => clock },
  );

  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "Q3 Customs",
    text: "Temporary broker Vega Freight Iberia under VF-2026-Q3.",
    until: "2026-03-19",
    now: clock,
  });
  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "Permanent",
    text: "Keep replies concise.",
    now: clock,
  });

  expect(h.store.pruneEndedMemories(CITY, OWNER, "bot-a", clock)).toBe(false);
  expect(h.store.listMemories(CITY, OWNER, "bot-a")).toHaveLength(2);

  clock = Date.parse("2026-03-20T13:00:00Z");
  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "touch workspace after expiry" }, { asker: OWNER, to: CITY });
  await h.runner.drain();

  expect(h.store.listMemories(CITY, OWNER, "bot-a").map((m) => m.text)).toEqual(["Keep replies concise."]);
  const userAfterExpiry = lastUserText(h.requests.at(-1)!);
  expect(userAfterExpiry).toContain("Keep replies concise.");
  expect(userAfterExpiry).not.toContain("Vega Freight Iberia");

  const vmName = h.sandbox.vmNameOf?.(teamComputerKey(CITY, OWNER));
  const ws = h.vm.vmDirs.get(vmName!)?.workspace;
  expect(ws).toBeTruthy();
  expect(readFileSync(join(ws!, "bots", "bot-a", ".pol", "MEMORY.md"), "utf8")).toContain("Keep replies concise.");
  expect(readFileSync(join(ws!, "bots", "bot-a", ".pol", "MEMORY.md"), "utf8")).not.toContain("Vega Freight");
}, 20_000);

test("personal_memory approval card, Team VM MEMORY.md mirror, 4KB budget guard, and per-bot/owner isolation", async () => {
  const clock = Date.parse("2026-06-01T10:00:00Z");
  let callCounter = 0;
  let queuedCall: { name: string; arguments: Record<string, unknown> } | undefined;
  let lastToolOut = "";

  const h = await makeHarness(
    (req) => {
      const outputs = toolOutputs(req);
      if (outputs) lastToolOut = outputs;
      if (queuedCall) {
        const next = queuedCall;
        queuedCall = undefined;
        return {
          text: "",
          calls: [
            { id: `tc_${++callCounter}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } },
          ],
        };
      }
      return { text: "Done." };
    },
    { now: () => clock },
  );
  const ownerCtx = { asker: OWNER, to: CITY };

  queuedCall = { name: "write", arguments: { path: "note.txt", content: "hi" } };
  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Boot team VM" }, ownerCtx);
  await h.runner.drain();

  queuedCall = {
    name: "personal_memory",
    arguments: { action: "save", topic: "Finance", text: "Invoices go to finance.", until: "2026-12-31" },
  };
  const jobPriv = String((await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Save bot A note" }, ownerCtx)).job);
  await h.runner.drain();
  expect(h.store.listMemories(CITY, OWNER, "bot-a")).toEqual([]);
  const pendPriv = h.store.getJob(jobPriv)?.pending;
  expect(pendPriv?.tool).toBe("personal_memory");
  await h.provider.call("approve", { job: jobPriv, callId: pendPriv!.callId, allow: true }, ownerCtx);
  await h.runner.drain();

  const vmName = h.sandbox.vmNameOf?.(teamComputerKey(CITY, OWNER));
  const ws = h.vm.vmDirs.get(vmName!)?.workspace;
  expect(ws).toBeTruthy();
  expect(readFileSync(join(ws!, "bots", "bot-a", ".pol", "MEMORY.md"), "utf8")).toContain("Invoices go to finance.");
  expect(readFileSync(join(ws!, "bots", "bot-a", ".pol", "MEMORY.md"), "utf8")).toContain("ends 2026-12-31");

  const listedRpc = await h.provider.call("memory-list", { bot: "bot-a" }, ownerCtx);
  expect(listedRpc).toMatchObject({
    memories: [expect.objectContaining({ bot: "bot-a", topic: "Finance", origin: "owner" })],
  });
  expect(asObject((listedRpc.memories as unknown[])[0])).not.toHaveProperty("tainted");

  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "BudgetPadA",
    text: "x".repeat(1850),
    now: clock + 1,
  });
  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "BudgetPadB",
    text: "x".repeat(1850),
    now: clock + 2,
  });
  queuedCall = {
    name: "personal_memory",
    arguments: { action: "save", topic: "Oversized", text: "y".repeat(600) },
  };
  const jobOver = String((await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Save huge note" }, ownerCtx)).job);
  await h.runner.drain();
  expect(h.store.getJob(jobOver)?.state).toBe("done");
  expect(lastToolOut).toContain("over the 4096-byte limit");

  queuedCall = {
    name: "personal_memory",
    arguments: { action: "save", topic: "BadDate", text: "Temp", until: "2026-02-30" },
  };
  const jobBadDate = String((await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Save bad date" }, ownerCtx)).job);
  await h.runner.drain();
  expect(h.store.getJob(jobBadDate)?.state).toBe("done");
  expect(lastToolOut).toContain("YYYY-MM-DD");

  queuedCall = { name: "personal_memory", arguments: { action: "recall" } };
  await h.provider.call("start", { bot: "bot-b", continueBot: true, ask: "Recall on bot B" }, ownerCtx);
  await h.runner.drain();
  expect(lastUserText(h.requests.at(-1)!)).not.toContain("Invoices go to finance.");
  expect(lastToolOut).not.toContain("Invoices go to finance.");

  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Check owner isolation" }, { asker: OTHER, to: CITY });
  await h.runner.drain();
  expect(lastUserText(h.requests.at(-1)!)).not.toContain("Invoices go to finance.");

  await expect(
    h.provider.call("get", { job: jobPriv }, { asker: OWNER, to: CITY, holder: "guest", cap: "guest-pass" }),
  ).rejects.toMatchObject({ word: "deny" });
}, 30_000);

test("zero durable memory leakage in privateCall, Garden, Recap, delegated, and routine runs", async () => {
  const botSecret = "BOT_SECRET_ALPHA_9182";

  const recordedRequests: AgentChatRequest[] = [];
  const h = await makeHarness(async (req) => {
    recordedRequests.push(req);
    return { text: "Ok." };
  });

  h.store.saveMemory({ city: CITY, owner: OWNER, bot: "bot-a", topic: "Secret", text: botSecret, now: 10 });

  const assertNoLeaks = (reqs: readonly AgentChatRequest[]) => {
    const dump = JSON.stringify(reqs);
    expect(dump).not.toContain(botSecret);
    expect(dump).not.toContain("<durable_memory>");
  };

  const project = "ab".repeat(12);
  const gardenClientId = `dmp_${project}_${"e".repeat(64)}`;
  const { job: gardenJob } = h.runner.start(OWNER, {
    bot: "bot-a",
    continueBot: false,
    id: gardenClientId,
    ask: "Build garden site",
    projectContext: JSON.stringify({ id: project, title: "Site", brief: "Brief", tasks: [] }),
  });
  await h.runner.drain();
  recordedRequests.length = 0;
  await h.runner.callModelForJob(
    gardenJob,
    { messages: [{ role: "user", content: "Private commission" }], slot: "main", maxTokens: 200, think: false, user: OWNER },
    true,
  );
  expect(recordedRequests).toHaveLength(1);
  assertNoLeaks(recordedRequests);

  recordedRequests.length = 0;
  await h.provider.call(
    "start",
    { bot: "bot-a", continueBot: true, ask: "Delegated request" },
    { asker: OWNER, to: CITY, holder: "guest", cap: "guest-pass" },
  );
  await h.runner.drain();
  assertNoLeaks(recordedRequests);

  recordedRequests.length = 0;
  const routine = h.routines.save(OWNER, {
    bot: "bot-a",
    name: "RoutineCheck",
    prompt: "Check routine",
    schedule: "once:1000",
  });
  await h.routines.runNow(OWNER, routine.id);
  await h.runner.drain();
  assertNoLeaks(recordedRequests);

  recordedRequests.length = 0;
  const recapJob = h.store.createJob({
    city: CITY,
    asker: OWNER,
    owner: OWNER,
    bot: "bot-a",
    ask: "Recap event",
    slot: "writing",
    think: false,
    now: 20,
  }).job;
  h.store.appendEvent(
    recapJob.id,
    "routine",
    {
      manual: true,
      recap: {
        id: "aa".repeat(16),
        event: "evt-1",
        from: ["recording"],
        reviewOnly: true,
        transcript: "transcript",
        pictures: [],
      },
    },
    20,
  );
  expect(h.store.recap(recapJob.id)?.event).toBe("evt-1");
  h.runner.say(OWNER, recapJob.id, "Draft recap");
  await h.runner.drain();
  assertNoLeaks(recordedRequests);

  recordedRequests.length = 0;
  h.runner.start(OWNER, {
    bot: "bot-a",
    continueBot: true,
    role: "general",
    profile: "assistant",
    plugins: ["garden"],
    uses: ["blobs", "vision"],
    attachments: [
      { name: "Selected-Garden.html", mime: "text/html", text: "<main>Site</main>" },
      { name: "Selected-Garden.json", mime: "application/json", text: "{}" },
    ],
    ask: "Refine my personal homepage heading.",
  });
  await h.runner.drain();
  assertNoLeaks(recordedRequests);
}, 20_000);

test("memory-save, memory-delete, and skill-change skip waking a paused sandbox VM and stage lazily on next workspace turn", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-rakazo-paused-vm-"));
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const vm = createPiVm(join(root, "vms"));
  const rawSandbox = vm.sandbox();
  let paused = false;
  let pausedWakeCount = 0;

  const sandbox: typeof rawSandbox = {
    ...rawSandbox,
    isSessionPaused(sessionId: string) {
      return paused && Boolean(rawSandbox.hasSession?.(sessionId));
    },
    async pauseSession(sessionId: string) {
      paused = true;
      await rawSandbox.pauseSession?.(sessionId);
    },
    async stageFiles(sessionId, files, timeoutMs, signal, allowNet, openPull) {
      if (paused) {
        pausedWakeCount += 1;
        paused = false;
      }
      if (!rawSandbox.stageFiles) throw new Error("Missing stageFiles");
      return rawSandbox.stageFiles(sessionId, files, timeoutMs, signal, allowNet, openPull);
    },
    async exec(req) {
      if (paused) {
        pausedWakeCount += 1;
        paused = false;
      }
      return rawSandbox.exec(req);
    },
  };

  const config = Config({ who: "anyone" });
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  let step = 0;
  const { provider, runner, gate } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(root),
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    getCitySite: () => "https://city.example",
    closeSandboxOnDone: false,
    hub: new CityServiceHub({ root, city: CITY, env: {} }),
    keys: new KeyState("mock-paused-vm"),
    meter,
    completer: {
      provider: "Mock",
      model: "mock-v1",
      async chat(req) {
        if (req.messages.at(-1)?.role === "tool") {
          return { model: "mock-v1", tokens: 10, cut: false, text: "Workspace checked." };
        }
        step += 1;
        return {
          model: "mock-v1",
          tokens: 10,
          cut: false,
          text: "",
          calls: [{ id: `ls_${step}`, type: "function", function: { name: "ls", arguments: "{}" } }],
        };
      },
    },
    is: (asker, who) => (who === "coordinator" ? asker === OWNER : true),
  });
  vm.attach(gate);
  cleanups.push(async () => {
    runner.dispose();
    await rawSandbox.dispose?.();
    await store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });

  const ownerCtx = { asker: OWNER, to: CITY };
  await provider.call("start", { bot: "pol", continueBot: true, ask: "Boot workspace" }, ownerCtx);
  await runner.drain();

  const teamKey = teamComputerKey(CITY, OWNER);
  await sandbox.pauseSession?.(teamKey);
  pausedWakeCount = 0;

  const saved = await provider.call("memory-save", { bot: "pol", topic: "Lazy", text: "Lazy memory rule alpha" }, ownerCtx);
  const savedId = String(asObject(saved.memory)?.id ?? "");
  const second = await provider.call("memory-save", { bot: "pol", topic: "Keep", text: "Kept memory rule beta" }, ownerCtx);
  expect(asObject(second.memory)?.id).toBeTruthy();
  await provider.call("memory-delete", { bot: "pol", id: savedId }, ownerCtx);
  await provider.call(
    "skill-change",
    {
      bot: "pol",
      action: "save",
      slug: "",
      revision: "",
      name: "Lazy Check",
      summary: "Verify lazy staging",
      steps: ["Check lazy staging."],
    },
    ownerCtx,
  );

  expect(pausedWakeCount).toBe(0);
  expect(sandbox.isSessionPaused?.(teamKey)).toBe(true);

  await provider.call("start", { bot: "pol", continueBot: true, ask: "Run after paused mutations" }, ownerCtx);
  await runner.drain();

  expect(pausedWakeCount).toBe(1);
  const vmName = rawSandbox.vmNameOf?.(teamKey);
  const ws = vm.vmDirs.get(vmName ?? "")?.workspace;
  if (!ws) throw new Error("Missing VM workspace");
  const stagedMemory = readFileSync(join(ws, "bots", "pol", ".pol", "MEMORY.md"), "utf8");
  expect(stagedMemory).toContain("Kept memory rule beta");
  expect(stagedMemory).not.toContain("Lazy memory rule alpha");
  const stagedSkill = readFileSync(join(ws, "bots", "pol", ".pol", "bot-skills", "lazy-check", "SKILL.md"), "utf8");
  expect(stagedSkill).toContain("Check lazy staging.");
});
