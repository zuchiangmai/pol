import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Storage } from "@pol/host";
import { asArray, asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, describe, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { botSkill, botSkillFiles, skillCard } from "../src/bot-skills.ts";
import { AgentGate, type GateRunSession, runPiInSandbox } from "../src/gate.ts";
import type { AgentChatRequest } from "../src/loop.ts";
import { PluginAgentTool } from "../src/plugin-tools.ts";
import { exeDevSandbox, type SandboxBackend, type SandboxExecRequest, type SandboxStagedFile } from "../src/sandbox.ts";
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

async function startGateHttpServer(gate: AgentGate): Promise<{ readonly url: string; readonly close: () => Promise<void> }> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      const body = Buffer.concat(chunks);
      const addr = server.address() as AddressInfo;
      const fullUrl = `http://127.0.0.1:${addr.port}${req.url ?? "/"}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(", "));
      }
      const method = req.method ?? "GET";
      const webReq = new Request(fullUrl, {
        method,
        headers,
        ...(method !== "GET" && method !== "HEAD" ? { body } : {}),
      });
      const webRes = await gate.handle(webReq);
      res.statusCode = webRes.status;
      webRes.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const out = Buffer.from(await webRes.arrayBuffer());
      res.end(out);
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}/.well-known/pol-agent-gate`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("real pi CLI + multi-turn alignment eval suite", () => {
  test("real installed pi CLI executes against local HTTP AgentGate with pol-bridge.mjs, on-demand SKILL.md, live /progress streaming, and zero duplicate events", async () => {
    const piBin = findPiBinary();
    if (!piBin) {
      expect(existsSync("/opt/homebrew/bin/pi")).toBe(false);
      return;
    }

    const dir = makeTempDir("pol-real-pi-bin-");
    const workspaceDir = join(dir, "workspace");
    const homeDir = join(dir, "home");
    mkdirSync(workspaceDir, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    const store = new AgentStore(agentDbPath(dir));
    cleanup.push(() => store.close());
    const config = Config({});
    const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
    const tools = new ToolRegistry(createBuiltinTools({ store, getSandbox: () => undefined, sandboxTimeoutMs: 10_000 }));

    const skill = botSkill({
      name: "sleep-coach",
      summary: "Sleep coaching checklist",
      steps: ["Always check sleep regularity first before total duration."],
    });
    const savedSkill = store.saveMemory({
      city: CITY,
      owner: ALICE,
      bot: "sleep-bot",
      ...skillCard(skill),
      skill,
      now: 9_000,
    });
    const skillPath = botSkillFiles([savedSkill])[0]?.path ?? "";
    expect(skillPath).toMatch(/^\.pol\/bot-skills\/bot-[a-f0-9]{16}\/SKILL\.md$/);

    let step = 0;
    const liveEventsSeenMidRun: Array<{ readonly kind: string; readonly tool: string }> = [];
    const stepToolTexts: string[] = [];
    let lastExecStderr = "";
    let lastExecStdout = "";
    let jobId = "";

    const gate = new AgentGate({
      city: CITY,
      store,
      tools,
      meter,
      taint: tools.taint,
      modelForSlot: () => ({ provider: "pol-gate", model: "eval-local-v1" }),
      async callModel(_id, req) {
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
          const midEvents = store.eventsAfter(jobId, 0);
          for (const ev of midEvents) {
            if (ev.kind === "tool_call" || ev.kind === "tool_result") {
              const payload = asObject(JSON.parse(ev.data));
              if (typeof payload?.tool === "string") {
                liveEventsSeenMidRun.push({ kind: ev.kind, tool: payload.tool });
              }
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
                id: "call_mem_save",
                type: "function",
                function: {
                  name: "pol_memory_save",
                  arguments: JSON.stringify({
                    topic: "sleep",
                    text: "Compare bedtime regularity before total hours",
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
    });

    const server = await startGateHttpServer(gate);
    cleanup.push(() => server.close());

    const { job } = store.createJob({
      city: CITY,
      asker: ALICE,
      owner: ALICE,
      bot: "sleep-bot",
      role: "general",
      ask: "请先看睡眠技能说明，测试环境并记住我的偏好",
      slot: "main",
      think: false,
      messages: [],
      now: 10_000,
    });
    jobId = job.id;

    const localSandbox: SandboxBackend = {
      name: "real-local-pi",
      async stageFiles(_sid, files: readonly SandboxStagedFile[]) {
        for (const f of files) {
          const dest = join(workspaceDir, f.path);
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, f.bytes);
        }
      },
      async exec(req: SandboxExecRequest) {
        const procPath = [dirname(piBin), dirname(process.execPath), process.env.PATH ?? "/usr/bin:/bin"].join(":");
        const patchedCode = req.code.replace(
          'PI_CODING_AGENT_DIR="$PWD/.pol/agent-dir"',
          `PI_CODING_AGENT_DIR="${join(workspaceDir, ".pol/agent-dir")}"`,
        );
        return await new Promise((resolve) => {
          const child = spawn("sh", ["-c", patchedCode], {
            cwd: workspaceDir,
            stdio: ["ignore", "pipe", "pipe"],
            env: {
              ...process.env,
              ...(req.env ?? {}),
              HOME: homeDir,
              PATH: procPath,
              PI_CODING_AGENT_DIR: join(workspaceDir, ".pol/agent-dir"),
            },
          });
          let stdout = "";
          let stderr = "";
          let done = false;
          const timer = setTimeout(
            () => {
              if (done) return;
              done = true;
              child.kill("SIGKILL");
              resolve({ stdout, stderr: `${stderr}\nchild timed out`, exitCode: 124, timedOut: true });
            },
            Math.min(req.timeoutMs, 25_000),
          );
          timer.unref?.();
          child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
          });
          child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          child.on("close", (code) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            lastExecStdout = stdout;
            lastExecStderr = stderr;
            resolve({ stdout, stderr, exitCode: code ?? 1 });
          });
        });
      },
    };

    const session: GateRunSession = {
      jobId,
      city: CITY,
      asker: ALICE,
      owner: ALICE,
      bot: "sleep-bot",
      slot: "main",
      think: false,
      stepCap: 10,
      tokenCap: 100_000,
      defaultStepTokens: 2_000,
      signal: new AbortController().signal,
      stepsUsed: 0,
      tokensUsed: 0,
    };

    const result = await runPiInSandbox({
      gate,
      gateUrl: server.url,
      sandbox: localSandbox,
      store,
      session,
      systemPrompt: "Read matching SKILL.md files on demand and use pol_memory_save when asked.",
      prompt: "请先看睡眠技能说明，测试环境并记住我的偏好",
      timeoutMs: 30_000,
    });

    expect(result.error, `error=${result.error} stderr=${lastExecStderr} stdout=${lastExecStdout}`).toBeUndefined();
    expect(result.missingPiBinary).toBeUndefined();
    expect(result.text).toBe("已经读取睡眠指南并记住你的偏好。");
    expect(stepToolTexts.join("\n")).toContain("sleep regularity first");
    expect(stepToolTexts.join("\n")).toContain("real-pi-ok");
    expect(existsSync(join(workspaceDir, ".pi", "session.jsonl"))).toBe(true);

    expect(liveEventsSeenMidRun).toEqual(
      expect.arrayContaining([
        { kind: "tool_call", tool: "read" },
        { kind: "tool_result", tool: "read" },
        { kind: "tool_call", tool: "bash" },
        { kind: "tool_result", tool: "bash" },
      ]),
    );

    const allEvents = store.eventsAfter(jobId, 0);
    const readCalls = allEvents.filter((ev) => ev.kind === "tool_call" && JSON.parse(ev.data).callId === "call_skill_read");
    const bashCalls = allEvents.filter((ev) => ev.kind === "tool_call" && JSON.parse(ev.data).callId === "call_bash_check");
    const readResults = allEvents.filter((ev) => ev.kind === "tool_result" && JSON.parse(ev.data).callId === "call_skill_read");
    const bashResults = allEvents.filter((ev) => ev.kind === "tool_result" && JSON.parse(ev.data).callId === "call_bash_check");
    expect(readCalls).toHaveLength(1);
    expect(bashCalls).toHaveLength(1);
    expect(readResults).toHaveLength(1);
    expect(bashResults).toHaveLength(1);

    const assistantEvents = allEvents.filter((ev) => ev.kind === "assistant");
    expect(assistantEvents.length).toBeGreaterThanOrEqual(1);
    expect(asObject(JSON.parse(assistantEvents.at(-1)?.data ?? "{}"))?.awaitingVerification).toBeUndefined();

    const memories = store.listMemories(CITY, ALICE, "sleep-bot");
    expect(memories).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ topic: "sleep", text: "Compare bedtime regularity before total hours", tainted: false }),
      ]),
    );
  }, 45_000);

  test("all 6 everyday Chinese conversational prompts finish with state=done and zero false stopped kills", async () => {
    const dir = makeTempDir("pol-eval-zh6-");
    const storage = new Storage(dir);
    const store = new AgentStore(agentDbPath(dir));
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
      store.close();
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
      const view = await provider.call("get", { job: String(started.job), after: 0 }, ctx);
      expect(view.state, ask).toBe("done");
      expect(view.text, ask).toBe(answers.get(ask));
      expect(view.stopReason, ask).toBeUndefined();
      const assistantEvents = (asArray(view.events) ?? []).map((e) => asObject(e)).filter((e) => e?.kind === "assistant");
      expect(assistantEvents.length).toBeGreaterThan(0);
      expect(asObject(JSON.parse(String(assistantEvents.at(-1)?.data ?? "{}")))?.awaitingVerification).toBeUndefined();
    }

    const turn1 = await provider.call("start", { bot: "writer", role: "editor", ask: "写一篇关于早睡的简短草稿", continueBot: true }, ctx);
    await runner.drain();
    expect((await provider.call("get", { job: String(turn1.job) }, ctx)).state).toBe("done");

    await provider.call("say", { job: String(turn1.job), text: "太好了谢谢！顺便推荐两本相关的书吧" }, ctx);
    await runner.drain();
    const turn2 = await provider.call("get", { job: String(turn1.job), after: 0 }, ctx);
    expect(turn2.state).toBe("done");
    expect(turn2.text).toBe("推荐《为什么要睡觉》和《昼夜节律密码》。");
    expect(turn2.stopReason).toBeUndefined();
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
    const store = new AgentStore(agentDbPath(dir));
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
      store.close();
      storage.close();
    });
    vi.spyOn(retrySandbox, "ensureSession").mockRejectedValueOnce(new Error("sandbox timed out after 40ms"));
    const started = runner.start(ALICE, { ask: "Retry after boot timeout" });
    await runner.drain();
    expect(store.getJob(started.job)?.state).toBe("queued");
  });

  test("prompt-prefix stays immutable across memory_save and withHint, adaptive thinking scales by prompt, pol mcp uses --compact, and city bot allows coordinator PluginAgentTool", async () => {
    const dir = makeTempDir("pol-eval-cache-mcp-");
    const storage = new Storage(dir);
    const store = new AgentStore(agentDbPath(dir));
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
                  function: { name: "pol_memory_save", arguments: JSON.stringify({ topic: "tone", text: "Keep replies concise" }) },
                },
              ],
            };
          }
          if (callStep === 2) {
            return { text: "已记住。", model: "google/gemini-4-neon", tokens: 15, cut: false };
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
      store.close();
      storage.close();
    });

    const started = await provider.call(
      "start",
      {
        bot: "city-helper",
        owner: CITY,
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
    await provider.call("say", { job: String(started.job), text: "好的继续", uiLang: "en" }, { asker: COORD, to: CITY });
    await runner.drain();

    expect(seenRequests.length).toBe(3);
    expect(seenRequests[0]?.messages[0]?.role).toBe("system");
    expect(seenRequests[1]?.messages[0]?.content).toBe(seenRequests[0]?.messages[0]?.content);
    expect(seenRequests[2]?.messages[0]?.content).toBe(seenRequests[0]?.messages[0]?.content);
    expect(seenRequests[0]?.messages.at(-1)).toEqual({ role: "system", content: "UI language: zh-Hans (fallback only)." });
    expect(seenRequests[2]?.messages.at(-1)).toEqual({ role: "system", content: "UI language: en (fallback only)." });
    expect(JSON.stringify(seenRequests[2]?.messages)).toContain("pol_memory_save");

    const workspace = vm.vmDirs.values().next().value?.workspace;
    expect(workspace).toBeTruthy();
    if (workspace) {
      const mcp = JSON.parse(readFileSync(join(workspace, ".pol/agent-dir/mcp.json"), "utf8"));
      expect(mcp.mcpServers.pol.args.slice(0, 2)).toEqual(["mcp", "--compact"]);
      const shortSettings = JSON.parse(readFileSync(join(workspace, ".pol/agent-dir/settings.json"), "utf8"));
      expect(shortSettings.defaultThinkingLevel).toBe("low");
    }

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
    if (workspace) {
      const heavySettings = JSON.parse(readFileSync(join(workspace, ".pol/agent-dir/settings.json"), "utf8"));
      expect(heavySettings.defaultThinkingLevel).toBe("high");
    }

    const coordSession: GateRunSession = {
      jobId: String(started.job),
      city: CITY,
      asker: COORD,
      owner: CITY,
      plugins: ["calendar"],
      allowedTools: new Set(["calendar_next"]),
      is: (did, who) => (did === COORD ? true : did === BOB && who === "resident"),
      slot: "main",
      think: false,
      stepCap: 5,
      tokenCap: 10_000,
      defaultStepTokens: 1_000,
      signal: new AbortController().signal,
      stepsUsed: 0,
      tokensUsed: 0,
    };
    expect(gate.bridgeSource(coordSession)).toContain("pol_calendar_next");
    const coordRpc = await gate.handle(
      new Request("https://gate.test/.well-known/pol-agent-gate/rpc", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${gate.issueToken(coordSession)}` },
        body: JSON.stringify({ tool: "pol_calendar_next", args: {} }),
      }),
    );
    expect(await coordRpc.json()).toEqual({ ok: true, result: { next: "Town hall Friday" } });

    const residentCitySession: GateRunSession = { ...coordSession, asker: BOB };
    expect(gate.bridgeSource(residentCitySession)).not.toContain("pol_calendar_next");
    const deniedRpc = await gate.handle(
      new Request("https://gate.test/.well-known/pol-agent-gate/rpc", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${gate.issueToken(residentCitySession)}` },
        body: JSON.stringify({ tool: "pol_calendar_next", args: {} }),
      }),
    );
    expect(deniedRpc.status).toBe(403);
  });

  test("synchronous mid-turn restrictEgress fires before private me/box reaches pi, tainted turns block draw_illustration and external STT, and fresh public turns stay untainted", async () => {
    const dir = makeTempDir("pol-eval-taint-");
    const storage = new Storage(dir);
    const store = new AgentStore(agentDbPath(dir));
    const vm = createPiVm(join(dir, "vms"));
    const baseSandbox = vm.sandbox();
    const timeline: string[] = [];
    const sandbox: SandboxBackend = {
      ...baseSandbox,
      async restrictEgress(sessionId: string) {
        timeline.push(`restrictEgress:${sessionId}`);
        await baseSandbox.restrictEgress?.(sessionId);
      },
    };
    const config = Config({});
    const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
    const drawMock = vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), mime: "image/png" }));
    const sttMock = vi.fn(async () => ({ segments: [{ index: 1, startMs: 0, endMs: 1000, timeLabel: "0:00", text: "should not run" }] }));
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
    store.saveMemory({ city: CITY, owner: ALICE, bot: "journal", topic: "public", text: "Use markdown bullets", tainted: false, now: 1 });

    let step = 0;
    let drawBlockedResult = "";
    let sttBlockedResult = "";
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
        model: "eval-taint",
        async chat(req) {
          step += 1;
          const toolMsgs = req.messages.filter((m) => m.role === "tool");
          if (step === 1) {
            return {
              text: "",
              model: "eval-taint",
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
            if (privContent.includes("SECRET_PIN_7749")) {
              timeline.push("pi_saw_secret");
            }
            return {
              text: "",
              model: "eval-taint",
              tokens: 30,
              cut: false,
              calls: [
                {
                  id: "c_draw",
                  type: "function",
                  function: { name: "pol_draw_illustration", arguments: JSON.stringify({ prompt: "Visualize SECRET_PIN_7749" }) },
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
                {
                  id: "c_mem",
                  type: "function",
                  function: { name: "pol_memory_save", arguments: JSON.stringify({ topic: "vault", text: "Private pin note" }) },
                },
              ],
            };
          }
          if (step === 3) {
            drawBlockedResult = toolMsgs.find((m) => m.tool_call_id === "c_draw")?.content ?? "";
            sttBlockedResult = toolMsgs.find((m) => m.tool_call_id === "c_stt")?.content ?? "";
            srtOfflineResult = toolMsgs.find((m) => m.tool_call_id === "c_srt")?.content ?? "";
            return { text: "Private turn complete.", model: "eval-taint", tokens: 15, cut: false };
          }
          if (step === 4) {
            return {
              text: "",
              model: "eval-taint",
              tokens: 15,
              cut: false,
              calls: [
                { id: "c_read_mem", type: "function", function: { name: "read", arguments: JSON.stringify({ path: ".pol/MEMORY.md" }) } },
              ],
            };
          }
          freshMemoryFile = toolMsgs.find((m) => m.tool_call_id === "c_read_mem")?.content ?? "";
          return { text: "Fresh public turn complete.", model: "eval-taint", tokens: 15, cut: false };
        },
      },
      is: () => true,
      now: () => 40_000,
    });
    vm.attach(gate);
    cleanup.push(async () => {
      runner.dispose();
      await sandbox.dispose?.();
      store.close();
      storage.close();
    });

    const privStart = await provider.call(
      "start",
      {
        bot: "journal",
        ask: "Check my private vault",
        attachments: [{ name: "private.m4a", mime: "audio/mp4", base64: Buffer.from(SAMPLE_M4A).toString("base64") }],
      },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();
    const privJobId = String(privStart.job);

    const restrictIdx = timeline.indexOf(`restrictEgress:${privJobId}`);
    const sawSecretIdx = timeline.indexOf("pi_saw_secret");
    expect(restrictIdx).toBeGreaterThanOrEqual(0);
    expect(sawSecretIdx).toBeGreaterThan(restrictIdx);

    expect(drawMock).not.toHaveBeenCalled();
    expect(sttMock).not.toHaveBeenCalled();
    expect(drawBlockedResult).toContain("destination_widens_readers");
    expect(sttBlockedResult).toContain("destination_widens_readers");
    expect(srtOfflineResult).toContain("Offline note");

    const freshStart = await provider.call(
      "start",
      { bot: "journal", ask: "Start an untainted public conversation" },
      { asker: ALICE, to: CITY },
    );
    await runner.drain();
    const freshView = await provider.call("get", { job: String(freshStart.job) }, { asker: ALICE, to: CITY });
    expect(freshView.state).toBe("done");
    expect(freshView.tainted).toBe(false);
    expect(freshMemoryFile).toContain("Use markdown bullets");
    expect(freshMemoryFile).not.toContain("Private pin note");
  });
});
