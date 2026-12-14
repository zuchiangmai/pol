import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, ImageContent, Message } from "@earendil-works/pi-ai";
import { memoryQuota, modelMetadata, ProviderError } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { agentMeter, Config } from "../src/agent.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/loop.ts";
import { agentChatPurpose, pruneEarlierImagesInContext } from "../src/pi-models.ts";
import { AgentAccounting, type AgentAccountingOptions, type DurableTurnSession, PolDurableRunner } from "../src/pi-runner.ts";
import type { SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiToolResultHook, createPiVm } from "../src/testing.ts";
import { compactHostToolEventOutput } from "../src/tool-results.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { verifyDelivery } from "../src/verification.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const answer: AgentChatAnswer = { text: "Delivered", tokens: 125, model: "deepseek-flash", cut: false };

const usage = {
  inputTokens: 112,
  outputTokens: 13,
  cacheReadTokens: 72,
  cacheWriteTokens: 4,
  estimated: false,
  costMicros: 49,
  costSource: "provider" as const,
};

const exhausted: AgentChatAnswer = {
  ...answer,
  cut: true,
  text: "",
  tokens: 1112,
  usage: { ...usage, outputTokens: 1000, reasoningTokens: 1000 },
};

function fixture(
  chat: (request: AgentChatRequest) => Promise<AgentChatAnswer> = async () => answer,
  options: Partial<AgentAccountingOptions> = {},
  limits: Partial<Pick<DurableTurnSession, "defaultStepTokens" | "tokenCap" | "stepCap" | "think" | "signal">> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "pi-runtime-"));
  const store = new AgentStore(agentDbPath(dir));
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const tools = options.tools ?? new ToolRegistry(createBuiltinTools({ store, getSandbox: () => sandbox, sandboxTimeoutMs: 5000 }));
  const { meter } = memoryQuota(() => 0).register(agentMeter(Config({})));
  const accounting = new AgentAccounting({
    city,
    store,
    tools,
    meter,
    taint: tools.taint,
    callModel: (_id, req) => chat(req),
    ...options,
  });
  const runner = new PolDurableRunner(accounting);
  onTestFinished(async () => {
    await runner.close();
    await sandbox.dispose?.();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { job } = store.createJob({
    city,
    asker,
    owner: city,
    role: "editor",
    ask: "Write",
    slot: "writing",
    think: false,
    messages: [],
    now: 1,
  });
  const session: DurableTurnSession = {
    jobId: job.id,
    city,
    asker,
    owner: city,
    slot: "writing",
    think: false,
    stepCap: 5,
    tokenCap: 5000,
    defaultStepTokens: 1000,
    signal: new AbortController().signal,
    stepsUsed: 0,
    tokensUsed: 0,
    ...limits,
  };
  const run = (
    prompt: string = "Write",
    extra?: {
      readonly systemPrompt?: string;
      readonly timeoutMs?: number;
      readonly customSandbox?: SandboxBackend;
      readonly sessionOverride?: DurableTurnSession;
    },
  ) =>
    runner.runTurn({
      accounting,
      sandbox: extra?.customSandbox ?? sandbox,
      sandboxTimeoutMs: 5000,
      store,
      session: extra?.sessionOverride ?? session,
      systemPrompt: extra?.systemPrompt ?? "Write",
      prompt,
      timeoutMs: extra?.timeoutMs ?? 5000,
    });
  return { dir, session, run, store, meter: options.meter ?? meter, accounting, runner, sandbox, vm };
}

test("past memory writes stay in the durable session transcript across multi-turn edits", async () => {
  const sent: unknown[] = [];
  let turn = 0;
  const { run, session } = fixture(async (input) => {
    sent.push(input.messages);
    turn += 1;
    if (turn === 1) {
      return {
        text: "",
        tokens: 10,
        model: "test",
        cut: false,
        calls: [
          {
            id: "old",
            type: "function",
            function: { name: "pol_memory_save", arguments: JSON.stringify({ topic: "pref", text: "Old preference" }) },
          },
        ],
      };
    }
    if (turn === 2) return { text: "Saved", tokens: 10, model: "test", cut: false };
    if (turn === 3) {
      return {
        text: "",
        tokens: 10,
        model: "test",
        cut: false,
        calls: [
          {
            id: "new",
            type: "function",
            function: { name: "pol_memory_save", arguments: JSON.stringify({ topic: "pref", text: "Updated preference" }) },
          },
        ],
      };
    }
    return { text: "OK", tokens: 10, model: "test", cut: false };
  });
  const botSession: DurableTurnSession = { ...session, bot: "editor" };
  await run("Remember what we agreed on", { sessionOverride: botSession });
  await run("Please revise the preference", { sessionOverride: botSession });
  expect(JSON.stringify(sent.at(-1))).toContain("Old preference");
  expect(JSON.stringify(sent.at(-1))).toContain("Updated preference");
  expect(JSON.stringify(sent.at(-1))).toContain("Remember what we agreed on");
});

test("Pi child subagent requests complete their brief without tools and charge the parent's budget without publishing a draft", async () => {
  const calls: AgentChatRequest[] = [];
  let parentTurn = 0;
  const { run, session, store } = fixture(async (req) => {
    if (req.purpose === "tool") {
      calls.push(req);
      return { ...answer, text: "Reviewed" };
    }
    parentTurn += 1;
    if (parentTurn === 1) {
      return {
        ...answer,
        text: "",
        tokens: 50,
        calls: [
          {
            id: "sub_1",
            type: "function",
            function: { name: "pol_subagents", arguments: JSON.stringify({ mode: "parallel", tasks: ["outline", "review"] }) },
          },
        ],
      };
    }
    return { ...answer, text: "Done", tokens: 50 };
  });
  const result = await run("Delegate");
  expect(result).toMatchObject({ text: "Done", tokensUsed: 350, stepsUsed: 4 });
  expect(calls).toHaveLength(2);
  for (const req of calls) {
    expect(req.tools).toBeUndefined();
    expect(req.purpose).toBe("tool");
  }
  expect(store.eventsAfter(session.jobId, 0).some((e) => e.kind === "deliverable")).toBe(false);
});

test("A Pi child never spends the final step needed for the parent to answer", async () => {
  let childCalls = 0;
  let parentTurn = 0;
  const { run, session } = fixture(
    async (req) => {
      if (req.purpose === "tool") {
        childCalls += 1;
        return { ...answer, text: "Child" };
      }
      parentTurn += 1;
      if (parentTurn === 1) {
        return {
          ...answer,
          text: "",
          tokens: 20,
          calls: [
            {
              id: "sub_cap",
              type: "function",
              function: { name: "pol_subagents", arguments: JSON.stringify({ mode: "parallel", tasks: ["review"] }) },
            },
          ],
        };
      }
      const toolOut = req.messages.filter((m) => m.role === "tool").at(-1)?.content ?? "";
      return { ...answer, text: toolOut, tokens: 20 };
    },
    {},
    { stepCap: 2 },
  );
  session.stepsUsed = 0;
  const res = await run("Delegate near cap");
  expect(childCalls).toBe(0);
  expect(JSON.parse(res.text)).toEqual([{ status: "failed" }]);
});

test("An explicit continuation reads the interrupted subagent chain across a host restart without launching a child", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-workflow-restart-"));
  const path = agentDbPath(dir);
  let store = new AgentStore(path);
  onTestFinished(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { job } = store.createJob({ city, asker, owner: city, ask: "Review this", slot: "writing", think: false, messages: [], now: 100 });
  const first = store.inbox.claim(job.id, 101, () => 102);
  if (!first) throw new Error("No initial lease");
  store.inbox.dispatch(first, 102);
  const batch = { mode: "chain" as const, tasks: ["Draft", "Review", "Summarize"] };
  const controller = new AbortController();
  const db = store.workflowPath(job.id, first.taskId, batch, first);
  const { runSubagents } = await import("../src/subagents.ts");
  await expect(
    runSubagents(db, batch, controller.signal, async (brief) => {
      if (brief === "Draft") return "First review";
      controller.abort();
      return "No receipt";
    }),
  ).rejects.toThrow();
  store.close();
  store = new AgentStore(path);
  expect(store.recoverRunning(city, 1_000_000)).toEqual([job.id]);
  store.inbox.enqueue({ jobId: job.id, asker, prompt: "Recover the reviews", at: 1_000_001 }, "say");
  store.updateJob(job.id, { state: "queued", updatedAt: 1_000_001 });
  const lease = store.inbox.claim(job.id, 1_000_002, () => 1_000_003);
  if (!lease) throw new Error("No continuation lease");
  expect(lease.taskId).not.toBe(first.taskId);

  let childCalls = 0;
  let parentTurn = 0;
  let recoveredPayload = "";
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const tools = new ToolRegistry(createBuiltinTools({ store, getSandbox: () => sandbox, sandboxTimeoutMs: 5000 }));
  const { meter } = memoryQuota(() => 0).register(agentMeter(Config({})));
  const accounting = new AgentAccounting({
    city,
    store,
    tools,
    meter,
    taint: tools.taint,
    callModel: async (_id, req) => {
      if (req.purpose === "tool") {
        childCalls += 1;
        throw new Error("Unexpected child model call");
      }
      parentTurn += 1;
      if (parentTurn === 1) {
        return {
          ...answer,
          text: "",
          tokens: 10,
          calls: [{ id: "rec_1", type: "function", function: { name: "pol_subagents", arguments: JSON.stringify({ mode: "recover" }) } }],
        };
      }
      recoveredPayload = req.messages.filter((m) => m.role === "tool").at(-1)?.content ?? "";
      return { ...answer, text: "Recovered.", tokens: 10 };
    },
  });
  const runner = new PolDurableRunner(accounting);
  try {
    const res = await runner.runTurn({
      accounting,
      sandbox,
      sandboxTimeoutMs: 5000,
      store,
      session: {
        jobId: job.id,
        lease,
        city,
        asker,
        owner: city,
        slot: "writing",
        think: false,
        stepCap: 5,
        tokenCap: 5000,
        defaultStepTokens: 1000,
        signal: new AbortController().signal,
        stepsUsed: 0,
        tokensUsed: 0,
      },
      systemPrompt: "Recover",
      prompt: "Continue",
      timeoutMs: 5000,
    });
    expect(res.text).toBe("Recovered.");
    expect(JSON.parse(recoveredPayload)).toEqual([{ status: "completed", result: "First review" }, { status: "aborted" }]);
    expect(childCalls).toBe(0);
    expect(store.previousWorkflow(lease, "someone-else")).toBeUndefined();
    expect(() => store.previousWorkflow(first, asker)).toThrow(/expired/);
  } finally {
    await runner.close();
    await sandbox.dispose?.();
  }
});

test("Only a matched archive MCP or bash call supplies shortlist evidence without logging selected passages", () => {
  const data = {
    count: 1,
    snapshot: "snapshot",
    syncing: false,
    items: [{ ref: "ref-one", title: "An article", summary: "private passage" }],
  };
  const compact = compactHostToolEventOutput("mcp__pol__archive_index", undefined, JSON.stringify({ ok: true, data }), false);
  expect(compact).not.toContain("private passage");
  const events = [
    {
      seq: 1,
      kind: "tool_call" as const,
      data: JSON.stringify({ callId: "index-1", tool: "mcp__pol__archive_index", input: { limit: 1 } }),
      at: 1,
    },
    {
      seq: 2,
      kind: "tool_result" as const,
      data: JSON.stringify({ callId: "index-1", tool: "mcp__pol__archive_index", result: { output: compact } }),
      at: 2,
    },
  ];
  const verify = (rows: typeof events) =>
    verifyDelivery({
      text: "ref-one",
      events: rows,
      goal: { kind: "shortlist", count: 1 },
      deliverables: [],
      readable: () => false,
      published: [],
      pending: false,
    });
  expect(verify(events).ok).toBe(true);
  expect(verify(events.filter((e) => e.kind !== "tool_call")).ok).toBe(false);
});

test("a turn must return a non-empty final assistant message and respects local step and token limits", async () => {
  const empty = fixture(async () => ({ ...answer, text: "" }));
  expect((await empty.run()).error).toMatch(/final/i);

  const cut = fixture(async () => ({ ...answer, text: "Returning", cut: true }));
  expect((await cut.run()).error).toMatch(/output limit/i);

  const stepLimited = fixture();
  stepLimited.session.stepsUsed = stepLimited.session.stepCap;
  expect((await stepLimited.run()).interruption?.kind).toBe("turn_steps");

  const tokenLimited = fixture();
  tokenLimited.session.tokensUsed = tokenLimited.session.tokenCap;
  expect((await tokenLimited.run()).interruption?.kind).toBe("turn_tokens");
});

test("pruneEarlierImagesInContext sends fresh images, keeps references in later text steps, revisits the latest batch on follow-up, and bounds galleries", () => {
  const image: ImageContent = { type: "image", mimeType: "image/png", data: "QUJD" };
  const chart: ImageContent = { type: "image", mimeType: "image/png", data: "REVG" };
  const mkAssistant = (text: string, stopReason: AssistantMessage["stopReason"], callName?: string, callId?: string): AssistantMessage => ({
    role: "assistant",
    api: "pol-chat",
    provider: "pol",
    model: "writing",
    timestamp: 1,
    stopReason,
    usage: {
      input: 10,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    content: [
      ...(text ? [{ type: "text" as const, text }] : []),
      ...(callName && callId ? [{ type: "toolCall" as const, id: callId, name: callName, arguments: { path: "slide.png" } }] : []),
    ],
  });

  const step1: Message[] = [{ role: "user", content: [image], timestamp: 1 }];
  expect(pruneEarlierImagesInContext(step1)).toEqual(step1);

  const step2: Message[] = [
    ...step1,
    mkAssistant("The title is red.", "toolUse", "read", "call1"),
    { role: "toolResult", toolCallId: "call1", toolName: "read", content: [image, chart], isError: false, timestamp: 2 },
  ];
  const pruned2 = pruneEarlierImagesInContext(step2);
  expect(JSON.stringify(pruned2[0])).toMatch(/Earlier image 1 omitted/);
  expect(pruned2[2]).toEqual(step2[2]);

  const step3: Message[] = [
    ...step2,
    mkAssistant("The chart rises.", "toolUse", "write", "call2"),
    {
      role: "toolResult",
      toolCallId: "call2",
      toolName: "write",
      content: [{ type: "text", text: "Saved notes.md" }],
      isError: false,
      timestamp: 3,
    },
  ];
  const pruned3 = pruneEarlierImagesInContext(step3);
  expect(JSON.stringify(pruned3[0])).toMatch(/Earlier image 1 omitted/);
  expect(JSON.stringify(pruned3[2])).toMatch(/Earlier image 1 omitted.*Earlier image 2 omitted/);

  const step4: Message[] = [...step3, mkAssistant("Done.", "stop"), { role: "user", content: "What else?", timestamp: 4 }];
  const pruned4 = pruneEarlierImagesInContext(step4);
  expect(pruned4[2]).toEqual(step2[2]);

  const gallery: Message[] = [];
  for (let i = 0; i < 90; i++) {
    gallery.push(
      {
        role: "user",
        content: [{ type: "image", mimeType: "image/png", data: Buffer.from([i]).toString("base64") }],
        timestamp: 2 * i + 1,
      },
      mkAssistant("Seen.", "stop"),
    );
  }
  gallery.push({ role: "user", content: "Read the last picture again", timestamp: 181 });
  const prunedGallery = pruneEarlierImagesInContext(gallery);
  const keptImages = prunedGallery.flatMap((m) =>
    (m.role === "user" || m.role === "toolResult") && Array.isArray(m.content)
      ? m.content.filter((c): c is ImageContent => c.type === "image").map((c) => c.data)
      : [],
  );
  expect(keptImages).toEqual([Buffer.from([89]).toString("base64")]);
});

test.each(["QUJD", "REVG"])(
  "PolDurableRunner compares screenshot contents when checking repeated tool rounds (%s)",
  async (secondImage) => {
    const seen: AgentChatRequest[] = [];
    let stagePng!: (bytes: Uint8Array) => Promise<void>;
    const { run, sandbox, session } = fixture(async (req) => {
      seen.push(req);
      if (seen.length >= 5) return answer;
      const isRead = seen.length % 2 === 1;
      if (isRead) {
        const pngBytes = Buffer.from(
          seen.length === 1
            ? "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
            : secondImage === "QUJD"
              ? "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
              : "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
          "base64",
        );
        await stagePng(new Uint8Array(pngBytes));
        return {
          ...answer,
          calls: [{ id: `t${seen.length}`, type: "function", function: { name: "read", arguments: '{"path":"chart.png"}' } }],
        };
      }
      return { ...answer, calls: [{ id: `t${seen.length}`, type: "function", function: { name: "ls", arguments: "{}" } }] };
    });
    stagePng = async (bytes) => {
      await sandbox.stageFiles?.(session.jobId, [{ path: "chart.png", bytes }], 5000);
    };
    await run("Check again", { systemPrompt: "Watch progress" });
    expect(seen[4]?.messages[0]?.content).toContain("Watch progress");
    const trailing = seen[4]?.messages.at(-1);
    if (secondImage === "QUJD") {
      expect(trailing?.role).toBe("system");
      expect(trailing?.content).toMatch(/same tool calls returned the same results/i);
    } else {
      expect(trailing?.role).not.toBe("system");
    }
  },
);

test("PolDurableRunner enforces the writing model output ceiling and respects routed model reasoning metadata", async () => {
  const neon = "google/gemini-4-neon";
  expect(modelMetadata({ provider: "openrouter", model: neon }).contextWindow).toBe(1_048_576);
  expect(modelMetadata({ provider: "openrouter", model: neon }).maxTokens).toBeGreaterThan(16_384);
  const { run } = fixture(
    async (req) => {
      expect(req.maxTokens).toBe(16_384);
      expect(req.slot).toBe("writing");
      return answer;
    },
    { modelForSlot: () => ({ provider: "openrouter", model: neon, zdr: true }) },
    { defaultStepTokens: 16_384, tokenCap: 1_000_000 },
  );
  expect((await run()).text).toBe("Delivered");

  const nonReasoning = fixture(
    async (req) => {
      expect(req.think).toBe(false);
      return answer;
    },
    { modelForSlot: () => ({ provider: "openrouter", model: "deepseek/deepseek-chat" }) },
    { think: true },
  );
  expect((await nonReasoning.run("Long prompt\nwith newline to trigger high thinking when supported")).text).toBe("Delivered");
});

test("the caller pays for a city-owned bot, regardless of role, and usage records costMicros", async () => {
  const quota = memoryQuota(() => 0);
  const meter = quota.register({ ...agentMeter(Config({})), perPerson: 125, perCity: 250 }).meter;
  const { run, store, session } = fixture(async () => ({ ...answer, usage }), { meter });
  expect((await run()).text).toBe("Delivered");
  expect(meter.used(asker)).toBe(125);
  expect(meter.used(city)).toBe(0);
  expect(JSON.stringify(store.eventsAfter(session.jobId, 0))).toContain("costMicros");
  expect((await run()).interruption?.kind).toBe("daily");
  expect(quota.overview().monthMicros).toBe(49);
});

test("Pi bounds CLI JSON before it enters history and retains full data, cursor and sync status in the VM", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-cli-output-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const handle = await createPiToolResultHook(dir);
  const result = (text: string, details?: object) =>
    handle({ toolName: "bash", input: { command: "pol archive list --json" }, content: [{ type: "text", text }], details }, { cwd: dir });
  expect(await result('{"ok":true}')).toBeUndefined();
  const ref = "full-reference-".repeat(16);
  const cursor = "next-".repeat(55);
  const large = JSON.stringify({ data: { items: [{ ref, id: ref, body: "b".repeat(19000) }], nextCursor: cursor } });
  const clipped = await result(large);
  expect(JSON.parse(clipped?.content[0]?.text ?? "{}").data).toMatchObject({ items: [{ ref, id: ref }], nextCursor: cursor });
  for (const bytes of [3200, 16000]) {
    const blocks = Array.from({ length: 8 }, (_, i) => ({ title: `Talk ${i}`, ref: `ref-${i}`, body: "文".repeat(bytes) }));
    const original = JSON.stringify({ ok: true, data: { count: 8, blocks, nextCursor: "8" }, sync: { settled: false, offline: true } });
    const fullOutputPath = join(dir, "large.json");
    writeFileSync(fullOutputPath, original);
    const patch = bytes === 3200 ? await result(original) : await result(original.slice(-38000), { fullOutputPath });
    const text = patch?.content[0]?.text ?? "";
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16384);
    const parsed = JSON.parse(text);
    expect(parsed).toMatchObject({
      ok: true,
      data: { count: 8, nextCursor: "8" },
      sync: { settled: false, offline: true },
      truncated: true,
    });
    expect(parsed.data.blocks.map((b: { ref: string }) => b.ref)).toEqual(blocks.map((b) => b.ref));
    expect(readFileSync(parsed.fullOutputPath, "utf8")).toBe(original);
    expect(parsed.data).toHaveProperty("truncated", true);
    expect(text).not.toContain("文");
  }
  const page = JSON.stringify({
    ok: true,
    data: { items: Array.from({ length: 100 }, () => ({ ref, version: ref, title: "Long" })), nextCursor: cursor },
  });
  const event = (text: string, command: string) => ({ toolName: "bash", input: { command }, content: [{ type: "text", text }] });
  const overflow = await handle(event(page, "pol archive index --json"), { cwd: dir });
  const retry = JSON.parse(overflow?.content[0]?.text ?? "{}");
  expect(retry.data).toMatchObject({ truncated: true });
  expect(retry.data).not.toHaveProperty("nextCursor");
  expect(retry.data).not.toHaveProperty("items");
  expect(readFileSync(retry.fullOutputPath, "utf8")).toBe(page);
  const range = JSON.stringify({ ok: true, data: { ref, version: ref, content: "🚲".repeat(6000), nextOffset: 6000 } });
  const selected = await handle(event(range, "pol archive readRange --json"), { cwd: dir });
  const selectedRetry = JSON.parse(selected?.content[0]?.text ?? "{}");
  expect(selectedRetry.data).not.toHaveProperty("nextOffset");
  expect(readFileSync(selectedRetry.fullOutputPath, "utf8")).toBe(range);
  const blocked = JSON.stringify({ ok: false, error: { code: "forbidden", field: "ref" } });
  expect(await handle({ ...event(blocked, "pol archive readRange --json"), isError: true }, { cwd: dir })).toBeUndefined();
  const source = JSON.stringify({
    ok: true,
    data: { items: [{ ref, snapshot: cursor, permissions: [ref], body: "x".repeat(20000) }], nextCursor: cursor },
  });
  const generic = await handle(event(source, "pol events list --json"), { cwd: dir });
  expect(JSON.parse(generic?.content[0]?.text ?? "{}").data).toMatchObject({
    truncated: true,
    items: [{ ref, snapshot: cursor, permissions: [ref] }],
    nextCursor: cursor,
  });
});

test("a 500-source archive trace preserves archive evidence without returning selected passages to the host log", () => {
  const store = new AgentStore(":memory:");
  onTestFinished(() => store.close());
  const { job } = store.createJob({ city, asker, owner: city, ask: "Shortlist", slot: "writing", think: false, messages: [], now: 1 });
  const refs = Array.from({ length: 500 }, (_, i) => `did:web:resident.example.org~${i === 19 ? "x".repeat(512) : `record-${i}`}`);
  const snapshot = "s".repeat(64);
  let cursor = "";
  let callIndex = 0;
  const append = (command: string, data: object) => {
    callIndex += 1;
    const callId = `read-${callIndex}`;
    store.appendEvent(job.id, "tool_call", { callId, tool: "bash", input: { command } }, callIndex);
    const raw = JSON.stringify({ ok: true, data, sync: { settled: true } });
    const logged = compactHostToolEventOutput("bash", command, raw, false);
    store.appendEvent(job.id, "tool_result", { callId, tool: "bash", result: { output: logged } }, callIndex);
  };
  for (let start = 0; start < refs.length; start += 20) {
    const items = refs.slice(start, start + 20).map((ref, i) => ({
      ref,
      id: "x".repeat(64),
      version: "v".repeat(64),
      title: `Event ${start + i}.`,
      kind: i % 2 ? "link" : "text",
      summary: "source".repeat(30),
      state: "open",
      pending: false,
      private: false,
    }));
    const nextCursor = start + items.length < refs.length ? `${snapshot}:${items.at(-1)?.ref}` : undefined;
    append(`pol archive index --json${cursor}`, {
      items,
      snapshot,
      count: items.length,
      nextCursor,
      hasMore: !!nextCursor,
      syncing: false,
    });
    if (nextCursor) cursor = ` --cursor '${nextCursor}'`;
  }
  append(`pol archive readRange --json --ref '${refs[19]}'`, { ref: refs[19], content: "SELECTED".repeat(200), hasMore: false });
  const text = [refs[0], refs[19], refs.at(-1)].join("\n");
  const events = store.eventsAfter(job.id, 0);
  expect(JSON.stringify(events)).not.toContain("SELECTED");
  const verdict = verifyDelivery({
    goal: { kind: "shortlist", count: 3 },
    text,
    events,
    deliverables: [],
    readable: () => false,
    published: [],
    pending: false,
  });
  expect(verdict).toEqual({ ok: true, references: [refs[0], refs[19], refs.at(-1)] });
  const pages = events.filter((row) => row.kind === "tool_result").map((row) => JSON.parse(JSON.parse(row.data).result.output));
  expect(pages.flatMap((page) => page.data.items?.map((item: { ref: string }) => item.ref) ?? [])).toEqual(refs);
});

test("the host retains safe provider failure kinds and masks private vendor messages", async () => {
  let retry = false;
  const { run, session, store } = fixture(async (req) => {
    if (retry) return answer;
    req.onDelta?.("partial");
    throw new ProviderError("Private", 402, "confidential response");
  });
  const first = await run();
  expect(first).toMatchObject({ interruption: { kind: "provider_payment", message: expect.stringMatching(/provider.*coordinator/i) } });
  expect(JSON.stringify(store.eventsAfter(session.jobId, 0))).not.toMatch(/Private|confidential/);
  retry = true;
  const second = await run();
  expect(second.text).toBe("Delivered");
  expect(session.interruption).toBeUndefined();
});

test.each([
  [new Error("private vendor response"), "tool"],
  [new ProviderError("private provider", 402, "private vendor response"), "provider_payment"],
] as const)("paid plugin errors are safe in tool results and in the task log (%s)", async (error, kind) => {
  let step = 0;
  const tools = new ToolRegistry(
    createBuiltinTools({
      getSandbox: () => undefined,
      sandboxTimeoutMs: 4000,
      drawIllustration: async () => {
        throw error;
      },
    }),
  );
  const { run, session, store } = fixture(
    async () => {
      step += 1;
      if (step === 1) {
        return {
          ...answer,
          text: "",
          calls: [
            { id: "img_1", type: "function", function: { name: "pol_draw_illustration", arguments: JSON.stringify({ prompt: "A hill" }) } },
          ],
        };
      }
      return { ...answer, text: "" };
    },
    {
      tools,
      drawIllustration: async () => {
        throw error;
      },
    },
  );
  const failed = await run();
  expect(JSON.stringify(store.eventsAfter(session.jobId, 0))).not.toContain("private");
  expect(failed.interruption?.kind).toBe(kind);
});

test("an exhausted thinking step recovers once without running a partial tool call", async () => {
  const seen: AgentChatRequest[] = [];
  const { session, run, meter } = fixture(
    async (req) => {
      seen.push(req);
      if (seen.length === 1) {
        return {
          ...exhausted,
          calls: [{ id: "cut", type: "function", function: { name: "publish_city_notice", arguments: '{"text":' } }],
        };
      }
      req.onDelta?.(answer.text);
      return { ...answer, usage };
    },
    {},
    { think: true },
  );
  const res = await run("Write a long thoughtful draft\nwith multiple sections");
  expect(res.text).toBe("Delivered");
  expect(seen.map((r) => r.think)).toEqual([true, false]);
  expect(seen[1]?.messages.at(-1)?.role).toBe("system");
  expect(session.stepsUsed).toBe(2);
  expect(session.tokensUsed).toBe(exhausted.tokens + answer.tokens);
  expect(meter.used(asker)).toBe(session.tokensUsed);
});

test("a reasoning-only Neon recovery preserves the prompt without injecting extra text and stops on a second cutoff", async () => {
  const model = "google/gemini-4-neon";
  const seen: AgentChatRequest[] = [];
  const { run, session } = fixture(
    async (req) => {
      seen.push(req);
      return seen.length === 2 ? { ...answer, model } : { ...exhausted, model };
    },
    { modelForSlot: () => ({ provider: "openrouter", model, zdr: true }) },
    { think: true },
  );
  const okRes = await run("Write a long thoughtful draft\nwith multiple sections");
  expect(okRes.text).toBe("Delivered");
  expect(seen[1]?.messages).toEqual(seen[0]?.messages);

  const secondCut = await run("Second turn after reduced thinking");
  expect(secondCut.interruption?.kind).toBe("output");
  expect(seen.map((r) => r.think)).toEqual([true, false, false]);
  expect(session.interruption?.kind).toBe("output");
});

test("a recovery instruction needs extra input headroom, rechecks daily balance, and never exposes cut tool calls", async () => {
  const tight = fixture(
    async () => ({ ...exhausted, calls: [{ id: "cut", type: "function", function: { name: "write", arguments: '{"text":' } }] }),
    {},
    { think: true, tokenCap: 2 * exhausted.tokens },
  );
  const tightRes = await tight.run("Long prompt\nwith sections");
  expect(tightRes.interruption?.kind).toBe("output");
  expect(tight.session.stepsUsed).toBe(1);
  expect(tight.session.tokensUsed).toBe(exhausted.tokens);

  const { meter: dailyMeter } = memoryQuota(() => 0).register({ ...agentMeter(Config({})), perPerson: exhausted.tokens });
  let sent = 0;
  const daily = fixture(
    async () => {
      sent += 1;
      return exhausted;
    },
    { meter: dailyMeter },
    { think: true },
  );
  const dailyRes = await daily.run("Long prompt\nwith sections");
  expect(dailyRes.interruption?.kind).toBe("daily");
  expect(sent).toBe(1);
  expect(dailyMeter.used(asker)).toBe(exhausted.tokens);

  const published = false;
  const cutTool = fixture(async () => ({
    ...answer,
    text: "Partial draft",
    cut: true,
    calls: [
      {
        id: "cut",
        type: "function",
        function: { name: "write", arguments: JSON.stringify({ path: "nope.txt", content: "Do not write" }) },
      },
    ],
  }));
  const cutRes = await cutTool.run();
  expect(cutRes.interruption?.kind).toBe("output");
  const events = cutTool.store.eventsAfter(cutTool.session.jobId, 0);
  expect(events.some((e) => e.kind === "tool_call")).toBe(false);
  expect(events.find((e) => e.kind === "assistant")?.data).toContain('"calls":0');
  expect(published).toBe(false);
});
