import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Storage } from "@pol/host";
import { asObject, CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { botSkill, skillCard } from "../src/bot-skills.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { cityNotes } from "../src/city-work.ts";
import { applyDirections } from "../src/job-instructions.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/runner.ts";
import { changeSkill, skillCatalog } from "../src/skill-catalog.ts";
import { AgentStore, agentDbPath, MAX_BOT_MEMORIES, teamComputerKey } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const OWNER = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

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
  const root = mkdtempSync(join(tmpdir(), "pol-rakazo-dual-memory-"));
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const checkpoints = new LocalDiskCheckpointStore(root);
  const vm = createPiVm(join(root, "vms"));
  const sandbox = vm.sandbox();
  const config = Config({ who: "anyone" });
  const { meter } = memoryQuota(() => 200_000).register(agentMeter(config));
  const requests: AgentChatRequest[] = [];
  const { provider, runner, gate } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    checkpoints,
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    getCitySite: () => "https://city.example",
    closeSandboxOnDone: false,
    hub: new CityServiceHub({ root, city: CITY, env: {} }),
    keys: new KeyState("mock-dual-memory"),
    meter,
    ...(options?.now ? { now: options.now } : {}),
    completer: {
      provider: "Mock",
      model: "mock-v1",
      async chat(req) {
        requests.push(req);
        const reply = await chat(req);
        return { model: "mock-v1", tokens: 12, cut: false, text: "Done.", ...reply };
      },
    },
    is: (asker, who) => (who === "coordinator" ? asker === OWNER : true),
  });
  vm.attach(gate);
  cleanups.push(async () => {
    runner.dispose();
    await sandbox.dispose?.();
    await store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, storage, store, checkpoints, vm, sandbox, provider, runner, gate, requests };
}

function lastUserText(req: AgentChatRequest): string {
  return req.messages.findLast((m) => m.role === "user")?.content ?? "";
}

function lastToolOutput(req: AgentChatRequest): string {
  return req.messages.findLast((m) => m.role === "tool")?.content ?? "";
}

function listZstTarEntries(archive: Uint8Array, dir: string): string[] {
  const zstPath = join(dir, "check.tar.zst");
  const out = execFileSync("sh", ["-c", "zstd -dc | tar -tf -", "--", zstPath], {
    input: Buffer.from(archive),
  }).toString("utf8");
  return out
    .split("\n")
    .map((line) => line.trim().replace(/^(?:\.\/)+/, ""))
    .filter(Boolean);
}

test("legacy agent_memories upgrades losslessly into agent_memory_docs and agent_bot_skills and drops agent_memories", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-legacy-dual-mem-upgrade-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = agentDbPath(root);

  const customSkill = botSkill({
    name: "Source Verification",
    summary: "Cross-check primary numbers before summarizing.",
    steps: ["Compare table totals", "Flag missing denominators"],
  });
  const learnedSkill = botSkill({
    name: "practice-harbor-digest",
    summary: "Group tide alerts by pier.",
    steps: ["Sort piers north to south"],
  });
  const customCard = skillCard(customSkill);
  const learnedCard = skillCard(learnedSkill);

  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec(`
      create table agent_memories (
        city text not null,
        owner_did text not null,
        bot_id text not null,
        id text not null,
        topic text not null,
        text text not null,
        ends_on text,
        skill_json text,
        confirmed_in text,
        origin text,
        kind text,
        updated_at integer not null,
        primary key (city, owner_did, bot_id, id)
      ) strict;
      create index agent_memories_owner_bot on agent_memories(city, owner_did, bot_id, updated_at desc);
    `);
    const ins = raw.prepare(
      "insert into agent_memories (city, owner_did, bot_id, id, topic, text, ends_on, skill_json, confirmed_in, origin, kind, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    ins.run(CITY, OWNER, "demos", "mem_prof_1", "Preferences", "Use 24-hour timestamps.", null, null, "job_1", "owner", "profile", 10);
    ins.run(CITY, OWNER, "scout", "mem_prof_dup", "Preferences", "Use 24-hour timestamps.", null, null, null, "owner", "profile", 12);
    ins.run(CITY, OWNER, "scout", "mem_prof_2", "Identity", "Coordinates harbor logistics.", null, null, null, "owner", "profile", 14);
    ins.run(CITY, OWNER, "demos", "mem_art_1", "Article opening", "Open with a question.", null, null, "job_1", "owner", "article", 16);
    ins.run(CITY, OWNER, "demos", "mem_gen_demos", "Editorial", "Draft weekly recap on Fridays.", null, null, null, "owner", "general", 20);
    ins.run(CITY, OWNER, "scout", "mem_proj_scout", "Sensors", "Monitor Pier 3 anemometer.", null, null, null, "owner", "project", 22);
    ins.run(
      CITY,
      OWNER,
      "demos",
      "skill:source-verification",
      customCard.topic,
      customCard.text,
      null,
      JSON.stringify({ ...customSkill, slug: "source-verification" }),
      null,
      "owner",
      null,
      30,
    );
    ins.run(
      CITY,
      OWNER,
      "scout",
      "skill:practice-harbor-digest",
      learnedCard.topic,
      learnedCard.text,
      null,
      JSON.stringify(learnedSkill),
      null,
      "agent",
      null,
      35,
    );
    ins.run(CITY, CITY, "clerk", "mem_city_1", "Venues", "Main hall seats 120 people.", null, null, null, "owner", "general", 40);
  } finally {
    raw.close();
  }

  const store = await AgentStore.open(dbPath, "preserve");
  cleanups.push(() => store.close());

  const inspect = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const legacyArtifacts = inspect
      .prepare("select name from sqlite_master where name in ('agent_memories', 'agent_memories_owner_bot')")
      .all();
    expect(legacyArtifacts).toEqual([]);
    const activeTables = inspect
      .prepare(
        "select name from sqlite_master where type = 'table' and name in ('agent_memory_docs', 'agent_bot_skills') order by name asc",
      )
      .all() as Array<{ name: string }>;
    expect(activeTables.map((t) => t.name)).toEqual(["agent_bot_skills", "agent_memory_docs"]);
  } finally {
    inspect.close();
  }

  const sharedDoc = store.getSharedMemoryDoc(CITY, OWNER);
  expect(sharedDoc.empty).toBe(false);
  expect(sharedDoc.markdown).toContain("Use 24-hour timestamps.");
  expect(sharedDoc.markdown.match(/Use 24-hour timestamps\./g)).toHaveLength(1);
  expect(sharedDoc.markdown).toContain("Coordinates harbor logistics.");
  expect(sharedDoc.markdown).toContain("Open with a question.");
  expect(sharedDoc.markdown).not.toContain("Draft weekly recap on Fridays.");
  expect(sharedDoc.markdown).not.toContain("Monitor Pier 3 anemometer.");

  expect(store.getMemoryMarkdown(CITY, OWNER, "demos")).toContain("Draft weekly recap on Fridays.");
  expect(store.getMemoryMarkdown(CITY, OWNER, "demos")).not.toContain("Monitor Pier 3 anemometer.");
  expect(store.getMemoryMarkdown(CITY, OWNER, "demos")).not.toContain("Source Verification");

  expect(store.getMemoryMarkdown(CITY, OWNER, "scout")).toContain("Monitor Pier 3 anemometer.");
  expect(store.getMemoryMarkdown(CITY, OWNER, "scout")).not.toContain("Draft weekly recap on Fridays.");
  expect(store.getMemoryMarkdown(CITY, OWNER, "scout")).not.toContain("practice-harbor-digest");

  const demosSkills = skillCatalog(store, { city: CITY, owner: OWNER, bot: "demos" }).skills;
  expect(demosSkills).toMatchObject([
    {
      slug: "source-verification",
      name: "Source Verification",
      summary: customSkill.summary,
      steps: customSkill.steps,
      learned: false,
    },
  ]);
  const scoutSkills = skillCatalog(store, { city: CITY, owner: OWNER, bot: "scout" }).skills;
  expect(scoutSkills).toMatchObject([
    {
      slug: "practice-harbor-digest",
      name: "practice-harbor-digest",
      summary: learnedSkill.summary,
      steps: learnedSkill.steps,
      learned: true,
    },
  ]);

  expect(cityNotes(store, CITY, "clerk")).toMatchObject([{ bot: "clerk", topic: "Venues", text: "Main hall seats 120 people." }]);

  const recapJob = store.createJob({
    city: CITY,
    asker: OWNER,
    owner: OWNER,
    bot: "scout",
    profile: "writing",
    role: "editor",
    ask: "Write recap",
    slot: "writing",
    think: false,
    now: 50,
  }).job;
  store.appendEvent(
    recapJob.id,
    "routine",
    {
      manual: true,
      article: {
        language: "en",
        subtitleLanguages: [],
        useOpening: true,
      },
      recap: {
        id: "11".repeat(16),
        event: "evt-migrated",
        from: ["recording"],
        reviewOnly: true,
        transcript: "transcript",
        pictures: [],
      },
    },
    50,
  );
  const directed = applyDirections(
    store,
    CITY,
    (did) => did === OWNER,
    recapJob,
    {
      sessionId: "sess-recap",
      slot: "writing",
      maxTokens: 500,
      think: false,
      user: OWNER,
      messages: [{ role: "system", content: "Base writing prompt." }],
      tools: [{ type: "function", function: { name: "pol_deliver_draft", description: "Deliver", parameters: {} } }],
    },
    [{ role: "system", content: "Base writing prompt." }],
  );
  expect(directed[0]?.content).toContain("Preferred opening for this article: a question.");
});

test("shared: true personal_memory syncs across demos and specialist scout while keeping bot memories and 4KB budgets isolated", async () => {
  const clock = Date.parse("2026-09-10T09:00:00Z");
  let callSeq = 0;
  const queuedCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  let latestToolOutput = "";

  const h = await makeHarness(
    (req) => {
      const out = lastToolOutput(req);
      if (out) latestToolOutput = out;
      const next = queuedCalls.shift();
      if (next) {
        return {
          text: "",
          calls: [{ id: `dm_${++callSeq}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } }],
        };
      }
      return { text: "Done." };
    },
    { now: () => clock },
  );
  const ownerCtx = { asker: OWNER, to: CITY };

  h.store.rosters.save(
    { city: CITY, owner: OWNER },
    "",
    JSON.stringify({
      main: "demos",
      groups: {},
      bots: [{ id: "scout", name: "Scout", icon: "owl:cobalt", prompt: "Field specialist.", removed: false, updatedAt: 1 }],
    }),
  );

  queuedCalls.push({ name: "ls", arguments: {} });
  await h.provider.call("start", { bot: "demos", continueBot: true, ask: "Boot demos workspace" }, ownerCtx);
  await h.runner.drain();

  queuedCalls.push({ name: "ls", arguments: {} });
  await h.provider.call("start", { bot: "scout", continueBot: true, ask: "Boot scout workspace" }, ownerCtx);
  await h.runner.drain();

  queuedCalls.push({
    name: "personal_memory",
    arguments: {
      action: "save",
      shared: true,
      kind: "profile",
      topic: "Owner",
      text: "Prefers metric units and ISO dates across every assistant.",
    },
  });
  const sharedSaveJob = String(
    (await h.provider.call("start", { bot: "demos", continueBot: true, ask: "Remember my global preference" }, ownerCtx)).job,
  );
  await h.runner.drain();
  const sharedPending = h.store.getJob(sharedSaveJob)?.pending;
  expect(sharedPending?.tool).toBe("personal_memory");
  expect(JSON.parse(sharedPending!.input)).toMatchObject({
    action: "save",
    shared: true,
    kind: "profile",
    topic: "Owner",
    text: "Prefers metric units and ISO dates across every assistant.",
  });
  await h.provider.call("approve", { job: sharedSaveJob, callId: sharedPending!.callId, allow: true }, ownerCtx);
  await h.runner.drain();

  const vmName = h.sandbox.vmNameOf?.(teamComputerKey(CITY, OWNER));
  const ws = h.vm.vmDirs.get(vmName ?? "")?.workspace;
  expect(ws).toBeTruthy();
  expect(readFileSync(join(ws!, "shared", "MEMORY.md"), "utf8")).toContain("Prefers metric units and ISO dates");
  expect(readFileSync(join(ws!, "bots", "demos", ".pol", "SHARED_MEMORY.md"), "utf8")).toContain("Prefers metric units and ISO dates");
  expect(readFileSync(join(ws!, "bots", "scout", ".pol", "SHARED_MEMORY.md"), "utf8")).toContain("Prefers metric units and ISO dates");

  queuedCalls.push({
    name: "personal_memory",
    arguments: {
      action: "save",
      shared: false,
      kind: "general",
      topic: "Telemetry",
      text: "Scout monitors Pier 7 wind gusts exclusively.",
    },
  });
  const scoutSaveJob = String((await h.provider.call("start", { bot: "scout", continueBot: true, ask: "Save scout duty" }, ownerCtx)).job);
  await h.runner.drain();
  const scoutFirstReq = h.requests.at(-1)!;
  expect(lastUserText(scoutFirstReq)).toContain("## Shared memory: MEMORY.md");
  expect(lastUserText(scoutFirstReq)).toContain("Prefers metric units and ISO dates across every assistant.");

  const scoutPending = h.store.getJob(scoutSaveJob)?.pending;
  expect(scoutPending?.tool).toBe("personal_memory");
  expect(JSON.parse(scoutPending!.input)).not.toHaveProperty("shared");
  await h.provider.call("approve", { job: scoutSaveJob, callId: scoutPending!.callId, allow: true }, ownerCtx);
  await h.runner.drain();

  queuedCalls.push({ name: "personal_memory", arguments: { action: "recall" } });
  await h.provider.call("start", { bot: "scout", continueBot: true, ask: "Check scout dual memory" }, ownerCtx);
  await h.runner.drain();
  const scoutDualPrompt = lastUserText(h.requests.at(-1)!);
  expect(scoutDualPrompt).toContain("## Your memory: MEMORY.md");
  expect(scoutDualPrompt).toContain("Scout monitors Pier 7 wind gusts exclusively.");
  expect(scoutDualPrompt).toContain("## Shared memory: MEMORY.md");
  expect(scoutDualPrompt).toContain("Prefers metric units and ISO dates across every assistant.");
  const scoutRecall = JSON.parse(latestToolOutput) as { memories: Array<{ shared: boolean; text: string }> };
  expect(scoutRecall.memories).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ shared: false, text: "Scout monitors Pier 7 wind gusts exclusively." }),
      expect.objectContaining({ shared: true, text: "Prefers metric units and ISO dates across every assistant." }),
    ]),
  );

  queuedCalls.push({ name: "personal_memory", arguments: { action: "recall" } });
  await h.provider.call("start", { bot: "demos", continueBot: true, ask: "Check demos isolation" }, ownerCtx);
  await h.runner.drain();
  const demosPrompt = lastUserText(h.requests.at(-1)!);
  expect(demosPrompt).toContain("## Shared memory: MEMORY.md");
  expect(demosPrompt).toContain("Prefers metric units and ISO dates across every assistant.");
  expect(demosPrompt).not.toContain("## Your memory: MEMORY.md");
  expect(demosPrompt).not.toContain("Scout monitors Pier 7 wind gusts exclusively.");
  const demosRecall = JSON.parse(latestToolOutput) as { memories: Array<{ shared: boolean; text: string }> };
  expect(demosRecall.memories).toEqual([
    expect.objectContaining({ shared: true, text: "Prefers metric units and ISO dates across every assistant." }),
  ]);
  expect(readFileSync(join(ws!, "bots", "demos", "MEMORY.md"), "utf8")).not.toContain("Scout monitors Pier 7");

  h.store.saveMemory({ city: CITY, owner: OWNER, bot: "scout", topic: "Pad1", text: "p".repeat(1900), now: clock + 10 });
  h.store.saveMemory({ city: CITY, owner: OWNER, bot: "scout", topic: "Pad2", text: "q".repeat(1900), now: clock + 11 });

  queuedCalls.push({
    name: "personal_memory",
    arguments: { action: "save", shared: false, topic: "Overflow", text: "z".repeat(400) },
  });
  await h.provider.call("start", { bot: "scout", continueBot: true, ask: "Overflow scout bot memory" }, ownerCtx);
  await h.runner.drain();
  expect(latestToolOutput).toContain("over the 4096-byte limit");

  queuedCalls.push({
    name: "personal_memory",
    arguments: { action: "save", shared: true, topic: "SharedExtra", text: "Shared budget stays independent of scout." },
  });
  const indepJob = String(
    (await h.provider.call("start", { bot: "scout", continueBot: true, ask: "Save into independent shared budget" }, ownerCtx)).job,
  );
  await h.runner.drain();
  const indepPending = h.store.getJob(indepJob)?.pending;
  expect(indepPending?.tool).toBe("personal_memory");
  await h.provider.call("approve", { job: indepJob, callId: indepPending!.callId, allow: true }, ownerCtx);
  await h.runner.drain();

  const sharedViaRpc = await h.provider.call("memory-list", { bot: "shared" }, ownerCtx);
  expect((sharedViaRpc.memories as Array<{ text: string }>).map((m) => m.text)).toEqual(
    expect.arrayContaining(["Prefers metric units and ISO dates across every assistant.", "Shared budget stays independent of scout."]),
  );

  for (const item of sharedViaRpc.memories as Array<{ id: string }>) {
    await h.provider.call("memory-delete", { bot: "shared", id: item.id }, ownerCtx);
  }
  expect(existsSync(join(ws!, "shared", "MEMORY.md"))).toBe(false);
  expect(existsSync(join(ws!, "bots", "demos", ".pol", "SHARED_MEMORY.md"))).toBe(false);
  expect(existsSync(join(ws!, "bots", "scout", ".pol", "SHARED_MEMORY.md"))).toBe(false);
}, 30_000);

test("saving >64 skills evicts zero MEMORY.md entries and workspace .tar.zst archives exclude all MEMORY.md mirrors", async () => {
  const clock = Date.parse("2026-10-01T12:00:00Z");
  let callCount = 0;
  const h = await makeHarness(
    (req) => {
      if (req.messages.at(-1)?.role === "user") {
        callCount += 1;
        return {
          text: "",
          calls: [
            {
              id: `w_${callCount}`,
              type: "function",
              function: {
                name: "bash",
                arguments: JSON.stringify({
                  command: "printf 'user-report' > report.txt && printf 'team-shared' > /workspace/shared/team-note.txt",
                }),
              },
            },
          ],
        };
      }
      return { text: "Saved workspace files." };
    },
    { now: () => clock },
  );
  const ownerCtx = { asker: OWNER, to: CITY };

  for (let i = 0; i < MAX_BOT_MEMORIES; i++) {
    h.store.saveMemory({
      city: CITY,
      owner: OWNER,
      bot: "demos",
      topic: `Topic ${i}`,
      text: `Bot durable fact #${i}`,
      now: clock + i,
    });
  }
  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "shared",
    topic: "Global",
    text: "Cross-bot private owner identity.",
    now: clock + 100,
  });

  const scope = { city: CITY, owner: OWNER, bot: "demos" };
  for (let i = 0; i < 72; i++) {
    changeSkill(
      h.store,
      scope,
      {
        bot: "demos",
        slug: "",
        revision: "",
        action: "save",
        name: `Workflow ${i}`,
        summary: `Reusable workflow procedure ${i}.`,
        steps: [`Execute step one for workflow ${i}.`],
      },
      clock + 200 + i,
    );
  }

  expect(skillCatalog(h.store, scope).skills).toHaveLength(72);
  expect(h.store.countMemories(CITY, OWNER, "demos")).toBe(MAX_BOT_MEMORIES);
  expect(h.store.listMemories(CITY, OWNER, "demos")).toHaveLength(MAX_BOT_MEMORIES);
  expect(h.store.getMemoryMarkdown(CITY, OWNER, "demos")).toContain("Bot durable fact #0");
  expect(h.store.getMemoryMarkdown(CITY, OWNER, "demos")).toContain(`Bot durable fact #${MAX_BOT_MEMORIES - 1}`);
  expect(h.store.getSharedMemoryMarkdown(CITY, OWNER)).toContain("Cross-bot private owner identity.");

  const homeStatus = await h.provider.call("bot-home", { bot: "demos" }, ownerCtx);
  expect(homeStatus.memoryCount).toBe(MAX_BOT_MEMORIES);

  const started = await h.provider.call("start", { bot: "demos", continueBot: true, ask: "Write workspace artifacts" }, ownerCtx);
  const jobId = String(started.job);
  await h.runner.drain();

  const teamKey = teamComputerKey(CITY, OWNER);
  const vmName = h.sandbox.vmNameOf?.(teamKey);
  const ws = h.vm.vmDirs.get(vmName ?? "")?.workspace;
  expect(ws).toBeTruthy();
  expect(existsSync(join(ws!, "bots", "demos", "MEMORY.md"))).toBe(true);
  expect(existsSync(join(ws!, "bots", "demos", ".pol", "MEMORY.md"))).toBe(true);
  expect(existsSync(join(ws!, "bots", "demos", ".pol", "SHARED_MEMORY.md"))).toBe(true);
  expect(existsSync(join(ws!, "shared", "MEMORY.md"))).toBe(true);

  const rawExport = await h.sandbox.exportWorkspace?.(teamKey, 15_000);
  expect(rawExport).toBeTruthy();
  const teamArchiveEntries = listZstTarEntries(rawExport!, h.root);
  expect(teamArchiveEntries).toContain("bots/demos/report.txt");
  expect(teamArchiveEntries).toContain("shared/team-note.txt");
  for (const forbidden of [
    "MEMORY.md",
    "shared/MEMORY.md",
    "bots/demos/MEMORY.md",
    ".pol/MEMORY.md",
    "bots/demos/.pol/MEMORY.md",
    ".pol/SHARED_MEMORY.md",
    "bots/demos/.pol/SHARED_MEMORY.md",
  ]) {
    expect(teamArchiveEntries).not.toContain(forbidden);
  }

  const jobRow = h.store.getJob(jobId);
  const latestSeq = jobRow?.checkpoints.at(-1)?.seq;
  expect(latestSeq).toBeDefined();
  const ckptBytes = h.checkpoints.load(CITY, OWNER, jobId, latestSeq!);
  expect(ckptBytes).toBeTruthy();
  const ckptEntries = listZstTarEntries(ckptBytes!, h.root);
  expect(ckptEntries).toContain("bots/demos/report.txt");
  for (const forbidden of [
    "MEMORY.md",
    "shared/MEMORY.md",
    "bots/demos/MEMORY.md",
    ".pol/MEMORY.md",
    "bots/demos/.pol/MEMORY.md",
    ".pol/SHARED_MEMORY.md",
    "bots/demos/.pol/SHARED_MEMORY.md",
  ]) {
    expect(ckptEntries).not.toContain(forbidden);
  }
}, 30_000);
