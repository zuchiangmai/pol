import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { AI_CAPABILITY_PROFILES, asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, describe, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { joinCutReply, joinStreamingCutReply } from "../src/continuation.ts";
import { type AgentChatAnswer, type AgentChatRequest, effectiveJobMaxSteps, resolveTurnStepCap } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { type AgentTool, createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const OWNER = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  vi.useRealTimers();
});

async function makeTestHarness(
  chatFn: (req: AgentChatRequest, callIndex: number) => Partial<AgentChatAnswer> | Promise<Partial<AgentChatAnswer>>,
  opts: {
    readonly root?: string;
    readonly config?: ReturnType<typeof Config>;
    readonly extraTools?: readonly AgentTool[];
    readonly now?: () => number;
    readonly useSandbox?: boolean;
  } = {},
) {
  const root = opts.root ?? mkdtempSync(join(tmpdir(), "pol-run-to-completion-"));
  if (!opts.root) cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const vm = opts.useSandbox ? createPiVm(join(root, "vm")) : undefined;
  const sandbox = vm?.sandbox();
  const config = opts.config ?? Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(config));
  let callIndex = 0;
  const requests: AgentChatRequest[] = [];
  const tools = new ToolRegistry([
    ...createBuiltinTools({
      store,
      storage,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: config.sandboxTimeoutMs,
    }),
    ...(opts.extraTools ?? []),
  ]);
  const { provider, runner, gate } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    meter,
    ...(opts.now ? { now: opts.now } : {}),
    checkpoints: new LocalDiskCheckpointStore(root),
    tools,
    getSandbox: () => sandbox,
    ...(vm ? { getPublicGateUrl: vm.getPublicGateUrl } : {}),
    keys: new KeyState("mock-key"),
    completer: {
      provider: "Mock",
      model: "mock-v1",
      async chat(req) {
        callIndex += 1;
        requests.push(req);
        return {
          model: "mock-v1",
          tokens: 15,
          cut: false,
          text: "",
          ...(await chatFn(req, callIndex)),
        };
      },
    },
    is: () => true,
  });
  if (vm) vm.attach(gate);
  await store.persist();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    runner.dispose();
    await sandbox?.dispose?.();
    await store.persist();
    await store.close();
    storage.close();
  };
  cleanups.push(close);
  return { root, provider, runner, store, requests, sandbox, close };
}

describe("agent run-to-completion runtime", () => {
  test("default Config and AI_CAPABILITY_PROFILES configure unbounded maxSteps (0) and 300s sandbox timeout", () => {
    const cfg = Config({});
    expect(cfg.maxSteps.get()).toBe(0);
    expect(cfg.sandboxTimeoutMs.get()).toBe(300_000);
    expect(AI_CAPABILITY_PROFILES.assistant.budget.maxSteps).toBe(0);
    expect(AI_CAPABILITY_PROFILES.writing.budget.maxSteps).toBe(0);
    expect(AI_CAPABILITY_PROFILES.curation.budget.maxSteps).toBe(0);
    expect(AI_CAPABILITY_PROFILES.operations.budget.maxSteps).toBe(0);

    expect(resolveTurnStepCap(undefined, 0)).toBeUndefined();
    expect(resolveTurnStepCap(0, 0)).toBeUndefined();
    expect(resolveTurnStepCap(2, 0)).toBe(2);
    expect(resolveTurnStepCap(undefined, 12)).toBe(12);
    expect(resolveTurnStepCap(50, 12)).toBe(12);
    expect(resolveTurnStepCap(4, 12)).toBe(4);

    expect(joinCutReply("Hello world, Zuzalu began in ", "Zuzalu began in 2023.", true)).toBe("Hello world, Zuzalu began in 2023.");
    expect(joinCutReply("Hello world, Zuzalu beg", "Zuzalu began in 2023.", true)).toBe("Hello world, Zuzalu began in 2023.");
    expect(joinCutReply("Hello world, Zuzalu beg", "...Zuzalu began in 2023.", true)).toBe("Hello world, Zuzalu began in 2023.");
    expect(joinCutReply("Hello world, ", "Zuzalu began in 2023.", true)).toBe("Hello world, Zuzalu began in 2023.");

    expect(effectiveJobMaxSteps({ maxSteps: 36 })).toBeUndefined();
    expect(effectiveJobMaxSteps({ maxSteps: 36, explicitMaxSteps: false })).toBeUndefined();
    expect(effectiveJobMaxSteps({ maxSteps: 1, explicitMaxSteps: true })).toBe(1);
  });

  test("joinStreamingCutReply grows monotonically across overlap and continuation markers without dropping Part 1 or duplicating overlap", () => {
    const cut = "Zuzalu began in 2023 as an experimental pop-up city focused on ";
    const drafts = [
      "",
      "pop",
      "pop-up city ",
      "pop-up city focused on",
      "pop-up city focused on ",
      "pop-up city focused on longevity",
      "pop-up city focused on longevity, cryptography, and public goods.",
    ];
    const frames = drafts.map((d) => joinStreamingCutReply(cut, d));
    expect(frames[0]).toBe(cut);
    expect(frames[1]).toBe(cut);
    expect(frames[2]).toBe(cut);
    expect(frames[3]).toBe(cut);
    expect(frames[4]).toBe(cut);
    expect(frames[5]).toBe("Zuzalu began in 2023 as an experimental pop-up city focused on longevity");
    expect(frames[6]).toBe("Zuzalu began in 2023 as an experimental pop-up city focused on longevity, cryptography, and public goods.");
    for (let i = 1; i < frames.length; i += 1) {
      expect(frames[i]?.startsWith(frames[i - 1] ?? "")).toBe(true);
    }

    const cut2 = "Zuzalu began in 2023 as an experimental pop-up city focused on longevity, cryptography, and public goods ";
    const markerDrafts = [".", "..", "...", "... ", "...and public", "...and public goods governance."];
    const markerFrames = markerDrafts.map((d) => joinStreamingCutReply(cut2, d));
    for (let i = 0; i < 5; i += 1) {
      expect(markerFrames[i]).toBe(cut2);
    }
    expect(markerFrames[5]).toBe(
      "Zuzalu began in 2023 as an experimental pop-up city focused on longevity, cryptography, and public goods governance.",
    );
  });

  test("executes 45 tool steps to state done in one single turn by default without turn_steps interruption", async () => {
    let probeCalls = 0;
    const probeTool: AgentTool = {
      name: "step_probe",
      description: "Read incremental step progress",
      parameters: {
        type: "object",
        properties: { step: { type: "number" } },
        required: ["step"],
      },
      async execute(args) {
        probeCalls += 1;
        return { step: args.step, progress: `completed-${probeCalls}` };
      },
    };

    const h = await makeTestHarness(
      (_req, callIndex) => {
        if (callIndex <= 45) {
          return {
            text: "",
            calls: [
              {
                id: `step_${callIndex}`,
                type: "function",
                function: {
                  name: "pol_step_probe",
                  arguments: JSON.stringify({ step: callIndex }),
                },
              },
            ],
          };
        }
        return { text: "Completed all 45 background verification steps." };
      },
      { extraTools: [probeTool] },
    );

    const started = await h.provider.call(
      "start",
      { bot: "helper", continueBot: true, profile: "assistant", ask: "Run full 45-step verification" },
      { asker: OWNER, to: CITY },
    );
    await h.runner.drain();

    const snap = await h.provider.call("view", { job: String(started.job), limit: 200 }, { asker: OWNER, to: CITY });
    expect(snap.meta.state).toBe("done");
    expect(snap.meta.text).toBe("Completed all 45 background verification steps.");
    expect(probeCalls).toBe(45);
    expect(snap.meta.steps).toBe(46);
    const userEvents = snap.entries.filter((e) => e.kind === "user");
    expect(userEvents).toHaveLength(1);
  });

  test("preserves explicit maxSteps: 2 backward compatibility and allows clearing cap on follow-up", async () => {
    let stepCalls = 0;
    const probeTool: AgentTool = {
      name: "capped_probe",
      description: "Probe step",
      parameters: { type: "object", properties: { n: { type: "number" } } },
      async execute(args) {
        stepCalls += 1;
        return { n: args.n, seq: stepCalls };
      },
    };

    const h = await makeTestHarness(
      (_req, callIndex) => {
        if (callIndex <= 5) {
          return {
            text: "",
            calls: [
              {
                id: `cap_${callIndex}`,
                type: "function",
                function: { name: "pol_capped_probe", arguments: JSON.stringify({ n: callIndex }) },
              },
            ],
          };
        }
        return { text: "Finished unbounded follow-up." };
      },
      { extraTools: [probeTool] },
    );

    const started = await h.provider.call("start", { ask: "Run capped check", maxSteps: 2 }, { asker: OWNER, to: CITY });
    const jobId = String(started.job);
    await h.runner.drain();

    const stoppedSnap = await h.provider.call("view", { job: jobId }, { asker: OWNER, to: CITY });
    expect(stoppedSnap.meta.state).toBe("stopped");
    expect(stoppedSnap.meta.steps).toBe(2);
    expect(stoppedSnap.meta.stopReason).toMatch(/step limit/i);

    h.runner.say(OWNER, jobId, "Finish without a step cap", { maxSteps: 0 });
    await h.runner.drain();

    const resumedSnap = await h.provider.call("view", { job: jobId }, { asker: OWNER, to: CITY });
    expect(resumedSnap.meta.state).toBe("done");
    expect(resumedSnap.meta.text).toBe("Finished unbounded follow-up.");
  });

  test("auto-continues output hitting stopReason length in-turn, deduplicates overlap, and emits zero extra user events", async () => {
    const h = await makeTestHarness((_req, callIndex) => {
      if (callIndex === 1) {
        return {
          text: "Zuzalu began in 2023 as an experimental pop-up city focused on ",
          cut: true,
        };
      }
      if (callIndex === 2) {
        return {
          text: "pop-up city focused on longevity, cryptography, and public goods ",
          cut: true,
        };
      }
      return {
        text: "...and public goods governance across global communities.",
        cut: false,
      };
    });

    const started = await h.provider.call(
      "start",
      { bot: "writer", continueBot: true, profile: "writing", ask: "Summarize Zuzalu history" },
      { asker: OWNER, to: CITY },
    );
    const jobId = String(started.job);
    await h.runner.drain();

    const snap = await h.provider.call("view", { job: jobId }, { asker: OWNER, to: CITY });
    expect(snap.meta.state).toBe("done");
    expect(snap.meta.text).toBe(
      "Zuzalu began in 2023 as an experimental pop-up city focused on longevity, cryptography, and public goods governance across global communities.",
    );

    expect(snap.entries.filter((e) => e.kind === "user")).toHaveLength(1);
    const doneStatus = snap.entries.filter((e) => e.kind === "status" && asObject(JSON.parse(e.data ?? "{}"))?.verified === true);
    expect(doneStatus).toHaveLength(1);
  });

  test("stops with output interruption if stopReason length persists past 3 auto-recoveries", async () => {
    let calls = 0;
    const h = await makeTestHarness((_req, callIndex) => {
      calls = callIndex;
      return {
        text: `Chunk ${callIndex} still going `,
        cut: true,
      };
    });

    const started = await h.provider.call("start", { ask: "Write endless output" }, { asker: OWNER, to: CITY });
    await h.runner.drain();

    const snap = await h.provider.call("view", { job: String(started.job), limit: 200 }, { asker: OWNER, to: CITY });
    expect(calls).toBe(4);
    expect(snap.meta.state).toBe("stopped");
    expect(snap.meta.stopReason).toMatch(/output limit/i);
    expect(snap.entries.filter((e) => e.kind === "user")).toHaveLength(1);
  });

  test("auto-continues silent post-tool empty reply in-turn and delivers final answer with zero extra user events", async () => {
    const inspectTool: AgentTool = {
      name: "check_deployment",
      description: "Check deployment health",
      parameters: { type: "object", properties: {} },
      async execute() {
        return { healthy: true, version: "0.3.164" };
      },
    };

    const h = await makeTestHarness(
      (_req, callIndex) => {
        if (callIndex === 1) {
          return {
            text: "",
            calls: [
              {
                id: "chk_1",
                type: "function",
                function: { name: "pol_check_deployment", arguments: "{}" },
              },
            ],
          };
        }
        if (callIndex === 2) {
          return { text: "" };
        }
        return { text: "Deployment 0.3.164 is healthy." };
      },
      { extraTools: [inspectTool] },
    );

    const started = await h.provider.call(
      "start",
      { bot: "ops", continueBot: true, ask: "Check deployment status" },
      { asker: OWNER, to: CITY },
    );
    const jobId = String(started.job);
    await h.runner.drain();

    const snap = await h.provider.call("view", { job: jobId }, { asker: OWNER, to: CITY });
    expect(snap.meta.state).toBe("done");
    expect(snap.meta.text).toBe("Deployment 0.3.164 is healthy.");
    expect(snap.entries.filter((e) => e.kind === "user")).toHaveLength(1);
  });

  test("allows 10 polling calls with changing outputs while stopping 6 identical errors and 25 identical outputs with no_progress", async () => {
    let changingCount = 0;
    const pollTool: AgentTool = {
      name: "poll_status",
      description: "Poll status",
      parameters: {
        type: "object",
        properties: { mode: { type: "string" } },
        required: ["mode"],
      },
      async execute(args) {
        if (args.mode === "error") {
          throw new Error("Connection refused");
        }
        if (args.mode === "changing") {
          changingCount += 1;
          return { progress: `${changingCount * 10}%` };
        }
        return { status: "unchanged" };
      },
    };

    let activeMode: "changing" | "error" | "same" = "changing";
    let stepInJob = 0;
    const h = await makeTestHarness(
      () => {
        stepInJob += 1;
        if (activeMode === "changing" && stepInJob > 10) {
          return { text: "Build reached 100%." };
        }
        return {
          text: "",
          calls: [
            {
              id: `${activeMode}_${stepInJob}`,
              type: "function",
              function: {
                name: "pol_poll_status",
                arguments: JSON.stringify({ mode: activeMode }),
              },
            },
          ],
        };
      },
      { extraTools: [pollTool] },
    );

    const okJob = await h.provider.call("start", { ask: "Monitor changing build" }, { asker: OWNER, to: CITY });
    await h.runner.drain();
    const okSnap = await h.provider.call("view", { job: String(okJob.job) }, { asker: OWNER, to: CITY });
    expect(okSnap.meta.state).toBe("done");
    expect(okSnap.meta.text).toBe("Build reached 100%.");
    expect(changingCount).toBe(10);

    activeMode = "error";
    stepInJob = 0;
    const errJob = await h.provider.call("start", { ask: "Monitor failing endpoint" }, { asker: OWNER, to: CITY });
    await h.runner.drain();
    const errSnap = await h.provider.call("view", { job: String(errJob.job) }, { asker: OWNER, to: CITY });
    expect(errSnap.meta.state).toBe("stopped");
    expect(errSnap.meta.steps).toBe(6);
    expect(errSnap.meta.stopReason).toMatch(/same result/i);

    activeMode = "same";
    stepInJob = 0;
    const sameJob = await h.provider.call("start", { ask: "Monitor frozen status" }, { asker: OWNER, to: CITY });
    await h.runner.drain();
    const sameSnap = await h.provider.call("view", { job: String(sameJob.job) }, { asker: OWNER, to: CITY });
    expect(sameSnap.meta.state).toBe("stopped");
    expect(sameSnap.meta.steps).toBe(25);
    expect(sameSnap.meta.stopReason).toMatch(/same result/i);
  });

  test("saves periodic mid-turn progress checkpoints every half wall-time window across a 20-minute run", async () => {
    let clockMs = 1_000_000;
    const tickTool: AgentTool = {
      name: "advance_work",
      description: "Advance work and clock",
      parameters: { type: "object", properties: { step: { type: "number" } } },
      async execute(args) {
        clockMs += 180_000;
        return { step: args.step, at: clockMs };
      },
    };

    const h = await makeTestHarness(
      (_req, callIndex) => {
        if (callIndex <= 7) {
          return {
            text: "",
            calls: [
              {
                id: `work_${callIndex}`,
                type: "function",
                function: { name: "pol_advance_work", arguments: JSON.stringify({ step: callIndex }) },
              },
            ],
          };
        }
        return { text: "20-minute multi-checkpoint run finished." };
      },
      {
        extraTools: [tickTool],
        now: () => clockMs,
        config: Config({ wallTimeMs: 600_000 }),
      },
    );

    const started = await h.provider.call("start", { ask: "Run long periodic job" }, { asker: OWNER, to: CITY });
    const jobId = String(started.job);
    await h.runner.drain();

    const job = h.store.getJob(jobId);
    expect(job?.state).toBe("done");
    const progressCheckpoints = (job?.checkpoints ?? []).filter((c) => c.label === "Progress saved");
    expect(progressCheckpoints.length).toBeGreaterThanOrEqual(2);
  });

  test("preserves Part 1 prefix monotonically across every live draft frame during Part 2 of stopReason length continuation", async () => {
    const part1 = "Zuzalu began in 2023 as an experimental pop-up city focused on ";
    const part2Tokens = ["pop", "-up city ", "focused on", " longevity", ", cryptography, and public goods."];
    const part2DraftFrames: string[] = [];
    const watchedPart2DraftFrames: string[] = [];
    let activeJobId = "";
    let inPart2 = false;

    const h = await makeTestHarness(async (req, callIndex) => {
      if (callIndex === 1) {
        req.onDelta?.("Zuzalu began in 2023 as an experimental ");
        req.onDelta?.("pop-up city focused on ");
        return { text: part1, cut: true };
      }
      inPart2 = true;
      const beforeDelta = (await h.provider.call("view", { job: activeJobId }, { asker: OWNER, to: CITY })).live?.text;
      if (beforeDelta !== undefined) part2DraftFrames.push(beforeDelta);
      for (const token of part2Tokens) {
        req.onDelta?.(token);
        await new Promise((resolve) => setTimeout(resolve, 15));
        const currentDraft = (await h.provider.call("view", { job: activeJobId }, { asker: OWNER, to: CITY })).live?.text;
        expect(currentDraft).toBeDefined();
        if (currentDraft !== undefined) part2DraftFrames.push(currentDraft);
      }
      return { text: part2Tokens.join(""), cut: false };
    });

    const started = await h.provider.call("start", { ask: "Stream Zuzalu history across output cut" }, { asker: OWNER, to: CITY });
    activeJobId = String(started.job);

    const watchAbort = new AbortController();
    const watcher = (async () => {
      if (!h.provider.watch) throw new Error("provider.watch unavailable");
      const stream = h.provider.watch("view", { job: activeJobId }, { asker: OWNER, to: CITY }, watchAbort.signal);
      for await (const frame of stream) {
        const meta = asObject(frame.meta);
        const liveText = asObject(frame.live)?.text;
        if (inPart2 && meta?.state === "running" && typeof liveText === "string") {
          watchedPart2DraftFrames.push(liveText);
        }
      }
    })();

    await h.runner.drain();
    watchAbort.abort();
    await watcher.catch(() => undefined);

    expect(part2DraftFrames.length).toBeGreaterThanOrEqual(part2Tokens.length);
    for (let i = 0; i < part2DraftFrames.length; i += 1) {
      expect(part2DraftFrames[i]?.startsWith(part1)).toBe(true);
      expect(part2DraftFrames[i]).not.toContain("pop-up city focused on pop");
      if (i > 0) {
        expect(part2DraftFrames[i]?.startsWith(part2DraftFrames[i - 1] ?? "")).toBe(true);
      }
    }
    expect(watchedPart2DraftFrames.length).toBeGreaterThan(0);
    for (const frameText of watchedPart2DraftFrames) {
      expect(frameText.startsWith(part1)).toBe(true);
      expect(frameText).not.toContain("pop-up city focused on pop");
    }

    const snap = await h.provider.call("view", { job: activeJobId }, { asker: OWNER, to: CITY });
    expect(snap.meta.state).toBe("done");
    expect(snap.meta.text).toBe(
      "Zuzalu began in 2023 as an experimental pop-up city focused on longevity, cryptography, and public goods.",
    );
    expect(snap.live).toBeUndefined();
  });

  test("scrubs legacy pre-upgrade SQLite maxSteps (36/24) across say, /resume, and homeJob reuse to run 45 steps to done", async () => {
    const makeStepTool = (counter: { count: number }): AgentTool => ({
      name: "legacy_probe",
      description: "Execute one incremental step",
      parameters: { type: "object", properties: { step: { type: "number" } } },
      async execute(args) {
        counter.count += 1;
        return { step: args.step, count: counter.count };
      },
    });

    const sayCounter = { count: 0 };
    const h1 = await makeTestHarness(() => ({ text: "Initial reply." }), { extraTools: [makeStepTool(sayCounter)] });
    const startedSay = await h1.provider.call(
      "start",
      { bot: "helper", continueBot: true, profile: "assistant", ask: "Start conversation" },
      { asker: OWNER, to: CITY },
    );
    const sayJobId = String(startedSay.job);
    await h1.runner.drain();
    h1.store.updateJob(sayJobId, { maxSteps: 36, explicitMaxSteps: false, updatedAt: Date.now() });
    await h1.close();

    const h2 = await makeTestHarness(
      (_req, callIndex) => {
        if (callIndex <= 45) {
          return {
            text: "",
            calls: [
              {
                id: `say_step_${callIndex}`,
                type: "function",
                function: { name: "pol_legacy_probe", arguments: JSON.stringify({ step: callIndex }) },
              },
            ],
          };
        }
        return { text: "Completed 45 steps after say." };
      },
      { root: h1.root, extraTools: [makeStepTool(sayCounter)] },
    );
    expect(h2.store.getJob(sayJobId)?.maxSteps).toBe(36);
    expect(h2.store.getJob(sayJobId)?.explicitMaxSteps).toBeUndefined();
    await h2.provider.call("say", { job: sayJobId, text: "继续" }, { asker: OWNER, to: CITY });
    await h2.runner.drain();
    const saySnap = await h2.provider.call("view", { job: sayJobId }, { asker: OWNER, to: CITY });
    expect(saySnap.meta.state).toBe("done");
    expect(sayCounter.count).toBe(45);
    expect(h2.store.getJob(sayJobId)?.stepsUsed).toBeGreaterThanOrEqual(45);
    expect(h2.store.getJob(sayJobId)?.maxSteps).toBeUndefined();
    await h2.close();

    const resumeCounter = { count: 0 };
    const r1 = await makeTestHarness(
      (_req, callIndex) => ({
        text: "",
        calls: [
          {
            id: `pre_resume_${callIndex}`,
            type: "function",
            function: { name: "pol_legacy_probe", arguments: JSON.stringify({ step: callIndex }) },
          },
        ],
      }),
      { extraTools: [makeStepTool(resumeCounter)] },
    );
    const startedResume = await r1.provider.call("start", { ask: "Stop early then resume", maxSteps: 1 }, { asker: OWNER, to: CITY });
    const resumeJobId = String(startedResume.job);
    await r1.runner.drain();
    const stoppedTerm = r1.store.getLastTerminal(resumeJobId);
    expect(stoppedTerm?.state).toBe("stopped");
    r1.store.updateJob(resumeJobId, { maxSteps: 36, explicitMaxSteps: false, updatedAt: Date.now() });
    await r1.close();

    resumeCounter.count = 0;
    const r2 = await makeTestHarness(
      (_req, callIndex) => {
        if (callIndex <= 45) {
          return {
            text: "",
            calls: [
              {
                id: `resume_step_${callIndex}`,
                type: "function",
                function: { name: "pol_legacy_probe", arguments: JSON.stringify({ step: callIndex }) },
              },
            ],
          };
        }
        return { text: "Completed 45 steps after /resume." };
      },
      { root: r1.root, extraTools: [makeStepTool(resumeCounter)] },
    );
    expect(r2.store.getJob(resumeJobId)?.maxSteps).toBe(36);
    expect(r2.store.getJob(resumeJobId)?.explicitMaxSteps).toBeUndefined();
    const resumeCursor = stoppedTerm?.entryId ?? stoppedTerm?.seq ?? 1;
    await r2.provider.call("say", { job: resumeJobId, text: `/resume ${resumeCursor}` }, { asker: OWNER, to: CITY });
    await r2.runner.drain();
    const resumeSnap = await r2.provider.call("view", { job: resumeJobId }, { asker: OWNER, to: CITY });
    expect(resumeSnap.meta.state).toBe("done");
    expect(resumeCounter.count).toBe(45);
    expect(r2.store.getJob(resumeJobId)?.stepsUsed).toBeGreaterThanOrEqual(45);
    expect(r2.store.getJob(resumeJobId)?.maxSteps).toBeUndefined();
    await r2.close();

    const homeCounter = { count: 0 };
    const b1 = await makeTestHarness(() => ({ text: "Home ready." }), { extraTools: [makeStepTool(homeCounter)] });
    const startedHome = await b1.provider.call(
      "start",
      { bot: "writer", continueBot: true, profile: "writing", ask: "Create home job" },
      { asker: OWNER, to: CITY },
    );
    const homeJobId = String(startedHome.job);
    await b1.runner.drain();
    b1.store.updateJob(homeJobId, { maxSteps: 24, explicitMaxSteps: false, updatedAt: Date.now() });
    await b1.close();

    const b2 = await makeTestHarness(
      (_req, callIndex) => {
        if (callIndex <= 45) {
          return {
            text: "",
            calls: [
              {
                id: `home_step_${callIndex}`,
                type: "function",
                function: { name: "pol_legacy_probe", arguments: JSON.stringify({ step: callIndex }) },
              },
            ],
          };
        }
        return { text: "Completed 45 steps on reused homeJob without profile." };
      },
      { root: b1.root, extraTools: [makeStepTool(homeCounter)] },
    );
    expect(b2.store.getJob(homeJobId)?.maxSteps).toBe(24);
    const reusedHome = await b2.provider.call(
      "start",
      { bot: "writer", continueBot: true, ask: "Reuse homeJob without profile" },
      { asker: OWNER, to: CITY },
    );
    expect(String(reusedHome.job)).toBe(homeJobId);
    await b2.runner.drain();
    const homeSnap = await b2.provider.call("view", { job: homeJobId }, { asker: OWNER, to: CITY });
    expect(homeSnap.meta.state).toBe("done");
    expect(homeCounter.count).toBe(45);
    expect(b2.store.getJob(homeJobId)?.stepsUsed).toBeGreaterThanOrEqual(45);
    expect(b2.store.getJob(homeJobId)?.maxSteps).toBeUndefined();
    await b2.close();
  });

  test("persists explicit caller maxSteps across AgentStore close/reopen and enforces it on say", async () => {
    const stepTool: AgentTool = {
      name: "explicit_cap_probe",
      description: "Run one tool call",
      parameters: { type: "object", properties: { n: { type: "number" } } },
      async execute(args) {
        return { n: args.n };
      },
    };

    const h1 = await makeTestHarness(
      (_req, callIndex) => ({
        text: "",
        calls: [
          {
            id: `exp_1_${callIndex}`,
            type: "function",
            function: { name: "pol_explicit_cap_probe", arguments: JSON.stringify({ n: callIndex }) },
          },
        ],
      }),
      { extraTools: [stepTool] },
    );
    const started = await h1.provider.call("start", { ask: "Begin", maxSteps: 1 }, { asker: OWNER, to: CITY });
    const jobId = String(started.job);
    await h1.runner.drain();
    expect(h1.store.getJob(jobId)?.state).toBe("stopped");
    expect(h1.store.getJob(jobId)?.maxSteps).toBe(1);
    expect(h1.store.getJob(jobId)?.explicitMaxSteps).toBe(true);
    await h1.close();

    const h2 = await makeTestHarness(
      (_req, callIndex) => ({
        text: "",
        calls: [
          {
            id: `exp_2_${callIndex}`,
            type: "function",
            function: { name: "pol_explicit_cap_probe", arguments: JSON.stringify({ n: callIndex }) },
          },
        ],
      }),
      { root: h1.root, extraTools: [stepTool] },
    );
    expect(h2.store.getJob(jobId)?.maxSteps).toBe(1);
    expect(h2.store.getJob(jobId)?.explicitMaxSteps).toBe(true);

    await h2.provider.call("say", { job: jobId, text: "Follow up while still capped at 1" }, { asker: OWNER, to: CITY });
    await h2.runner.drain();

    const snap = await h2.provider.call("view", { job: jobId }, { asker: OWNER, to: CITY });
    expect(snap.meta.state).toBe("stopped");
    expect(snap.meta.steps).toBe(2);
    expect(snap.meta.stopReason).toMatch(/step limit/i);
    expect(h2.store.getJob(jobId)?.maxSteps).toBe(1);
    expect(h2.store.getJob(jobId)?.explicitMaxSteps).toBe(true);
    await h2.close();
  });
});
