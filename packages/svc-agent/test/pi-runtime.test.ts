import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { memoryQuota } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { agentMeter, Config, coordinatorMeter } from "../src/agent.ts";
import { AgentGate, type AgentGateOptions, buildPolPiBridgeSource, type GateRunSession, runPiInSandbox } from "../src/gate.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/loop.ts";
import type { SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const gateUrl = "https://example.org/pol-agent-gate";
const answer = { text: "Delivered", tokens: 125, model: "deepseek-flash", cut: false };

function fixture(
  chat: (request: AgentChatRequest) => Promise<AgentChatAnswer> = async () => answer,
  options: Partial<AgentGateOptions> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "pi-runtime-"));
  const store = new AgentStore(agentDbPath(dir));
  onTestFinished(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const tools = new ToolRegistry();
  const { meter } = memoryQuota(() => 0).register(agentMeter(Config({})));
  const gate = new AgentGate({ city, store, tools, meter, taint: tools.taint, callModel: (_id, req) => chat(req), ...options });
  const { job } = store.createJob({
    city,
    asker,
    owner: city,
    role: "editor",
    ask: "Write",
    slot: "writing",
    think: false,
    messages: [],
    now: 1,
  });
  const session: GateRunSession = {
    jobId: job.id,
    city,
    asker,
    owner: city,
    slot: "writing",
    think: false,
    stepCap: 5,
    tokenCap: 5000,
    defaultStepTokens: 1000,
    signal: new AbortController().signal,
    stepsUsed: 0,
    tokensUsed: 0,
  };
  const request = (body: object = {}) =>
    gate.handle(
      new Request(`${gateUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${gate.issueToken(session)}`, "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "Write" }], ...body }),
      }),
    );
  const run = (stdout: string, exitCode = 0, stageFiles?: SandboxBackend["stageFiles"]) =>
    runPiInSandbox({
      gate,
      gateUrl,
      store,
      session,
      systemPrompt: "Write",
      prompt: "Write",
      timeoutMs: 5000,
      sandbox: { name: "test", stageFiles: stageFiles ?? (async () => {}), exec: async () => ({ stdout, stderr: "", exitCode }) },
    });
  return { session, request, run, store, meter };
}

function end(content: string, stopReason: string) {
  return `${JSON.stringify({ type: "message_end", message: { role: "assistant", content, stopReason } })}\n`;
}

test("a successful process must still return a final assistant message", async () => {
  const { run } = fixture();
  expect((await run("")).error).toMatch(/final/i);
  expect((await run(`${end("Looking up", "toolUse")}\n[truncated 2000 chars]`)).error).toMatch(/truncated/i);
  expect((await run(end("Looking up", "toolUse") + end("", "stop"))).error).toMatch(/final/i);
  expect((await run(end("Returning", "length"))).error).toMatch(/output limit/i);
  expect((await run(end("Interrupted", "aborted"))).error).toMatch(/aborted/i);
  expect((await run(end("Partial", "stop"), 1)).error).toMatch(/exited/i);
  expect(await run(end("Looking up", "toolUse") + end("Done", "stop"))).toMatchObject({ text: "Done" });
});

test("local limits are terminal for pi and never reported as upstream throttling", async () => {
  const { session, request } = fixture();
  session.stepsUsed = session.stepCap;
  expect((await request()).status).toBe(403);
  session.stepsUsed = 0;
  session.tokensUsed = session.tokenCap;
  expect((await request()).status).toBe(403);
});

test("pi sees the bot's routed model and disabled thinking, unknown limits stay unspecified", async () => {
  for (const model of ["deepseek-flash", "custom"]) {
    const { run, request, session } = fixture(
      async (req) => {
        expect(req.think).toBe(false);
        expect(req.slot).toBe("writing");
        return answer;
      },
      {
        modelForSlot: (slot) => {
          expect(slot).toBe("writing");
          return { provider: "deepseek", model };
        },
      },
    );
    const files = new Map<string, string>();
    await run(end("Done", "stop"), 0, async (_, staged) => {
      for (const file of staged) files.set(file.path, Buffer.from(file.bytes).toString());
    });
    const declared = JSON.parse(files.get(".pol/agent-dir/models.json") ?? "{}").providers["pol-gate"].models[0];
    expect(declared.id).toBe(model);
    if (model === "deepseek-flash") {
      expect(declared).toMatchObject({ contextWindow: 1_000_000, maxTokens: 393216, input: ["text"] });
      expect(declared.cost.input).toBeGreaterThan(0);
    } else {
      expect(declared.contextWindow).toBeUndefined();
      expect(declared.cost).toBeUndefined();
    }
    expect(JSON.parse(files.get(".pol/agent-dir/settings.json") ?? "{}")).toMatchObject({
      defaultModel: model,
      defaultThinkingLevel: "off",
    });
    expect((await request({ reasoning_effort: "high", model: "other" })).status).toBe(200);
    expect(session.stepsUsed).toBe(1);
  }
});

const usage = {
  inputTokens: 112,
  outputTokens: 13,
  cacheReadTokens: 72,
  cacheWriteTokens: 4,
  estimated: false,
  costMicros: 49,
  costSource: "provider" as const,
};

test.each(["json", "sse", "delta"])("gate relays prompt, completion and cache usage to pi via %s", async (mode) => {
  const { request, store, session } = fixture(async (req) => {
    if (mode === "delta") req.onDelta?.(answer.text);
    return { ...answer, usage };
  });
  const res = await request({ stream: mode !== "json" });
  const raw = await res.text();
  const frame =
    mode === "json"
      ? raw
      : raw
          .split("\n")
          .find((line) => line.includes('"usage"'))
          ?.slice(6);
  expect(JSON.parse(frame ?? "{}").usage).toMatchObject({
    prompt_tokens: 112,
    completion_tokens: 13,
    total_tokens: 125,
    prompt_tokens_details: { cached_tokens: 72 },
  });
  expect(JSON.stringify(store.eventsAfter(session.jobId, 0))).toContain("costMicros");
});

test("monthly coordinator spend follows the caller across city jobs while retaining the city cap", async () => {
  let now = Date.UTC(2026, 2, 1);
  const quota = memoryQuota(() => now);
  const meter = quota.register({ ...agentMeter(Config({})), perPerson: 1, perCity: 250 }).meter;
  const monthly = quota.register({
    ...coordinatorMeter(Config({})),
    perPerson: 98,
  }).meter;
  const call = async (person: string) => {
    const { request, session } = fixture(async () => ({ ...answer, usage }), { meter, monthly, is: (did) => did === person });
    Object.assign(session, { asker: person });
    return request();
  };
  expect((await call(asker)).status).toBe(200);
  expect((await call(asker)).status).toBe(200);
  expect(monthly.used(asker)).toBe(98);
  expect(monthly.used(city)).toBe(0);
  expect(quota.overview().monthMicros).toBe(98);
  const other = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
  expect(await (await call(other)).text()).toContain("City daily");
  expect((await call(asker)).status).toBe(403);
  now += 86_400_000;
  expect(await (await call(asker)).text()).toContain("monthly agent budget");
  expect((await call(other)).status).toBe(200);
  expect(monthly.used(other)).toBe(49);
  now = Date.UTC(2026, 3, 1);
  expect((await call(asker)).status).toBe(200);
  expect(monthly.used(asker)).toBe(49);
});

test("coordinator allowance defaults to USD 100 per month and does not apply to residents", async () => {
  const quota = memoryQuota(() => 0);
  const config = Config({});
  const monthly = quota.register(coordinatorMeter(config)).meter;
  const meter = quota.register({ ...agentMeter(config), perPerson: 100 }).meter;
  expect(monthly.perPerson()).toBe(100_000_000);
  const { request, session } = fixture(async () => ({ ...answer, usage }), { meter, monthly, is: () => false });
  Object.assign(session, { owner: asker });
  expect((await request()).status).toBe(200);
  expect((await request()).status).toBe(403);
  expect(monthly.used(asker)).toBe(0);
  expect(quota.overview().monthMicros).toBe(49);
});

test("Pi bounds CLI JSON before it enters history and retains full data, cursor and sync status in the VM", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-cli-output-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const bridge = join(dir, "bridge.mjs");
  writeFileSync(bridge, buildPolPiBridgeSource());
  const plugin = await import(pathToFileURL(bridge).href);
  type Hook = (event: unknown, ctx: { cwd: string }) => Promise<{ content: { text: string }[] } | undefined>;
  const hooks = new Map<string, Hook>();
  plugin.default({ registerTool() {}, on: (key: string, hook: Hook) => hooks.set(key, hook) });
  const handle = hooks.get("tool_result");
  if (!handle) throw new Error("missing tool_result handler");
  const result = (text: string, details?: object) =>
    handle({ toolName: "bash", input: { command: "pol archive list --json" }, content: [{ type: "text", text }], details }, { cwd: dir });
  expect(await result('{"ok":true}')).toBeUndefined();
  for (const bytes of [3200, 16000]) {
    const blocks = Array.from({ length: 8 }, (_, i) => ({ title: `Talk ${i}`, ref: `ref-${i}`, body: "文".repeat(bytes) }));
    const original = JSON.stringify({ ok: true, data: { count: 8, blocks, nextCursor: "8" }, sync: { settled: false, offline: true } });
    const fullOutputPath = join(dir, "large.json");
    writeFileSync(fullOutputPath, original);
    const patch = bytes === 3200 ? await result(original) : await result(original.slice(-38000), { fullOutputPath });
    const text = patch?.content[0]?.text ?? "";
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16384);
    const parsed = JSON.parse(text);
    expect(parsed).toMatchObject({
      ok: true,
      data: { count: 8, nextCursor: "8" },
      sync: { settled: false, offline: true },
      truncated: true,
    });
    expect(parsed.data.blocks.map((b: { ref: string }) => b.ref)).toEqual(blocks.map((b) => b.ref));
    expect(readFileSync(parsed.fullOutputPath, "utf8")).toBe(original);
    expect(text).not.toContain("文".repeat(400));
  }
});
