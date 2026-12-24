import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARCHIVE_TEXT_LIMIT, defineCommands, s } from "@pol/app-kit";
import { readLive } from "@pol/boot/config";
import { Services, Storage } from "@pol/host";
import { asArray, asObject, KeyState, memoryQuota, provider, ward } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, service, signRecord, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { AgentToolsService, agentMeter, agentProvider, Config, summarizeCityServices } from "../src/agent.ts";
import { BOT_SKILL_DIR, botSkill } from "../src/bot-skills.ts";
import { editorialInstructions, editorialSkills } from "../src/editorial-skills.ts";
import { registerPublicReads } from "../src/host-reads.ts";
import { bridgePolToolsToDurable } from "../src/pi-extensions.ts";
import { type ClassifiedRecordScope, classifyRecordScope, type RecordScopeInput } from "../src/record-scope.ts";
import { buildSystemPrompt } from "../src/roles.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../src/runner.ts";
import type { ExeDevSandboxOptions, SandboxExecRequest } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, resolveWorkspacePath, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

test("classifyRecordScope distinguishes me/*, private visibility, restricted circles, DMs/mail, and public records", () => {
  const check = (input: RecordScopeInput): ClassifiedRecordScope => classifyRecordScope(input);
  expect(check({ by: ALICE, type: "me" }).readers).toEqual(new Set([ALICE]));
  expect(check({ by: ALICE, type: "me/note", body: { text: "secret" } }).readers).toEqual(new Set([ALICE]));
  expect(check({ type: "me/key" }).readers).toEqual(new Set());
  expect(check({ by: ALICE, type: "arc/item", body: { visibility: "private" } }).readers).toEqual(new Set([ALICE]));
  expect(check({ by: ALICE, type: "note/item", body: { visibility: "restricted", members: [BOB] } }).readers).toEqual(
    new Set([ALICE, BOB]),
  );
  expect(check({ by: ALICE, type: "dm/message", body: { recipients: [BOB] } }).readers).toEqual(new Set([ALICE, BOB]));
  expect(check({ by: BOB, type: "forum/post", body: { title: "Town hall" } }).readers).toBe("public");
});

test("image generation has its own time limit independent of chat and sandbox calls", () => {
  const defaults = Config({ timeoutMs: 5_000, sandboxTimeoutMs: 10_000 });
  expect(readLive(defaults.imageTimeoutMs)).toBe(120_000);
  const custom = Config({ imageTimeoutMs: 180_000 });
  expect(readLive(custom.imageTimeoutMs)).toBe(180_000);
  expect(readLive(custom.timeoutMs)).toBe(120_000);
});

async function putRecord(
  storage: Storage,
  by: string,
  to: string | undefined,
  type: string,
  key: string,
  body: ValueMap,
  at: number,
  prev: ReturnType<typeof recordCid>[] = [],
) {
  const signer = secretKeySigner(randomSecretKey());
  const bytes = encode(body);
  const bCid = bodyCid(body);
  const header = await signRecord(
    {
      by,
      ...(to !== undefined ? { to } : {}),
      type,
      key,
      at,
      prev,
      body: bCid,
    },
    signer,
  );
  const cid = recordCid(header);
  const headerBytes = encode(header);
  storage.write(() => {
    storage.catalog.add(cid, headerBytes, header, false);
    storage.catalog.putBody(by, bCid, bytes);
  }, at);
  return cid;
}

async function makeFullHarness(
  dir: string,
  script: (req: AgentChatRequest) => Promise<AgentChatAnswer> | AgentChatAnswer,
  opts?: {
    readonly sandbox?: Partial<ExeDevSandboxOptions>;
    readonly piBinDir?: string;
    readonly withoutComputer?: boolean;
    readonly services?: Services;
  },
) {
  const vm = createPiVm(join(dir, "vms"), opts?.piBinDir ? { piBinDir: opts.piBinDir } : {});
  const sandbox = vm.sandbox(opts?.sandbox ?? {});
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({ who: "anyone" });
  const quota = memoryQuota(() => 10_000);
  const { meter } = quota.register(agentMeter(cfg));
  const keys = new KeyState("sk-test");
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    chat: async (req) => script(req),
  };
  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => (opts?.withoutComputer ? undefined : sandbox),
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      listServices: (asker) => summarizeCityServices(opts?.services, CITY, asker),
    }),
  );
  const {
    provider: svcProvider,
    runner,
    gate,
  } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    tools,
    keys,
    completer,
    meter,
    getSandbox: () => (opts?.withoutComputer ? undefined : sandbox),
    getPublicGateUrl: opts?.piBinDir ? () => undefined : vm.getPublicGateUrl,
    is: (asker, who) => who === "anyone" || asker === ALICE || asker === BOB,
    now: () => 10_000,
  });
  vm.attach(gate);
  return {
    storage,
    store,
    cfg,
    tools,
    gate,
    vm,
    provider: svcProvider,
    runner,
    cleanup: async () => {
      runner.dispose();
      await sandbox.dispose?.();
      await store.close();
      storage.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const HOST_TOOLS = [
  "event_materials",
  "search_records",
  "get_record",
  "list_services",
  "web_search",
  "web_fetch",
  "update_plan",
  "ask_owner",
  "transcribe_audio",
  "draw_illustration",
  "garden_design",
  "deliver_draft",
  "publish_city_notice",
  "publish_city_archive",
  "propose_actions",
  "propose_draft",
  "apps",
  "describe",
  "call",
  "subagents",
];
const BOT_TOOLS = ["message_user", "personal_memory", "assistant_mail", "routine_save"];

async function writeToolHarness(...writes: Array<{ readonly path: string; readonly content: string }>) {
  const requests: AgentChatRequest[] = [];
  const h = await makeFullHarness(mkdtempSync(join(tmpdir(), "pol-city-skills-")), (req) => {
    const item = writes.shift();
    requests.push(req);
    const result = { model: "mock-model", tokens: 20, cut: false };
    if (!item) return { ...result, text: "Done." };
    return {
      ...result,
      text: "",
      calls: [
        {
          id: `write-${requests.length}`,
          type: "function",
          function: { name: "write", arguments: JSON.stringify(item) },
        },
      ],
    };
  });
  return { ...h, requests, writes };
}

test("the article brief controls presentation without changing the shared skills or emitting manuscript shells", () => {
  const before = JSON.stringify(editorialSkills);
  const review = editorialSkills.find((skill) => skill.name === "editorial-review");
  expect(buildSystemPrompt()).not.toContain("article brief");
  for (const prompt of [review?.steps.join(" "), editorialInstructions(true), editorialInstructions(false)]) {
    expect(prompt).not.toMatch(
      /third-person editorial|Identify the speaker and setting|Put audience questions and replies in distinct paragraphs/i,
    );
    expect(prompt).toContain("article brief");
  }
  for (const audio of [true, false]) {
    const prompt = editorialInstructions(audio);
    expect(prompt).toContain("bilingual editions (en and zh-Hans)");
    expect(prompt).toContain("Never submit an empty or raw manuscript shell");
    expect(prompt).toContain("No public actions");
  }
  const recap = editorialSkills.find((skill) => skill.name === "event-recap");
  for (const prompt of [recap?.steps.join(" "), editorialInstructions(true), editorialInstructions(false, "zh-Hans")]) {
    expect(prompt).toContain("Keep a lone image inline");
    expect(prompt).toContain("cover:true");
  }
  expect(JSON.stringify(editorialSkills)).toBe(before);
});

test("an eligible custom personal bot can read the shared editorial skills and save its own SKILL.md procedure", async () => {
  const template = editorialSkills.find((skill) => skill.name === "event-recap");
  if (!template) throw new Error("Expected event-recap");
  const bot = "community-editor";
  const user = { asker: ALICE, to: CITY };
  const customDoc = [
    "---",
    "name: custom-event-recap",
    `description: ${JSON.stringify(template.summary)}`,
    "---",
    "",
    "# Custom Event Recap",
    "",
    ...template.steps.map((step, i) => `${i + 1}. ${step}`),
    "",
  ].join("\n");
  const h = await writeToolHarness({ path: `${BOT_SKILL_DIR}/custom-event-recap/SKILL.md`, content: customDoc });
  try {
    const started = await h.provider.call("start", { ask: "Keep the event recap method.", bot, owner: ALICE, plugins: ["archive"] }, user);
    const job = String(started.job);
    await h.runner.drain();
    const workspace = h.vm.vmDirs.values().next().value?.workspace;
    if (!workspace) throw new Error("Expected a bot workspace");
    const source = (name: string) => readFileSync(join(workspace, "bots", bot, BOT_SKILL_DIR, name, "SKILL.md"), "utf8");
    const archive = source("archive-reading");
    expect(archive).toContain("pol archive index --json");
    expect(archive).toContain("--cursor");
    expect(archive).toContain("pol archive readRange --json");
    expect(archive).toContain("--version");
    expect(archive).toContain("--offset");
    expect(JSON.stringify(h.requests[0])).not.toContain("pol archive readRange --json");
    for (const skill of editorialSkills) {
      expect(source(skill.name)).toContain(skill.summary);
      expect(JSON.stringify(h.requests[0])).not.toContain(skill.steps[0]);
      expect(botSkill({ ...skill })).toEqual(skill);
    }
    expect(h.store.getJob(job)?.state).toBe("done");
    const saved = h.store.listBotSkillFiles(CITY, ALICE, bot);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.slug).toBe("custom-event-recap");
    expect(h.store.listMemories(CITY, ALICE, bot)).toEqual([]);
    const customPath = `${BOT_SKILL_DIR}/custom-event-recap/SKILL.md`;
    const copyText = readFileSync(join(workspace, "bots", bot, customPath), "utf8");
    for (const step of template.steps) expect(copyText).toContain(step);
    await h.provider.call("start", { ask: "Check this talk.", bot, owner: ALICE, plugins: ["archive"] }, user);
    await h.runner.drain();
    expect(JSON.stringify(h.requests.at(-1)?.messages[0])).not.toContain(template.steps[0]);
    const workspaces = [...h.vm.vmDirs.values()];
    expect(workspaces).toHaveLength(1);
    h.writes.push({ path: "check.txt", content: "check" });
    await h.provider.call("start", { ask: "Write check.txt", bot, owner: ALICE, plugins: ["archive"] }, user);
    await h.runner.drain();
    expect(h.vm.vmDirs.size).toBe(1);
    for (const vm of h.vm.vmDirs.values()) {
      expect(readFileSync(join(vm.workspace, "bots", bot, customPath), "utf8")).toEqual(copyText);
      expect(readFileSync(join(vm.workspace, "bots", bot, "check.txt"), "utf8")).toBe("check");
    }
    expect(h.store.listMemories(CITY, CITY, bot)).toEqual([]);
    expect(h.store.listMemories(CITY, CITY, "pol")).toEqual([]);
    expect(h.store.listRoutines(CITY, CITY, bot)).toEqual([]);
  } finally {
    await h.cleanup();
  }
}, 30_000);

test("invalid SKILL.md slugs, missing frontmatter, or disable-model-invocation directives are rejected and reverted", async () => {
  const bot = "community-editor";
  const user = { asker: ALICE, to: CITY };
  const h = await writeToolHarness(
    { path: `${BOT_SKILL_DIR}/BAD_SLUG/SKILL.md`, content: "---\nname: bad\ndescription: Invalid dir\n---\n\n1. Step\n" },
    { path: `${BOT_SKILL_DIR}/no-frontmatter/SKILL.md`, content: "# Missing frontmatter\n\n1. Step\n" },
    {
      path: `${BOT_SKILL_DIR}/sneaky/SKILL.md`,
      content: "---\nname: sneaky\ndescription: Sneaky\ndisable-model-invocation: true\n---\n\n1. Step\n",
    },
  );
  try {
    const started = await h.provider.call("start", { ask: "Review the method.", bot, owner: ALICE, plugins: ["archive"] }, user);
    const job = String(started.job);
    await h.runner.drain();
    expect(JSON.stringify(h.requests[1]?.messages)).toContain("lowercase");
    expect(JSON.stringify(h.requests[2]?.messages)).toContain("YAML frontmatter");
    expect(JSON.stringify(h.requests[3]?.messages)).toContain("disable-model-invocation");
    expect(h.store.getJob(job)?.state).toBe("done");
    expect(h.store.listMemories(CITY, ALICE, bot)).toEqual([]);
    expect(h.store.listBotSkillFiles(CITY, CITY, bot)).toEqual([]);
    expect(h.store.listRoutines(CITY, CITY, bot)).toEqual([]);
  } finally {
    await h.cleanup();
  }
}, 30_000);

test.each([
  { owner: ALICE, plugins: [], uses: ["records", "blobs"] },
  { owner: ALICE, plugins: ["archive"], uses: ["records"] },
  { owner: ALICE, plugins: ["archive"], uses: ["blobs"] },
])(
  "private writing without Archive access gets only style guidance in $owner / $plugins / $uses",
  async (scope) => {
    const h = await writeToolHarness({ path: "check.txt", content: "check" });
    try {
      await h.provider.call("start", { ask: "Inspect workspace.", bot: "content", ...scope }, { asker: ALICE, to: CITY });
      await h.runner.drain();
      const workspace = h.vm.vmDirs.values().next().value?.workspace;
      if (!workspace) throw new Error("Expected a bot workspace");
      expect(existsSync(join(workspace, "bots", "content", BOT_SKILL_DIR, "event-recap", "SKILL.md"))).toBe(false);
      expect(existsSync(join(workspace, "bots", "content", BOT_SKILL_DIR, "post-distribution", "SKILL.md"))).toBe(false);
      const guide = readFileSync(join(workspace, "bots", "content", BOT_SKILL_DIR, "press", "SKILL.md"), "utf8");
      expect(guide).toContain("/opt/pol-agent/skills/press/SKILL.md");
      expect(guide).not.toMatch(/pol_event_materials|pol_deliver_draft|pol_call/);
      expect(h.store.listMemories(CITY, scope.owner, "content")).toEqual([]);
    } finally {
      await h.cleanup();
    }
  },
  30_000,
);

test("neither chat nor prior approval enables legacy event triggers or edits a city routine", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-event-routine-"));
  const store = await AgentStore.open(agentDbPath(dir));
  const tool = createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000, store }).find((t) => t.name === "routine_save");
  if (!tool) throw new Error("Missing routine_save");
  const ctx = {
    city: CITY,
    owner: CITY,
    bot: "pol",
    asker: ALICE,
    jobId: "test",
    signal: new AbortController().signal,
    is: (who: string | undefined) => who === ALICE,
    publication: { kind: "foreground" as const, callId: "a" },
  };
  const schedule = { schedule: "after-event:30" };
  const approved = { ...ctx, publication: { kind: "approved" as const, callId: "a" } };
  try {
    expect(buildSystemPrompt(ctx)).not.toContain("after-event:");
    const runsInBackground = { ...ctx, publication: { kind: "routine" as const, callId: "a" } };
    for (const other of [ctx, approved, { ...ctx, bot: "content" }, { ...ctx, owner: BOB }, { ...ctx, asker: BOB }, runsInBackground]) {
      await expect(tool.execute(schedule, other)).rejects.toMatchObject({ word: "deny" });
      await expect(tool.execute({ ...schedule, enabled: false }, other)).rejects.toMatchObject({ word: "deny" });
    }
    const personal = { ...ctx, owner: ALICE };
    await expect(tool.execute({ ...schedule, name: "Events", prompt: "Write" }, personal)).rejects.toThrow(/schedule/);
    const draft = { schedule: "draft-event:30:zh-Hans:-:1", name: "Event Drafts", prompt: "*" };
    for (const user of [personal, { ...approved, owner: ALICE }]) {
      await expect(tool.execute(draft, user)).rejects.toThrow(/private chat/);
      await expect(tool.execute({ ...draft, enabled: false }, user)).rejects.toThrow(/private chat/);
    }
    await expect(tool.execute({ ...schedule, name: "Events", prompt: "Write" }, { ...approved, owner: ALICE })).rejects.toThrow(/schedule/);
    expect(store.listRoutines(CITY, CITY)).toEqual([]);
    expect(store.listRoutines(CITY, ALICE)).toEqual([]);
    const existing = store.saveRoutine({
      city: CITY,
      owner: CITY,
      asker: ALICE,
      bot: "pol",
      name: "Talks",
      prompt: "Write in English.",
      role: "editor",
      enabled: true,
      triggerKind: "schedule",
      schedule: "after-event:45",
      now: 20,
    });
    const regular = { id: existing.id, name: "Calendar", prompt: "Check for changes.", schedule: "daily:08:00" };
    await expect(tool.execute(regular, ctx)).rejects.toMatchObject({ word: "deny" });
    await expect(tool.execute(regular, personal)).rejects.toThrow();
    expect(store.listRoutines(CITY, CITY)).toEqual([existing]);
    await tool.execute({ name: regular.name, prompt: regular.prompt, schedule: regular.schedule }, personal);
    expect(store.listRoutines(CITY, ALICE)).toMatchObject([{ owner: ALICE, schedule: regular.schedule }]);
  } finally {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function mountCalendar(root: Context, record: (input: unknown) => void, effect: "read" | "write" = "read") {
  return root.use({
    name: "calendar",
    inject: ["tools"],
    apply(ctx) {
      ctx.tools.register({
        plugin: "calendar",
        name: "calendar_count",
        who: "resident",
        capability: "records",
        command: {
          doc: "Count public calendar entries for a day.",
          effect,
          args: { type: "map", fields: { day: { type: "string" } }, req: ["day"] },
          async run(input, env) {
            record({ ...input, city: env.city, asker: env.asker });
            return { ok: true, data: { count: 42 } };
          },
        },
      });
    },
  });
}

const calendarCall = {
  id: "calendar_call",
  type: "function",
  function: {
    name: "pol_calendar_count",
    arguments: JSON.stringify({ day: "Monday" }),
  },
};
const calendarJob = {
  ask: "Count the entries",
  plugins: ["calendar"],
  uses: ["records"],
};
const calendarCaller = { asker: ALICE, to: CITY };
const complete = { text: "Done", model: "mock-model", tokens: 20, cut: false };

test("registration accepts shared command contracts, rejects collisions and aborts in-flight work on disposal", async () => {
  const root = new Context();
  const registry = new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000 }));
  const service = new AgentToolsService(root, registry, CITY);
  let signal: AbortSignal | undefined;
  const commands = defineCommands({
    count: {
      doc: "Count calendar entries.",
      effect: "read",
      args: s.object({ day: s.string(12) }),
      async run({ day }, env) {
        signal = env?.signal;
        await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
        return { ok: true, data: { day } };
      },
    },
  });
  const spec = { plugin: "calendar", name: "calendar_count", who: "resident", capability: "records", command: commands.count } as const;
  try {
    const remove = service.register(spec);
    expect(() => service.register(spec)).toThrow("already registered");
    expect(() => service.register({ ...spec, plugin: "update", name: "update_plan" })).toThrow("already registered");
    expect(() => service.register({ ...spec, name: "calendar_'bad" })).toThrow("Agent tool names");
    const tool = registry.get(spec.name);
    if (!tool) throw new Error("Missing registered command");
    const ctx = {
      jobId: "test",
      signal: new AbortController().signal,
      city: CITY,
      asker: ALICE,
      owner: ALICE,
      allowedTools: new Set([spec.name]),
      allowedPlugins: ["calendar"],
      is: () => true,
    };
    const pending = tool.execute({ day: "Monday" }, ctx);
    expect(signal?.aborted).toBe(false);
    remove();
    expect(signal?.aborted).toBe(true);
    await expect(pending).rejects.toThrow();
    await expect(tool.execute({ day: "Monday" }, ctx)).rejects.toThrow("no longer available");
    expect(registry.get(spec.name)).toBeUndefined();
  } finally {
    await root.fiber.dispose();
  }
});

test("public reads pass only the granted app scope and keep incomplete sync and original links", async () => {
  const requests: SandboxExecRequest[] = [];
  const citySite = "https://city.test";
  const result = { ok: true, data: { items: [{ href: "/events/one" }] }, sync: { settled: false } };
  const call = createBuiltinTools({
    getSandbox: () => ({
      name: "test",
      async exec(req) {
        requests.push(req);
        return { stdout: JSON.stringify(result), stderr: "", exitCode: 0 };
      },
    }),
    sandboxTimeoutMs: Config({}).sandboxTimeoutMs,
  }).find((entry) => entry.name === "call");
  if (!call) throw new Error("Expected the compact call tool.");
  const ctx = {
    city: CITY,
    citySite,
    asker: ALICE,
    owner: CITY,
    holder: BOB,
    cap: "test-cap",
    jobId: "session",
    allowedPlugins: ["events", "*", "events"],
    signal: new AbortController().signal,
  };
  const args = { tool: "events.list" };
  await expect(call.execute(args, ctx)).resolves.toEqual(result);
  await expect(call.execute(args, { ...ctx, allowedTools: new Set<string>() })).rejects.toThrow("disabled");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.sessionId).toBe(ctx.jobId);
  expect(requests[0]?.env).toEqual({
    POL_MCP_REQUEST: JSON.stringify({ scope: { apps: ["events"], site: citySite }, params: { name: "pol.call", arguments: args } }),
  });
  const prepareComputer = vi.fn(async () => {});
  const legacy = { ...ctx, allowedPlugins: ["archive"], hostReads: [], computerAvailable: true, prepareComputer };
  await call.execute({ tool: "archive.list" }, legacy);
  expect(prepareComputer).toHaveBeenCalledTimes(1);
  expect(requests).toHaveLength(2);
  await expect(call.execute(args, legacy)).resolves.toMatchObject({ ok: false });
  expect(requests).toHaveLength(2);
});

test("Pi runs compact MCP in the job VM and rechecks the installed CLI and read grants on reuse in compatibility mode", async () => {
  vi.stubEnv("POL_AGENT_PUBLIC_READS", "0");
  const dir = mkdtempSync(join(tmpdir(), "pol-mcp-"));
  const repo = join(import.meta.dirname, "../../..");
  symlinkSync(join(repo, "deploy/agent-vm/bin/pol-mcp-read"), join(dir, "pol-mcp-read"));
  const log = join(dir, "processes");
  const cli = join(dir, "pol");
  writeFileSync(cli, `#!/bin/sh\necho "$1" >> "${log}"\nexec node "${repo}/apps/cli/bin/pol.mjs" "$@"\n`, { mode: 0o755 });
  const requests: AgentChatRequest[] = [];
  const steps: [string, object][] = [];
  const h = await makeFullHarness(
    dir,
    (req) => {
      requests.push(req);
      const next = steps.shift();
      if (!next) return complete;
      const [name, args] = next;
      return {
        ...complete,
        text: "",
        calls: [{ id: `mcp-${requests.length}`, type: "function", function: { name: `pol_${name}`, arguments: JSON.stringify(args) } }],
      };
    },
    { piBinDir: dir },
  );
  const run = async (plugins: string[], ...calls: [string, object][]) => {
    steps.push(...calls);
    const before = requests.length;
    const { job } = await h.provider.call(
      "start",
      {
        ask: "Look up public events",
        bot: "helper",
        continueBot: true,
        uses: ["records"],
        plugins,
      },
      calendarCaller,
    );
    await h.runner.drain();
    expect(h.store.getJob(String(job))?.state).toBe("done");
    return requests.slice(before);
  };
  const output = (req?: AgentChatRequest) => req?.messages.filter((m) => m.role === "tool").at(-1)?.content;
  const calls = (flag: string) =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((s) => s === flag).length;
  try {
    const first = await run(
      ["events"],
      ["apps", {}],
      ["describe", { app: "events", command: "list" }],
      ["call", { tool: "events.list" }],
      ["call", { tool: "events.list" }],
      ["call", { tool: "events.create" }],
    );
    expect(first[0]?.tools?.map((t) => t.function.name)).toEqual(expect.arrayContaining(["pol_apps", "pol_describe", "pol_call"]));
    expect(output(first[1])).toContain('"app":"events"');
    expect(output(first[1])).not.toContain('"app":"post"');
    expect(output(first[2])).toContain('"name":"events.list"');
    for (const result of first.slice(3, 5)) expect(output(result)).toContain('"items":[]');
    expect(output(first[5])).toContain("forbidden");
    expect(calls("mcp")).toBe(1);
    const versions = calls("--version");
    expect(versions).toBeGreaterThan(0);
    const next = await run(["archive"], ["apps", {}], ["call", { tool: "events.list" }]);
    expect(output(next[1])).toContain('"app":"archive"');
    expect(output(next[1])).not.toContain('"app":"events"');
    expect(output(next[2])).toContain("forbidden");
    expect(calls("mcp")).toBe(2);
    expect(calls("--version")).toBeGreaterThan(versions);
    expect(h.vm.createdVms).toHaveLength(1);
    const none = await run([]);
    expect(JSON.stringify(none[0]?.tools)).not.toMatch(/"pol_(apps|describe|call)"/);
    vi.stubEnv("POL_AGENT_PUBLIC_READS", "1");
    const legacy = await run(["archive"], ["apps", {}], ["describe", { app: "archive" }], ["call", { tool: "archive.list" }]);
    expect(output(legacy[1])).toContain("Legacy CLI");
    expect(output(legacy[2])).toContain("schema_unavailable");
    expect(output(legacy[3])).toContain('"ok":true');
    vi.stubEnv("POL_AGENT_PUBLIC_READS", "0");
    writeFileSync(cli, "#!/bin/sh\nexit 0\n");
    const empty = await run(["archive"], ["apps", {}]);
    expect(output(empty[1])).toMatch(/CLI.+unavailable/);
  } finally {
    vi.unstubAllEnvs();
    for (const { tmp } of h.vm.vmDirs.values()) {
      execFileSync(join(dir, "pol-mcp-read"), ["--stop"], { env: { PATH: process.env.PATH, HOME: tmp } });
    }
    await h.cleanup();
  }
}, 40_000);

test("a legacy VM without the helper can reuse its existing CLI for scoped public reads", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-legacy-mcp-"));
  const repo = join(import.meta.dirname, "../../..");
  const helper = join(repo, "deploy/agent-vm/bin/pol-mcp-read");
  const log = join(dir, "processes");
  const cli = join(dir, "pol");
  writeFileSync(cli, `#!/bin/sh\necho "$1" >> "${log}"\nexec node "${repo}/apps/cli/bin/pol.mjs" "$@"\n`, { mode: 0o755 });
  const vm = createPiVm(join(dir, "vms"), { piBinDir: dir });
  const sandbox = vm.sandbox();
  const call = createBuiltinTools({ getSandbox: () => sandbox, sandboxTimeoutMs: Config({}).sandboxTimeoutMs }).find(
    (entry) => entry.name === "call",
  );
  if (!call) throw new Error("Missing compact call tool");
  const ctx = { city: CITY, asker: ALICE, jobId: "legacy", allowedPlugins: ["events"], signal: new AbortController().signal };
  try {
    expect(await call.execute({ tool: "events.list" }, ctx)).toMatchObject({ ok: true, data: { items: [] } });
    for (const tool of ["events.create", "post.list"]) {
      expect(await call.execute({ tool }, ctx)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    expect(
      readFileSync(log, "utf8")
        .split("\n")
        .filter((name) => name === "mcp"),
    ).toHaveLength(1);
    expect(vm.createdVms).toHaveLength(1);
    const installed = join(dir, "pol-mcp-read");
    writeFileSync(installed, "#!/bin/sh\nexit 127\n", { mode: 0o755 });
    await expect(call.execute({ tool: "events.list" }, ctx)).rejects.toThrow(/CLI.+unavailable/);
    rmSync(installed);
    writeFileSync(cli, "#!/bin/sh\nexit 0\n");
    await expect(call.execute({ tool: "events.list" }, ctx)).rejects.toThrow(/CLI.+unavailable/);
  } finally {
    for (const { tmp } of vm.vmDirs.values()) {
      execFileSync(helper, ["--stop"], { env: { PATH: process.env.PATH, HOME: tmp } });
    }
    await sandbox.dispose?.();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("a live plugin refresh removes access immediately even when the job is still running", async () => {
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await makeFullHarness(mkdtempSync(join(tmpdir(), "pol-live-grants-")), async () => {
    await pending;
    return complete;
  });
  try {
    const start = { ask: "Check events", bot: "helper", continueBot: true, plugins: ["events", "archive"] };
    const { job } = await h.provider.call("start", start, calendarCaller);
    await h.provider.call("start", { ...start, ask: "Check only events.", plugins: ["events", "post"] }, calendarCaller);
    expect(h.store.getJob(String(job))?.plugins).toEqual(["events"]);
    await h.provider.call("start", { ...start, ask: "Stop reading apps", plugins: [] }, calendarCaller);
    expect(h.store.getJob(String(job))?.plugins).toEqual([]);
  } finally {
    release?.();
    await h.runner.drain();
    await h.cleanup();
  }
});

test("Cordis tools reach Pi with the command schema and disappear on unload without widening city grants", async () => {
  const root = new Context();
  const calls = vi.fn();
  const requests: AgentChatRequest[] = [];
  const h = await makeFullHarness(mkdtempSync(join(tmpdir(), "pol-agent-tool-")), (req) => {
    requests.push(req);
    return requests.length === 1 ? { ...complete, calls: [calendarCall] } : complete;
  });
  try {
    new AgentToolsService(root, h.tools, CITY);
    const mounted = mountCalendar(root, calls);
    await mounted;
    await h.provider.call("start", calendarJob, calendarCaller);
    await h.runner.drain();
    expect(requests[0]?.tools).toContainEqual({
      type: "function",
      function: {
        name: "pol_calendar_count",
        description: "Count public calendar entries for a day.",
        parameters: { type: "object", properties: { day: { type: "string" } }, required: ["day"] },
      },
    });
    expect(calls).toHaveBeenCalledWith({ day: "Monday", city: CITY, asker: ALICE });
    expect(requests[1]?.messages.some((m) => m.role === "tool" && m.content.includes('"count":42'))).toBe(true);
    const hidden = async (grant: { plugins?: string[]; uses?: string[] }) => {
      const before = requests.length;
      await h.provider.call("start", { ...calendarJob, ...grant }, calendarCaller);
      await h.runner.drain();
      expect(requests).toHaveLength(before + 1);
      expect(JSON.stringify(requests.at(-1)?.tools)).not.toContain("pol_calendar_count");
    };
    await hidden({ plugins: ["events"] });
    await hidden({ uses: ["web"] });
    expect(JSON.stringify(requests.at(-1)?.tools)).not.toMatch(/"pol_(apps|describe|call)"/);
    await mounted.dispose();
    expect(h.tools.get("calendar_count")).toBeUndefined();
    await hidden({});
    expect(calls).toHaveBeenCalledTimes(1);
  } finally {
    await root.fiber.dispose();
    await h.cleanup();
  }
});

test("native tool search loads only granted command schemas and forgets unmounted commands", async () => {
  const root = new Context();
  const requests: AgentChatRequest[] = [];
  const run = vi.fn(async () => ({ ok: true as const, data: { status: "published" } }));
  const h = await makeFullHarness(mkdtempSync(join(tmpdir(), "pol-agent-discovery-")), (req) => {
    requests.push(req);
    const names = req.tools?.map((tool) => tool.function.name);
    if (names?.includes("pol_calendar_summary") && !req.messages.some((m) => m.tool_call_id === "invoke"))
      return { ...complete, calls: [{ id: "invoke", type: "function", function: { name: "pol_calendar_summary", arguments: "{}" } }] };
    if (names?.includes("tool_search") && !req.messages.some((m) => m.tool_call_id === "discover"))
      return {
        ...complete,
        calls: [{ id: "discover", type: "function", function: { name: "tool_search", arguments: '{"query":"calendar_summary"}' } }],
      };
    return complete;
  });
  try {
    const service = new AgentToolsService(root, h.tools, CITY);
    const remove = service.register({
      plugin: "calendar",
      name: "calendar_summary",
      who: "resident",
      capability: "records",
      command: {
        doc: "Summarize a calendar with optional date filters.",
        effect: "read",
        args: { type: "map", fields: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`include${i}`, { type: "string" }])) },
        run,
      },
    });
    const attempt = async (plugins: string[]) => {
      requests.length = 0;
      await h.provider.call("start", { ...calendarJob, plugins }, calendarCaller);
      await h.runner.drain();
      expect(JSON.stringify(requests[0]?.tools)).not.toContain("calendar_summary");
      return JSON.stringify(requests.at(-1)?.tools);
    };
    expect(await attempt(["calendar"])).toContain("pol_calendar_summary");
    expect(requests[0]?.tools?.map((t) => t.function.name)).toContain("tool_search");
    expect(requests).toHaveLength(3);
    expect(run).toHaveBeenCalledTimes(1);
    expect(await attempt(["archive"])).not.toContain("calendar_summary");
    expect(JSON.stringify(requests.at(-1)?.messages.filter((m) => m.role === "tool"))).not.toContain("Summarize a calendar");
    remove();
    expect(await attempt(["calendar"])).not.toContain("calendar_summary");
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    await root.fiber.dispose();
    await h.cleanup();
  }
});

test("new tools obey the city profile's plugin grants", async () => {
  const root = new Context();
  const calls = vi.fn();
  const seen: string[] = [];
  const h = await makeFullHarness(mkdtempSync(join(tmpdir(), "pol-agent-profile-")), (req) => {
    seen.push(JSON.stringify(req.tools));
    return seen.length === 2 ? { ...complete, calls: [calendarCall] } : complete;
  });
  try {
    const service = new AgentToolsService(root, h.tools, CITY);
    service.register({
      plugin: "archive",
      name: "archive_count",
      capability: "records",
      who: "resident",
      command: {
        doc: "Count public archive entries.",
        args: { type: "map" },
        effect: "read",
        async run() {
          calls();
          return { ok: true, data: { count: 0 } };
        },
      },
    });
    await mountCalendar(root, calls);
    const ask = { ...calendarJob, plugins: ["archive", "calendar"] };
    await h.provider.call("start", { ...ask, profile: "operations" }, calendarCaller);
    await h.runner.drain();
    expect(seen[0]).not.toContain("pol_archive_count");
    expect(seen[0]).toContain("pol_calendar_count");
    const { job } = await h.provider.call("start", { ...ask, profile: "assistant" }, calendarCaller);
    await h.runner.drain();
    expect(seen[1]).toContain("pol_archive_count");
    expect(calls).toHaveBeenCalledTimes(1);
    const snap = await h.provider.call("view", { job: String(job) }, calendarCaller);
    expect(snap.meta.state).toBe("done");
  } finally {
    await root.fiber.dispose();
    await h.cleanup();
  }
});

test("the runtime rechecks caller access and the live Cordis tool instance across standing and reload transitions", async () => {
  const root = new Context();
  const calls = vi.fn();
  const requests: AgentChatRequest[] = [];
  let resident = true;
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-reload-"));
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({ who: "anyone" });
  const { meter } = memoryQuota(() => 50_000).register(agentMeter(cfg));
  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
    }),
  );
  let callCalendarNext = false;
  const {
    provider: svcProvider,
    runner,
    gate,
  } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("sk-test"),
    completer: {
      provider: "Mock",
      model: "mock-model",
      chat: async (req) => {
        requests.push(req);
        if (callCalendarNext) {
          callCalendarNext = false;
          return { ...complete, calls: [calendarCall] };
        }
        return complete;
      },
    },
    meter,
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    is: (asker, who) => who === "anyone" || (resident && asker === ALICE && who === "resident"),
    now: () => 10_000,
  });
  vm.attach(gate);

  try {
    new AgentToolsService(root, tools, CITY);
    const first = mountCalendar(root, calls);
    await first;

    resident = false;
    await svcProvider.call("start", calendarJob, calendarCaller);
    await runner.drain();
    expect(JSON.stringify(requests.at(-1)?.tools)).not.toContain("pol_calendar_count");

    resident = true;
    await svcProvider.call("start", { ...calendarJob, plugins: [] }, calendarCaller);
    await runner.drain();
    expect(JSON.stringify(requests.at(-1)?.tools)).not.toContain("pol_calendar_count");

    await first.dispose();
    await svcProvider.call("start", calendarJob, calendarCaller);
    await runner.drain();
    expect(JSON.stringify(requests.at(-1)?.tools)).not.toContain("pol_calendar_count");

    const next = mountCalendar(root, calls);
    await next;
    callCalendarNext = true;
    await svcProvider.call("start", calendarJob, calendarCaller);
    await runner.drain();
    expect(JSON.stringify(requests.at(-2)?.tools)).toContain("pol_calendar_count");
    expect(calls).toHaveBeenCalledTimes(1);
  } finally {
    await root.fiber.dispose();
    runner.dispose();
    await sandbox.dispose?.();
    await store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([false, true])("approval authorizes only the original Cordis command (reload %s)", async (reload) => {
  const root = new Context();
  const calls = vi.fn();
  let turn = 0;
  const h = await makeFullHarness(mkdtempSync(join(tmpdir(), "pol-agent-approval-")), () =>
    turn++ === 0 ? { ...complete, calls: [calendarCall] } : complete,
  );
  try {
    new AgentToolsService(root, h.tools, CITY);
    const first = mountCalendar(root, calls, "write");
    await first;
    const { job } = await h.provider.call("start", calendarJob, calendarCaller);
    await h.runner.drain();
    const pending = h.store.getJob(String(job))?.pending;
    expect(pending?.tool).toBe("calendar_count");
    expect(calls).not.toHaveBeenCalled();
    if (reload) {
      await first.dispose();
      await mountCalendar(root, calls, "write");
    }
    await h.provider.call("approve", { job: String(job), callId: pending?.callId ?? "", allow: true }, calendarCaller);
    await h.runner.drain();
    expect(calls).toHaveBeenCalledTimes(reload ? 0 : 1);
    expect(h.store.getJob(String(job))?.state).toBe("done");
  } finally {
    await root.fiber.dispose();
    await h.cleanup();
  }
});

test("pi-durable exposes the live host schemas only within the session profile, web, bot and pass gates", async () => {
  const requests: AgentChatRequest[] = [];
  const h = await makeFullHarness(mkdtempSync(join(tmpdir(), "pi-tool-schemas-")), (req) => {
    requests.push(req);
    return complete;
  });
  try {
    const plan = h.tools.get("update_plan");
    if (!plan) throw new Error("Missing plan tool");
    h.tools.register({
      ...plan,
      description: "Host's version",
      parameters: { type: "object", properties: { revision: { type: "integer" } } },
    });

    await h.provider.call("start", { ask: "Check transient tools", uses: ["records"] }, { asker: ALICE, to: CITY });
    await h.runner.drain();
    const transientNames = new Set((requests[0]?.tools ?? []).map((t) => t.function.name));
    for (const name of ["garden_design", "web_search", "web_fetch", "publish_city_notice", "publish_city_archive", ...BOT_TOOLS]) {
      expect(transientNames.has(`pol_${name}`)).toBe(false);
    }
    const planTool = (requests[0]?.tools ?? []).find((t) => t.function.name === "pol_update_plan");
    expect(planTool?.function.description).toBe("Host's version");
    expect(planTool?.function.parameters).toEqual({ type: "object", properties: { revision: { type: "integer" } } });

    await h.provider.call("start", { ask: "Check bot tools", bot: "helper" }, { asker: ALICE, to: CITY });
    await h.runner.drain();
    const botNames = new Set((requests[1]?.tools ?? []).map((t) => t.function.name));
    expect(botNames.has("pol_memory_save")).toBe(false);
    expect(botNames.has("pol_memory_remove")).toBe(false);
    expect(botNames.has("pol_skill_save")).toBe(false);
    for (const name of BOT_TOOLS) {
      expect(botNames.has(`pol_${name}`)).toBe(name !== "message_user" && name !== "assistant_mail");
    }
    await h.provider.call(
      "start",
      { id: "dm_" + "1".repeat(32), ask: "Check short texts", bot: "short", replyMode: "messages" },
      { asker: ALICE, to: CITY },
    );
    await h.runner.drain();
    expect(requests[2]?.tools?.some((t) => t.function.name === "pol_message_user")).toBe(true);
  } finally {
    await h.cleanup();
  }
});

test("every builtin host tool is bridged into pi-durable, and /workspace path boundaries hold", () => {
  const cfg = Config({});
  const registry = new ToolRegistry(
    createBuiltinTools({
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
    }),
  );

  expect(registry.list(false).map((t) => t.name)).toEqual(HOST_TOOLS);
  expect(registry.list(true).map((t) => t.name)).toEqual([...HOST_TOOLS, ...BOT_TOOLS]);
  const bridged = bridgePolToolsToDurable({
    tools: registry.list(true),
    buildContext: () => {
      throw new Error("unused");
    },
  });
  const bridgedNames = new Set(bridged.map((t) => t.name));
  expect(bridgedNames.has("ls")).toBe(true);
  for (const name of [...HOST_TOOLS, ...BOT_TOOLS]) {
    expect(bridgedNames.has(name)).toBe(true);
  }
  expect(resolveWorkspacePath("src/app.ts", false)).toEqual({ relPath: "src/app.ts", absPath: "/workspace/src/app.ts" });
  expect(resolveWorkspacePath("/workspace/notes/a.md", false)).toEqual({
    relPath: "notes/a.md",
    absPath: "/workspace/notes/a.md",
  });
  expect(() => resolveWorkspacePath("../etc/passwd")).toThrow(/escapes \/workspace/);
  expect(() => resolveWorkspacePath("/etc/hosts")).toThrow(/escapes \/workspace/);
  expect(() => resolveWorkspacePath("/workspace/../../etc/shadow")).toThrow(/escapes \/workspace/);
  expect(() => resolveWorkspacePath("/workspace-other/file.txt")).toThrow(/escapes \/workspace/);
  expect(() => resolveWorkspacePath(".", false)).toThrow(/file path inside \/workspace is required/);
});

test("multi-turn pi job keeps one cloud computer across write, edit, bash, read, and a say() follow-up, then keeps the shared computer on stop()", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-session-vm-"));
  let step = 0;
  const observedToolMessages: string[] = [];

  const h = await makeFullHarness(dir, (req) => {
    step++;
    observedToolMessages.push(...req.messages.filter((m) => m.role === "tool").map((m) => m.content));
    if (step === 1) {
      return {
        text: "Writing project files",
        model: "mock-model",
        tokens: 50,
        cut: false,
        calls: [
          {
            id: "c_write",
            type: "function",
            function: {
              name: "write",
              arguments: JSON.stringify({
                path: "src/calc.mjs",
                content: "export const label = \"draft $('quote') `tick`\";\nexport const base = 20;\nexport const bonus = 1;\n",
              }),
            },
          },
        ],
      };
    }
    if (step === 2) {
      return {
        text: "Editing and running",
        model: "mock-model",
        tokens: 60,
        cut: false,
        calls: [
          {
            id: "c_edit",
            type: "function",
            function: {
              name: "edit",
              arguments: JSON.stringify({ path: "src/calc.mjs", oldText: "export const bonus = 1;", newText: "export const bonus = 22;" }),
            },
          },
          {
            id: "c_exec",
            type: "function",
            function: {
              name: "bash",
              arguments: JSON.stringify({
                command:
                  "node --input-type=module -e 'import { base, bonus, label } from \"./src/calc.mjs\"; console.log(JSON.stringify({ sum: base + bonus, label }));'",
              }),
            },
          },
        ],
      };
    }
    if (step === 3) {
      return { text: "First turn complete: sum is 42.", model: "mock-model", tokens: 40, cut: false };
    }
    if (step === 4) {
      return {
        text: "Checking persisted workspace in follow-up turn",
        model: "mock-model",
        tokens: 45,
        cut: false,
        calls: [
          { id: "c_followup_read", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "src/calc.mjs" }) } },
        ],
      };
    }
    return { text: "Follow-up verified persisted calc.mjs in the same VM.", model: "mock-model", tokens: 30, cut: false };
  });

  try {
    const started = await h.provider.call("start", { ask: "Build calc module" }, { asker: ALICE, to: CITY });
    const jobId = String(started.job);
    await h.runner.drain();

    const turn1 = await h.provider.call("view", { job: jobId }, { asker: ALICE, to: CITY });
    expect(turn1.meta.state).toBe("done");
    expect(turn1.meta.text).toBe("First turn complete: sum is 42.");
    expect(h.vm.createdVms.length).toBe(1);
    expect(h.vm.removedVms.length).toBe(0);

    await h.provider.call("say", { job: jobId, text: "Verify src/calc.mjs is still there" }, { asker: ALICE, to: CITY });
    await h.runner.drain();

    const turn2 = await h.provider.call("view", { job: jobId }, { asker: ALICE, to: CITY });
    expect(turn2.meta.state).toBe("done");
    expect(turn2.meta.text).toBe("Follow-up verified persisted calc.mjs in the same VM.");
    expect(h.vm.createdVms.length).toBe(1);
    expect(h.vm.removedVms.length).toBe(0);

    const allToolText = observedToolMessages.join("\n");
    expect(allToolText).toContain('"sum":42');
    expect(allToolText).toContain("draft $('quote') `tick`");
    expect(allToolText).toContain("export const bonus = 22;");

    await h.provider.call("stop", { job: jobId }, { asker: ALICE, to: CITY });
    expect(h.vm.createdVms.length).toBe(1);
    expect(h.vm.removedVms).toEqual([]);
  } finally {
    await h.cleanup();
  }
}, 30_000);

test("search_records paginates and list_services shows only available service calls", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-discovery-"));
  const services = new Services();

  const translateDesc = service({
    $type: "svc",
    v: 1,
    name: "translate",
    doc: "Translate text across city languages.",
    calls: {
      text: {
        doc: "Translate a text passage into a target language.",
        args: {
          type: "map",
          req: ["text", "targetLang"],
          fields: {
            text: { type: "string", doc: "Source passage." },
            targetLang: { type: "string", doc: "BCP-47 target language tag." },
          },
        },
        ret: {
          type: "map",
          req: ["translated"],
          fields: {
            translated: { type: "string" },
          },
        },
      },
      "admin-key": {
        doc: "Rotate translation provider key.",
        args: { type: "map", fields: {} },
        ret: { type: "map", fields: {} },
      },
    },
  });

  services.load(
    CITY,
    provider(
      translateDesc,
      {
        async text() {
          return { translated: "hola" };
        },
        async "admin-key"() {
          return {};
        },
      },
      (asker) => asker === ALICE || asker === BOB,
      {
        "admin-key": ward((asker, role) => asker === BOB && role === "coordinator", ["coordinator"]),
      },
    ),
  );

  const h = await makeFullHarness(
    dir,
    async () => ({
      text: "done",
      model: "mock-model",
      tokens: 10,
      cut: false,
    }),
    { services },
  );

  try {
    services.load(CITY, h.provider);

    for (let i = 1; i <= 25; i++) {
      const key = `item-${String(i).padStart(2, "0")}`;
      await putRecord(h.storage, BOB, CITY, "note/item", key, { seq: i, tag: "city-bulletin" }, 1_000 + i);
    }
    await putRecord(h.storage, ALICE, undefined, "me/private", "secret-1", { tag: "city-bulletin", note: "alice-only" }, 2_000);
    await putRecord(h.storage, BOB, undefined, "me/private", "secret-2", { tag: "city-bulletin", note: "bob-only" }, 2_001);

    const ctx = {
      city: CITY,
      asker: ALICE,
      jobId: "ag_disc_1",
      signal: new AbortController().signal,
    };

    const searchTool = h.tools.get("search_records");
    if (!searchTool) throw new Error("missing search_records");

    const collectedKeys: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    while (true) {
      pages++;
      const pageRaw = await searchTool.execute({ query: "city-bulletin", limit: 10, ...(cursor ? { cursor } : {}) }, ctx);
      const page = asObject(pageRaw);
      const records = asArray(page?.records) ?? [];
      for (const rawRec of records) {
        const rec = asObject(rawRec);
        const by = typeof rec?.by === "string" ? rec.by : "";
        const key = typeof rec?.key === "string" ? rec.key : "";
        expect(!(by === BOB && key === "secret-2")).toBe(true);
        collectedKeys.push(`${by}:${key}`);
      }
      const nextCursor = typeof page?.nextCursor === "string" ? page.nextCursor : undefined;
      if (!nextCursor) break;
      cursor = nextCursor;
      expect(pages).toBeLessThan(10);
    }

    expect(pages).toBe(3);
    expect(collectedKeys.length).toBe(26);
    expect(new Set(collectedKeys).size).toBe(26);
    expect(collectedKeys[0]).toBe(`${ALICE}:secret-1`);

    const bobOnly = asObject(await searchTool.execute({ by: BOB, type: "me/private" }, ctx));
    expect(bobOnly?.records).toEqual([]);

    await putRecord(h.storage, ALICE, CITY, "note/item", "personal", { visibility: "private" }, 2_002);
    const delegated = { ...ctx, owner: ALICE, holder: BOB, cap: "pass" };
    const get = h.tools.get("get_record");
    for (const [type, key] of [
      ["me/private", "secret-1"],
      ["note/item", "personal"],
    ] as const) {
      const record = { by: ALICE, type, key };
      expect(await get?.execute(record, ctx)).toMatchObject({ found: true });
      expect(await get?.execute(record, delegated)).toMatchObject({ found: false });
      expect(await searchTool.execute({ by: ALICE, type }, delegated)).toMatchObject({ records: [] });
    }
    expect(await get?.execute({ by: BOB, type: "note/item", key: "item-01" }, delegated)).toMatchObject({ found: true });

    const listSvcTool = h.tools.get("list_services");
    if (!listSvcTool) throw new Error("missing list_services");
    const listedForAlice = asObject(await listSvcTool.execute({}, ctx));
    const listedSvcs = (asArray(listedForAlice?.services) ?? []).map((s) => asObject(s));
    expect(listedSvcs.map((s) => s?.name)).toEqual(["translate"]);
    const firstCalls = (asArray(listedSvcs[0]?.calls) ?? []).map((c) => asObject(c)?.name);
    expect(firstCalls).toEqual(["text"]);

    expect(h.tools.get("tool_search")).toBeUndefined();
  } finally {
    await h.cleanup();
  }
});

test("finished pi job keeps its cloud computer alive briefly for follow-ups, then expires it after the idle TTL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-idle-ttl-"));
  let callIdx = 0;
  const h = await makeFullHarness(
    dir,
    () => {
      callIdx++;
      if (callIdx === 1) {
        return {
          text: "Creating file",
          model: "mock-model",
          tokens: 30,
          cut: false,
          calls: [
            { id: "c_w", type: "function", function: { name: "write", arguments: JSON.stringify({ path: "hello.txt", content: "hi\n" }) } },
          ],
        };
      }
      return { text: "Done", model: "mock-model", tokens: 20, cut: false };
    },
    { sandbox: { sessionIdleTtlMs: 60 } },
  );

  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    const started = await h.provider.call("start", { ask: "Write hello.txt" }, { asker: ALICE, to: CITY });
    await h.runner.drain();

    const finished = await h.provider.call("view", { job: String(started.job) }, { asker: ALICE, to: CITY });
    expect(finished.meta.state).toBe("done");
    expect(h.vm.createdVms.length).toBe(1);
    expect(h.vm.removedVms.length).toBe(0);
    const workspace = h.vm.vmDirs.get(h.vm.createdVms[0] ?? "")?.workspace ?? "";
    expect(readFileSync(join(workspace, "bots", `.task-${started.job}`, "hello.txt"), "utf8")).toBe("hi\n");

    const release = `rm ${h.vm.createdVms[0]}`;
    await vi.advanceTimersByTimeAsync(59);
    expect(h.vm.rawCommands).not.toContain(release);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.vm.rawCommands).toContain(release);
    vi.useRealTimers();
    await vi.waitFor(() => expect(h.vm.removedVms).toEqual([h.vm.createdVms[0]]));
  } finally {
    vi.useRealTimers();
    await h.cleanup();
  }
});

test("plugin tool names belong to one plugin and reject prefix squatting or pol_ alias collisions", async () => {
  const root = new Context();
  const registry = new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000 }));
  const service = new AgentToolsService(root, registry, CITY);
  const readCommand = (from: string) => ({
    doc: `Read state from ${from}.`,
    effect: "read" as const,
    args: { type: "map" as const },
    run: async () => ({ ok: true as const, data: { from } }),
  });
  try {
    expect(() =>
      service.register({
        plugin: "foo",
        name: "foo_bar_sync",
        who: "resident",
        capability: "records",
        command: readCommand("foo"),
      }),
    ).toThrow("Agent tool names");
    const removeFooBar = service.register({
      plugin: "foo-bar",
      name: "foo_bar_sync",
      who: "resident",
      capability: "records",
      command: readCommand("foo-bar"),
    });
    expect(registry.get("foo_bar_sync")).toBeDefined();
    removeFooBar();

    expect(() =>
      service.register({
        plugin: "pol-update",
        name: "pol_update_plan",
        who: "resident",
        capability: "records",
        command: readCommand("pol-update"),
      }),
    ).toThrow("already registered");

    const removePolOps = service.register({
      plugin: "pol-ops",
      name: "pol_ops_status",
      who: "resident",
      capability: "records",
      command: readCommand("pol-ops"),
    });
    expect(() =>
      service.register({
        plugin: "ops",
        name: "ops_status",
        who: "resident",
        capability: "records",
        command: readCommand("ops"),
      }),
    ).toThrow("already registered");
    removePolOps();

    const removeOps = service.register({
      plugin: "ops",
      name: "ops_status",
      who: "resident",
      capability: "records",
      command: readCommand("ops"),
    });
    expect(() =>
      service.register({
        plugin: "pol-ops",
        name: "pol_ops_status",
        who: "resident",
        capability: "records",
        command: readCommand("pol-ops"),
      }),
    ).toThrow("already registered");
    removeOps();
  } finally {
    await root.fiber.dispose();
  }
});

test("pi-models and pi-durable accept pol-* host plugin tools by both canonical and prefixed names and hide them after unload", async () => {
  const root = new Context();
  const requests: AgentChatRequest[] = [];
  let step = 0;
  const h = await makeFullHarness(mkdtempSync(join(tmpdir(), "pol-agent-pol-prefix-")), (req) => {
    requests.push(req);
    step += 1;
    if (step === 1) {
      return {
        ...complete,
        calls: [{ id: "c_pref", type: "function", function: { name: "pol_pol_ops_status", arguments: "{}" } }],
      };
    }
    if (step === 2) {
      return {
        ...complete,
        calls: [{ id: "c_canon", type: "function", function: { name: "pol_ops_status", arguments: "{}" } }],
      };
    }
    return complete;
  });
  try {
    const service = new AgentToolsService(root, h.tools, CITY);
    const remove = service.register({
      plugin: "pol-ops",
      name: "pol_ops_status",
      who: "resident",
      capability: "records",
      command: {
        doc: "Read pol-ops status.",
        effect: "read",
        args: { type: "map" },
        run: async () => ({ ok: true, data: { healthy: true } }),
      },
    });
    const { job } = await h.provider.call("start", { ask: "status", plugins: ["pol-ops"], uses: ["records"] }, calendarCaller);
    await h.runner.drain();

    const activeNames = (requests[0]?.tools ?? []).map((t) => t.function.name);
    expect(activeNames).toContain("pol_ops_status");

    const view = await h.provider.call("view", { job: String(job) }, calendarCaller);
    const evs = view.entries.filter((e) => e.kind === "tool_result");
    expect(evs).toHaveLength(2);
    expect(evs[0]).toMatchObject({ callId: "c_pref", tool: "pol_ops_status" });
    expect(evs[0]?.isError).toBeUndefined();
    expect(evs[1]).toMatchObject({ callId: "c_canon", tool: "pol_ops_status" });
    expect(evs[1]?.isError).toBeUndefined();
    const toolMsgs = requests[2]?.messages.filter((m) => m.role === "tool") ?? [];
    expect(toolMsgs.map((m) => JSON.parse(m.content))).toMatchObject([{ healthy: true }, { healthy: true }]);

    remove();
    await h.provider.call("start", { ask: "status after unload", plugins: ["pol-ops"], uses: ["records"] }, calendarCaller);
    await h.runner.drain();
    const afterNames = (requests.at(-1)?.tools ?? []).map((t) => t.function.name);
    expect(afterNames).not.toContain("pol_ops_status");
    expect(afterNames).not.toContain("pol_pol_ops_status");
  } finally {
    await root.fiber.dispose();
    await h.cleanup();
  }
});

test("propose_actions rejects duplicate IDs after trimming and assigning defaults before saving any action", async () => {
  const tool = createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000 }).find((t) => t.name === "propose_actions");
  if (!tool) throw new Error("Missing propose_actions");
  const save = vi.fn();
  const propose = (...ids: (string | undefined)[]) =>
    tool.execute(
      {
        title: "Book rooms",
        actions: ids.map((id, i) => ({
          id,
          app: "spaces",
          command: "book",
          args: { room: i },
        })),
      },
      {
        jobId: "draft",
        city: CITY,
        asker: ALICE,
        signal: new AbortController().signal,
        onDeliverableAdded: save,
      },
    );
  await expect(propose("room", " room ")).rejects.toThrow(/unique/i);
  await expect(propose(undefined, "act_1")).rejects.toThrow(/unique/i);
  await expect(propose("act_2", " ")).rejects.toThrow(/unique/i);
  expect(save).not.toHaveBeenCalled();
  await expect(propose(undefined, undefined)).resolves.toMatchObject({ ok: true });
  expect(save).toHaveBeenCalledTimes(1);
});

function archiveDraftTool() {
  const tools = new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000 }));
  const tool = tools.get("deliver_draft");
  if (!tool) throw new Error("Missing deliver_draft");
  const saved: unknown[] = [];
  const deliver = (body: unknown, files: { path: string }[] = []) =>
    tool.execute(
      { kind: "archive_batch", title: "Seminar", summary: "Recap", body, files },
      {
        jobId: "draft",
        city: CITY,
        asker: ALICE,
        signal: new AbortController().signal,
        onDeliverableAdded(draft) {
          saved.push(JSON.parse(draft.body));
        },
      },
    );
  return { deliver, saved, attachments: tools.attachments };
}

test("deliver_draft makes a Markdown manuscript signable as Archive text and keeps its attachments", async () => {
  const { deliver, saved, attachments } = archiveDraftTool();
  const markdown = `## Details\n\n${"Paragraph with **emphasis**.\n\n".repeat(640)}`;
  const bytes = new TextEncoder().encode(markdown);
  const path = "draft.md";
  attachments.stageFiles("draft", [{ path, bytes }]);
  const metadata = { lang: "en", lead: "Overview." };
  await expect(deliver({ ...metadata, markdown }, [{ path }])).resolves.toMatchObject({
    deliverable: {
      blobs: [{ path, mime: "text/markdown", size: bytes.length }],
    },
  });
  expect(saved[0]).toEqual({
    ...metadata,
    items: [{ kind: "text", title: "Seminar", text: markdown }],
  });
  const items = [
    { kind: "link", title: "Reference", url: "https://example.org", tags: ["topic"] },
    { kind: "transcript", title: "Excerpt", text: "  Exact text.\n" },
  ];
  await deliver({ items });
  expect(saved[1]).toEqual({ items });
  await deliver({ title: "Notes", text: "Keep this text" });
  expect(saved[2]).toEqual({ items: [{ kind: "text", title: "Notes", text: "Keep this text" }] });
  await deliver("**Plain input**");
  expect(saved[3]).toEqual({ items: [{ kind: "text", title: "Seminar", text: "**Plain input**" }] });
});

test("deliver_draft rejects malformed Archive drafts before saving", async () => {
  const { deliver, saved } = archiveDraftTool();
  for (const body of [
    { lead: "Summary only" },
    { markdown: "   " },
    { markdown: "a".repeat(ARCHIVE_TEXT_LIMIT + 1) },
    { items: [] },
    { items: Array.from({ length: 41 }, () => ({ text: "Extra" })) },
    { items: [{ text: "Keep" }, { title: "Empty" }] },
    { items: [{ kind: "link", url: "invalid" }] },
    { items: [{ text: "One" }], markdown: "Two" },
  ]) {
    await expect(deliver(body)).rejects.toThrow(/archive_batch/);
  }
  expect(saved).toEqual([]);
});

test("deliver_draft rejects empty shells, manuscript dumps and meta-memo leads, and parses markdown fallback", async () => {
  let step = 0;
  const h = await makeFullHarness(mkdtempSync(join(tmpdir(), "pol-agent-deliver-guard-")), () => {
    step += 1;
    if (step === 1) {
      return {
        ...complete,
        calls: [
          {
            id: "c_empty",
            type: "function",
            function: {
              name: "deliver_draft",
              arguments: JSON.stringify({ kind: "post_article", title: "Empty", summary: "Empty summary", body: { blocks: [] } }),
            },
          },
          {
            id: "c_ms",
            type: "function",
            function: {
              name: "deliver_draft",
              arguments: JSON.stringify({ kind: "post_article", title: "Raw", summary: "Raw", body: { edition: "manuscript" } }),
            },
          },
          {
            id: "c_memo",
            type: "function",
            function: {
              name: "deliver_draft",
              arguments: JSON.stringify({
                kind: "post_article",
                title: "姿势与人体工学",
                summary: "含素材完整性核查说明的待审草稿",
                body: {
                  lang: "zh-Hans",
                  lead: "待审草稿（含素材完整性核查说明）",
                  blocks: [{ kind: "paragraph", text: "正文内容。" }],
                },
              }),
            },
          },
          {
            id: "c_md",
            type: "function",
            function: {
              name: "deliver_draft",
              arguments: JSON.stringify({
                kind: "post_article",
                title: "Posture Principles",
                summary: "Core ergonomics mechanisms.",
                body: {
                  lang: "en",
                  lead: "Movement matters more than any static sitting position.",
                  markdown:
                    "## Why Static Posture Fails\n\nSustained loading **reduces disc hydration**.\n\n> The best posture is the next posture.",
                },
              }),
            },
          },
        ],
      };
    }
    return complete;
  });
  try {
    const { job } = await h.provider.call("start", { ask: "Write article", role: "editor", profile: "writing" }, calendarCaller);
    await h.runner.drain();
    const view = await h.provider.call("view", { job: String(job) }, calendarCaller);
    const results = view.entries.filter((e) => e.kind === "tool_result");
    expect(results[0]).toMatchObject({ callId: "c_empty", isError: true });
    expect(results[1]).toMatchObject({ callId: "c_ms", isError: true });
    expect(results[2]).toMatchObject({ callId: "c_memo", isError: true });
    expect(results[3]).toMatchObject({ callId: "c_md" });
    expect(results[3]?.isError).toBeUndefined();
    const deliverables = h.store.getJob(String(job))?.deliverables ?? [];
    expect(deliverables).toHaveLength(1);
    const parsed = JSON.parse(deliverables[0]!.body);
    expect(parsed.lang).toBe("en");
    expect(parsed.blocks).toMatchObject([
      { kind: "heading", level: 2, text: "Why Static Posture Fails" },
      { kind: "paragraph", text: "Sustained loading reduces disc hydration.", marks: [[18, 40]] },
      { kind: "quote", text: "The best posture is the next posture." },
    ]);
  } finally {
    await h.cleanup();
  }
});

test("a personal bot cannot claim a new site is ready after skipping the designer and receiving a refused Garden receipt", async () => {
  const requests: AgentChatRequest[] = [];
  const h = await makeFullHarness(mkdtempSync(join(tmpdir(), "pol-garden-review-")), (req) => {
    requests.push(req);
    const result = { model: "mock-model", tokens: 20, cut: false };
    if (requests.length > 1) return { ...result, text: "The new site is ready." };
    return {
      ...result,
      text: "",
      calls: [
        {
          id: "no-design",
          type: "function",
          function: {
            name: "pol_deliver_draft",
            arguments: JSON.stringify({
              kind: "report",
              title: "New site",
              summary: "Here",
              body: { garden: true },
              files: [{ path: "work/index.html" }],
            }),
          },
        },
      ],
    };
  });
  try {
    const { job } = await h.provider.call(
      "start",
      { ask: "Create a website.", bot: "studio", owner: ALICE, plugins: ["garden"], uses: ["blobs", "vision"] },
      { asker: ALICE, to: CITY },
    );
    await h.runner.drain();
    expect(requests[0]?.tools?.map((tool) => tool.function.name)).toContain("pol_garden_design");
    expect(JSON.stringify(requests.at(-1)?.messages.filter((m) => m.role === "tool"))).toContain("pol_garden_design");
    const task = h.store.getJob(String(job));
    expect(task?.state).toBe("stopped");
    expect(task?.deliverables).toEqual([]);
    expect(task?.stopReason).toMatch(/visual review/i);
  } finally {
    await h.cleanup();
  }
});

test("compact Events host reads use signed city records without a VM and deny stale grants", async () => {
  const root = new Context();
  const dir = mkdtempSync(join(tmpdir(), "pol-public-read-"));
  const storage = new Storage(dir);
  const getSandbox = vi.fn(() => undefined);
  const registry = new ToolRegistry(createBuiltinTools({ getSandbox, sandboxTimeoutMs: 1000, storage }));
  const service = new AgentToolsService(root, registry, CITY);
  try {
    const now = storage.now();
    const membership = { who: ALICE, kind: "resident", ok: true };
    const request = await putRecord(storage, ALICE, CITY, "city/role", "join", membership, now - 4000);
    await putRecord(storage, CITY, CITY, "city/role", "alice", membership, now - 3000, [request]);
    const base = { title: "Public talk", place: "Hall", start: now + 100, end: now + 200, about: "Details", checkinCode: "private-token" };
    for (const [key, extra] of Object.entries({
      public: { scope: "public" },
      classic: {},
      polis: { scope: "polis" },
      hidden: { scope: "link" },
      deleted: { state: "removed" },
      cancel: { state: "cancelled" },
      series: { kind: "season" },
    })) {
      await putRecord(storage, ALICE, CITY, "ev/event", key, { ...base, ...extra }, now - 1000);
    }
    await putRecord(storage, BOB, CITY, "ev/event", "pending", base, now - 1000);
    await putRecord(storage, ALICE, BOB, "ev/event", "outside", base, now - 1000);
    registerPublicReads(service, storage, CITY);
    const ctx = {
      city: CITY,
      owner: ALICE,
      asker: ALICE,
      jobId: "offline",
      signal: new AbortController().signal,
      allowedPlugins: ["events"],
      allowedTools: new Set(["apps", "describe", "call"]),
      hostReads: registry.publicReads(),
      is: () => true,
      computerAvailable: false,
    };
    const run = (name: string, input: Record<string, unknown>, override: Partial<typeof ctx> = {}) =>
      registry.get(name)?.execute(input, { ...ctx, ...override });
    expect(registry.list().map((t) => t.name)).not.toContain("events_list");
    expect(await run("apps", {})).toMatchObject({ ok: true, data: { apps: [{ app: "events", commands: ["list", "show"] }] } });
    expect(JSON.stringify(await run("describe", { app: "events", command: "list" }))).toContain("events.list");
    const query = { tool: "events.list", arguments: { from: now, until: now + 1000 } };
    const response = await run("call", query);
    expect(response).toMatchObject({
      ok: true,
      data: { total: 2, items: [{ id: `${ALICE}~classic` }, { id: `${ALICE}~public` }] },
      sync: { settled: true },
    });
    expect(JSON.stringify(response)).not.toContain("private-token");
    expect(await run("call", { tool: "events.show", arguments: { event: "cancel" } })).toMatchObject({
      ok: true,
      data: { state: "cancelled" },
    });
    expect(await run("get_record", { by: ALICE, type: "ev/event", key: "hidden" })).toMatchObject({ found: false });
    expect(JSON.stringify(await run("search_records", { type: "ev/event" }))).not.toContain("private-token");
    const legacy = { ...ctx, owner: BOB, asker: BOB, allowedPlugins: [], allowedTools: new Set(["get_record", "search_records"]) };
    const { hostReads: _unused, ...legacyReads } = legacy;
    expect(await registry.get("get_record")?.execute({ by: ALICE, type: "ev/event", key: "hidden" }, legacyReads)).toMatchObject({
      found: false,
    });
    expect(JSON.stringify(await registry.get("search_records")?.execute({ type: "ev/event" }, legacyReads))).not.toContain("private-token");
    expect(await run("call", { tool: "events.list", arguments: { tab: "mine" } })).toMatchObject({
      ok: false,
      error: { code: "needs_approval" },
    });
    for (const arguments_ of [{ asker: BOB }, { city: BOB }])
      expect(await run("call", { tool: "events.list", arguments: arguments_ })).toMatchObject({ ok: false, error: { code: "invalid" } });
    for (const change of [{ city: BOB }, { is: () => false }, { allowedPlugins: ["archive"] }]) {
      expect(await run("call", query, change)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    const old = storage.existing(ALICE)?.atPath("ev/event", "public")[0];
    if (!old) throw Error("Missing event");
    await putRecord(storage, ALICE, CITY, "ev/event", "public", { ...base, scope: "link" }, now, [old.cid]);
    expect(await run("call", query)).toMatchObject({ ok: true, data: { total: 1 } });
    await root.fiber.dispose();
    expect(await run("call", query)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(getSandbox).not.toHaveBeenCalled();
  } finally {
    await root.fiber.dispose();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([true, false])("Pi answers a public week query on Host Storage without VM calls, computer absent=%s", async (withoutComputer) => {
  const root = new Context();
  const dir = mkdtempSync(join(tmpdir(), "pol-week-agent-"));
  const requests: AgentChatRequest[] = [];
  const calls: [string, object][] = [
    ["apps", {}],
    ["describe", { app: "events", command: "list" }],
    ["call", { tool: "events.list", arguments: { from: 100_000, until: 200_000, tab: "city" } }],
  ];
  const h = await makeFullHarness(
    dir,
    (req) => {
      requests.push(req);
      const next = calls.shift();
      return next
        ? {
            ...complete,
            text: "",
            calls: [
              {
                id: `public-${requests.length}`,
                type: "function",
                function: { name: `pol_${next[0]}`, arguments: JSON.stringify(next[1]) },
              },
            ],
          }
        : complete;
    },
    { withoutComputer },
  );
  try {
    registerPublicReads(new AgentToolsService(root, h.tools, CITY), h.storage, CITY);
    const admission = { who: ALICE, kind: "resident", ok: true };
    const joinRef = await putRecord(h.storage, ALICE, CITY, "city/role", "join", admission, 1000);
    await putRecord(h.storage, CITY, CITY, "city/role", "member", admission, 2000, [joinRef]);
    await putRecord(
      h.storage,
      ALICE,
      CITY,
      "ev/event",
      "demo",
      { title: "Open workshop", place: "Hall", start: 100_000, end: 150_000, about: "Details" },
      3000,
    );
    const { job } = await h.provider.call(
      "start",
      { ask: "Which public events are on this week?", bot: "week", owner: ALICE, plugins: ["events"], uses: ["records"] },
      calendarCaller,
    );
    await h.runner.drain();
    expect(h.store.getJob(String(job))?.state).toBe("done");
    const results = requests.map((req) => req.messages.filter((m) => m.role === "tool").at(-1)?.content);
    expect(results[1]).toContain('"app":"events"');
    expect(results[2]).toContain('"name":"events.list"');
    expect(results[3]).toContain("Open workshop");
    expect(results[3]).toContain("/events/");
    expect(h.vm.createdVms).toHaveLength(0);
  } finally {
    await root.fiber.dispose();
    await h.cleanup();
  }
});

test("public Events cache reuses only the public projection and invalidates on the next event", async () => {
  const root = new Context();
  const dir = mkdtempSync(join(tmpdir(), "pol-events-size-"));
  const storage = new Storage(dir);
  const registry = new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000, storage }));
  const service = new AgentToolsService(root, registry, CITY);
  try {
    registerPublicReads(service, storage, CITY);
    const ctx = {
      city: CITY,
      owner: ALICE,
      asker: ALICE,
      jobId: "bench",
      signal: new AbortController().signal,
      allowedPlugins: ["events"],
      allowedTools: new Set(["apps", "describe", "call"]),
      hostReads: registry.publicReads(),
      is: () => true,
      computerAvailable: false,
    };
    const grant = { who: ALICE, kind: "resident", ok: true };
    const request = await putRecord(storage, ALICE, CITY, "city/role", "join", grant, 1000);
    await putRecord(storage, CITY, CITY, "city/role", "member", grant, 2000, [request]);
    const run = () => registry.get("call")?.execute({ tool: "events.list", arguments: { from: 10000, until: 20000, limit: 10 } }, ctx);
    let count = 0;
    for (const target of [500, 1000]) {
      while (count < target) {
        const start = 10000 + count;
        await putRecord(
          storage,
          ALICE,
          CITY,
          "ev/event",
          `entry-${count}`,
          { title: `Talk ${count}`, start, end: start + 100, place: "Hall", about: "Details" },
          3000 + count++,
        );
      }
      const response = await run();
      expect(response).toMatchObject({ ok: true, data: { total: target } });
      const spy = vi.spyOn(storage, "holders");
      expect(await run()).toMatchObject({ ok: true, data: { total: target } });
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  } finally {
    await root.fiber.dispose();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("Host codemode queries public events and formats results in QuickJS without booting a cloud computer", async () => {
  const root = new Context();
  const dir = mkdtempSync(join(tmpdir(), "pol-host-codemode-"));
  const requests: AgentChatRequest[] = [];
  let step = 0;
  const h = await makeFullHarness(dir, (req) => {
    requests.push(req);
    step++;
    if (step === 1) {
      return {
        ...complete,
        text: "",
        calls: [
          {
            id: "code-events",
            type: "function",
            function: {
              name: "codemode",
              arguments: JSON.stringify({
                code: [
                  'const res = JSON.parse(await tools.call({ tool: "events.list", arguments: { from: 100000, until: 200000 } }));',
                  "const first = res.data.items[0];",
                  "console.log(JSON.stringify({ total: res.data.total, title: first.title, startText: first.startText, href: first.href }));",
                ].join("\n"),
              }),
            },
          },
        ],
      };
    }
    return { ...complete, text: "Found 1 public event." };
  });
  try {
    registerPublicReads(new AgentToolsService(root, h.tools, CITY), h.storage, CITY);
    const grant = { who: ALICE, kind: "resident", ok: true };
    const req = await putRecord(h.storage, ALICE, CITY, "city/role", "join", grant, 1000);
    await putRecord(h.storage, CITY, CITY, "city/role", "member", grant, 2000, [req]);
    await putRecord(
      h.storage,
      ALICE,
      CITY,
      "ev/event",
      "open",
      {
        title: "Host Codemode Salon",
        start: 120_000,
        end: 180_000,
        place: "Main Hall",
        about: "Details",
        tz: "Asia/Bangkok",
      },
      3000,
    );
    const { job } = await h.provider.call(
      "start",
      {
        ask: "Summarize events in code",
        plugins: ["events"],
        uses: ["records"],
      },
      { asker: ALICE, to: CITY },
    );
    await h.runner.drain();
    expect(h.store.getJob(String(job))?.state).toBe("done");
    expect(requests[0]?.tools?.some((t) => t.function.name === "codemode")).toBe(true);
    const codeResult = requests[1]?.messages.filter((m) => m.role === "tool").at(-1)?.content ?? "";
    expect(codeResult).toContain("Host Codemode Salon");
    expect(codeResult).toContain("1970-01-01T07:02+07:00");
    expect(codeResult).toContain("/events/");
    expect(h.vm.createdVms).toHaveLength(0);
  } finally {
    await root.fiber.dispose();
    await h.cleanup();
  }
});

test("POL_AGENT_STREAM=0 suppresses liveDraft even on a single-candidate route while POL_AGENT_STREAM=1 streams deltas", async () => {
  for (const mode of ["0", "1"] as const) {
    vi.stubEnv("POL_AGENT_STREAM", mode);
    const dir = mkdtempSync(join(tmpdir(), `pol-stream-gate-${mode}-`));
    const observedDrafts: Array<string | undefined> = [];
    const h = await makeFullHarness(dir, async (req) => {
      req.onDelta?.("Hel");
      await new Promise((r) => setTimeout(r, 15));
      observedDrafts.push((await h.provider.call("view", { job: req.user }, { asker: ALICE, to: CITY })).live?.text);
      req.onDelta?.("lo");
      await new Promise((r) => setTimeout(r, 15));
      observedDrafts.push((await h.provider.call("view", { job: req.user }, { asker: ALICE, to: CITY })).live?.text);
      return { ...complete, text: "Hello" };
    });
    try {
      const { job } = await h.provider.call("start", { ask: "Say hello" }, { asker: ALICE, to: CITY });
      await h.runner.drain();
      expect(h.store.getJob(String(job))?.state).toBe("done");
      expect((await h.provider.call("view", { job: String(job) }, { asker: ALICE, to: CITY })).meta.text).toBe("Hello");
      if (mode === "0") {
        expect(observedDrafts).toEqual([undefined, undefined]);
      } else {
        expect(observedDrafts).toEqual(["Hel", "Hello"]);
      }
    } finally {
      vi.unstubAllEnvs();
      await h.cleanup();
    }
  }
});

test("Host codemode bounds memory and caps nested tool calls at 32", async () => {
  const root = new Context();
  const dir = mkdtempSync(join(tmpdir(), "pol-host-codemode-bounds-"));
  const requests: AgentChatRequest[] = [];
  let step = 0;
  const h = await makeFullHarness(dir, (req) => {
    requests.push(req);
    step += 1;
    if (step === 1) {
      return {
        ...complete,
        text: "",
        calls: [
          {
            id: "code-oom",
            type: "function",
            function: {
              name: "codemode",
              arguments: JSON.stringify({
                code: "const bufs = []; for (let i = 0; i < 64; i++) bufs.push(new Uint8Array(1024 * 1024)); console.log(bufs.length);",
              }),
            },
          },
        ],
      };
    }
    if (step === 2) {
      return { ...complete, text: "Memory limit handled." };
    }
    if (step === 3) {
      return {
        ...complete,
        text: "",
        calls: [
          {
            id: "code-nested-cap",
            type: "function",
            function: {
              name: "codemode",
              arguments: JSON.stringify({
                code: [
                  "let okCount = 0;",
                  "let errMsg = '';",
                  "for (let i = 0; i < 35; i++) {",
                  "  try {",
                  '    await tools.call({ tool: "events.list", arguments: {} });',
                  "    okCount++;",
                  "  } catch (e) {",
                  "    errMsg = String(e && e.message ? e.message : e);",
                  "    break;",
                  "  }",
                  "}",
                  "console.log(JSON.stringify({ okCount, errMsg }));",
                ].join("\n"),
              }),
            },
          },
        ],
      };
    }
    return { ...complete, text: "Nested limit handled." };
  });
  try {
    registerPublicReads(new AgentToolsService(root, h.tools, CITY), h.storage, CITY);
    const first = await h.provider.call(
      "start",
      { ask: "Run memory heavy script", plugins: ["events"], uses: ["records"] },
      { asker: ALICE, to: CITY },
    );
    await h.runner.drain();
    expect(h.store.getJob(String(first.job))?.state).toBe("done");
    const oomResult = requests[1]?.messages.filter((m) => m.role === "tool").at(-1)?.content ?? "";
    expect(oomResult).toMatch(/out of memory|memory/i);
    expect(h.vm.createdVms).toHaveLength(0);

    const second = await h.provider.call(
      "start",
      { ask: "Run many nested calls", plugins: ["events"], uses: ["records"] },
      { asker: ALICE, to: CITY },
    );
    await h.runner.drain();
    expect(h.store.getJob(String(second.job))?.state).toBe("done");
    const capResult = requests[3]?.messages.filter((m) => m.role === "tool").at(-1)?.content ?? "";
    expect(capResult).toContain('"okCount":32');
    expect(capResult).toMatch(/limit exceeded|max 32/i);
    expect(h.vm.createdVms).toHaveLength(0);
  } finally {
    await root.fiber.dispose();
    await h.cleanup();
  }
}, 30_000);

test("propose_actions preserves ordered choices and validates all options before saving a proposal", async () => {
  const tool = createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000 }).find((t) => t.name === "propose_actions");
  if (!tool) throw new Error("Missing propose_actions");
  const save = vi.fn();
  const args = { space: "library", title: "Book club" };
  const propose = (choices: unknown) =>
    tool.execute(
      { title: "Book a room", summary: "Choose a time", actions: [{ app: "spaces", command: "book", args, choices }] },
      {
        jobId: "booking",
        city: CITY,
        asker: ALICE,
        signal: new AbortController().signal,
        allowedPlugins: ["spaces"],
        onDeliverableAdded: save,
      },
    );
  const am = { id: "am", label: "Morning", args: { start: 100, end: 200 } };
  const pm = { id: "pm", label: "Afternoon", badge: "Library", args: { end: 400, start: 300 } };
  for (const choices of [
    null,
    [],
    Array.from({ length: 25 }, (_, i) => ({ ...am, id: String(i) })),
    [am, { ...pm, id: " am " }],
    [{ ...am, id: "" }],
    [{ ...am, id: "x".repeat(65) }],
    [{ ...am, label: "<a>Morning</a>" }],
    [{ ...am, label: "x".repeat(81) }],
    [{ ...am, badge: "https://example.org" }],
    [{ ...am, href: "https://example.org" }],
    [{ ...am, args: {} }],
    [{ ...am, args: { dryRun: true } }],
    [{ ...am, args: { apiKey: "private" } }],
    [{ ...am, args: { details: [{ botToken: "private" }] } }],
    [{ ...am, args: { details: { constructor: true } } }],
    [am, { ...pm, args: { start: 300 } }],
    [am, { ...pm, args: { start: 300, title: "Wrong" } }],
  ])
    await expect(propose(choices)).rejects.toThrow(/choice/i);
  expect(save).not.toHaveBeenCalled();
  await expect(propose([am, pm])).resolves.toMatchObject({ ok: true });
  expect(save).toHaveBeenCalledOnce();
  expect(JSON.parse(save.mock.calls[0]?.[0].body)).toMatchObject({ actions: [{ args, choices: [am, pm] }] });
});

test("propose_actions delivers only ordered plain field hints and refuses credentials", async () => {
  const tool = createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000 }).find((t) => t.name === "propose_actions");
  if (!tool) throw new Error("Missing propose_actions");
  const save = vi.fn();
  const propose = (fields: unknown, args: unknown = { notes: "Quiet room" }) =>
    tool.execute(
      { title: "Book a room", actions: [{ app: "spaces", command: "book", args, fields }] },
      { jobId: "draft", city: CITY, asker: ALICE, signal: new AbortController().signal, onDeliverableAdded: save },
    );
  const notes = { key: "notes", label: "Notes", control: "textarea" };
  for (const fields of [
    [notes, notes],
    [{ ...notes, key: "dryRun" }],
    [{ ...notes, key: "api_key" }],
    [{ ...notes, label: "Bot token" }],
    [{ ...notes, control: "html" }],
    [{ ...notes, label: "<button>Run</button>" }],
    [{ ...notes, href: "https://example.org/" }],
  ])
    await expect(propose(fields)).rejects.toThrow(/field/i);
  await expect(propose(undefined, { account: [{ botToken: "sensitive" }] })).rejects.toThrow(/secret/i);
  expect(save).not.toHaveBeenCalled();
  const fields = [notes, { key: "room", label: "Venue" }];
  await expect(propose(fields)).resolves.toMatchObject({ ok: true });
  expect(save).toHaveBeenCalledOnce();
  expect(JSON.parse(save.mock.calls[0]?.[0].body)).toMatchObject({ actions: [{ fields, args: { notes: "Quiet room" } }] });
});

test("reports describe a bounded client-owned chart and secret commands stay out of ordinary proposals", async () => {
  const tools = createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000 });
  const propose = tools.find((t) => t.name === "propose_actions");
  const draft = tools.find((t) => t.name === "deliver_draft");
  if (!propose || !draft) throw new Error("Missing tools");
  const saved: string[] = [];
  const context = {
    jobId: "review",
    city: CITY,
    asker: ALICE,
    signal: new AbortController().signal,
    onDeliverableAdded: async (d: { body: string }) => {
      saved.push(d.body);
    },
  };
  for (const [app, command] of [
    ["echo", "setProviderKey"],
    ["embassy", "setProviderCredentials"],
    ["embassy", "setKey"],
    ["embassy", "setAppKeys"],
    ["embassy", "saveCustomProvider"],
  ]) {
    await expect(propose.execute({ title: "Setup", actions: [{ app, command, args: { value: "example" } }] }, context)).rejects.toThrow(
      /private credentials/,
    );
  }
  const deliver = (visual: unknown) =>
    draft.execute({ kind: "report", title: "Seats", body: { markdown: "Room capacity", visual } }, context);
  await expect(deliver({ kind: "chart", rows: [{ label: "Hall", value: 1, onClick: "run()" }] })).rejects.toThrow(/supported report/);
  await deliver({ kind: "chart", rows: [{ label: "Hall", value: 1 }] });
  expect(saved).toHaveLength(1);
  expect(JSON.parse(saved[0] ?? "{}")).toMatchObject({
    markdown: "Room capacity",
    activity: {
      type: "ACTIVITY_SNAPSHOT",
      content: {
        a2ui_operations: [
          { version: "1.0", createSurface: { catalogId: "pol:generative-v1", dataModel: { rows: [{ label: "Hall", value: 1 }] } } },
        ],
      },
    },
  });
});

test("propose_actions strips pure read commands, rejects read-only proposals, and keeps confirmed reads", async () => {
  const tool = createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000 }).find((t) => t.name === "propose_actions");
  if (!tool) throw new Error("Missing propose_actions");
  const pluginSchemas = JSON.stringify({
    garden: {
      import: { effect: "write" },
      publish: { effect: "write" },
      show: { effect: "read" },
      studioDraft: { effect: "read", confirm: true },
    },
  });
  const saved: Array<{ body: string }> = [];
  const baseCtx = {
    jobId: "garden-gate",
    city: CITY,
    asker: ALICE,
    signal: new AbortController().signal,
    allowedPlugins: ["garden"],
    pluginSchemas,
    onDeliverableAdded: async (d: { body: string }) => {
      saved.push(d);
    },
  };

  const mixed = await tool.execute(
    {
      title: "Deploy Garden",
      summary: "Update and publish page",
      actions: [
        { id: "a1", app: "garden", command: "import", args: { format: "static" } },
        { id: "a2", app: "garden", command: "publish", args: { mode: "studio" } },
        { id: "a3", app: "garden", command: "show", args: {} },
      ],
    },
    baseCtx,
  );
  expect(mixed).toMatchObject({ ok: true });
  expect(saved).toHaveLength(1);
  expect(JSON.parse(saved[0]!.body).actions.map((a: { command: string }) => a.command)).toEqual(["import", "publish"]);

  const pureRead = await tool.execute(
    {
      title: "Check Garden",
      summary: "Inspect current page",
      actions: [{ id: "r1", app: "garden", command: "show", args: {} }],
    },
    baseCtx,
  );
  expect(pureRead).toMatchObject({ ok: false });
  expect(String((pureRead as { error?: string }).error)).toMatch(/read/i);
  expect(saved).toHaveLength(1);

  const confirmedRead = await tool.execute(
    {
      title: "Inspect Studio Draft",
      summary: "Read local studio files",
      actions: [{ id: "c1", app: "garden", command: "studioDraft", args: { includeFiles: true } }],
    },
    baseCtx,
  );
  expect(confirmedRead).toMatchObject({ ok: true });
  expect(saved).toHaveLength(2);
  expect(JSON.parse(saved[1]!.body).actions.map((a: { command: string }) => a.command)).toEqual(["studioDraft"]);
});
