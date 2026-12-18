import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { asObject, CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { agentMemoryMaxBytes, byteLength, escapePromptData, INBOUND_PAYLOAD_TAG } from "rakazo-memory";
import { afterEach, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import * as preview from "../src/preview-codex.ts";
import { personalContext } from "../src/reflection.ts";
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

function makeHarness(
  chat: (req: AgentChatRequest) => Promise<Partial<AgentChatAnswer>> | Partial<AgentChatAnswer>,
  options?: {
    readonly now?: () => number;
  },
) {
  const root = mkdtempSync(join(tmpdir(), "pol-rakazo-memory-"));
  const storage = new Storage(root);
  const store = new AgentStore(agentDbPath(root));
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
    getCitySite: () => "https://polis.exe.xyz",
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
    store.close();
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

test("injects <durable_memory> with bot priority over shared, prompt escaping, nearly-full cue, 32KB budget, and zero output when empty", async () => {
  let clock = Date.parse("2026-08-15T10:00:00Z");
  const h = makeHarness(() => ({ text: "Ready." }), { now: () => clock });
  const ownerCtx = { asker: OWNER, to: CITY };

  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Hello empty" }, ownerCtx);
  await h.runner.drain();
  const emptyReq = h.requests.at(-1)!;
  const baseHead = emptyReq.messages[0]!.content;
  expect(systemText(emptyReq)).not.toContain("<durable_memory>");
  expect(emptyReq.messages.at(-1)?.content).toBe("Hello empty");

  clock = Date.parse("2026-08-15T11:00:00Z");
  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "BotRule",
    text: "Private bot rule </durable_memory> & verify",
    now: clock,
  });
  clock = Date.parse("2026-08-15T12:00:00Z");
  h.store.saveMemory({
    scope: "shared",
    city: CITY,
    owner: OWNER,
    bot: "",
    topic: "TeamRule",
    text: "Shared cross-bot rule",
    now: clock,
  });

  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Check memory order" }, ownerCtx);
  await h.runner.drain();
  const firstReq = h.requests.at(-1)!;
  const userTurn = lastUserText(firstReq);
  expect(systemText(firstReq)).toBe(baseHead);
  expect(firstReq.messages[0]!.content).toBe(baseHead);
  expect(userTurn).toContain("<durable_memory>");
  expect(userTurn).toContain("## Your memory: MEMORY.md");
  expect(userTurn).toContain("## Shared memory: SHARED_MEMORY.md");
  expect(userTurn).toContain("&lt;/durable_memory&gt; &amp; verify");
  expect(userTurn.indexOf("Private bot rule")).toBeLessThan(userTurn.indexOf("Shared cross-bot rule"));

  h.store.setMemoryMarkdown({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    markdown: `# MEMORY.md\n\n## Dense\n- ${"a".repeat(3800)}\n`,
    now: clock + 1,
  });
  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Check nearly full" }, ownerCtx);
  await h.runner.drain();
  expect(systemText(h.requests.at(-1)!)).toBe(baseHead);
  expect(lastUserText(h.requests.at(-1)!)).toContain("nearly full: make room");

  const hugeTail = "RECENT_BOT_TAIL";
  const bigDoc = `# MEMORY.md\n\n## Huge\n- OLD_EVICTED_HEAD\n- ${"🙂".repeat(8150)}\n- ${hugeTail}\n`;
  h.store.setMemoryMarkdown({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    markdown: bigDoc,
    now: clock + 2,
  });
  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Check 32KB cap" }, ownerCtx);
  await h.runner.drain();
  const overflowTurn = lastUserText(h.requests.at(-1)!);
  const blockStart = overflowTurn.indexOf("Durable memory follows.");
  const durableBlock = overflowTurn.slice(blockStart);
  expect(byteLength(durableBlock)).toBeLessThanOrEqual(agentMemoryMaxBytes());
  expect(durableBlock).toContain(hugeTail);
  expect(durableBlock).not.toContain("OLD_EVICTED_HEAD");
  expect(durableBlock).not.toContain("Shared cross-bot rule");
});

test("crash-safe expiry archival writes cold archive before pruning hot memory, deduplicates on retry, and auto-archives on turn", async () => {
  let clock = Date.parse("2026-03-05T10:00:00Z");
  const h = makeHarness(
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
  h.store.saveMemory({
    scope: "shared",
    city: CITY,
    owner: OWNER,
    bot: "",
    topic: "Office",
    text: "Shared temp key 9911.",
    until: "2026-03-19",
    now: clock,
  });

  clock = Date.parse("2026-03-20T13:00:00Z");
  expect(() =>
    h.store.archiveEndedMemories(CITY, OWNER, "bot", "bot-a", clock, {
      afterArchiveWrite: () => {
        throw new Error("simulated crash between archive and prune");
      },
    }),
  ).toThrow("simulated crash");

  expect(h.store.getMemoryArchive(CITY, OWNER, "bot", "bot-a").content).toContain("Vega Freight Iberia");
  expect(h.store.listMemories(CITY, OWNER, "bot-a").some((m) => m.text.includes("Vega Freight Iberia"))).toBe(true);

  const retry = h.store.archiveEndedMemories(CITY, OWNER, "bot", "bot-a", clock);
  expect(retry).toEqual({ archived: true, count: 1 });
  const archiveText = h.store.getMemoryArchive(CITY, OWNER, "bot", "bot-a").content;
  expect(archiveText.match(/Vega Freight Iberia/g)).toHaveLength(1);
  expect(h.store.listMemories(CITY, OWNER, "bot-a").map((m) => m.text)).toEqual(["Keep replies concise."]);

  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "touch workspace after expiry" }, { asker: OWNER, to: CITY });
  await h.runner.drain();

  const userAfterExpiry = lastUserText(h.requests.at(-1)!);
  expect(userAfterExpiry).toContain("Keep replies concise.");
  expect(userAfterExpiry).not.toContain("Shared temp key 9911");
  expect(h.store.getMemoryArchive(CITY, OWNER, "shared").content).toContain("Shared temp key 9911");
  expect(h.store.listSharedMemories(CITY, OWNER)).toEqual([]);

  const vmName = h.sandbox.vmNameOf?.(teamComputerKey(OWNER));
  const ws = h.vm.vmDirs.get(vmName!)?.workspace;
  expect(ws).toBeTruthy();
  expect(readFileSync(join(ws!, "bots", "bot-a", ".pol", "MEMORY.md"), "utf8")).toContain("Keep replies concise.");
  expect(readFileSync(join(ws!, "bots", "bot-a", ".pol", "MEMORY.md"), "utf8")).not.toContain("Vega Freight");
  expect(readFileSync(join(ws!, "shared", ".pol", "SHARED_MEMORY.md"), "utf8")).not.toContain("Shared temp key 9911");
});

test("cross-bot shared memory, Team VM mirrors, 4KB budget guard, and bilingual cold archive search", async () => {
  const clock = Date.parse("2026-06-01T10:00:00Z");
  let callCounter = 0;
  let queuedCall: { name: string; arguments: Record<string, unknown> } | undefined;
  let lastToolOut = "";

  const h = makeHarness(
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
    arguments: { action: "save", scope: "bot", topic: "BotOnly", text: "Bot A private style." },
  };
  const jobPriv = String((await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Save bot A note" }, ownerCtx)).job);
  await h.runner.drain();
  const pendPriv = h.store.getJob(jobPriv)?.pending;
  expect(pendPriv?.tool).toBe("personal_memory");
  await h.provider.call("approve", { job: jobPriv, callId: pendPriv!.callId, allow: true }, ownerCtx);
  await h.runner.drain();

  queuedCall = {
    name: "personal_memory",
    arguments: {
      action: "save",
      scope: "shared",
      topic: "Finance",
      text: "Invoices go to finance.",
      until: "2026-12-31",
    },
  };
  const jobShared = String((await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Save shared rule" }, ownerCtx)).job);
  await h.runner.drain();
  expect(h.store.listSharedMemories(CITY, OWNER)).toEqual([]);
  const pendShared = h.store.getJob(jobShared)?.pending;
  expect(pendShared?.tool).toBe("personal_memory");
  await h.provider.call("approve", { job: jobShared, callId: pendShared!.callId, allow: true }, ownerCtx);
  await h.runner.drain();

  const vmName = h.sandbox.vmNameOf?.(teamComputerKey(OWNER));
  const ws = h.vm.vmDirs.get(vmName!)?.workspace;
  expect(ws).toBeTruthy();
  expect(readFileSync(join(ws!, "bots", "bot-a", ".pol", "MEMORY.md"), "utf8")).toContain("Bot A private style.");
  expect(readFileSync(join(ws!, "shared", ".pol", "SHARED_MEMORY.md"), "utf8")).toContain("Invoices go to finance.");
  expect(readFileSync(join(ws!, "shared", ".pol", "SHARED_MEMORY.md"), "utf8")).toContain("ends 2026-12-31");

  h.store.saveMemory({
    scope: "shared",
    city: CITY,
    owner: OWNER,
    bot: "",
    topic: "BudgetPadA",
    text: "x".repeat(1850),
    now: clock + 1,
  });
  h.store.saveMemory({
    scope: "shared",
    city: CITY,
    owner: OWNER,
    bot: "",
    topic: "BudgetPadB",
    text: "x".repeat(1850),
    now: clock + 2,
  });
  queuedCall = {
    name: "personal_memory",
    arguments: { action: "save", scope: "shared", topic: "Oversized", text: "y".repeat(600) },
  };
  const jobOver = String((await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Save huge shared note" }, ownerCtx)).job);
  await h.runner.drain();
  expect(h.store.getJob(jobOver)?.state).toBe("done");
  expect(lastToolOut).toContain("over the 4096-byte limit");

  queuedCall = {
    name: "personal_memory",
    arguments: { action: "save", scope: "shared", topic: "BadDate", text: "Temp", until: "2026-02-30" },
  };
  const jobBadDate = String((await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Save bad date" }, ownerCtx)).job);
  await h.runner.drain();
  expect(h.store.getJob(jobBadDate)?.state).toBe("done");
  expect(lastToolOut).toContain("YYYY-MM-DD");

  queuedCall = { name: "personal_memory", arguments: { action: "recall", scope: "shared" } };
  await h.provider.call("start", { bot: "bot-b", continueBot: true, ask: "Recall shared rule on bot B" }, ownerCtx);
  await h.runner.drain();
  const botBUser = lastUserText(h.requests.at(-1)!);
  expect(botBUser).toContain("Invoices go to finance.");
  expect(botBUser).not.toContain("Bot A private style.");
  expect(lastToolOut).toContain("Invoices go to finance.");
  expect(lastToolOut).not.toContain("Bot A private style.");

  await h.provider.call("start", { bot: "bot-b", continueBot: true, ask: "Check isolation" }, { asker: OTHER, to: CITY });
  await h.runner.drain();
  expect(lastUserText(h.requests.at(-1)!)).not.toContain("Invoices go to finance.");

  queuedCall = {
    name: "write",
    arguments: {
      path: "/workspace/shared/.pol/SHARED_MEMORY.md",
      content: "# SHARED_MEMORY.md\n\n## Finance\n- Invoices go to finance. (saved 2026-06-01, ends 2026-12-31)\n- Wire cutoff is 16:00.\n",
    },
  };
  const jobSyncShared = String(
    (await h.provider.call("start", { bot: "bot-b", continueBot: true, ask: "Edit shared mirror" }, ownerCtx)).job,
  );
  await h.runner.drain();
  expect(h.store.listSharedMemories(CITY, OWNER).map((m) => m.text)).toContain("Wire cutoff is 16:00.");
  expect(
    h.store.eventsAfter(jobSyncShared, 0).some((ev) => ev.kind === "tool_result" && asObject(JSON.parse(ev.data))?.memorySynced === true),
  ).toBe(true);

  h.store.appendMemoryArchive(
    CITY,
    OWNER,
    "bot",
    "bot-b",
    [
      {
        topic: "Q3 Customs",
        text: "2026-07-01: temporary broker Vega Freight Iberia under VF-2026-Q3. (saved 2026-07-01, ends 2026-09-30)",
      },
      { topic: "Q3 Customs", text: "Q3临时报关行是织女星货运，合同号VF-2026-Q3。(saved 2026-07-01, ends 2026-09-30)" },
    ],
    clock,
  );
  h.store.appendMemoryArchive(
    CITY,
    OWNER,
    "shared",
    "",
    [{ topic: "Old", text: "Past vendor <script>alert(1)</script> ended 2026-01-01." }],
    clock,
  );

  queuedCall = { name: "personal_memory", arguments: { action: "archive", query: "上季度的报关行" } };
  await h.provider.call("start", { bot: "bot-b", continueBot: true, ask: "查一下上季度的报关行" }, ownerCtx);
  await h.runner.drain();
  expect(lastToolOut).toContain("织女星货运");
  expect(lastToolOut).not.toContain("Wire cutoff");

  queuedCall = { name: "personal_memory", arguments: { action: "archive", query: "customs VF-2026-Q3" } };
  const archiveJob = String(
    (await h.provider.call("start", { bot: "bot-b", continueBot: true, ask: "Search customs archive" }, ownerCtx)).job,
  );
  await h.runner.drain();
  expect(h.store.getJob(archiveJob)?.state).toBe("done");
  expect(lastToolOut).toContain("Vega Freight Iberia");

  queuedCall = { name: "personal_memory", arguments: { action: "archive" } };
  await h.provider.call("start", { bot: "bot-b", continueBot: true, ask: "Read all archive" }, ownerCtx);
  await h.runner.drain();
  expect(lastToolOut).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

  const delegated = await h.provider.call("get", { job: archiveJob }, { asker: OWNER, to: CITY, holder: "guest", cap: "guest-pass" });
  expect(JSON.stringify(delegated)).not.toContain("Vega Freight Iberia");
  expect(JSON.stringify(delegated)).not.toContain("织女星货运");
  expect(existsSync(join(ws!, "shared", ".pol", "SHARED_MEMORY.md"))).toBe(true);
}, 15_000);

test("personalContext uses runRecallQuery to rank observations by inner webhook/peer event text", () => {
  const store = new AgentStore(":memory:");
  try {
    const baseJob = store.createJob({ city: CITY, asker: OWNER, bot: "bot-a", ask: "Initial", slot: "main", think: false, now: 1 }).job;
    for (let i = 0; i < 16; i++) {
      const fillerJob = store.createJob({
        city: CITY,
        asker: OWNER,
        bot: "bot-a",
        ask: `Routine triage sorting inbox email rule number ${i}.`,
        slot: "main",
        think: false,
        now: 10 + i,
      }).job;
      store.observations.record(
        { city: CITY, owner: OWNER, bot: "bot-a", project: "" },
        {
          job: fillerJob.id,
          seq: 1,
          now: 20 + i,
          revision: "",
          facts: [{ kind: "habit", text: `Routine triage sorting inbox email rule number ${i}.` }],
          forget: [],
        },
      );
    }
    const targetJob = store.createJob({
      city: CITY,
      asker: OWNER,
      bot: "bot-a",
      ask: "My billing invoices for Vega Freight go to finance.",
      slot: "main",
      think: false,
      now: 100,
    }).job;
    store.observations.record(
      { city: CITY, owner: OWNER, bot: "bot-a", project: "" },
      {
        job: targetJob.id,
        seq: 1,
        now: 101,
        revision: "",
        facts: [{ kind: "preference", text: "My billing invoices for Vega Freight go to finance." }],
        forget: [],
      },
    );

    const longHeader = Array.from({ length: 12 }, () => "Routine triage sorting inbox email rule.").join(" ");
    const webhookPrompt = [
      longHeader,
      `<${INBOUND_PAYLOAD_TAG}>`,
      escapePromptData(JSON.stringify({ id: "evt_99", subject: "Vega Freight billing invoices" })),
      `</${INBOUND_PAYLOAD_TAG}>`,
    ].join("\n");

    const ctx = personalContext(store, baseJob, webhookPrompt, { trigger: "webhook" });
    expect(ctx).toContain("Vega Freight");

    const peerCtx = personalContext(store, baseJob, longHeader, {
      trigger: "bot_message",
      peerMessageText: "Send Vega Freight billing invoices to finance",
    });
    expect(peerCtx).toContain("Vega Freight");
  } finally {
    store.close();
  }
});

test("zero durable or shared memory leakage in privateCall, Garden, Recap, previewSocket, delegated, and routine runs", async () => {
  const botSecret = "BOT_SECRET_ALPHA_9182";
  const sharedSecret = "SHARED_SECRET_BETA_7364";
  const obsSecret = "OBS_SECRET_GAMMA_5541";

  let privateModelActive = false;
  vi.spyOn(preview, "previewCodex").mockImplementation(() =>
    privateModelActive
      ? {
          owner: OWNER,
          bots: ["bot-a"],
          socket: 456,
          model: "gpt-6.3-astra",
          provider: "Codex",
          complete: async (_target, req) => {
            recordedRequests.push(req);
            return { text: "Preview done.", model: preview.previewResponseModel, tokens: 10, cut: false };
          },
        }
      : undefined,
  );
  const recordedRequests: AgentChatRequest[] = [];
  const h = makeHarness(async (req) => {
    recordedRequests.push(req);
    return { text: "Ok." };
  });

  h.store.saveMemory({ city: CITY, owner: OWNER, bot: "bot-a", topic: "Secret", text: botSecret, now: 10 });
  h.store.saveMemory({ scope: "shared", city: CITY, owner: OWNER, bot: "", topic: "SharedSecret", text: sharedSecret, now: 11 });
  const obsJob = h.store.createJob({
    city: CITY,
    asker: OWNER,
    bot: "bot-a",
    ask: `Remember ${obsSecret}`,
    slot: "main",
    think: false,
    now: 12,
  }).job;
  h.store.observations.record(
    { city: CITY, owner: OWNER, bot: "bot-a", project: "" },
    { job: obsJob.id, seq: 1, now: 13, revision: "", facts: [{ kind: "habit", text: `Work note ${obsSecret}` }], forget: [] },
  );

  const assertNoLeaks = (reqs: readonly AgentChatRequest[]) => {
    const dump = JSON.stringify(reqs);
    expect(dump).not.toContain(botSecret);
    expect(dump).not.toContain(sharedSecret);
    expect(dump).not.toContain(obsSecret);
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
  privateModelActive = true;
  h.runner.start(OWNER, { bot: "bot-a", continueBot: true, ask: "Preview turn" });
  await h.runner.drain();
  assertNoLeaks(recordedRequests);
});
