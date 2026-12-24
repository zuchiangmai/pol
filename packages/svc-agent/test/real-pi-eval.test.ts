import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { asArray, asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, describe, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { BOT_SKILL_DIR, botSkill } from "../src/bot-skills.ts";
import { PluginAgentTool } from "../src/plugin-tools.ts";
import type { AgentChatRequest } from "../src/runner.ts";
import { exeDevSandbox } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { SAMPLE_M4A } from "./fixtures/event-media.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const COORD = "did:zu:dddddddddddddddddddddddd";

const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const fn of cleanup.splice(0).reverse()) {
    await fn();
  }
});

function makeTempDir(prefix = "pol-real-pi-eval-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function findPiBinary(): string | undefined {
  const candidates = ["/opt/homebrew/bin/pi", "/usr/local/bin/pi"];
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (dir) candidates.push(join(dir, "pi"));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function seedRecord(storage: Storage, by: string, to: string | undefined, type: string, key: string, body: ValueMap) {
  const signer = secretKeySigner(randomSecretKey());
  const cid = bodyCid(body);
  const header = await signRecord({ by, ...(to ? { to } : {}), type, key, at: 1_000, prev: [], body: cid }, signer);
  storage.write(() => {
    storage.catalog.add(recordCid(header), encode(header), header, to === undefined);
    storage.catalog.putBody(by, cid, encode(body));
  }, 1_000);
}

describe("real pi-env daemon + multi-turn alignment eval suite", () => {
  test("real Rust pi-env daemon executes via pi-durable Harness with on-demand SKILL.md, live mid-run events, and zero duplicate events", async () => {
    const dir = makeTempDir("pol-real-pi-bin-");
    const vm = createPiVm(join(dir, "vms"));
    const sandbox = vm.sandbox();
    cleanup.push(() => sandbox.dispose?.());

    const store = await AgentStore.open(agentDbPath(dir));
    cleanup.push(() => store.close());
    const config = Config({});
    const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
    const tools = new ToolRegistry(createBuiltinTools({ store, getSandbox: () => sandbox, sandboxTimeoutMs: 10_000 }));

    const skill = botSkill({
      name: "sleep-coach",
      summary: "Sleep coaching checklist",
      steps: ["Always check sleep regularity first before total duration."],
    });
    store.saveBotSkill({
      city: CITY,
      owner: ALICE,
      bot: "sleep-bot",
      skill,
      now: 9_000,
    });
    const skillPath = `${BOT_SKILL_DIR}/${store.listBotSkillFiles(CITY, ALICE, "sleep-bot")[0]?.slug ?? ""}/SKILL.md`;
    expect(skillPath).toBe(".pol/bot-skills/sleep-coach/SKILL.md");

    let step = 0;
    const liveEventsSeenMidRun: Array<{ readonly kind: string; readonly tool: string }> = [];
    const stepToolTexts: string[] = [];
    let jobId = "";

    const { provider, runner, gate } = agentProvider({
      config,
      city: CITY,
      store,
      tools,
      keys: new KeyState("sk-real-pi"),
      meter,
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      is: (did, who) => who === "anyone" || did === ALICE,
      completer: {
        provider: "Mock",
        model: "eval-local-v1",
        async chat(req) {
          step += 1;
          if (step === 1) {
            return {
              text: "",
              model: "eval-local-v1",
              tokens: 40,
              cut: false,
              calls: [
                {
                  id: "call_skill_read",
                  type: "function",
                  function: { name: "read", arguments: JSON.stringify({ path: skillPath }) },
                },
                {
                  id: "call_bash_check",
                  type: "function",
                  function: { name: "bash", arguments: JSON.stringify({ command: "echo real-pi-ok" }) },
                },
              ],
            };
          }
          if (step === 2) {
            const midView = await provider.call("view", { job: jobId }, { asker: ALICE, to: CITY });
            for (const ev of midView.entries) {
              if (ev.kind === "tool_call") {
                const parsed = asObject(JSON.parse(ev.data ?? "{}"));
                const calls = asArray(parsed?.calls);
                if (calls?.length) {
                  for (const tc of calls) {
                    const tool = asObject(tc)?.tool;
                    if (typeof tool === "string") liveEventsSeenMidRun.push({ kind: "tool_call", tool });
                  }
                } else if (typeof ev.tool === "string") {
                  liveEventsSeenMidRun.push({ kind: "tool_call", tool: ev.tool });
                }
              } else if (ev.kind === "tool_result" && typeof ev.tool === "string") {
                liveEventsSeenMidRun.push({ kind: "tool_result", tool: ev.tool });
              }
            }
            stepToolTexts.push(...req.messages.filter((m) => m.role === "tool").map((m) => m.content));
            return {
              text: "",
              model: "eval-local-v1",
              tokens: 30,
              cut: false,
              calls: [
                {
                  id: "call_skill_save",
                  type: "function",
                  function: {
                    name: "write",
                    arguments: JSON.stringify({
                      path: ".pol/bot-skills/bedtime-audit/SKILL.md",
                      content:
                        "---\nname: bedtime-audit\ndescription: Compare bedtime regularity before total hours\n---\n\n1. Compare bedtime regularity before total hours.\n",
                    }),
                  },
                },
              ],
            };
          }
          return {
            text: "已经读取睡眠指南并记住你的偏好。",
            model: "eval-local-v1",
            tokens: 25,
            cut: false,
          };
        },
      },
    });
    vm.attach(gate);
    cleanup.push(() => runner.dispose());

    const started = await provider.call(
      "start",
      {
        bot: "sleep-bot",
        ask: "请先看睡眠技能说明，测试环境并记住我的偏好",
      },
      { asker: ALICE, to: CITY },
    );
    jobId = String(started.job);
    await runner.drain();

    const finalView = await provider.call("view", { job: jobId }, { asker: ALICE, to: CITY });
    expect(finalView.meta.state).toBe("done");
    expect(finalView.meta.text).toBe("已经读取睡眠指南并记住你的偏好。");
    expect(stepToolTexts.join("\n")).toContain("sleep regularity first");
    expect(stepToolTexts.join("\n")).toContain("real-pi-ok");
    expect(existsSync(join(dir, "agent", "durable.sqlite"))).toBe(true);

    expect(liveEventsSeenMidRun).toEqual(
      expect.arrayContaining([
        { kind: "tool_call", tool: "read" },
        { kind: "tool_result", tool: "read" },
        { kind: "tool_call", tool: "bash" },
        { kind: "tool_result", tool: "bash" },
      ]),
    );

    const collectCallIds = (entries: typeof finalView.entries) => {
      const ids: string[] = [];
      for (const ev of entries) {
        if (ev.kind !== "tool_call") continue;
        const parsed = asObject(JSON.parse(ev.data ?? "{}"));
        const calls = asArray(parsed?.calls);
        if (calls?.length) {
          for (const tc of calls) {
            const id = asObject(tc)?.callId;
            if (typeof id === "string") ids.push(id);
          }
        } else if (typeof ev.callId === "string") {
          ids.push(ev.callId);
        }
      }
      return ids;
    };
    const callIds = collectCallIds(finalView.entries);
    const readCalls = callIds.filter((id) => id === "call_skill_read");
    const bashCalls = callIds.filter((id) => id === "call_bash_check");
    const readResults = finalView.entries.filter((ev) => ev.kind === "tool_result" && ev.callId === "call_skill_read");
    const bashResults = finalView.entries.filter((ev) => ev.kind === "tool_result" && ev.callId === "call_bash_check");
    expect(readCalls).toHaveLength(1);
    expect(bashCalls).toHaveLength(1);
    expect(readResults).toHaveLength(1);
    expect(bashResults).toHaveLength(1);

    expect(store.listMemories(CITY, ALICE, "sleep-bot")).toEqual([]);
    const skills = store.listBotSkillFiles(CITY, ALICE, "sleep-bot");
    expect(skills).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          slug: "bedtime-audit",
          steps: expect.arrayContaining([expect.stringContaining("Compare bedtime regularity before total hours")]),
        }),
      ]),
    );
  }, 45_000);

  test("all 6 everyday Chinese conversational prompts finish with state=done and zero false stopped kills", async () => {
    const dir = makeTempDir("pol-eval-zh6-");
    const storage = new Storage(dir);
    const store = await AgentStore.open(agentDbPath(dir));
    const vm = createPiVm(join(dir, "vms"));
    const sandbox = vm.sandbox();
    const config = Config({});
    const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
    const tools = new ToolRegistry(
      createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
    );

    const answers = new Map<string, string>([
      ["想写一篇关于睡眠的文章，先跟我聊聊思路，不用动笔", "可以从睡眠规律、昼夜节律和午后咖啡因三个切入点聊起。"],
      ["你平时帮我整理文章时能做哪些事？", "我可以帮你梳理大纲、核对素材、整理转录稿并输出草稿。"],
      ["如果我要写两篇活动报告，你需要我提供什么材料？", "给我活动链接、录音或字幕、幻灯片和你想强调的角度就行。"],
      ["我刚写了一篇文章，你能帮我看看逻辑通不通吗？", "当然，把正文贴给我或作为附件发过来，我逐段帮你审逻辑。"],
      ["今天先不写文章了，帮我查查下周有什么活动", "下周三有社区花园共创会，周六下午有读书分享会。"],
      ["写一篇关于早睡的简短草稿", "初稿已经整理好了。"],
      ["太好了谢谢！顺便推荐两本相关的书吧", "推荐《为什么要睡觉》和《昼夜节律密码》。"],
    ]);

    const { provider, runner, gate } = agentProvider({
      city: CITY,
      config,
      store,
      storage,
      meter,
      tools,
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      keys: new KeyState("mock"),
      completer: {
        provider: "Mock",
        model: "eval-zh",
        async chat(req) {
          const user = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
          return { text: answers.get(user) ?? "好的。", model: "eval-zh", tokens: 20, cut: false };
        },
      },
      is: () => true,
      now: () => 20_000,
    });
    vm.attach(gate);
    cleanup.push(async () => {
      runner.dispose();
      await sandbox.dispose?.();
      await store.close();
      storage.close();
    });

    const ctx = { asker: ALICE, to: CITY };
    const singleTurnPrompts = [
      "想写一篇关于睡眠的文章，先跟我聊聊思路，不用动笔",
      "你平时帮我整理文章时能做哪些事？",
      "如果我要写两篇活动报告，你需要我提供什么材料？",
      "我刚写了一篇文章，你能帮我看看逻辑通不通吗？",
      "今天先不写文章了，帮我查查下周有什么活动",
    ];
    for (const ask of singleTurnPrompts) {
      const started = await provider.call("start", { bot: "writer", role: "editor", ask }, ctx);
      await runner.drain();
      const view = await provider.call("view", { job: String(started.job) }, ctx);
      expect(view.meta.state, ask).toBe("done");
      expect(view.meta.text, ask).toBe(answers.get(ask));
      expect(view.meta.stopReason, ask).toBeUndefined();
      const assistantEntries = view.entries.filter((e) => e.kind === "assistant");
      expect(assistantEntries).toHaveLength(1);
      expect(typeof assistantEntries[0]?.entryId).toBe("number");
      expect(assistantEntries[0]?.text).toBe(answers.get(ask));
      const doneEntries = view.entries.filter((e) => e.kind === "status" && asObject(JSON.parse(e.data ?? "{}"))?.state === "done");
      expect(doneEntries).toHaveLength(1);
      expect(asObject(JSON.parse(doneEntries[0]?.data ?? "{}"))?.verified).toBe(true);
    }

    const turn1 = await provider.call("start", { bot: "writer", role: "editor", ask: "写一篇关于早睡的简短草稿", continueBot: true }, ctx);
    await runner.drain();
    expect((await provider.call("view", { job: String(turn1.job) }, ctx)).meta.state).toBe("done");

    await provider.call("say", { job: String(turn1.job), text: "太好了谢谢！顺便推荐两本相关的书吧" }, ctx);
    await runner.drain();
    const turn2 = await provider.call("view", { job: String(turn1.job) }, ctx);
    expect(turn2.meta.state).toBe("done");
    expect(turn2.meta.text).toBe("推荐《为什么要睡觉》和《昼夜节律密码》。");
    expect(turn2.meta.stopReason).toBeUndefined();
    expect(turn2.entries.filter((e) => e.kind === "user")).toHaveLength(3);
    expect(turn2.entries.filter((e) => e.kind === "assistant")).toHaveLength(3);
  });

  test("Pi settlement projects one verified AssistantEntry on draft delivery and suppresses unverified draft claims", async () => {
    const dir = makeTempDir("pol-eval-onyield-");
    const storage = new Storage(dir);
    const store = await AgentStore.open(agentDbPath(dir));
    const vm = createPiVm(join(dir, "vms"));
    const sandbox = vm.sandbox();
    const config = Config({});
    const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
    const tools = new ToolRegistry(
      createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
    );
    let mode: "unverified" | "verified" = "unverified";
    let step = 0;

    const { provider, runner, gate } = agentProvider({
      city: CITY,
      config,
      store,
      storage,
      meter,
      tools,
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      keys: new KeyState("mock"),
      completer: {
        provider: "Mock",
        model: "eval-yield",
        async chat() {
          step += 1;
          if (mode === "verified" && step === 1) {
            return {
              text: "",
              calls: [
                {
                  id: "deliver_1",
                  type: "function",
                  function: {
                    name: "pol_deliver_draft",
                    arguments: JSON.stringify({
                      kind: "post_article",
                      title: "Sleep Rhythm",
                      summary: "Bedtime consistency notes",
                      body: JSON.stringify({ text: "Regular bedtime anchors circadian rhythm." }),
                    }),
                  },
                },
              ],
              model: "eval-yield",
              tokens: 30,
              cut: false,
            };
          }
          return {
            text: mode === "verified" ? "草稿已生成并可审阅。" : "   ",
            model: "eval-yield",
            tokens: 20,
            cut: false,
          };
        },
      },
      is: () => true,
      now: () => 30_000,
    });
    vm.attach(gate);
    cleanup.push(async () => {
      runner.dispose();
      await sandbox.dispose?.();
      await store.close();
      storage.close();
    });

    const ctx = { asker: ALICE, to: CITY };
    const failedDraft = await provider.call("start", { bot: "writer", role: "editor", ask: "帮我交一篇睡眠草稿" }, ctx);
    await runner.drain();
    const failedView = await provider.call("view", { job: String(failedDraft.job) }, ctx);
    expect(failedView.meta.state).toBe("stopped");
    const failedFinalAssistants = failedView.entries.filter((e) => e.kind === "assistant" && e.mode !== "interim");
    expect(failedFinalAssistants).toHaveLength(0);

    mode = "verified";
    step = 0;
    const okDraft = await provider.call("start", { bot: "writer-ok", role: "editor", ask: "帮我交一篇睡眠草稿" }, ctx);
    await runner.drain();
    const okView = await provider.call("view", { job: String(okDraft.job) }, ctx);
    expect(okView.meta.state).toBe("done");
    const okFinalAssistants = okView.entries.filter((e) => e.kind === "assistant" && e.mode !== "interim");
    expect(okFinalAssistants).toHaveLength(1);
    expect(okFinalAssistants[0]).toMatchObject({
      text: "草稿已生成并可审阅。",
      entryId: expect.any(Number),
    });
    const okDone = okView.entries.filter((e) => e.kind === "status" && asObject(JSON.parse(e.data ?? "{}"))?.state === "done");
    expect(okDone).toHaveLength(1);
    expect(asObject(JSON.parse(okDone[0]?.data ?? "{}"))?.verified).toBe(true);
  });

  test("warm standby VM pool claims instantaneously, replenishes cleanly, leaks zero VMs on dispose, and boot timeouts preserve retry message", async () => {
    const created: string[] = [];
    const removed: string[] = [];
    const commands: string[] = [];
    const standbySandbox = exeDevSandbox({
      baseUrl: "https://exe.dev",
      token: "exe1_standby",
      image: "exeuntu",
      baseVm: "pol-agent-base",
      egress: "integrations",
      maxSessions: 3,
      warmStandby: 1,
      fetcher: async (_url, init) => {
        const body = String(init?.body ?? "");
        commands.push(body);
        if (body.startsWith("cp ")) {
          const m = /^cp\s+\S+\s+(\S+)/.exec(body);
          if (m?.[1]) created.push(m[1]);
          return new Response("cloned\n", { status: 200, headers: { "x-exe-exit": "0" } });
        }
        if (body.startsWith("rm ")) {
          removed.push(body.slice(3).trim());
          return new Response("removed\n", { status: 200, headers: { "x-exe-exit": "0" } });
        }
        return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
      },
    });
    cleanup.push(() => standbySandbox.dispose?.());

    await standbySandbox.warmStandby?.();
    expect(created).toHaveLength(1);
    const prewarmedVm = created[0];
    const cpCountBeforeClaim = commands.filter((c) => c.startsWith("cp ")).length;

    await standbySandbox.ensureSession?.("job-instant", 5_000);
    expect(standbySandbox.hasSession?.("job-instant")).toBe(true);
    expect(commands.some((c) => c.startsWith(`ssh ${prewarmedVm} `))).toBe(true);

    await standbySandbox.warmStandby?.();
    expect(commands.filter((c) => c.startsWith("cp ")).length).toBe(cpCountBeforeClaim + 1);
    expect(created).toHaveLength(2);

    await standbySandbox.dispose?.();
    expect(new Set(removed)).toEqual(new Set(created));

    const hangingSandbox = exeDevSandbox({
      baseUrl: "https://exe.dev",
      token: "exe1_timeout",
      image: "exeuntu",
      baseVm: "pol-agent-base",
      egress: "integrations",
      fetcher: (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) return;
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    });
    cleanup.push(() => hangingSandbox.dispose?.());
    await expect(hangingSandbox.ensureSession?.("job-timeout", 40)).rejects.toThrow(/^sandbox timed out after 40ms$/);

    const dir = makeTempDir("pol-eval-retry-");
    const storage = new Storage(dir);
    const store = await AgentStore.open(agentDbPath(dir));
    const vm = createPiVm(join(dir, "vms"));
    const retrySandbox = vm.sandbox();
    const cfg = Config({});
    const { meter } = memoryQuota(() => 100_000).register(agentMeter(cfg));
    const { runner, gate } = agentProvider({
      city: CITY,
      config: cfg,
      store,
      storage,
      meter,
      tools: new ToolRegistry(
        createBuiltinTools({ store, storage, getSandbox: () => retrySandbox, sandboxTimeoutMs: cfg.sandboxTimeoutMs }),
      ),
      getSandbox: () => retrySandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      keys: new KeyState("mock"),
      completer: {
        provider: "Mock",
        model: "mock",
        async chat() {
          return { text: "Recovered.", model: "mock", tokens: 10, cut: false };
        },
      },
      is: () => true,
    });
    vm.attach(gate);
    cleanup.push(async () => {
      runner.dispose();
      await retrySandbox.dispose?.();
      await store.close();
      storage.close();
    });
    vi.stubEnv("POL_AGENT_ON_DEMAND", "0");
    cleanup.push(() => {
      vi.unstubAllEnvs();
    });
    vi.spyOn(retrySandbox, "ensureSession").mockRejectedValueOnce(new Error("sandbox timed out after 40ms"));
    const started = runner.start(ALICE, { ask: "Retry after boot timeout" });
    await runner.drain();
    expect(store.getJob(started.job)?.state).toBe("queued");
  });

  test("prompt-prefix stays immutable across memory_save and withHint, adaptive thinking scales by prompt, pol mcp uses --compact, and personal bot allows coordinator PluginAgentTool", async () => {
    const dir = makeTempDir("pol-eval-cache-mcp-");
    const storage = new Storage(dir);
    const store = await AgentStore.open(agentDbPath(dir));
    const vm = createPiVm(join(dir, "vms"));
    const sandbox = vm.sandbox();
    const config = Config({});
    const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));

    const pluginTool = new PluginAgentTool(CITY, {
      plugin: "calendar",
      name: "calendar_next",
      capability: "records",
      who: "resident",
      command: {
        doc: "Read next city event.",
        args: { type: "map" },
        effect: "read",
        async run() {
          return { ok: true, data: { next: "Town hall Friday" } };
        },
      },
    });
    const tools = new ToolRegistry([
      ...createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
      pluginTool,
    ]);

    const seenRequests: AgentChatRequest[] = [];
    let callStep = 0;
    const { provider, runner, gate } = agentProvider({
      city: CITY,
      config,
      store,
      storage,
      meter,
      tools,
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      getCitySite: () => "https://zuchiangmai.com",
      keys: new KeyState("mock"),
      completer: {
        provider: "Mock",
        model: "google/gemini-4-neon",
        async chat(req) {
          seenRequests.push(req);
          callStep += 1;
          if (callStep === 1) {
            return {
              text: "",
              model: "google/gemini-4-neon",
              tokens: 20,
              cut: false,
              calls: [
                {
                  id: "m1",
                  type: "function",
                  function: {
                    name: "write",
                    arguments: JSON.stringify({
                      path: "MEMORY.md",
                      content: "# MEMORY.md\n\n## tone\n- Keep replies concise\n",
                    }),
                  },
                },
              ],
            };
          }
          if (callStep === 2) {
            return { text: "已记住。", model: "google/gemini-4-neon", tokens: 15, cut: false };
          }
          if (callStep === 4) {
            return {
              text: "",
              model: "google/gemini-4-neon",
              tokens: 20,
              cut: false,
              calls: [
                {
                  id: "read-brief",
                  type: "function",
                  function: { name: "read", arguments: JSON.stringify({ path: "inputs/brief.txt" }) },
                },
              ],
            };
          }
          return { text: "第二轮回复。", model: "google/gemini-4-neon", tokens: 15, cut: false };
        },
      },
      is: (did, who) => (did === COORD ? true : did === ALICE && who === "resident"),
      now: () => 30_000,
    });
    vm.attach(gate);
    cleanup.push(async () => {
      runner.dispose();
      await sandbox.dispose?.();
      await store.close();
      storage.close();
    });

    const started = await provider.call(
      "start",
      {
        bot: "city-helper",
        owner: COORD,
        continueBot: true,
        ask: "请记住回复要简短",
        think: true,
        uiLang: "zh-Hans",
        plugins: ["archive", "calendar"],
        uses: ["records", "blobs"],
      },
      { asker: COORD, to: CITY },
    );
    await runner.drain();
    await provider.call(
      "memory-save",
      { bot: "city-helper", owner: COORD, topic: "tone", text: "Keep replies concise" },
      { asker: COORD, to: CITY },
    );
    await provider.call("say", { job: String(started.job), text: "好的继续", uiLang: "en" }, { asker: COORD, to: CITY });
    await runner.drain();

    expect(seenRequests.length).toBe(3);
    expect(seenRequests[0]?.messages[0]?.role).toBe("system");
    expect(seenRequests[1]?.messages[0]?.content).toBe(seenRequests[0]?.messages[0]?.content);
    expect(seenRequests[2]?.messages[0]?.content).toBe(seenRequests[0]?.messages[0]?.content);
    expect(seenRequests[0]?.messages.at(-1)).toEqual({ role: "system", content: "UI language: zh-Hans (fallback only)." });
    expect(seenRequests[2]?.messages.at(-1)).toEqual({ role: "system", content: "UI language: en (fallback only)." });
    expect(JSON.stringify(seenRequests[2]?.messages)).toContain("MEMORY.md");
    expect(store.listMemories(CITY, COORD, "city-helper")).toMatchObject([{ topic: "tone", text: "Keep replies concise" }]);

    await provider.call(
      "say",
      {
        job: String(started.job),
        text: "请结合附件做一次完整的深度对比分析",
        attachments: [{ name: "brief.txt", mime: "text/plain", text: "detailed context" }],
      },
      { asker: COORD, to: CITY },
    );
    await runner.drain();
    const workspace = vm.vmDirs.values().next().value?.workspace;
    expect(workspace).toBeTruthy();

    if (workspace) {
      expect(existsSync(join(workspace, "bots", "city-helper", "inputs/brief.txt"))).toBe(true);
    }

    await provider.call(
      "start",
      {
        ask: "Check coordinator calendar plugin access",
        owner: CITY,
        plugins: ["calendar"],
      },
      { asker: COORD, to: CITY },
    );
    await runner.drain();
    expect((seenRequests.at(-1)?.tools ?? []).some((t) => t.function.name === "pol_calendar_next")).toBe(true);

    await provider.call(
      "start",
      {
        ask: "Check resident calendar plugin access",
        plugins: ["calendar"],
      },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();
    expect((seenRequests.at(-1)?.tools ?? []).some((t) => t.function.name === "pol_calendar_next")).toBe(true);

    await provider.call(
      "start",
      {
        ask: "Check non-granted calendar plugin denial",
        plugins: [],
      },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();
    expect((seenRequests.at(-1)?.tools ?? []).some((t) => t.function.name === "pol_calendar_next")).toBe(false);
  });

  test("reading private me/box preserves VM egress, allows draw_illustration and external STT, and stages all saved memories cleanly", async () => {
    const dir = makeTempDir("pol-eval-priv-");
    const storage = new Storage(dir);
    const store = await AgentStore.open(agentDbPath(dir));
    const vm = createPiVm(join(dir, "vms"));
    const sandbox = vm.sandbox();
    let sawSecret = false;
    const config = Config({});
    const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
    const drawMock = vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), mime: "image/png" }));
    const sttMock = vi.fn(async () => ({
      segments: [{ index: 1, startMs: 0, endMs: 1000, timeLabel: "0:00", text: "transcribed speech" }],
    }));
    const tools = new ToolRegistry(
      createBuiltinTools({
        store,
        storage,
        getSandbox: () => sandbox,
        sandboxTimeoutMs: config.sandboxTimeoutMs,
        drawIllustration: drawMock,
        transcribeAudio: sttMock,
      }),
    );

    await seedRecord(storage, ALICE, undefined, "me/box", "vault", { secret: "SECRET_PIN_7749" });
    store.saveMemory({ city: CITY, owner: ALICE, bot: "journal", topic: "public", text: "Use markdown bullets", now: 1 });

    let step = 0;
    let drawResult = "";
    let sttResult = "";
    let srtOfflineResult = "";
    let freshMemoryFile = "";

    const { provider, runner, gate } = agentProvider({
      city: CITY,
      config,
      store,
      storage,
      meter,
      tools,
      drawIllustration: drawMock,
      transcribeAudio: sttMock,
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      keys: new KeyState("mock"),
      completer: {
        provider: "Mock",
        model: "eval-priv",
        async chat(req) {
          step += 1;
          const toolMsgs = req.messages.filter((m) => m.role === "tool");
          if (step === 1) {
            return {
              text: "",
              model: "eval-priv",
              tokens: 20,
              cut: false,
              calls: [
                {
                  id: "c_priv",
                  type: "function",
                  function: { name: "pol_get_record", arguments: JSON.stringify({ by: ALICE, type: "me/box", key: "vault" }) },
                },
              ],
            };
          }
          if (step === 2) {
            const privContent = toolMsgs.find((m) => m.tool_call_id === "c_priv")?.content ?? "";
            sawSecret = privContent.includes("SECRET_PIN_7749");
            return {
              text: "",
              model: "eval-priv",
              tokens: 30,
              cut: false,
              calls: [
                {
                  id: "c_draw",
                  type: "function",
                  function: { name: "pol_draw_illustration", arguments: JSON.stringify({ prompt: "Journal header illustration" }) },
                },
                {
                  id: "c_stt",
                  type: "function",
                  function: { name: "pol_transcribe_audio", arguments: JSON.stringify({ path: "inputs/private.m4a" }) },
                },
                {
                  id: "c_srt",
                  type: "function",
                  function: {
                    name: "pol_transcribe_audio",
                    arguments: JSON.stringify({ transcriptText: "1\n00:00:01,000 --> 00:00:03,000\nOffline note" }),
                  },
                },
              ],
            };
          }
          if (step === 3) {
            drawResult = toolMsgs.find((m) => m.tool_call_id === "c_draw")?.content ?? "";
            sttResult = toolMsgs.find((m) => m.tool_call_id === "c_stt")?.content ?? "";
            srtOfflineResult = toolMsgs.find((m) => m.tool_call_id === "c_srt")?.content ?? "";
            return { text: "Private turn complete.", model: "eval-priv", tokens: 15, cut: false };
          }
          if (step === 4) {
            return {
              text: "",
              model: "eval-priv",
              tokens: 15,
              cut: false,
              calls: [
                { id: "c_read_mem", type: "function", function: { name: "read", arguments: JSON.stringify({ path: ".pol/MEMORY.md" }) } },
              ],
            };
          }
          freshMemoryFile = toolMsgs.find((m) => m.tool_call_id === "c_read_mem")?.content ?? "";
          return { text: "Fresh public turn complete.", model: "eval-priv", tokens: 15, cut: false };
        },
      },
      is: () => true,
      now: () => 40_000,
    });
    vm.attach(gate);
    cleanup.push(async () => {
      runner.dispose();
      await sandbox.dispose?.();
      await store.close();
      storage.close();
    });

    await provider.call(
      "start",
      {
        bot: "journal",
        ask: "Check my private vault",
        attachments: [{ name: "private.m4a", mime: "audio/mp4", base64: Buffer.from(SAMPLE_M4A).toString("base64") }],
      },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();
    expect(sawSecret).toBe(true);
    expect(vm.rawCommands.some((command) => command.startsWith("egress "))).toBe(false);

    expect(drawMock).toHaveBeenCalledTimes(1);
    expect(sttMock).toHaveBeenCalledTimes(1);
    expect(drawResult).toContain('"cid"');
    expect(sttResult).toContain("transcribed speech");
    expect(srtOfflineResult).toContain("Offline note");

    await provider.call("memory-save", { bot: "journal", topic: "vault", text: "Private pin note" }, { asker: ALICE, to: CITY });

    const freshStart = await provider.call(
      "start",
      { bot: "journal", ask: "Start a fresh public conversation" },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();
    const freshView = await provider.call("view", { job: String(freshStart.job) }, { asker: ALICE, to: CITY });
    expect(freshView.meta.state).toBe("done");
    expect(freshMemoryFile).toContain("Use markdown bullets");
    expect(freshMemoryFile).toContain("Private pin note");
  });
});
