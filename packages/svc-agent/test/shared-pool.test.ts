import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLive } from "@pol/boot/config";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { BOT_SKILL_DIR, botSkill, skillCard } from "../src/bot-skills.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { exeDevSandbox, MAX_EXE_POOL_SESSIONS } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

function ok() {
  return new Response('{"exit_code":0}', { headers: { "content-type": "application/x-ndjson" } });
}

function setup(calls: string[], handle: (s: string) => Promise<Response> | Response, maximum = 4, pool?: string) {
  return exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "test",
    baseVm: "base",
    image: "exeuntu",
    egress: "none",
    maxSessions: maximum,
    ...(pool === undefined ? {} : { pool }),
    async fetcher(_url, init) {
      const s = String(init?.body);
      calls.push(s);
      return handle(s);
    },
  });
}

test.each([undefined, "pol"])("clones, image fallback and short-lived work use the selected pool (%s)", async (pool) => {
  const calls: string[] = [];
  const vm = setup(calls, (s) => (s.startsWith("cp ") ? new Response("VM base not found", { status: 404 }) : ok()), 4, pool);
  try {
    for (const req of [{ sessionId: "sticky" }, {}]) await vm.exec({ ...req, language: "sh", code: "true", timeoutMs: 2000 });
    const starts = calls.filter((s) => /^(cp|new) /.test(s));
    expect(starts).toHaveLength(4);
    for (const cmd of starts) {
      expect(cmd.match(/--pool=\S+/g)).toEqual([`--pool=${pool ?? "default"}`]);
      expect(cmd).not.toMatch(/--(sandbox|standalone|no-pool)/);
    }
  } finally {
    await vm.dispose?.();
  }
});

test.each(["", " --sandbox", "--standalone", "pol --pool=another", "pool\nnew", "3"])("invalid pool %j blocks launch", async (pool) => {
  const calls: string[] = [];
  const vm = setup(calls, () => ok(), 4, pool);
  try {
    await expect(vm.ensureSession?.("refused", 2000)).rejects.toThrow(/pool/i);
    expect(calls).toHaveLength(0);
  } finally {
    await vm.dispose?.();
  }
});

test("a paused session owns its slot while the provider is resuming it", async () => {
  const calls: string[] = [];
  let markReady!: () => void;
  const ready = new Promise<void>((done) => {
    markReady = done;
  });
  let resume!: () => void;
  const resumed = new Promise<void>((done) => {
    resume = done;
  });
  const backend = setup(
    calls,
    async (cmd) => {
      if (cmd.startsWith("resume ")) {
        markReady();
        await resumed;
      }
      return ok();
    },
    1,
  );
  try {
    await backend.ensureSession?.("a", 5000);
    await backend.pauseSession?.("a");
    const resuming = backend.ensureSession?.("a", 5000);
    await ready;
    const other = backend.ensureSession?.("b", 5000);
    resume();
    await resuming;
    await expect(other).rejects.toMatchObject({ name: "SandboxCapacityError" });
    expect(backend.hasSession?.("a")).toBe(true);
    expect(backend.hasSession?.("b")).toBe(false);
    expect(calls.some((cmd) => cmd.startsWith("rm "))).toBe(false);
  } finally {
    resume();
    await backend.dispose?.();
  }
});

test.each<[number, string]>([
  [422, "VM limit reached"],
  [429, "too many requests"],
  [503, "insufficient capacity"],
])("pool pressure cannot trigger a second boot or reveal provider text (%i)", async (status, detail) => {
  const calls: string[] = [];
  const vm = setup(calls, () => new Response(`${detail} untrusted detail`, { status }));
  try {
    const go = vm.exec({ sessionId: "waiting", language: "sh", code: "true", timeoutMs: 5000 });
    await expect(go).rejects.toMatchObject({ name: "SandboxCapacityError" });
    expect(calls).toHaveLength(1);
  } finally {
    await vm.dispose?.();
  }
});

test("capacity from a file transfer or a command never passes provider output to the job", async () => {
  const calls: string[] = [];
  let fail = false;
  const vm = setup(calls, (cmd) => (cmd.startsWith("ssh ") && fail ? new Response("private provider text", { status: 429 }) : ok()));
  try {
    await vm.ensureSession?.("busy", 4000);
    fail = true;
    await expect(vm.stageFiles?.("busy", [{ path: "marker", bytes: Buffer.from("ok") }], 4000)).rejects.toMatchObject({
      name: "SandboxCapacityError",
    });
    await expect(vm.exec({ sessionId: "busy", code: "true", language: "sh", timeoutMs: 4000 })).rejects.toMatchObject({
      name: "SandboxCapacityError",
    });
    expect(calls.filter((cmd) => cmd.startsWith("cp "))).toHaveLength(1);
  } finally {
    await vm.dispose?.();
  }
});

test("permanent denials cannot start a different VM or be mistaken for a busy pool", async () => {
  const calls: string[] = [];
  const vm = setup(calls, () => new Response("forbidden: account data", { status: 403 }));
  await expect(vm.exec({ sessionId: "blocked", language: "sh", code: "true", timeoutMs: 5000 })).rejects.toThrow(
    "Couldn’t start the cloud computer",
  );
  expect(calls).toHaveLength(1);
});

test("a second user cannot evict an active session or oversubscribe a pending boot", async () => {
  const calls: string[] = [];
  let resolve!: () => void;
  const firstCommand = new Promise<void>((done) => {
    resolve = done;
  });
  let release!: () => void;
  const deferred = new Promise<void>((done) => {
    release = done;
  });
  const vm = setup(
    calls,
    async (s) => {
      if (s.startsWith("cp ")) {
        resolve();
        await deferred;
      }
      return ok();
    },
    1,
  );
  try {
    const first = vm.exec({ sessionId: "first", language: "sh", code: "true", timeoutMs: 5000 });
    await firstCommand;
    const second = vm.exec({ sessionId: "second", language: "sh", code: "true", timeoutMs: 5000 });
    release();
    await expect(second).rejects.toMatchObject({ name: "SandboxCapacityError" });
    await first;
    expect(calls.some((s) => s.startsWith("rm "))).toBe(false);
  } finally {
    release();
    await vm.dispose?.();
  }
});

test("export of an evicted workspace never creates a blank replacement", async () => {
  const calls: string[] = [];
  const vm = setup(calls, () => ok());
  try {
    await expect(vm.exportWorkspace?.("gone", 5000)).rejects.toThrow();
    expect(calls).toEqual([]);
  } finally {
    await vm.dispose?.();
  }
});

test("active work remains pinned between tool calls, while a paused approval still expires", async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  const backend = setup(calls, () => ok(), 1);
  try {
    await backend.ensureSession?.("active", 5000);
    await vi.advanceTimersByTimeAsync(650000);
    expect(backend.hasSession?.("active")).toBe(true);
    await expect(backend.ensureSession?.("another", 5000)).rejects.toMatchObject({ name: "SandboxCapacityError" });
    await expect(backend.exec({ language: "sh", code: "true", timeoutMs: 5000 })).rejects.toMatchObject({ name: "SandboxCapacityError" });
    await backend.pauseSession?.("active");
    await vi.advanceTimersByTimeAsync(650000);
    expect(backend.hasSession?.("active")).toBe(false);
    expect(calls.filter((cmd) => cmd.startsWith("rm "))).toHaveLength(1);
  } finally {
    await backend.dispose?.();
    vi.useRealTimers();
  }
});

test("transient inventory failures cannot be interpreted as a lost working folder", async () => {
  const calls: string[] = [];
  let missing = false;
  const backend = setup(calls, (cmd) => {
    if (cmd === "ls --json") return missing ? Response.json({ vms: [] }) : new Response("busy", { status: 503 });
    return ok();
  });
  try {
    await backend.ensureSession?.("active", 5000);
    await expect(backend.checkSession?.("active", 5000)).rejects.toMatchObject({ name: "SandboxCapacityError" });
    expect(backend.hasSession?.("active")).toBe(true);
    missing = true;
    expect(await backend.checkSession?.("active", 5000)).toBe(false);
    await expect(backend.exportWorkspace?.("active", 5000)).rejects.toThrow("no longer available");
    await backend.ensureSession?.("active", 5000);
    expect(calls.filter((cmd) => cmd.startsWith("cp "))).toHaveLength(2);
    expect(calls.filter((cmd) => cmd.startsWith("rm "))).toHaveLength(0);
  } finally {
    await backend.dispose?.();
  }
});

test.each(["close", "dispose"])(
  "a confirmed successful allocation is removed exactly once when it is closed during boot (%s)",
  async (action) => {
    const calls: string[] = [];
    let resolve!: () => void;
    const firstCommand = new Promise<void>((done) => {
      resolve = done;
    });
    let release!: () => void;
    const deferred = new Promise<void>((done) => {
      release = done;
    });
    const backend = setup(calls, async (cmd) => {
      if (cmd.startsWith("cp ")) {
        resolve();
        await deferred;
      }
      return ok();
    });
    try {
      const boot = backend.ensureSession?.("closing", 5000);
      await firstCommand;
      const closing = action === "close" ? backend.closeSession?.("closing") : backend.dispose?.();
      release();
      await expect(boot).rejects.toThrow();
      await closing;
      expect(calls.filter((cmd) => cmd.startsWith("rm "))).toHaveLength(1);
    } finally {
      release();
      await backend.dispose?.();
    }
  },
);

test("default pool config supports 1000 warm sessions, reuses the live VM across turns, and bundles .pol setup into one ssh call", async () => {
  const cfg = Config({});
  expect(MAX_EXE_POOL_SESSIONS).toBe(1_000);
  expect(readLive(cfg.sandboxMaxSessions)).toBe(1_000);
  expect(readLive(cfg.running)).toBeGreaterThanOrEqual(8);

  const root = mkdtempSync(join(tmpdir(), "pol-pool-warm-"));
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const vm = createPiVm(join(root, "vms"));
  const sandbox = vm.sandbox();
  const checkpoints = new LocalDiskCheckpointStore(root);
  const { meter } = memoryQuota(() => 50_000).register(agentMeter(cfg));
  const city = "did:zu:cccccccccccccccccccccccc";
  const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

  const approvedSkill = botSkill({
    name: "Weekly format",
    summary: "Lead with conclusion",
    steps: ["State the conclusion first", "List next actions"],
  });
  store.saveMemory({ city, owner, bot: "pol", id: "mem_skill_1", ...skillCard(approvedSkill), skill: approvedSkill, now: 1 });
  store.saveMemory({ city, owner, bot: "pol", topic: "Style", text: "Keep replies concise", now: 2 });

  const { provider, runner, gate } = agentProvider({
    city,
    config: cfg,
    store,
    storage,
    meter,
    checkpoints,
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: cfg.sandboxTimeoutMs })),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    keys: new KeyState("mock-pool"),
    completer: {
      provider: "Mock",
      model: "mock-pool",
      async chat(req) {
        const last = ([...req.messages].reverse().find((m) => m.role === "user")?.content ?? "").split("\n\n")[0] ?? "";
        if (req.messages.at(-1)?.role === "user")
          return {
            model: "mock-pool",
            tokens: 5,
            cut: false,
            text: "",
            calls: [{ id: "inspect" + req.messages.length, type: "function", function: { name: "ls", arguments: "{}" } }],
          };
        return { model: "mock-pool", tokens: 12, cut: false, text: `Ack: ${last}` };
      },
    },
    is: () => true,
  });
  vm.attach(gate);

  try {
    const ctx = { asker: owner, to: city };
    const started = await provider.call("start", { bot: "pol", ask: "First question" }, ctx);
    const job = String(started.job);
    await runner.drain();

    expect(vm.createdVms).toHaveLength(1);
    expect(vm.removedVms).toHaveLength(0);
    const workspace = vm.vmDirs.get(vm.createdVms[0] ?? "")?.workspace;
    if (!workspace) throw new Error("Expected live VM workspace");
    const botWorkspace = join(workspace, "bots", "pol");
    const staleDir = join(botWorkspace, BOT_SKILL_DIR, "stale-skill");
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(join(staleDir, "SKILL.md"), "stale");

    const beforeTurn2 = vm.rawCommands.length;
    await provider.call("say", { job, text: "Second question" }, ctx);
    await runner.drain();

    expect(vm.createdVms).toHaveLength(1);
    expect(vm.removedVms).toHaveLength(0);
    expect(existsSync(join(staleDir, "SKILL.md"))).toBe(false);
    expect(existsSync(join(botWorkspace, BOT_SKILL_DIR, "weekly-format", "SKILL.md"))).toBe(true);
    expect(readFileSync(join(botWorkspace, "MEMORY.md"), "utf8")).toContain("Keep replies concise");
    expect(readFileSync(join(botWorkspace, ".pol", "MEMORY.md"), "utf8")).toContain("Keep replies concise");

    const turn2Cmds = vm.rawCommands.slice(beforeTurn2);
    expect(turn2Cmds.filter((c) => c.startsWith("cp ") || c.startsWith("new "))).toHaveLength(0);
    expect(turn2Cmds.filter((c) => c.includes("pol-ckpt.tar.zst"))).toHaveLength(0);
    const preExportSsh = turn2Cmds.filter((c) => c.startsWith("ssh ") && !c.includes("tar -cf - -C") && !c.includes("POL_XFER_JSON="));
    expect(preExportSsh.length).toBeLessThanOrEqual(2);
    expect(vm.shellCommands).toEqual([]);

    const shellVm = createPiVm(join(root, "shell-vms"), { piBinDir: root });
    const shellSandbox = shellVm.sandbox();
    try {
      await shellSandbox.stageFiles?.(
        "shell-job",
        [{ path: `${BOT_SKILL_DIR}/old/SKILL.md`, bytes: Buffer.from("old-skill", "utf8") }],
        10_000,
      );
      const shellWs = shellVm.vmDirs.values().next().value?.workspace;
      if (!shellWs) throw new Error("Expected shell workspace");
      expect(existsSync(join(shellWs, BOT_SKILL_DIR, "old", "SKILL.md"))).toBe(true);

      const gzText = "Repeated memory line for gzip packing verification.\n".repeat(12);
      const sshBefore = shellVm.shellCommands.length;
      await shellSandbox.stageFiles?.(
        "shell-job",
        [
          { path: ".pol/MEMORY.md", bytes: Buffer.from(gzText, "utf8"), clearDirs: [BOT_SKILL_DIR] },
          { path: `${BOT_SKILL_DIR}/fresh/SKILL.md`, bytes: Buffer.from("fresh-skill", "utf8") },
        ],
        10_000,
      );
      expect(shellVm.shellCommands.length - sshBefore).toBe(1);
      expect(existsSync(join(shellWs, BOT_SKILL_DIR, "old", "SKILL.md"))).toBe(false);
      expect(readFileSync(join(shellWs, BOT_SKILL_DIR, "fresh", "SKILL.md"), "utf8")).toBe("fresh-skill");
      expect(readFileSync(join(shellWs, ".pol", "MEMORY.md"), "utf8")).toBe(gzText);

      rmSync(join(shellWs, ".pol"), { recursive: true, force: true });
      symlinkSync(root, join(shellWs, ".pol"));
      await expect(
        shellSandbox.stageFiles?.(
          "shell-job",
          [{ path: ".pol/MEMORY.md", bytes: Buffer.from("blocked", "utf8"), clearDirs: [BOT_SKILL_DIR] }],
          10_000,
        ),
      ).rejects.toThrow();
    } finally {
      await shellSandbox.dispose?.();
    }

    const view = await provider.call("get", { job }, ctx);
    expect(view).toMatchObject({ state: "done", text: "Ack: Second question" });
  } finally {
    runner.dispose();
    await sandbox.dispose?.();
    await store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("concurrent cp calls on the same baseVm serialize cleanly without colliding", async () => {
  const calls: string[] = [];
  let inFlightCp = 0;
  let maxConcurrentCp = 0;

  const backend = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_lock_tok",
    baseVm: "pol-agent-base",
    image: "exeuntu",
    egress: "none",
    async fetcher(_url, init) {
      const cmd = String(init?.body ?? "");
      calls.push(cmd);
      if (cmd.startsWith("cp ")) {
        inFlightCp++;
        maxConcurrentCp = Math.max(maxConcurrentCp, inFlightCp);
        await new Promise((r) => setTimeout(r, 15));
        const collided = inFlightCp > 1;
        inFlightCp--;
        if (collided) return new Response("base VM is busy copying", { status: 422 });
      }
      return ok();
    },
  });

  try {
    await Promise.all([
      backend.ensureSession?.("s-1", 5_000),
      backend.ensureSession?.("s-2", 5_000),
      backend.ensureSession?.("s-3", 5_000),
    ]);
    expect(maxConcurrentCp).toBe(1);
    expect(calls.filter((c) => c.startsWith("cp "))).toHaveLength(3);
  } finally {
    await backend.dispose?.();
  }
});

test("transient HTTP 422 during baseVm copy logs redacted detail and defers job for automatic retry instead of failing", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const root = mkdtempSync(join(tmpdir(), "pol-422-retry-"));
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const vm = createPiVm(join(root, "vms"));
  const cfg = Config({});
  const { meter } = memoryQuota(() => 50_000).register(agentMeter(cfg));
  const failures: Array<{ phase: string; category: string; status: number; exit: number; detail?: string }> = [];
  let copies = 0;
  let replies = 0;

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_retry_tok",
    baseVm: "pol-agent-base",
    image: "exeuntu",
    egress: "all",
    onProviderFailure(phase, category, status, exit, detail) {
      failures.push({ phase, category, status, exit, ...(detail !== undefined ? { detail } : {}) });
    },
    async fetcher(input, init) {
      const cmd = String(init?.body ?? "");
      if (cmd.startsWith("cp ") && ++copies === 1) {
        return new Response("source VM state locked (token exe1_super_secret_value)", { status: 422, headers: { "x-exe-exit": "1" } });
      }
      return vm.fetcher(input, init);
    },
  });

  const city = "did:zu:cccccccccccccccccccccccc";
  const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const { provider, runner, gate } = agentProvider({
    city,
    config: cfg,
    store,
    storage,
    meter,
    checkpoints: new LocalDiskCheckpointStore(root),
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: cfg.sandboxTimeoutMs })),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    keys: new KeyState("mock-422"),
    completer: {
      provider: "Mock",
      model: "mock-422",
      async chat() {
        replies++;
        return { model: "mock-422", tokens: 8, cut: false, text: "Recovered after 422" };
      },
    },
    is: () => true,
  });
  vm.attach(gate);

  try {
    const ctx = { asker: owner, to: city };
    vi.stubEnv("POL_AGENT_ON_DEMAND", "0");
    const started = await provider.call("start", { ask: "Run task" }, ctx);
    const job = String(started.job);
    await runner.drain();

    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ phase: "copy", category: "capacity", status: 422, exit: 1 });
    expect(failures[0]?.detail).toContain("source VM state locked");
    expect(failures[0]?.detail).not.toContain("exe1_super_secret_value");

    const queued = await provider.call("get", { job, after: 0 }, ctx);
    expect(queued.state).toBe("queued");
    expect(JSON.stringify(queued)).not.toContain("source VM state locked");

    await vi.advanceTimersByTimeAsync(14_999);
    expect(copies).toBe(1);
    expect(replies).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await runner.drain();

    const finished = await provider.call("get", { job }, ctx);
    expect(finished).toMatchObject({ state: "done", text: "Recovered after 422" });
    expect(copies).toBe(2);
    expect(replies).toBe(1);
  } finally {
    runner.dispose();
    await sandbox.dispose?.();
    await store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});
