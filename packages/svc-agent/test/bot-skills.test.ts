import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import { expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { BOT_SKILL_DIR, botSkill, skillCard, stageBotMemory } from "../src/bot-skills.ts";
import { buildSystemPrompt, formatBotMemoryMarkdown } from "../src/roles.ts";
import type { SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath, teamComputerKey } from "../src/store.ts";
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
  const skillFiles = () => store.listBotSkillFiles(scope.city, scope.owner, scope.bot);
  try {
    expect(skillFiles()).toEqual([]);
    expect(store.getMemoryMarkdown(scope.city, scope.owner, scope.bot)).toContain("Legacy step");
    expect(buildSystemPrompt({ ...scope, memories: memories() })).not.toContain("Legacy step");
    store.saveMemory({ ...scope, id: "old", ...skillCard(skill), skill, now: 2 });
    expect(memories()[0]?.tainted).toBe(false);
    expect(skillFiles()).toHaveLength(1);
    expect(buildSystemPrompt({ ...scope, memories: memories() })).not.toContain("Compare reports");
    store.saveMemory({ ...scope, id: "old", ...skillCard(skill), now: 3 });
    expect(skillFiles()).toEqual([]);
    expect(memories()[0]?.tainted).toBe(false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SYSTEM.md stays cache-stable across memory updates while MEMORY.md and .pol/MEMORY.md hold full facts on demand", () => {
  const large = "Example ".repeat(1000);
  const memories = [
    { id: "new", topic: "Duties", text: "Review event notices" },
    { id: "long", topic: "Research", text: large },
    { id: "old", topic: "Style", text: "Keep replies short" },
  ];
  const promptWith = buildSystemPrompt({ ...scope, memories });
  const promptWithout = buildSystemPrompt({ ...scope, memories: [] });
  expect(promptWith).toBe(promptWithout);
  expect(promptWith).toContain("MEMORY.md");
  expect(promptWith).toContain(".pol/MEMORY.md");
  expect(promptWith).toContain(".pol/bot-skills/<name>/SKILL.md");
  expect(promptWith).not.toContain("pol_memory_save");
  expect(promptWith).not.toContain("Example");
  expect(formatBotMemoryMarkdown(memories)).toContain("Review event notices");
  expect(formatBotMemoryMarkdown(memories)).toContain("Keep replies short");
  expect(formatBotMemoryMarkdown(memories)).toContain(large.trim());
});

test("stageBotMemory stages only the current bot's approved Markdown and clears restored or deleted files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-pi-skills-"));
  const store = new AgentStore(agentDbPath(dir));
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const { job } = store.createJob({
    ...scope,
    asker: scope.owner,
    role: "general",
    ask: "Brief",
    slot: "main",
    think: false,
    now: 1,
  });
  try {
    const saved = store.saveMemory({ ...scope, id: "../unsafe", ...skillCard(skill), skill, now: 2 });
    const other = botSkill({ name: "Foreign", summary: "Private", steps: ["Other owner only"] });
    for (const override of [{ city: "elsewhere" }, { owner: "other" }, { bot: "other" }]) {
      store.saveMemory({ ...scope, ...override, ...skillCard(other), skill: other, now: 3 });
    }
    const stageCurrent = () =>
      stageBotMemory(
        sandbox,
        job.id,
        store.getMemoryMarkdown(scope.city, scope.owner, scope.bot),
        10_000,
        new AbortController().signal,
        undefined,
        [],
        store.listBotSkillFiles(scope.city, scope.owner, scope.bot),
      );
    expect(await stageCurrent()).toBe(true);
    const workspace = vm.vmDirs.values().next().value?.workspace;
    if (!workspace) throw new Error("No test workspace");
    expect(readdirSync(join(workspace, BOT_SKILL_DIR))).toHaveLength(1);
    const [skillRow] = store.listBotSkillFiles(scope.city, scope.owner, scope.bot);
    if (!skillRow) throw new Error("No saved skill");
    expect(skillRow.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    const relSkillPath = `${BOT_SKILL_DIR}/${skillRow.slug}/SKILL.md`;
    const doc = readFileSync(join(workspace, relSkillPath), "utf8");
    expect(doc).toContain(`description: ${JSON.stringify(`${skill.name} — ${skill.summary}`)}\n---`);
    expect(doc).toContain("1. Compare reports · 2. preserve labels\n2. Write $(touch bogus) as plain text.");
    expect(existsSync(join(workspace, "bogus"))).toBe(false);
    expect(readFileSync(join(workspace, "MEMORY.md"), "utf8")).toBe(readFileSync(join(workspace, ".pol/MEMORY.md"), "utf8"));
    const archive = await sandbox.exportWorkspace?.(job.id, 10_000);
    if (!archive) throw new Error("Expected a checkpoint");
    store.deleteMemory(scope.city, scope.owner, scope.bot, saved.id);
    await sandbox.importWorkspace?.(job.id, archive, 10_000);
    expect(existsSync(join(workspace, relSkillPath))).toBe(true);
    expect(await stageCurrent()).toBe(false);
    expect(existsSync(join(workspace, relSkillPath))).toBe(false);
  } finally {
    await sandbox.dispose?.();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("writing MEMORY.md and .pol/bot-skills/<slug>/SKILL.md inside /workspace live-syncs to SQLite, preserves multi-turn edits, and survives VM teardown", async () => {
  const city = "did:zu:cccccccccccccccccccccccc";
  const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const ctx = { asker: owner, to: city };
  const bot = "editor";
  const dir = mkdtempSync(join(tmpdir(), "pol-muse-live-sync-"));
  const store = new AgentStore(agentDbPath(dir));
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const config = Config({});
  const { meter } = memoryQuota(() => 40_000).register(agentMeter(config));
  let step = 0;
  const seenMessages: string[] = [];
  let freshTurnRead = "";

  const { provider, gate, runner } = agentProvider({
    city,
    store,
    config,
    meter,
    tools: new ToolRegistry(),
    keys: new KeyState("mock-live-sync"),
    is: (asker) => asker === owner,
    completer: {
      provider: "Mock",
      model: "mock",
      chat: async (req) => {
        step += 1;
        seenMessages.push(JSON.stringify(req.messages));
        if (step === 1) {
          return {
            text: "",
            model: "mock",
            tokens: 15,
            cut: false,
            calls: [
              {
                id: "write_mem",
                type: "function",
                function: {
                  name: "write",
                  arguments: JSON.stringify({
                    path: "MEMORY.md",
                    content: "# MEMORY.md\n\n## Sleep\n- Check regularity before duration.\n",
                  }),
                },
              },
              {
                id: "write_skill",
                type: "function",
                function: {
                  name: "write",
                  arguments: JSON.stringify({
                    path: ".pol/bot-skills/sleep-coach/SKILL.md",
                    content: [
                      "---",
                      "name: sleep-coach",
                      "description: Sleep coaching workflow",
                      "---",
                      "",
                      "# Sleep Coach",
                      "",
                      "1. Compare bedtime variance across 7 days.",
                      "2. Check caffeine cutoff.",
                    ].join("\n"),
                  }),
                },
              },
            ],
          };
        }
        if (step === 2) {
          return { text: "Saved memory and skill.", model: "mock", tokens: 10, cut: false };
        }
        if (step === 3) {
          return {
            text: "",
            model: "mock",
            tokens: 15,
            cut: false,
            calls: [
              {
                id: "edit_mem",
                type: "function",
                function: {
                  name: "edit",
                  arguments: JSON.stringify({
                    path: "MEMORY.md",
                    oldText: "- Check regularity before duration.",
                    newText: "- Check bedtime regularity before total hours.",
                  }),
                },
              },
            ],
          };
        }
        if (step === 4) {
          return { text: "Updated sleep preference.", model: "mock", tokens: 10, cut: false };
        }
        if (step === 5) {
          return {
            text: "",
            model: "mock",
            tokens: 15,
            cut: false,
            calls: [
              {
                id: "read_skill_fresh",
                type: "function",
                function: { name: "read", arguments: JSON.stringify({ path: ".pol/bot-skills/sleep-coach/SKILL.md" }) },
              },
              {
                id: "read_mem_fresh",
                type: "function",
                function: { name: "read", arguments: JSON.stringify({ path: "MEMORY.md" }) },
              },
            ],
          };
        }
        freshTurnRead = req.messages
          .filter((m) => m.role === "tool")
          .map((m) => m.content)
          .join("\n");
        return { text: "Loaded persisted memory and skill in fresh VM.", model: "mock", tokens: 10, cut: false };
      },
    },
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    closeSandboxOnDone: false,
  });
  vm.attach(gate);

  try {
    const started1 = await provider.call("start", { bot, ask: "Save sleep memory and skill" }, ctx);
    const job1Id = String(started1.job);
    await runner.drain();
    expect(store.getJob(job1Id)?.state).toBe("done");

    await provider.call("say", { job: job1Id, text: "Revise the sleep preference" }, ctx);
    await runner.drain();
    expect(store.getJob(job1Id)?.state).toBe("done");
    expect(seenMessages[3]).toContain("Check regularity before duration.");
    expect(seenMessages[3]).toContain("Check bedtime regularity before total hours.");

    const syncEvents = store
      .eventsAfter(job1Id, 0)
      .filter((ev) => ev.kind === "tool_result" && asObject(JSON.parse(ev.data))?.memorySynced === true);
    expect(syncEvents).toHaveLength(3);

    expect(store.listMemories(city, owner, bot)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ topic: "Sleep", text: "Check bedtime regularity before total hours." }),
        expect.objectContaining({ id: "skill:sleep-coach", topic: "Skill: sleep-coach" }),
      ]),
    );

    await sandbox.closeSession?.(teamComputerKey(owner));

    const started2 = await provider.call("start", { bot, continueBot: false, ask: "Verify fresh VM has skill" }, ctx);
    const job2Id = String(started2.job);
    await runner.drain();
    expect(store.getJob(job2Id)?.state).toBe("done");
    expect(freshTurnRead).toContain("Compare bedtime variance across 7 days.");
    expect(freshTurnRead).toContain("Check bedtime regularity before total hours.");
  } finally {
    runner.dispose();
    await sandbox.dispose?.();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("stageBotMemory replaces stale skill files with clean MEMORY.md after deletion", async () => {
  const store = new AgentStore(":memory:");
  const files: string[] = [];
  const sandbox: SandboxBackend = {
    name: "slow-workspace",
    supportsClearDirs: true,
    async exec() {
      files.length = 0;
      return { stdout: "", stderr: "", exitCode: 0 };
    },
    async stageFiles(_job, pending) {
      files.length = 0;
      files.push(...pending.map((file) => file.path));
    },
  };
  try {
    const saved = store.saveMemory({ ...scope, ...skillCard(skill), skill, now: 1 });
    await stageBotMemory(
      sandbox,
      "one",
      store.getMemoryMarkdown(scope.city, scope.owner, scope.bot),
      1000,
      new AbortController().signal,
      undefined,
      [],
      store.listBotSkillFiles(scope.city, scope.owner, scope.bot),
    );
    expect(files.some((f) => f.endsWith("/SKILL.md"))).toBe(true);
    store.deleteMemory(scope.city, scope.owner, scope.bot, saved.id);
    await stageBotMemory(
      sandbox,
      "one",
      store.getMemoryMarkdown(scope.city, scope.owner, scope.bot),
      1000,
      new AbortController().signal,
      undefined,
      [],
      store.listBotSkillFiles(scope.city, scope.owner, scope.bot),
    );
    expect(files).toEqual(["MEMORY.md", ".pol/MEMORY.md"]);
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
      chat: async (req) => ({
        text: "Ready.",
        model: "mock",
        tokens: 10,
        cut: false,
        ...(req.messages.at(-1)?.role !== "user"
          ? {}
          : { calls: [{ id: "inspect", type: "function", function: { name: "ls", arguments: "{}" } }] }),
      }),
    },
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    closeSandboxOnDone: false,
  });
  vm.attach(gate);
  try {
    for (const id of ["edit", "remove"]) {
      store.saveMemory({ city, owner, bot, id, ...skillCard(skill), skill, now: 1 });
    }
    const paths = store.listBotSkillFiles(city, owner, bot).map((s) => `${BOT_SKILL_DIR}/${s.slug}/SKILL.md`);
    expect(paths).toHaveLength(2);
    const started = await provider.call("start", { bot, ask: "Brief" }, ctx);
    await runner.drain();
    const job = String(started.job);
    const seq = store.getJob(job)?.checkpoints.at(-1)?.seq;
    const workspace = vm.vmDirs.values().next().value?.workspace;
    expect(store.getJob(job)?.state).toBe("done");
    if (!workspace || !seq) throw new Error("Expected a live bot workspace and checkpoint");
    expect(store.getJob(job)?.conversationId).toBeDefined();
    expect(existsSync(join(dir, "agent", "durable.sqlite"))).toBe(true);
    const present = () => paths.map((p) => existsSync(join(workspace, "bots", bot, p)));
    expect(present()).toEqual([true, true]);
    await expect(provider.call("memory-delete", { bot, id: "remove", owner }, { asker: other, to: city })).rejects.toMatchObject({
      word: "deny",
    });
    expect(present()).toEqual([true, true]);
    const editSlug = store.listBotSkillFiles(city, owner, bot).find((s) => paths[0]?.includes(`/${s.slug}/`));
    const editIndex = editSlug && paths[0]?.includes(`/${editSlug.slug}/`) ? 0 : 1;
    void editIndex;
    await provider.call("memory-save", { bot, id: "edit", topic: "Skill: draft", text: "New | 1. Unconfirmed step" }, ctx);
    expect(present().filter(Boolean)).toHaveLength(1);
    await provider.call("memory-delete", { bot, id: "remove" }, ctx);
    expect(present()).toEqual([false, false]);
    const created = vm.createdVms.length;
    await provider.call("restore", { job, seq }, ctx);
    expect(present()).toEqual([false, false]);
    expect(vm.createdVms).toHaveLength(created);
    runner.say(owner, job, "Inspect the restored workspace");
    await runner.drain();
    const restored = vm.vmDirs.values().next().value?.workspace;
    if (!restored) throw new Error("Expected a restored workspace");
    expect(paths.map((path) => existsSync(join(restored, "bots", bot, path)))).toEqual([false, false]);
    expect(readFileSync(join(restored, "bots", bot, "MEMORY.md"), "utf8")).toContain("Unconfirmed step");
    expect(readFileSync(join(restored, "bots", bot, ".pol/MEMORY.md"), "utf8")).toContain("Unconfirmed step");
  } finally {
    runner.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
