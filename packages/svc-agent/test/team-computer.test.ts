import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, describe, expect, it } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../src/runner.ts";
import type { ExeDevSandboxOptions, SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath, dedicatedComputerKey, teamComputerKey } from "../src/store.ts";
import { createPiVm, packTarDirectory } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

const tempDirs: string[] = [];

function makeTempDir(prefix = "pol-team-computer-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

interface TeamHarness {
  readonly dir: string;
  readonly storage: Storage;
  readonly store: AgentStore;
  readonly checkpoints: LocalDiskCheckpointStore;
  readonly vm: ReturnType<typeof createPiVm>;
  readonly sandbox: SandboxBackend;
  readonly runner: ReturnType<typeof agentProvider>["runner"];
  readonly provider: ReturnType<typeof agentProvider>["provider"];
  readonly exportCalls: string[];
  cleanup(): Promise<void>;
}

function createTeamHarness(
  dir: string,
  handler: (req: AgentChatRequest) => Promise<AgentChatAnswer> | AgentChatAnswer,
  options?: {
    readonly existingStore?: boolean;
    readonly sandboxExtra?: Partial<ExeDevSandboxOptions>;
  },
): TeamHarness {
  const vm = createPiVm(join(dir, "vms"));
  const exportCalls: string[] = [];
  let flushIdle: ((sessionId: string) => Promise<void>) | undefined;
  const rawSandbox = vm.sandbox({
    onBeforeIdleEvict: (sessionId) => flushIdle?.(sessionId),
    ...options?.sandboxExtra,
  });
  const sandbox: SandboxBackend = {
    ...rawSandbox,
    async exportWorkspace(sessionId, timeoutMs, signal, allowNet, transfer) {
      exportCalls.push(sessionId);
      if (!rawSandbox.exportWorkspace) throw new Error("missing exportWorkspace");
      return rawSandbox.exportWorkspace(sessionId, timeoutMs, signal, allowNet, transfer);
    },
  };
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir), options?.existingStore ? "preserve" : "initialize");
  const checkpoints = new LocalDiskCheckpointStore(dir);
  const cfg = Config({ who: "anyone" });
  const quota = memoryQuota(() => 100_000);
  const { meter } = quota.register(agentMeter(cfg));
  const keys = new KeyState("sk-test");
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    chat: async (req) => handler(req),
  };
  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      store,
    }),
  );
  let clock = 10_000;
  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    checkpoints,
    tools,
    keys,
    completer,
    meter,
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    is: (asker, who) => (who === "coordinator" ? asker === ALICE || asker === BOB : who === "anyone" || asker === ALICE || asker === BOB),
    now: () => ++clock,
  });
  flushIdle = (sessionId) => runner.flushComputerCheckpoint(sessionId);
  vm.attach(gate);
  return {
    dir,
    storage,
    store,
    checkpoints,
    vm,
    sandbox,
    runner,
    provider,
    exportCalls,
    async cleanup() {
      runner.dispose();
      await sandbox.dispose?.();
      store.close();
      storage.close();
    },
  };
}

function activeBotPrompt(req: AgentChatRequest): string {
  const sys = req.messages.find((m) => m.role === "system")?.content ?? "";
  const match = /Active Demos bot identifier:\s*([^\n.]+)/.exec(sys);
  return match?.[1]?.trim() ?? "";
}

function collectToolOutputs(req: AgentChatRequest): string {
  const parts: string[] = [];
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const msg = req.messages[i];
    if (!msg || msg.role !== "tool") break;
    parts.push(msg.content);
  }
  return parts.join("\n");
}

describe("Team Computer shared VM runtime", () => {
  it("reuses one VM across same-owner bots, maps /workspace/bots/<botId> and /workspace/shared/, and isolates other owners", async () => {
    const dir = makeTempDir();
    let botAStep = 0;
    let botBStep = 0;
    let bobStep = 0;
    let botBSawShared = "";
    const h = createTeamHarness(dir, async (req) => {
      const bot = activeBotPrompt(req);
      if (bot === "bot-a") {
        botAStep += 1;
        if (botAStep === 1) {
          return {
            text: "",
            model: "pol-main",
            tokens: 20,
            cut: false,
            calls: [
              {
                id: "call_a_shared",
                type: "function",
                function: { name: "write", arguments: JSON.stringify({ path: "shared/hello.txt", content: "hello from bot-a" }) },
              },
              {
                id: "call_a_note",
                type: "function",
                function: { name: "write", arguments: JSON.stringify({ path: "note.txt", content: "private to bot-a" }) },
              },
            ],
          };
        }
        return { text: "Bot A wrote shared and private notes.", model: "pol-main", tokens: 10, cut: false };
      }
      if (bot === "bot-b") {
        botBStep += 1;
        if (botBStep === 1) {
          return {
            text: "",
            model: "pol-main",
            tokens: 20,
            cut: false,
            calls: [
              {
                id: "call_b_bash",
                type: "function",
                function: { name: "bash", arguments: JSON.stringify({ command: "pwd && cat /workspace/shared/hello.txt" }) },
              },
              {
                id: "call_b_write",
                type: "function",
                function: { name: "write", arguments: JSON.stringify({ path: "b-note.txt", content: "bot-b output" }) },
              },
            ],
          };
        }
        botBSawShared = collectToolOutputs(req);
        return { text: "Bot B read shared file in its bot workspace.", model: "pol-main", tokens: 10, cut: false };
      }
      bobStep += 1;
      if (bobStep === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 20,
          cut: false,
          calls: [
            {
              id: "call_bob_note",
              type: "function",
              function: { name: "write", arguments: JSON.stringify({ path: "bob.txt", content: "bob data" }) },
            },
          ],
        };
      }
      return { text: "Bob done.", model: "pol-main", tokens: 10, cut: false };
    });

    try {
      const startA = await h.provider.call(
        "start",
        { ask: "Write shared/hello.txt and note.txt", bot: "bot-a", owner: ALICE },
        { asker: ALICE, to: CITY },
      );
      const jobA = String((startA as { job: string }).job);
      await h.runner.drain();
      expect(h.store.getJob(jobA)?.state).toBe("done");
      expect(h.vm.createdVms).toHaveLength(1);

      const aliceVm = h.sandbox.vmNameOf?.(teamComputerKey(ALICE));
      expect(aliceVm).toBeTruthy();
      const aliceWs = h.vm.vmDirs.get(aliceVm!)?.workspace;
      expect(aliceWs).toBeTruthy();
      expect(readFileSync(join(aliceWs!, "shared", "hello.txt"), "utf8")).toBe("hello from bot-a");
      expect(readFileSync(join(aliceWs!, "bots", "bot-a", "note.txt"), "utf8")).toBe("private to bot-a");
      expect(existsSync(join(aliceWs!, "bots", "bot-a", ".pol", "SOUL.md"))).toBe(true);

      const createdBeforeB = h.vm.createdVms.length;
      const startB = await h.provider.call(
        "start",
        { ask: "Check pwd and /workspace/shared/hello.txt", bot: "bot-b", owner: ALICE },
        { asker: ALICE, to: CITY },
      );
      const jobB = String((startB as { job: string }).job);
      await h.runner.drain();
      expect(h.store.getJob(jobB)?.state).toBe("done");
      expect(h.vm.createdVms).toHaveLength(createdBeforeB);
      expect(botBSawShared).toContain("hello from bot-a");
      expect(botBSawShared).toContain("/bots/bot-b");
      expect(readFileSync(join(aliceWs!, "bots", "bot-b", "b-note.txt"), "utf8")).toBe("bot-b output");

      const comp = h.store.getComputer(teamComputerKey(ALICE));
      expect(comp?.scope).toBe("team");
      expect(comp?.state).toBe("running");
      expect(comp?.vmName).toBe(aliceVm);
      expect(comp?.homeSeq).toBeGreaterThanOrEqual(1);

      await h.provider.call("start", { ask: "Write bob file", bot: "bot-bob", owner: BOB }, { asker: BOB, to: CITY });
      await h.runner.drain();
      expect(h.vm.createdVms).toHaveLength(2);
      const bobVm = h.sandbox.vmNameOf?.(teamComputerKey(BOB));
      expect(bobVm).not.toBe(aliceVm);
      const bobWs = h.vm.vmDirs.get(bobVm!)?.workspace;
      expect(existsSync(join(bobWs!, "shared", "hello.txt"))).toBe(false);
      expect(readFileSync(join(bobWs!, "bots", "bot-bob", "bob.txt"), "utf8")).toBe("bob data");
    } finally {
      await h.cleanup();
    }
  }, 45_000);

  it("defers workspace archive export while a peer bot holds an active lease, exports once on last completion, and restores all bot homes + shared/ on rebuild", async () => {
    const dir = makeTempDir();
    let botBGateResolve!: () => void;
    const botBGate = new Promise<void>((resolve) => {
      botBGateResolve = resolve;
    });
    let botBStartedResolve!: () => void;
    const botBStarted = new Promise<void>((resolve) => {
      botBStartedResolve = resolve;
    });
    let botAFinishedResolve!: () => void;
    const botAFinished = new Promise<void>((resolve) => {
      botAFinishedResolve = resolve;
    });

    const stepCount = new Map<string, number>();
    let sawAfterRebuild = false;

    const h = createTeamHarness(dir, async (req) => {
      const bot = activeBotPrompt(req);
      const step = (stepCount.get(bot) ?? 0) + 1;
      stepCount.set(bot, step);

      if (bot === "bot-a") {
        if (step === 1) {
          return {
            text: "",
            model: "pol-main",
            tokens: 20,
            cut: false,
            calls: [
              {
                id: "c_a1",
                type: "function",
                function: { name: "write", arguments: JSON.stringify({ path: "alpha.txt", content: "alpha-v1" }) },
              },
              {
                id: "c_a_shared",
                type: "function",
                function: { name: "write", arguments: JSON.stringify({ path: "shared/joint.txt", content: "joint-v1" }) },
              },
            ],
          };
        }
        if (step === 2) {
          return { text: "Bot A concurrent turn done.", model: "pol-main", tokens: 10, cut: false };
        }
        if (step === 3) {
          return {
            text: "",
            model: "pol-main",
            tokens: 20,
            cut: false,
            calls: [
              {
                id: "c_a_verify_rebuild",
                type: "function",
                function: {
                  name: "bash",
                  arguments: JSON.stringify({
                    command:
                      "cat /workspace/bots/bot-a/alpha.txt && echo '|' && cat /workspace/bots/bot-b/beta.txt && echo '|' && cat /workspace/shared/joint.txt",
                  }),
                },
              },
            ],
          };
        }
        const out = collectToolOutputs(req);
        sawAfterRebuild = out.includes("alpha-v1") && out.includes("beta-v1") && out.includes("joint-v1");
        return { text: "Verified rebuild.", model: "pol-main", tokens: 10, cut: false };
      }

      if (bot === "bot-b") {
        if (step === 1) {
          return {
            text: "",
            model: "pol-main",
            tokens: 20,
            cut: false,
            calls: [
              {
                id: "c_b1",
                type: "function",
                function: { name: "write", arguments: JSON.stringify({ path: "beta.txt", content: "beta-v1" }) },
              },
            ],
          };
        }
        botBStartedResolve();
        await botBGate;
        await botAFinished;
        return { text: "Bot B concurrent turn done.", model: "pol-main", tokens: 10, cut: false };
      }

      return { text: "ok", model: "pol-main", tokens: 10, cut: false };
    });

    try {
      const resB = await h.provider.call("start", { ask: "Write beta.txt", bot: "bot-b", owner: ALICE }, { asker: ALICE, to: CITY });
      const jobB = String((resB as { job: string }).job);
      await botBStarted;

      const resA = await h.provider.call(
        "start",
        { ask: "Write alpha.txt and shared/joint.txt", bot: "bot-a", owner: ALICE },
        { asker: ALICE, to: CITY },
      );
      const jobA = String((resA as { job: string }).job);
      await h.runner.waitForJob(jobA);
      botAFinishedResolve();

      expect(h.store.getJob(jobA)?.state).toBe("done");
      expect(h.vm.createdVms).toHaveLength(1);
      expect(h.exportCalls).toHaveLength(0);
      expect(h.store.getComputer(teamComputerKey(ALICE))?.homeSeq).toBe(0);
      expect(h.store.hasAnyLiveComputerLease(teamComputerKey(ALICE), 10_500)).toBe(true);

      botBGateResolve();
      await h.runner.drain();
      expect(h.store.getJob(jobB)?.state).toBe("done");
      expect(h.exportCalls).toEqual([teamComputerKey(ALICE)]);
      expect(h.store.hasAnyLiveComputerLease(teamComputerKey(ALICE), 10_500)).toBe(false);
      expect(h.store.getComputer(teamComputerKey(ALICE))?.homeSeq).toBe(1);

      await h.sandbox.closeSession?.(teamComputerKey(ALICE));
      await h.provider.call("start", { ask: "Verify restored files", bot: "bot-a", owner: ALICE }, { asker: ALICE, to: CITY });
      await h.runner.drain();

      expect(h.vm.createdVms).toHaveLength(2);
      expect(sawAfterRebuild).toBe(true);
    } finally {
      botBGateResolve();
      botAFinishedResolve();
      await h.cleanup();
    }
  }, 45_000);

  it("supports one-time legacy per-job archive seeding, dedicated scope override, and single-bot execution lease mutual exclusion", async () => {
    const dir = makeTempDir();
    const botSteps = new Map<string, number>();
    const h = createTeamHarness(dir, async (req) => {
      const bot = activeBotPrompt(req);
      const bStep = (botSteps.get(bot) ?? 0) + 1;
      botSteps.set(bot, bStep);
      if (bot === "bot-legacy" && bStep === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "c_leg",
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: "legacy-note.txt" }) },
            },
          ],
        };
      }
      if (bot === "bot-dedicated" && bStep === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "c_ded",
              type: "function",
              function: { name: "bash", arguments: JSON.stringify({ command: "pwd" }) },
            },
          ],
        };
      }
      if (bot === "bot-locked" && bStep === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "c_lock",
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: "note.txt" }) },
            },
          ],
        };
      }
      return { text: collectToolOutputs(req) || "done", model: "pol-main", tokens: 10, cut: false };
    });

    try {
      const legacySrc = makeTempDir("pol-legacy-seed-");
      writeFileSync(join(legacySrc, "legacy-note.txt"), "from legacy vm", "utf8");
      const legacyArchive = zstdCompressSync(packTarDirectory(legacySrc));
      const ckpt = h.checkpoints.save(CITY, ALICE, "legacy-job-001", "Legacy save", legacyArchive, 5_000);
      h.store.upsertBotHead({
        city: CITY,
        owner: ALICE,
        bot: "bot-legacy",
        homeJobId: "legacy-job-001",
        latestCkptJobId: "legacy-job-001",
        latestCkptSeq: ckpt.seq,
        latestCkptBytes: ckpt.bytes,
        updatedAt: 5_000,
      });

      const resLeg = await h.provider.call(
        "start",
        { ask: "Read legacy note", bot: "bot-legacy", owner: ALICE },
        { asker: ALICE, to: CITY },
      );
      await h.runner.drain();
      expect(h.store.getJob((resLeg as { job: string }).job)?.state).toBe("done");
      expect(h.store.hasTeamBotSeed(CITY, ALICE, "bot-legacy")).toBe(true);
      const sharedVm = h.sandbox.vmNameOf?.(teamComputerKey(ALICE));
      const sharedWs = h.vm.vmDirs.get(sharedVm!)?.workspace;
      expect(readFileSync(join(sharedWs!, "bots", "bot-legacy", "legacy-note.txt"), "utf8")).toBe("from legacy vm");

      rmSync(join(sharedWs!, "bots", "bot-legacy", "legacy-note.txt"));
      await h.provider.call("start", { ask: "Check deletion sticks", bot: "bot-legacy", owner: ALICE }, { asker: ALICE, to: CITY });
      await h.runner.drain();
      expect(existsSync(join(sharedWs!, "bots", "bot-legacy", "legacy-note.txt"))).toBe(false);

      h.store.setBotComputerScope(CITY, ALICE, "bot-dedicated", "dedicated", 12_000);
      await h.provider.call("start", { ask: "Run pwd on dedicated VM", bot: "bot-dedicated", owner: ALICE }, { asker: ALICE, to: CITY });
      await h.runner.drain();
      const dedKey = dedicatedComputerKey(ALICE, "bot-dedicated");
      const dedVm = h.sandbox.vmNameOf?.(dedKey);
      expect(dedVm).toBeTruthy();
      expect(dedVm).not.toBe(sharedVm);
      expect(h.store.getComputer(dedKey)?.scope).toBe("dedicated");

      const externalLease = h.store.acquireComputerExecutionLease({
        computerKey: teamComputerKey(ALICE),
        bot: "bot-locked",
        jobId: "ext-job",
        runId: "ext-run",
        ttlMs: 60_000,
        now: Date.now() + 100_000,
      });
      expect(externalLease.acquired).toBe(true);
      const busyRes = await h.provider.call(
        "start",
        { ask: "Should fail busy", bot: "bot-locked", owner: ALICE },
        { asker: ALICE, to: CITY },
      );
      await h.runner.drain();
      expect(h.store.getJob((busyRes as { job: string }).job)?.state).toBe("failed");
    } finally {
      await h.cleanup();
    }
  }, 45_000);
});
