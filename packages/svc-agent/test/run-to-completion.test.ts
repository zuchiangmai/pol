import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { AI_CAPABILITY_PROFILES, asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, describe, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { joinCutReply } from "../src/continuation.ts";
import { type AgentChatAnswer, type AgentChatRequest, resolveTurnStepCap } from "../src/runner.ts";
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
    readonly config?: ReturnType<typeof Config>;
    readonly extraTools?: readonly AgentTool[];
    readonly now?: () => number;
    readonly useSandbox?: boolean;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "pol-run-to-completion-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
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
  cleanups.push(async () => {
    runner.dispose();
    await sandbox?.dispose?.();
    await store.close();
    storage.close();
  });
  return { provider, runner, store, requests, sandbox };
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

    const snap = await h.provider.call("get", { job: String(started.job) }, { asker: OWNER, to: CITY });
    expect(snap.state).toBe("done");
    expect(snap.text).toBe("Completed all 45 background verification steps.");
    expect(probeCalls).toBe(45);
    expect(snap.steps).toBe(46);
    const userEvents = h.store.eventsAfter(String(started.job), 0).filter((e) => e.kind === "user");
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

    const stoppedSnap = await h.provider.call("get", { job: jobId }, { asker: OWNER, to: CITY });
    expect(stoppedSnap.state).toBe("stopped");
    expect(stoppedSnap.steps).toBe(2);
    expect(stoppedSnap.stopReason).toMatch(/step limit/i);

    h.runner.say(OWNER, jobId, "Finish without a step cap", { maxSteps: 0 });
    await h.runner.drain();

    const resumedSnap = await h.provider.call("get", { job: jobId }, { asker: OWNER, to: CITY });
    expect(resumedSnap.state).toBe("done");
    expect(resumedSnap.text).toBe("Finished unbounded follow-up.");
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

    const snap = await h.provider.call("get", { job: jobId }, { asker: OWNER, to: CITY });
    expect(snap.state).toBe("done");
    expect(snap.text).toBe(
      "Zuzalu began in 2023 as an experimental pop-up city focused on longevity, cryptography, and public goods governance across global communities.",
    );

    const events = h.store.eventsAfter(jobId, 0);
    expect(events.filter((e) => e.kind === "user")).toHaveLength(1);
    const verifiedAssistant = events.filter((e) => {
      if (e.kind !== "assistant") return false;
      return asObject(JSON.parse(e.data))?.verified === true;
    });
    expect(verifiedAssistant).toHaveLength(1);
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

    const snap = await h.provider.call("get", { job: String(started.job) }, { asker: OWNER, to: CITY });
    expect(calls).toBe(4);
    expect(snap.state).toBe("stopped");
    expect(snap.stopReason).toMatch(/output limit/i);
    expect(h.store.eventsAfter(String(started.job), 0).filter((e) => e.kind === "user")).toHaveLength(1);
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

    const snap = await h.provider.call("get", { job: jobId }, { asker: OWNER, to: CITY });
    expect(snap.state).toBe("done");
    expect(snap.text).toBe("Deployment 0.3.164 is healthy.");
    expect(h.store.eventsAfter(jobId, 0).filter((e) => e.kind === "user")).toHaveLength(1);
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
    const okSnap = await h.provider.call("get", { job: String(okJob.job) }, { asker: OWNER, to: CITY });
    expect(okSnap.state).toBe("done");
    expect(okSnap.text).toBe("Build reached 100%.");
    expect(changingCount).toBe(10);

    activeMode = "error";
    stepInJob = 0;
    const errJob = await h.provider.call("start", { ask: "Monitor failing endpoint" }, { asker: OWNER, to: CITY });
    await h.runner.drain();
    const errSnap = await h.provider.call("get", { job: String(errJob.job) }, { asker: OWNER, to: CITY });
    expect(errSnap.state).toBe("stopped");
    expect(errSnap.steps).toBe(6);
    expect(errSnap.stopReason).toMatch(/same result/i);

    activeMode = "same";
    stepInJob = 0;
    const sameJob = await h.provider.call("start", { ask: "Monitor frozen status" }, { asker: OWNER, to: CITY });
    await h.runner.drain();
    const sameSnap = await h.provider.call("get", { job: String(sameJob.job) }, { asker: OWNER, to: CITY });
    expect(sameSnap.state).toBe("stopped");
    expect(sameSnap.steps).toBe(25);
    expect(sameSnap.stopReason).toMatch(/same result/i);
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
});
