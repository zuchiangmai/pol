import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { EXECUTION_LEASE_MS } from "rakazo-computer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { recapWorkspace } from "../src/recap-deck.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../src/runner.ts";
import type { ExeDevSandboxOptions, SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath, teamComputerKey } from "../src/store.ts";
import { createPiVm, packTarDirectory } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { executeWorkspacePush, WorkspaceTransferServer } from "../src/workspace-transfer.ts";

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

async function createTeamHarness(
  dir: string,
  handler: (req: AgentChatRequest) => Promise<AgentChatAnswer> | AgentChatAnswer,
  options?: {
    readonly existingStore?: boolean;
    readonly now?: () => number;
    readonly sandboxExtra?: Partial<ExeDevSandboxOptions>;
  },
): Promise<TeamHarness> {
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
  const store = await AgentStore.open(agentDbPath(dir));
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
    storage,
    checkpoints,
    tools,
    keys,
    completer,
    meter,
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    is: (asker, who) => (who === "coordinator" ? asker === ALICE || asker === BOB : who === "anyone" || asker === ALICE || asker === BOB),
    now: options?.now ?? (() => ++clock),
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
      await store.close();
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
    const h = await createTeamHarness(dir, async (req) => {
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

      const aliceVm = h.sandbox.vmNameOf?.(teamComputerKey(CITY, ALICE));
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

      const comp = h.store.getComputer(teamComputerKey(CITY, ALICE));
      expect(comp?.scope).toBe("team");
      expect(comp?.state).toBe("running");
      expect(comp?.vmName).toBe(aliceVm);
      expect(comp?.homeSeq).toBeGreaterThanOrEqual(1);

      await h.provider.call("start", { ask: "Write bob file", bot: "bot-bob", owner: BOB }, { asker: BOB, to: CITY });
      await h.runner.drain();
      expect(h.vm.createdVms).toHaveLength(2);
      const bobVm = h.sandbox.vmNameOf?.(teamComputerKey(CITY, BOB));
      expect(bobVm).not.toBe(aliceVm);
      const bobWs = h.vm.vmDirs.get(bobVm!)?.workspace;
      expect(existsSync(join(bobWs!, "shared", "hello.txt"))).toBe(false);
      expect(readFileSync(join(bobWs!, "bots", "bot-bob", "bob.txt"), "utf8")).toBe("bob data");
    } finally {
      await h.cleanup();
    }
  }, 45_000);

  it("mounts each personal article on the existing team computer without changing peer egress", async () => {
    const h = await createTeamHarness(makeTempDir(), () => ({ text: "OK", model: "pol-main", tokens: 1, cut: false }));
    const key = teamComputerKey(CITY, ALICE);
    try {
      await h.sandbox.stageFiles?.(key, [{ path: "bots/editor/note", bytes: Buffer.from("unrelated") }], 5000);
      const vm = h.sandbox.vmNameOf?.(key);
      expect(vm).toBeTruthy();
      const base = h.vm.vmDirs.get(vm!)!.workspace;
      for (const cityEditorial of [false, false, true]) {
        const { job } = h.store.createJob({
          city: CITY,
          asker: ALICE,
          owner: ALICE,
          role: "editor",
          bot: "editor",
          ask: "Draft",
          slot: "main",
          think: false,
          now: 1,
        });
        h.store.recordRoutineTrigger(
          job.id,
          {
            manual: !cityEditorial,
            cityEditorial,
            article: { language: "en", subtitleLanguages: [] },
            recap: { id: "a".repeat(32), event: "talk", from: ["talk"], pictures: [], transcript: "text" },
          },
          2,
        );
        const comp = h.runner["resolveComputerContext"](job);
        if (cityEditorial) {
          expect(comp).toMatchObject({ isTeam: false, sessionId: job.id });
          continue;
        }
        expect(comp.sessionId).toBe(key);
        expect(comp.isolatedRoot).toBe("bots/.task-" + job.id);
        const scope = recapWorkspace(h.sandbox, comp.sessionId, comp.isolatedRoot!);
        await scope.stageFiles?.(job.id, [{ path: "inputs/deck.pdf", bytes: Buffer.from(job.id) }], 5000, undefined, false);
        expect(readFileSync(join(base, comp.isolatedRoot!, "inputs/deck.pdf"), "utf8")).toBe(job.id);
        await expect(scope.stageFiles?.(job.id, [{ path: "../note", bytes: new Uint8Array() }], 5000)).rejects.toThrow();
        const run = vi.spyOn(h.sandbox, "exec").mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "unavailable" });
        try {
          const result = await scope.exec({
            language: "py",
            code: "print('isolated')",
            sessionId: job.id,
            allowNet: false,
            timeoutMs: 5000,
          });
          expect(result.exitCode).toBe(1);
          expect(run).toHaveBeenCalledTimes(1);
          const call = run.mock.calls[0]![0];
          expect(call.sessionId).toBe(key);
          expect(call.cwd).toBe("/workspace/" + comp.isolatedRoot);
          expect(call.allowNet).toBeUndefined();
          expect(call.code).toContain("exec /usr/local/bin/pol-offline");
          expect(call.code).toContain("/workspace/" + comp.isolatedRoot);
        } finally {
          run.mockRestore();
        }
      }
      expect(readFileSync(join(base, "bots/editor/note"), "utf8")).toBe("unrelated");
      expect(h.vm.createdVms).toHaveLength(1);
      expect(h.sandbox.vmNameOf?.(key)).toBe(vm);
    } finally {
      await h.cleanup();
    }
  });

  it("keeps every private context on one computer while separating city jobs", async () => {
    const h = await createTeamHarness(makeTempDir(), (req) => {
      if (req.messages.at(-1)?.role === "tool")
        return { text: collectToolOutputs(req) || "done", model: "pol-main", tokens: 10, cut: false };
      const tool = { name: "write", arguments: JSON.stringify({ path: "note.txt", content: "private-user-entry" }) };
      return { text: "", model: "pol-main", tokens: 10, cut: false, calls: [{ id: "test", type: "function", function: tool }] };
    });
    try {
      const start = async (input: Parameters<typeof h.runner.start>[1]) => {
        const { job } = h.runner.start(ALICE, input);
        await h.runner.drain();
        const row = h.store.getJob(job);
        expect(row?.state, row?.error).toBe("done");
        return job;
      };
      await start({ ask: "Private", bot: "editor" });
      const task = await start({ ask: "Task" });
      const projectId = "a".repeat(24);
      const project = await start({
        ask: "Project",
        bot: "editor",
        continueBot: false,
        id: `dmp_${projectId}_${"b".repeat(64)}`,
      });
      expect(h.vm.createdVms).toHaveLength(1);
      const ws = h.vm.vmDirs.get(h.vm.createdVms[0]!)!.workspace;
      for (const name of ["editor", `.task-${task}`, `.task-${project}`])
        expect(readFileSync(join(ws, "bots", name, "note.txt"), "utf8")).toBe("private-user-entry");
      const publicTask = await start({ ask: "Public", owner: CITY });
      expect(h.vm.createdVms).toHaveLength(2);
      expect(h.store.getComputer(teamComputerKey(CITY, CITY))).toBeUndefined();
      h.runner.stop(ALICE, publicTask);
      await h.runner.drain();
      expect(h.vm.removedVms).toEqual([h.vm.createdVms[1]]);
      expect(h.sandbox.hasSession?.(teamComputerKey(CITY, ALICE))).toBe(true);
    } finally {
      await h.cleanup();
    }
  }, 45_000);

  it("isolates a delegated continuation and rejects a private checkpoint under a different credential", async () => {
    const h = await createTeamHarness(makeTempDir(), (req) => {
      if (req.messages.at(-1)?.role === "tool")
        return { text: collectToolOutputs(req) || "done", model: "pol-main", tokens: 10, cut: false };
      const delegated = req.messages.at(-1)?.content.includes("Guest");
      const tool = delegated
        ? { name: "read", arguments: JSON.stringify({ path: "/workspace/bots/editor/private.txt" }) }
        : { name: "write", arguments: JSON.stringify({ path: "private.txt", content: "owner-only-file" }) };
      return { text: "", model: "pol-main", tokens: 10, cut: false, calls: [{ id: "test", type: "function", function: tool }] };
    });
    try {
      const { job } = h.runner.start(ALICE, { bot: "editor", ask: "Private", continueBot: true });
      await h.runner.drain();
      const input = { bot: "editor", continueBot: true, ask: "Guest", holder: "guest", cap: "pass" };
      expect(() => h.runner.start(ALICE, { ...input, fromJob: job })).toThrow(/own sessions/);
      const other = h.runner.start(ALICE, input);
      await h.runner.drain();
      expect(other.job).not.toBe(job);
      expect(h.store.getBotHead(CITY, ALICE, "editor")?.homeJobId).toBe(job);
      expect(h.vm.createdVms).toHaveLength(2);
      expect(h.sandbox.vmNameOf?.(other.job)).not.toBe(h.sandbox.vmNameOf?.(teamComputerKey(CITY, ALICE)));
      expect(h.store.getJob(other.job)?.state).toBe("done");
      expect(
        (await h.provider.call("view", { job: other.job }, { asker: ALICE, to: CITY, holder: "guest", cap: "pass" })).meta.text ?? "",
      ).not.toContain("owner-only-file");
    } finally {
      await h.cleanup();
    }
  });

  it("merges legacy disks without overwriting peers or following aliases, preserving both versions through stop and restore", async () => {
    const h = await createTeamHarness(makeTempDir(), (req) =>
      req.messages.at(-1)?.role === "tool"
        ? { text: collectToolOutputs(req) || "done", model: "pol-main", tokens: 10, cut: false }
        : {
            text: "",
            model: "pol-main",
            tokens: 10,
            cut: false,
            calls: [{ id: "read", type: "function", function: { name: "read", arguments: '{"path":"note.txt"}' } }],
          },
    );
    try {
      for (const scope of ["team", "dedicated"] as const) {
        const dir = makeTempDir();
        const home = scope === "team" ? join(dir, "bots", "editor") : dir;
        mkdirSync(home, { recursive: true });
        writeFileSync(join(home, "note.txt"), scope);
        mkdirSync(join(home, "notes"));
        writeFileSync(join(home, "notes", `${scope}.txt`), scope);
        writeFileSync(join(home, "same.txt"), "same");
        if (scope === "team") {
          mkdirSync(join(dir, "bots", "peer"));
          writeFileSync(join(dir, "bots", "peer", "draft.txt"), "peer");
          symlinkSync("notes", join(home, "alias"));
          writeFileSync(join(home, "Recovered-old"), "kept");
        } else {
          mkdirSync(join(home, "alias"));
          writeFileSync(join(home, "alias", "draft.txt"), "old");
        }
        const computerKey = scope === "team" ? `team:${ALICE}` : `dedicated:${ALICE}:editor`;
        const record = h.checkpoints.save(CITY, ALICE, computerKey, "original", zstdCompressSync(packTarDirectory(dir)));
        h.store.upsertComputer({ city: CITY, owner: ALICE, computerKey, scope, state: "stopped", homeSeq: record.seq, updatedAt: 100 });
      }
      expect(h.store.legacyComputer("another-city", ALICE)).toBeUndefined();
      const { job } = h.runner.start(ALICE, { ask: "Check", bot: "editor" });
      await h.runner.drain();
      expect(h.store.getJob(job)?.state).toBe("done");
      const key = teamComputerKey(CITY, ALICE);
      const check = () => {
        const ws = h.vm.vmDirs.get(h.sandbox.vmNameOf?.(key) ?? "")?.workspace;
        if (!ws) throw new Error("Expected personal computer");
        const home = join(ws, "bots", "editor");
        expect(readFileSync(join(home, "note.txt"), "utf8")).toBe("team");
        for (const source of ["dedicated", "team"]) expect(readFileSync(join(home, "notes", `${source}.txt`), "utf8")).toBe(source);
        expect(readFileSync(join(home, "Recovered-old"), "utf8")).toBe("kept");
        expect(readlinkSync(join(home, "alias"))).toBe("notes");
        expect(existsSync(join(home, "notes", "draft.txt"))).toBe(false);
        expect(readFileSync(join(ws, "bots", "peer", "draft.txt"), "utf8")).toBe("peer");
        const recovered = readdirSync(home).filter((n) => n.startsWith("Recovered-") && n !== "Recovered-old");
        expect(recovered).toHaveLength(1);
        const backup = join(home, recovered[0] ?? "");
        expect(readFileSync(join(backup, "files", "note.txt"), "utf8")).toBe("dedicated");
        expect(readFileSync(join(backup, "files", "alias", "draft.txt"), "utf8")).toBe("old");
        const conflicts = JSON.parse(readFileSync(join(backup, "conflicts.json"), "utf8"));
        expect(conflicts).toEqual(["alias", "note.txt"].map((original) => ({ original, recovered: `${recovered[0]}/files/${original}` })));
        return home;
      };
      const original = check();
      h.runner.stop(ALICE, job);
      await h.runner.drain();
      expect(h.sandbox.hasSession?.(key)).toBe(true);
      writeFileSync(join(original, "note.txt"), "changed");
      await h.runner.restore(ALICE, { job, seq: 1, ask: "Read again" });
      await h.runner.drain();
      check();
      await h.sandbox.closeSession?.(key);
      h.runner.start(ALICE, { ask: "Check again", bot: "editor" });
      await h.runner.drain();
      check();
      for (const key of [`team:${ALICE}`, `dedicated:${ALICE}:editor`]) {
        expect(h.store.getComputer(key)?.updatedAt).toBe(100);
        expect(h.checkpoints.list(CITY, ALICE, key)).toHaveLength(1);
      }
    } finally {
      await h.cleanup();
    }
  }, 45_000);

  it("retries a legacy import after the shared computer failed to save without importing another owner", async () => {
    const h = await createTeamHarness(makeTempDir(), (req) =>
      req.messages.at(-1)?.role === "tool"
        ? { text: collectToolOutputs(req) || "done", model: "pol-main", tokens: 10, cut: false }
        : {
            text: "",
            model: "pol-main",
            tokens: 10,
            cut: false,
            calls: [{ id: "read", type: "function", function: { name: "read", arguments: '{"path":"retry.txt"}' } }],
          },
    );
    const ownerKey = `dedicated:${ALICE}:editor`;
    try {
      const dir = makeTempDir();
      writeFileSync(join(dir, "retry.txt"), "alice-only");
      const record = h.checkpoints.save(CITY, ALICE, ownerKey, "old", zstdCompressSync(packTarDirectory(dir)));
      h.store.upsertComputer({
        city: CITY,
        owner: ALICE,
        computerKey: ownerKey,
        scope: "dedicated",
        state: "stopped",
        homeSeq: record.seq,
        updatedAt: 100,
      });
      const save = vi.spyOn(h.sandbox, "exportWorkspace").mockRejectedValue(new Error("storage unavailable"));
      h.runner.start(ALICE, { ask: "Load", bot: "editor" });
      await h.runner.drain();
      expect(h.store.hasTeamBotSeed(CITY, ALICE, ownerKey)).toBe(false);
      const key = teamComputerKey(CITY, ALICE);
      await h.sandbox.closeSession?.(key);
      save.mockRestore();
      const retry = h.runner.start(ALICE, { ask: "Try again", bot: "editor" });
      const bob = h.runner.start(BOB, { ask: "Other user", bot: "editor" });
      await h.runner.drain();
      expect((await h.provider.call("view", { job: retry.job }, { asker: ALICE, to: CITY })).meta.text).toContain("alice-only");
      expect((await h.provider.call("view", { job: bob.job }, { asker: BOB, to: CITY })).meta.text).not.toContain("alice-only");
      expect(h.store.hasTeamBotSeed(CITY, ALICE, ownerKey)).toBe(true);
    } finally {
      await h.cleanup();
    }
  }, 45000);

  it("a delayed renewal aborts staging before a stale turn can write into the workspace", async () => {
    vi.stubEnv("POL_AGENT_ON_DEMAND", "0");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let now = 10_000;
    const chat = vi.fn(() => ({ text: "ok", model: "pol-main", tokens: 1, cut: false }));
    const h = await createTeamHarness(makeTempDir(), chat, { now: () => now });
    try {
      const stage = h.sandbox.stageFiles;
      if (!stage) throw new Error("missing stageFiles");
      let stagingSignal: AbortSignal | undefined;
      vi.spyOn(h.sandbox, "stageFiles").mockImplementationOnce(async (...args) => {
        stagingSignal = args[3];
        now += EXECUTION_LEASE_MS;
        await vi.advanceTimersByTimeAsync(EXECUTION_LEASE_MS / 5);
        return stage(...args);
      });
      const { job } = await h.provider.call("start", { ask: "Start", bot: "bot-a", owner: ALICE }, { asker: ALICE, to: CITY });
      await h.runner.drain();
      expect(stagingSignal?.aborted).toBe(true);
      expect(h.store.getJob(String(job))?.state).toBe("failed");
      expect(chat).not.toHaveBeenCalled();
      expect(h.exportCalls).toEqual([]);
      expect(h.store.hasAnyLiveComputerLease(teamComputerKey(CITY, ALICE), now)).toBe(false);
      const [vm] = h.vm.vmDirs.values();
      if (!vm) throw new Error("missing shared workspace");
      expect(existsSync(join(vm.workspace, "bots", "bot-a", ".pol", "SOUL.md"))).toBe(false);
    } finally {
      await h.cleanup();
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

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

    const h = await createTeamHarness(dir, async (req) => {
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
      expect(h.store.getComputer(teamComputerKey(CITY, ALICE))?.homeSeq).toBe(0);
      expect(h.store.hasAnyLiveComputerLease(teamComputerKey(CITY, ALICE), 10_500)).toBe(true);

      botBGateResolve();
      await h.runner.drain();
      expect(h.store.getJob(jobB)?.state).toBe("done");
      expect(h.exportCalls).toEqual([teamComputerKey(CITY, ALICE)]);
      expect(h.store.hasAnyLiveComputerLease(teamComputerKey(CITY, ALICE), 10_500)).toBe(false);
      expect(h.store.getComputer(teamComputerKey(CITY, ALICE))?.homeSeq).toBe(1);

      await h.sandbox.closeSession?.(teamComputerKey(CITY, ALICE));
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

  it("supports one-time legacy per-job archive seeding, read-only dedicated import, and single-bot execution lease mutual exclusion", async () => {
    const dir = makeTempDir();
    const botSteps = new Map<string, number>();
    const h = await createTeamHarness(dir, async (req) => {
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
      const sharedVm = h.sandbox.vmNameOf?.(teamComputerKey(CITY, ALICE));
      const sharedWs = h.vm.vmDirs.get(sharedVm!)?.workspace;
      expect(readFileSync(join(sharedWs!, "bots", "bot-legacy", "legacy-note.txt"), "utf8")).toBe("from legacy vm");

      rmSync(join(sharedWs!, "bots", "bot-legacy", "legacy-note.txt"));
      await h.provider.call("start", { ask: "Check deletion sticks", bot: "bot-legacy", owner: ALICE }, { asker: ALICE, to: CITY });
      await h.runner.drain();
      expect(existsSync(join(sharedWs!, "bots", "bot-legacy", "legacy-note.txt"))).toBe(false);

      const dedKey = `dedicated:${ALICE}:bot-dedicated`;
      const dedicated = h.checkpoints.save(CITY, ALICE, dedKey, "Dedicated", legacyArchive);
      h.store.upsertComputer({
        computerKey: dedKey,
        city: CITY,
        owner: ALICE,
        scope: "dedicated",
        state: "stopped",
        homeSeq: dedicated.seq,
        updatedAt: 12_000,
      });
      await h.provider.call("start", { ask: "Run pwd", bot: "bot-dedicated", owner: ALICE }, { asker: ALICE, to: CITY });
      await h.runner.drain();
      expect(h.sandbox.vmNameOf?.(dedKey)).toBeUndefined();
      expect(readFileSync(join(sharedWs!, "bots", "bot-dedicated", "legacy-note.txt"), "utf8")).toBe("from legacy vm");
      expect(h.store.getComputer(dedKey)?.updatedAt).toBe(12_000);
      expect(h.checkpoints.list(CITY, ALICE, dedKey)).toEqual([dedicated]);

      const externalLease = h.store.acquireComputerExecutionLease({
        computerKey: teamComputerKey(CITY, ALICE),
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

  it("seeds legacy bot workspaces across 0-byte reference checkpoints and hydrates CID-externalized large files via HTTP pull", async () => {
    const dir = makeTempDir("pol-team-cid-seed-");
    let step = 0;
    const h = await createTeamHarness(dir, async (req) => {
      step += 1;
      if (step === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "c_cid_ls",
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: "small.txt" }) },
            },
          ],
        };
      }
      return { text: collectToolOutputs(req) || "done", model: "pol-main", tokens: 10, cut: false };
    });

    try {
      const legacySrc = makeTempDir("pol-legacy-cid-src-");
      const largeBytes = Buffer.alloc(70 * 1024);
      for (let i = 0; i < largeBytes.length; i++) largeBytes[i] = (i * 31 + 7) & 0xff;
      writeFileSync(join(legacySrc, "small.txt"), "hello legacy cid", "utf8");
      writeFileSync(join(legacySrc, "large.bin"), largeBytes);

      const { job: legacySeedJob } = h.store.createJob({
        city: CITY,
        asker: ALICE,
        owner: ALICE,
        bot: "bot-cid-legacy",
        ask: "Legacy seed",
        slot: "main",
        think: false,
        now: 5_000,
      });
      const legacyRefJobId = legacySeedJob.id;
      const xferServer = new WorkspaceTransferServer({ storage: h.storage });
      const pushTicket = xferServer.issueWorkspacePush({
        jobId: legacyRefJobId,
        asker: ALICE,
        owner: ALICE,
        gateUrl: "https://gate.test/.well-known/pol-agent-gate",
      });
      await executeWorkspacePush(legacySrc, pushTicket, (input, init) => xferServer.handle(new Request(String(input), init)));
      const legacyArchive = pushTicket.takeArchive();
      expect(legacyArchive?.byteLength).toBeGreaterThan(0);

      const ckpt1 = h.checkpoints.save(CITY, ALICE, legacyRefJobId, "Initial save", legacyArchive!, 5_000);
      h.store.saveCheckpointState(legacyRefJobId, ckpt1.seq, {
        plan: [],
        deliverables: [],
        workspaceArchive: true,
      });
      const ckpt2 = h.checkpoints.save(CITY, ALICE, legacyRefJobId, "Chat-only turn", new Uint8Array(), 6_000);
      h.store.saveCheckpointState(legacyRefJobId, ckpt2.seq, {
        plan: [],
        deliverables: [],
        workspaceArchive: false,
        workspaceSeq: ckpt1.seq,
      });
      h.store.upsertBotHead({
        city: CITY,
        owner: ALICE,
        bot: "bot-cid-legacy",
        homeJobId: legacyRefJobId,
        latestCkptJobId: legacyRefJobId,
        latestCkptSeq: ckpt2.seq,
        latestCkptBytes: ckpt1.bytes,
        updatedAt: 6_000,
      });

      const started = await h.provider.call(
        "start",
        { ask: "Read small.txt", bot: "bot-cid-legacy", owner: ALICE },
        { asker: ALICE, to: CITY },
      );
      await h.runner.drain();
      const { meta: job } = await h.provider.call("view", { job: String(started.job) }, { asker: ALICE, to: CITY });
      expect(job.state).toBe("done");
      expect(job.text).toContain("hello legacy cid");

      const sharedVm = h.sandbox.vmNameOf?.(teamComputerKey(CITY, ALICE));
      const sharedWs = h.vm.vmDirs.get(sharedVm!)?.workspace;
      expect(sharedWs).toBeTruthy();
      expect(readFileSync(join(sharedWs!, "bots", "bot-cid-legacy", "small.txt"), "utf8")).toBe("hello legacy cid");
      expect(readFileSync(join(sharedWs!, "bots", "bot-cid-legacy", "large.bin"))).toEqual(largeBytes);
      expect(existsSync(join(sharedWs!, "bots", "bot-cid-legacy", ".pol", "cid-files.json"))).toBe(false);
    } finally {
      await h.cleanup();
    }
  }, 45_000);

  it("restores and branches Team Bot checkpoints without double-nesting or clobbering peer bots across restarts", async () => {
    const dir = makeTempDir("pol-team-restore-branch-");
    let jobA = "";

    const h1 = await createTeamHarness(dir, async (req) => {
      const bot = activeBotPrompt(req);
      const last = req.messages.at(-1);
      if (last?.role === "tool") {
        return { text: collectToolOutputs(req) || "done", model: "pol-main", tokens: 10, cut: false };
      }
      const ask = typeof last?.content === "string" ? last.content : "";
      if (bot === "bot-a" && ask.includes("Write v1")) {
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "c_a_v1",
              type: "function",
              function: { name: "write", arguments: JSON.stringify({ path: "draft.txt", content: "v1" }) },
            },
          ],
        };
      }
      if (bot === "bot-b" && ask.includes("Write peer")) {
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "c_b_peer",
              type: "function",
              function: { name: "write", arguments: JSON.stringify({ path: "peer.txt", content: "keep-peer" }) },
            },
          ],
        };
      }
      if (bot === "bot-a" && ask.includes("Write v2")) {
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "c_a_v2",
              type: "function",
              function: { name: "write", arguments: JSON.stringify({ path: "draft.txt", content: "v2" }) },
            },
            {
              id: "c_a_extra",
              type: "function",
              function: { name: "write", arguments: JSON.stringify({ path: "only-v2.txt", content: "remove-me" }) },
            },
          ],
        };
      }
      if (bot === "bot-c" && ask.includes("Init bot-c")) {
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "c_c_init",
              type: "function",
              function: { name: "write", arguments: JSON.stringify({ path: "old-c.txt", content: "old-c" }) },
            },
          ],
        };
      }
      return { text: "ok", model: "pol-main", tokens: 10, cut: false };
    });

    try {
      const startA = await h1.provider.call(
        "start",
        { ask: "Write v1", bot: "bot-a", owner: ALICE, continueBot: true },
        { asker: ALICE, to: CITY },
      );
      jobA = String((startA as { job: string }).job);
      await h1.runner.drain();

      await h1.provider.call("start", { ask: "Write peer", bot: "bot-b", owner: ALICE, continueBot: true }, { asker: ALICE, to: CITY });
      await h1.runner.drain();

      await h1.provider.call("start", { ask: "Init bot-c", bot: "bot-c", owner: ALICE, continueBot: true }, { asker: ALICE, to: CITY });
      await h1.runner.drain();

      await h1.provider.call("say", { job: jobA, text: "Write v2" }, { asker: ALICE, to: CITY });
      await h1.runner.drain();

      const restored = await h1.provider.call("restore", { job: jobA, seq: 1 }, { asker: ALICE, to: CITY });
      expect((restored as { restoredSeq: number }).restoredSeq).toBe(1);
    } finally {
      await h1.cleanup();
    }

    const h2 = await createTeamHarness(
      dir,
      async (req) => {
        const last = req.messages.at(-1);
        if (last?.role === "tool") {
          return { text: collectToolOutputs(req) || "done", model: "pol-main", tokens: 10, cut: false };
        }
        const ask = typeof last?.content === "string" ? last.content : "";
        if (ask.includes("Write v3")) {
          return {
            text: "",
            model: "pol-main",
            tokens: 15,
            cut: false,
            calls: [
              {
                id: "c_a_v3",
                type: "function",
                function: { name: "write", arguments: JSON.stringify({ path: "draft.txt", content: "v3" }) },
              },
            ],
          };
        }
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: `c_read_${req.messages.length}`,
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: "draft.txt" }) },
            },
          ],
        };
      },
      { existingStore: true },
    );

    try {
      await h2.provider.call("say", { job: jobA, text: "Read restored draft" }, { asker: ALICE, to: CITY });
      await h2.runner.drain();
      expect(h2.store.getJob(jobA)?.state).toBe("done");
      expect((await h2.provider.call("view", { job: jobA }, { asker: ALICE, to: CITY })).meta.text).toContain("v1");

      const vmName = h2.sandbox.vmNameOf?.(teamComputerKey(CITY, ALICE));
      const ws = h2.vm.vmDirs.get(vmName!)?.workspace;
      expect(ws).toBeTruthy();
      expect(readFileSync(join(ws!, "bots", "bot-a", "draft.txt"), "utf8")).toBe("v1");
      expect(existsSync(join(ws!, "bots", "bot-a", "only-v2.txt"))).toBe(false);
      expect(existsSync(join(ws!, "bots", "bot-a", "bots"))).toBe(false);
      expect(readFileSync(join(ws!, "bots", "bot-b", "peer.txt"), "utf8")).toBe("keep-peer");

      await h2.provider.call("say", { job: jobA, text: "Write v3" }, { asker: ALICE, to: CITY });
      await h2.runner.drain();
      expect(readFileSync(join(ws!, "bots", "bot-a", "draft.txt"), "utf8")).toBe("v3");

      const branchSame = await h2.provider.call(
        "start",
        { ask: "Check branched v1", bot: "bot-a", owner: ALICE, fromJob: jobA, fromCheckpoint: 1 },
        { asker: ALICE, to: CITY },
      );
      await h2.runner.drain();
      const { meta: branchSameJob } = await h2.provider.call("view", { job: String(branchSame.job) }, { asker: ALICE, to: CITY });
      expect(branchSameJob.state).toBe("done");
      expect(branchSameJob.text).toContain("v1");
      expect(readFileSync(join(ws!, "bots", "bot-a", "draft.txt"), "utf8")).toBe("v1");
      expect(existsSync(join(ws!, "bots", "bot-a", "bots"))).toBe(false);

      const branchCross = await h2.provider.call(
        "start",
        { ask: "Check cross-bot branch", bot: "bot-c", owner: ALICE, fromJob: jobA, fromCheckpoint: 1 },
        { asker: ALICE, to: CITY },
      );
      await h2.runner.drain();
      const { meta: branchCrossJob } = await h2.provider.call("view", { job: String(branchCross.job) }, { asker: ALICE, to: CITY });
      expect(branchCrossJob.state).toBe("done");
      expect(branchCrossJob.text).toContain("v1");
      expect(readFileSync(join(ws!, "bots", "bot-c", "draft.txt"), "utf8")).toBe("v1");
      expect(existsSync(join(ws!, "bots", "bot-c", "old-c.txt"))).toBe(false);
      expect(existsSync(join(ws!, "bots", "bot-c", "bots"))).toBe(false);
      expect(readFileSync(join(ws!, "bots", "bot-b", "peer.txt"), "utf8")).toBe("keep-peer");
    } finally {
      await h2.cleanup();
    }
  }, 45_000);

  it("reopened store parks pol_ask_owner and finishes clean turns cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-team-legacy-preserve-"));
    await (await AgentStore.open(agentDbPath(dir))).close();
    let mode: "write" | "ask" | "read" = "write";
    const h = await createTeamHarness(
      dir,
      (req) => {
        const last = req.messages.at(-1);
        if (last?.role === "tool") {
          return { text: `ok:${String(last.content).slice(0, 60)}`, model: "pol-main", tokens: 10, cut: false };
        }
        if (mode === "write") {
          return {
            text: "",
            model: "pol-main",
            tokens: 15,
            cut: false,
            calls: [
              {
                id: "c_legacy_write",
                type: "function",
                function: { name: "write", arguments: JSON.stringify({ path: "site/index.html", content: "<h1>Hi</h1>" }) },
              },
            ],
          };
        }
        if (mode === "ask") {
          return {
            text: "",
            model: "pol-main",
            tokens: 15,
            cut: false,
            calls: [
              {
                id: "c_legacy_ask",
                type: "function",
                function: {
                  name: "pol_ask_owner",
                  arguments: JSON.stringify({
                    prompt: "Connect Garden so this assistant can review and deliver the website.",
                    options: [],
                    waitForApps: ["garden"],
                  }),
                },
              },
            ],
          };
        }
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "c_legacy_read",
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: "site/index.html" }) },
            },
          ],
        };
      },
      { existingStore: true },
    );

    try {
      const started = await h.provider.call(
        "start",
        { ask: "Write the homepage", bot: "bot-a", owner: ALICE, plugins: ["events", "who"] },
        { asker: ALICE, to: CITY },
      );
      const jobId = String((started as { job: string }).job);
      await h.runner.drain();
      expect(h.store.getJob(jobId)?.state).toBe("done");

      mode = "read";
      await h.provider.call("say", { job: jobId, text: "Check homepage" }, { asker: ALICE, to: CITY });
      await h.runner.drain();
      expect(h.store.getJob(jobId)?.state).toBe("done");
      expect((await h.provider.call("view", { job: jobId }, { asker: ALICE, to: CITY })).meta.text).toContain("<h1>Hi</h1>");

      mode = "ask";
      await h.provider.call("say", { job: jobId, text: "Request Garden permission" }, { asker: ALICE, to: CITY });
      await h.runner.drain();
      const parked = h.store.getJob(jobId);
      expect(parked?.state).toBe("waiting_approval");
      expect(parked?.pending?.tool).toBe("ask_owner");
      expect(parked?.error).toBeUndefined();
    } finally {
      await h.cleanup();
    }
  }, 45_000);

  it("migrates legacy Team VM /workspace/bots/pol directory to /workspace/bots/demos losslessly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-team-migrate-bots-pol-"));
    const h = await createTeamHarness(dir, async (req) => {
      const last = req.messages.at(-1);
      if (last?.role === "tool") {
        return { text: collectToolOutputs(req) || "done", model: "pol-main", tokens: 10, cut: false };
      }
      const ask = typeof last?.content === "string" ? last.content : "";
      if (ask.includes("Init peer")) {
        return {
          text: "",
          model: "pol-main",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "c_peer_write",
              type: "function",
              function: { name: "write", arguments: JSON.stringify({ path: "peer.txt", content: "peer-intact" }) },
            },
          ],
        };
      }
      return {
        text: "",
        model: "pol-main",
        tokens: 15,
        cut: false,
        calls: [
          {
            id: "c_demos_read_legacy",
            type: "function",
            function: { name: "read", arguments: JSON.stringify({ path: "legacy-draft.md" }) },
          },
        ],
      };
    });

    try {
      await h.provider.call("start", { ask: "Init peer", bot: "writer", owner: ALICE, continueBot: true }, { asker: ALICE, to: CITY });
      await h.runner.drain();

      const teamKey = teamComputerKey(CITY, ALICE);
      const vmName = h.sandbox.vmNameOf?.(teamKey);
      const ws = h.vm.vmDirs.get(vmName ?? "")?.workspace;
      if (!ws) throw new Error("Missing Team VM workspace");
      mkdirSync(join(ws, "bots", "pol"), { recursive: true });
      writeFileSync(join(ws, "bots", "pol", "legacy-draft.md"), "Preserved from Pol");

      const started = await h.provider.call(
        "start",
        { ask: "Read migrated primary draft", bot: "demos", owner: ALICE, continueBot: true },
        { asker: ALICE, to: CITY },
      );
      await h.runner.drain();

      const view = await h.provider.call("view", { job: String(started.job) }, { asker: ALICE, to: CITY });
      expect(view.meta.state).toBe("done");
      expect(view.meta.text).toContain("Preserved from Pol");
      expect(existsSync(join(ws, "bots", "pol"))).toBe(false);
      expect(readFileSync(join(ws, "bots", "demos", "legacy-draft.md"), "utf8")).toBe("Preserved from Pol");
      expect(readFileSync(join(ws, "bots", "writer", "peer.txt"), "utf8")).toBe("peer-intact");
    } finally {
      await h.cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 45_000);
});
