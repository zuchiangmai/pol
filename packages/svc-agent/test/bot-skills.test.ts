import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { BOT_SKILL_DIR, botSkill, botSkillFiles, skillCard } from "../src/bot-skills.ts";
import { AgentAccounting, PolDurableRunner } from "../src/pi-runner.ts";
import { buildSystemPrompt, formatBotMemoryMarkdown } from "../src/roles.ts";
import type { SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { ToolRegistry } from "../src/tools.ts";

const scope = { city: "city", owner: "owner", bot: "editor" };
const skill = botSkill({
  name: "../简报\n---\ndisable-model-invocation: true",
  summary: 'Report | notes · 2. item: "quoted"',
  steps: ["Compare reports · 2. preserve labels", "Write $(touch bogus) as plain text."],
});

test("migrating old Skill cards keeps them readable without activating them, and plain edits revoke approval", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-skill-migration-"));
  const path = agentDbPath(dir);
  const db = new DatabaseSync(path);
  db.exec(`create table agent_memories (
    city text, owner_did text, bot_id text, id text, topic text, text text, tainted integer, updated_at integer,
    primary key (city, owner_did, bot_id, id)
  ) strict;
  insert into agent_memories values ('city', 'owner', 'editor', 'old', 'Skill: Brief', 'Summary | 1. Legacy step', 1, 1)`);
  db.close();
  const store = new AgentStore(path);
  const memories = () => store.listMemories(scope.city, scope.owner, scope.bot);
  try {
    expect(botSkillFiles(memories())).toEqual([]);
    expect(formatBotMemoryMarkdown(memories())).toContain("Legacy step");
    expect(buildSystemPrompt({ ...scope, memories: memories() })).not.toContain("Legacy step");
    store.saveMemory({ ...scope, id: "old", ...skillCard(skill), skill, now: 2 });
    expect(memories()[0]?.tainted).toBe(true);
    expect(botSkillFiles(memories())).toHaveLength(1);
    expect(buildSystemPrompt({ ...scope, memories: memories() })).not.toContain("Compare reports");
    store.saveMemory({ ...scope, id: "old", ...skillCard(skill), now: 3 });
    expect(botSkillFiles(memories())).toEqual([]);
    expect(memories()[0]?.tainted).toBe(true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SYSTEM.md stays cache-stable across memory updates while .pol/MEMORY.md holds full facts on demand", () => {
  const large = "Example ".repeat(1000);
  const memories = [
    { id: "new", topic: "Duties", text: "Review event notices" },
    { id: "long", topic: "Research", text: large },
    { id: "old", topic: "Style", text: "Keep replies short" },
  ];
  const promptWith = buildSystemPrompt({ ...scope, memories });
  const promptWithout = buildSystemPrompt({ ...scope, memories: [] });
  expect(promptWith).toBe(promptWithout);
  expect(promptWith).toContain(".pol/MEMORY.md");
  expect(promptWith).toContain("pol_memory_save");
  expect(promptWith).not.toContain("Example");
  expect(formatBotMemoryMarkdown(memories)).toContain("Review event notices");
  expect(formatBotMemoryMarkdown(memories)).toContain("Keep replies short");
  expect(formatBotMemoryMarkdown(memories)).toContain(large);
});

test("pi keeps bundled skills, loads only the current bot's approved Markdown, and clears restored or deleted files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-pi-skills-"));
  const store = new AgentStore(agentDbPath(dir));
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const tools = new ToolRegistry();
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(Config({})));
  let step = 0;
  const gate = new AgentAccounting({
    city: scope.city,
    store,
    tools,
    meter,
    taint: tools.taint,
    callModel: async () => {
      step++;
      if (step === 1) {
        return {
          text: "",
          model: "mock",
          tokens: 10,
          cut: false,
          calls: [{ id: "ls_skills", type: "function", function: { name: "ls", arguments: JSON.stringify({ path: BOT_SKILL_DIR }) } }],
        };
      }
      return { text: "Checked skills.", model: "mock", tokens: 10, cut: false };
    },
  });
  const runner = new PolDurableRunner(gate);
  const { job } = store.createJob({
    ...scope,
    asker: scope.owner,
    role: "general",
    ask: "Brief",
    slot: "main",
    think: false,
    messages: [],
    now: 1,
  });
  const session = () => ({
    ...scope,
    jobId: job.id,
    asker: scope.owner,
    slot: "main" as const,
    think: false,
    stepCap: 10,
    tokenCap: 10_000,
    defaultStepTokens: 2_000,
    signal: new AbortController().signal,
    stepsUsed: 0,
    tokensUsed: 0,
  });
  const stageAndRun = async () => {
    const hasSkills = await gate.stageBotMemory(sandbox, session(), 10_000);
    step = 0;
    const result = await runner.runTurn({
      accounting: gate,
      sandbox,
      sandboxTimeoutMs: 10_000,
      store,
      session: session(),
      systemPrompt: buildSystemPrompt(scope),
      prompt: "Brief",
      timeoutMs: 10_000,
    });
    expect(result.error).toBeUndefined();
    return hasSkills;
  };
  try {
    const saved = store.saveMemory({ ...scope, id: "../unsafe", ...skillCard(skill), skill, now: 2 });
    const other = botSkill({ name: "Foreign", summary: "Private", steps: ["Other owner only"] });
    for (const override of [{ city: "elsewhere" }, { owner: "other" }, { bot: "other" }]) {
      store.saveMemory({ ...scope, ...override, ...skillCard(other), skill: other, now: 3 });
    }
    expect(await stageAndRun()).toBe(true);
    const workspace = vm.vmDirs.values().next().value?.workspace;
    if (!workspace) throw new Error("No test workspace");
    expect(readdirSync(join(workspace, BOT_SKILL_DIR))).toHaveLength(1);
    const [file] = botSkillFiles([saved]);
    if (!file) throw new Error("No approved skill");
    expect(file.path).toMatch(/^\.pol\/bot-skills\/bot-[a-f0-9]{16}\/SKILL\.md$/);
    const doc = readFileSync(join(workspace, file.path), "utf8");
    expect(doc).toContain(`description: ${JSON.stringify(`${skill.name} — ${skill.summary}`)}\n---`);
    expect(doc).toContain("1. Compare reports · 2. preserve labels\n2. Write $(touch bogus) as plain text.");
    expect(existsSync(join(workspace, "bogus"))).toBe(false);
    const archive = await sandbox.exportWorkspace?.(job.id, 10_000);
    if (!archive) throw new Error("Expected a checkpoint");
    store.deleteMemory(scope.city, scope.owner, scope.bot, saved.id);
    await sandbox.importWorkspace?.(job.id, archive, 10_000);
    expect(existsSync(join(workspace, file.path))).toBe(true);
    expect(await stageAndRun()).toBe(false);
    expect(existsSync(join(workspace, file.path))).toBe(false);
  } finally {
    await runner.close();
    await sandbox.dispose?.();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("an overlapping memory deletion wins over an earlier slow workspace write", async () => {
  const store = new AgentStore(":memory:");
  const tools = new ToolRegistry();
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(Config({})));
  const gate = new AgentAccounting({
    city: scope.city,
    store,
    tools,
    meter,
    taint: tools.taint,
    callModel: async () => {
      throw new Error("No model call expected");
    },
  });
  const files: string[] = [];
  const sandbox: SandboxBackend = {
    name: "slow-workspace",
    async exec() {
      files.length = 0;
      return { stdout: "", stderr: "", exitCode: 0 };
    },
    async stageFiles(_job, pending) {
      if (pending.some((file) => file.path.endsWith("/SKILL.md"))) await Promise.resolve();
      files.push(...pending.map((file) => file.path));
    },
  };
  try {
    const session = { ...scope, jobId: "one", signal: new AbortController().signal };
    const saved = store.saveMemory({ ...scope, ...skillCard(skill), skill, now: 1 });
    const first = gate.stageBotMemory(sandbox, session, 1000);
    store.deleteMemory(scope.city, scope.owner, scope.bot, saved.id);
    const last = gate.stageBotMemory(sandbox, session, 1000);
    await Promise.all([first, last]);
    expect(files).toEqual([".pol/MEMORY.md"]);
  } finally {
    store.close();
  }
});

test("Demos memory updates and deletions revoke only the matching bot's files, including after restore without a prompt", async () => {
  const city = "did:zu:cccccccccccccccccccccccc";
  const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const other = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
  const ctx = { asker: owner, to: city };
  const bot = "editor";
  const dir = mkdtempSync(join(tmpdir(), "pol-live-skills-"));
  const store = new AgentStore(agentDbPath(dir));
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const config = Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(config));
  const { provider, gate, runner } = agentProvider({
    city,
    store,
    config,
    meter,
    tools: new ToolRegistry(),
    keys: new KeyState("mock-skills"),
    is: (asker) => asker === owner,
    completer: {
      provider: "Mock",
      model: "mock",
      chat: async () => ({ text: "Ready.", model: "mock", tokens: 10, cut: false }),
    },
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    closeSandboxOnDone: false,
  });
  vm.attach(gate);
  try {
    const files = botSkillFiles(
      ["edit", "remove"].map((id) => store.saveMemory({ city, owner, bot, id, ...skillCard(skill), skill, now: 1 })),
    );
    const started = await provider.call("start", { bot, ask: "Brief" }, ctx);
    await runner.drain();
    const job = String(started.job);
    const seq = store.getJob(job)?.checkpoints.at(-1)?.seq;
    const workspace = vm.vmDirs.values().next().value?.workspace;
    if (!workspace || !seq) throw new Error("Expected a live bot workspace and checkpoint");
    expect(store.getPiConversation(job)).toBeDefined();
    expect(existsSync(join(dir, "agent", "durable.sqlite"))).toBe(true);
    const present = () => files.map((file) => existsSync(join(workspace, file.path)));
    expect(present()).toEqual([true, true]);
    await expect(provider.call("memory-delete", { bot, id: "remove", owner }, { asker: other, to: city })).rejects.toMatchObject({
      word: "deny",
    });
    expect(present()).toEqual([true, true]);
    await provider.call("memory-save", { bot, id: "edit", topic: "Skill: draft", text: "New | 1. Unconfirmed step" }, ctx);
    expect(present()).toEqual([false, true]);
    await provider.call("memory-delete", { bot, id: "remove" }, ctx);
    expect(present()).toEqual([false, false]);
    await provider.call("restore", { job, seq }, ctx);
    expect(present()).toEqual([false, false]);
    expect(readFileSync(join(workspace, ".pol/MEMORY.md"), "utf8")).toContain("Unconfirmed step");
  } finally {
    runner.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
