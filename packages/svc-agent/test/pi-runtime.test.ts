import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type AssistantMessage,
  type ImageContent,
  isRecoverableLength,
  type Message,
  type Model,
  normalizeContext,
} from "@earendil-works/pi-ai";
import { stream } from "@earendil-works/pi-ai/api/openai-completions";
import { memoryQuota, ProviderError } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { agentMeter, Config } from "../src/agent.ts";
import { AgentGate, type AgentGateOptions, agentChatPurpose, type GateRunSession, runPiInSandbox } from "../src/gate.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/loop.ts";
import { PI_OUTPUT_FILTER } from "../src/pi-output.ts";
import type { SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiToolResultHook } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { verifyDelivery } from "../src/verification.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const gateUrl = "https://example.org/pol-agent-gate";
const answer = { text: "Delivered", tokens: 125, model: "deepseek-flash", cut: false };

function fixture(
  chat: (request: AgentChatRequest) => Promise<AgentChatAnswer> = async () => answer,
  options: Partial<AgentGateOptions> = {},
  limits: Partial<Pick<GateRunSession, "defaultStepTokens" | "tokenCap" | "think" | "signal">> = {},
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
    ...limits,
  };
  const request = (body: object = {}) =>
    gate.handle(
      new Request(`${gateUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${gate.issueToken(session)}`, "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "Write" }], ...body }),
      }),
    );
  const run = (stdout: string, exitCode = 0, stageFiles?: SandboxBackend["stageFiles"], timedOut = false) =>
    runPiInSandbox({
      gate,
      gateUrl,
      store,
      session,
      systemPrompt: "Write",
      prompt: "Write",
      timeoutMs: 5000,
      sandbox: { name: "test", stageFiles: stageFiles ?? (async () => {}), exec: async () => ({ stdout, stderr: "", exitCode, timedOut }) },
    });
  return { session, request, run, store, meter, gate };
}

test("past memory writes stay in the session record without reintroducing obsolete values as tool evidence", async () => {
  const sent: unknown[] = [];
  const { request } = fixture(async (input) => {
    sent.push(input.messages);
    return { text: "OK", tokens: 10, model: "test", cut: false };
  });
  const call = (id: string, name: string, text: string) => ({
    id,
    type: "function",
    function: { name, arguments: JSON.stringify({ text }) },
  });
  const messages = [
    { role: "user", content: "Remember what we agreed on" },
    {
      role: "assistant",
      content: "",
      tool_calls: [call("old", "pol_memory_save", "Old preference"), call("keep", "pol_get_record", "Record")],
    },
    { role: "tool", tool_call_id: "old", content: "Old preference" },
    { role: "tool", tool_call_id: "keep", content: "Current record" },
    { role: "assistant", content: "Saved" },
    { role: "user", content: "Please revise the preference" },
    { role: "assistant", content: "", tool_calls: [call("new", "pol_memory_save", "Updated preference")] },
    { role: "tool", tool_call_id: "new", content: "Updated preference" },
  ];
  expect((await request({ messages, stream: true })).ok).toBe(true);
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sent)).toContain("Old preference");
  expect(JSON.stringify(sent)).toContain("Updated preference");
  expect(JSON.stringify(sent)).toContain("Current record");
  expect(JSON.stringify(sent)).toContain("Remember what we agreed on");
});

function end(content: string, stopReason: string) {
  return `${JSON.stringify({ type: "message_end", message: { role: "assistant", content, stopReason } })}\n`;
}

test("Pi child requests can only complete their brief once and use the parent's budget without publishing a draft", async () => {
  const calls: AgentChatRequest[] = [];
  const tools = new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 5000 }));
  const { gate, session, store } = fixture(
    async (req) => {
      calls.push(req);
      return { ...answer, text: "Reviewed" };
    },
    { tools },
  );
  const rpc = (token: string | undefined, route: string, value: unknown) =>
    gate.handle(
      new Request(gateUrl + route, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(value),
      }),
    );
  const invoke = { tool: "pol_subagents", args: { mode: "parallel", tasks: ["outline", "review"] } };
  const responses: number[] = [];
  const results: unknown[] = [];
  const requests: string[] = [];
  const result = await runPiInSandbox({
    gate,
    gateUrl,
    store,
    session,
    systemPrompt: "Test",
    prompt: "Test",
    timeoutMs: 8000,
    sandbox: {
      name: "fixture",
      async stageFiles() {},
      async exec({ env, code }) {
        const token = env?.POL_GATE_TOKEN;
        if (env?.POL_BRIEF) {
          requests.push(code);
          responses.push((await rpc(token, "/rpc", invoke)).status);
          const input = { stream: true, messages: [{ role: "user", content: env.POL_BRIEF }] };
          responses.push((await rpc(token, "/v1/chat/completions", input)).status);
          responses.push((await rpc(token, "/v1/chat/completions", input)).status);
          return { exitCode: 0, stdout: "Reviewed", stderr: "" };
        }
        for (let i = 0; i < 2; i++) results.push(await (await rpc(token, "/rpc", invoke)).json());
        return { exitCode: 0, stdout: end("Done", "stop"), stderr: "" };
      },
    },
  });
  expect(result).toMatchObject({ text: "Done", tokensUsed: 250, stepsUsed: 2 });
  expect(results[0]).toEqual({
    ok: true,
    result: [
      { status: "completed", result: "Reviewed" },
      { status: "completed", result: "Reviewed" },
    ],
  });
  expect(results[1]).toEqual(results[0]);
  expect(responses.sort()).toEqual([200, 200, 401, 401, 403, 403]);
  expect(requests).toHaveLength(2);
  for (const code of requests) {
    expect(code).toContain("--no-tools --no-mcp --no-extensions --no-skills --no-context-files");
    expect(code).toContain("--no-session");
  }
  for (const req of calls) {
    expect(req.tools).toBeUndefined();
    expect(req.purpose).toBe("tool");
  }
  expect(store.eventsAfter(session.jobId, 0).some((e) => e.kind === "assistant" || e.kind === "deliverable")).toBe(false);
});

test("A Pi child never spends the final step needed for the parent to answer", async () => {
  const { gate, session, store } = fixture();
  session.stepsUsed = session.stepCap - 1;
  let launches = 0;
  const opts = {
    gate,
    gateUrl,
    store,
    session,
    systemPrompt: "",
    prompt: "Test",
    timeoutMs: 5000,
    sandbox: {
      name: "fixture",
      async exec() {
        launches++;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    },
  };
  const results = await gate.delegate(opts, { mode: "parallel", tasks: ["review"] }, session.signal);
  expect(launches).toBe(0);
  expect(results).toEqual([{ status: "failed" }]);
});

function filterTrace(events: unknown[]) {
  const filtered = spawnSync(process.execPath, ["--input-type=module", "-e", PI_OUTPUT_FILTER], {
    input: events.map((event) => JSON.stringify(event)).join("\n"),
    encoding: "utf8",
  });
  expect(filtered.status, filtered.stderr).toBe(0);
  return filtered.stdout;
}

test("Pi accepts only a settled round in which every final tool call terminated successfully", async () => {
  const { run } = fixture();
  const call = { type: "toolCall", name: "structured_output", id: "final" };
  const details = { headline: "A", summary: "An answer", actionItems: [] };
  const message = { role: "assistant", stopReason: "toolUse", content: [call] };
  const start = { type: "message_end", message };
  const finish = {
    type: "tool_execution_end",
    toolCallId: call.id,
    toolName: call.name,
    isError: false,
    result: { terminate: true, details, content: [{ type: "text", text: "Saved" }] },
  };
  const ended = { type: "agent_end", messages: [message], willRetry: false };
  const settled = { type: "agent_settled", aborted: false };
  expect(await run(filterTrace([start, finish, ended, settled]))).toMatchObject({ text: JSON.stringify(details) });
  for (const events of [
    [start, finish],
    [start, { ...finish, toolCallId: "older" }, ended, settled],
    [start, { ...finish, isError: true }, ended, settled],
    [start, { ...finish, result: { ...finish.result, terminate: false } }, ended, settled],
    [start, finish, { ...ended, willRetry: true }, settled],
    [start, finish, { ...ended, messages: [{ ...message, content: [call, { ...call, id: "other" }] }] }, settled],
    [start, finish, ended, settled, { type: "agent_start" }],
    [start, finish, ended, settled, { type: "message_end", message: { role: "assistant", content: "", stopReason: "length" } }],
  ])
    expect((await run(filterTrace(events))).error).toBeTruthy();
  expect((await run(filterTrace([start, finish, ended, { ...settled, aborted: true }]))).interruption?.kind).toBe("aborted");
});

test("Pi rewrites stale MCP configuration on every run and restricts app tools to public reads", async () => {
  const { gate, store, session } = fixture();
  const config = async (plugins: string[], records: boolean, allowNet = true) => {
    const files = new Map<string, string>();
    await runPiInSandbox({
      gate,
      store,
      gateUrl,
      session: {
        ...session,
        plugins,
        allowedTools: new Set(records ? ["search_records"] : []),
        citySite: "https://example.org",
        pluginSchemas: '{"notes":{"create":{"effect":"read"}}}',
      },
      allowNet,
      systemPrompt: "Test",
      prompt: "Test",
      timeoutMs: 5000,
      sandbox: {
        name: "test",
        async stageFiles(_, staged) {
          for (const file of staged) files.set(file.path, Buffer.from(file.bytes).toString());
        },
        async exec() {
          return { exitCode: 0, stdout: end("ok", "stop"), stderr: "" };
        },
      },
    });
    return {
      servers: JSON.parse(files.get(".pol/agent-dir/mcp.json") ?? "null")?.mcpServers,
      settings: JSON.parse(files.get(".pol/agent-dir/settings.json") ?? "null"),
    };
  };
  const { servers, settings } = await config(["notes", "archive", "post", "invalid,*"], true);
  expect(servers?.pol).toMatchObject({ command: "pol", exposure: "deferred" });
  expect(servers.pol.args).toContain("archive,post");
  expect(JSON.parse(servers.pol.args[servers.pol.args.indexOf("--pass") + 1])).toEqual({ allow: ["archive", "post"], effects: ["read"] });
  expect(settings.defaultTools).toEqual(expect.arrayContaining(["+codemode", "+tool_search"]));
  expect((await config([], true)).servers).toEqual({});
  expect((await config(["archive"], false)).servers).toEqual({});
  expect((await config(["archive"], true, false)).servers).toEqual({});
  expect((await config(["notes"], true)).servers).toEqual({});
});

test("Only a matched archive MCP call supplies shortlist evidence, without logging the passage", async () => {
  const { run, session, store } = fixture();
  const tool = { toolName: "mcp__pol__archive_index", toolCallId: "index-1" };
  const data = {
    count: 1,
    snapshot: "snapshot",
    syncing: false,
    items: [{ ref: "ref-one", title: "An article", summary: "private passage" }],
  };
  const trace = filterTrace([
    { type: "tool_execution_start", ...tool, args: { limit: 1 } },
    {
      type: "tool_execution_end",
      ...tool,
      isError: false,
      result: { content: [{ type: "text", text: JSON.stringify({ ok: true, data }) }], structuredContent: { data } },
    },
    { type: "message_end", message: { role: "assistant", content: "ref-one", stopReason: "stop" } },
  ]);
  expect(trace).not.toContain("private passage");
  await run(trace);
  const events = store.eventsAfter(session.jobId, 0);
  const verify = (rows: typeof events) =>
    verifyDelivery({
      text: "ref-one",
      events: rows,
      goal: { kind: "shortlist", count: 1 },
      deliverables: [],
      readable: () => false,
      published: [],
      pending: false,
    });
  expect(verify(events).ok).toBe(true);
  expect(verify(events.filter((e) => e.kind !== "tool_call")).ok).toBe(false);
});

test("An explicit continuation reads the interrupted chain across a host restart without launching a child", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-workflow-restart-"));
  const path = agentDbPath(dir);
  let store = new AgentStore(path);
  onTestFinished(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { job } = store.createJob({ city, asker, owner: city, ask: "Review this", slot: "writing", think: false, messages: [], now: 100 });
  const first = store.inbox.claim(job.id, 101, () => 102);
  if (!first) throw new Error("No initial lease");
  store.inbox.dispatch(first, 102);
  const batch = { mode: "chain" as const, tasks: ["Draft", "Review", "Summarize"] };
  const controller = new AbortController();
  const db = store.workflowPath(job.id, first.taskId, batch, first);
  const { runSubagents } = await import("../src/subagents.ts");
  await expect(
    runSubagents(db, batch, controller.signal, async (brief) => {
      if (brief === "Draft") return "First review";
      controller.abort();
      return "No receipt";
    }),
  ).rejects.toThrow();
  store.close();
  store = new AgentStore(path);
  expect(store.recoverRunning(city, 1_000_000)).toEqual([job.id]);
  store.inbox.enqueue({ jobId: job.id, asker, prompt: "Recover the reviews", at: 1_000_001 }, "say");
  store.updateJob(job.id, { state: "queued", updatedAt: 1_000_001 });
  const lease = store.inbox.claim(job.id, 1_000_002, () => 1_000_003);
  if (!lease) throw new Error("No continuation lease");
  expect(lease.taskId).not.toBe(first.taskId);
  const { session, gate } = fixture(
    async () => {
      throw new Error("Unexpected model call");
    },
    { store },
  );
  let launches = 0;
  const opts = {
    gate,
    gateUrl,
    store,
    session: { ...session, jobId: job.id, lease },
    systemPrompt: "",
    prompt: "Continue",
    timeoutMs: 5000,
    sandbox: {
      name: "fixture",
      async exec() {
        launches++;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    },
  };
  const tools = new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 5000 }));
  const tool = tools.get("subagents");
  if (!tool) throw new Error("No subagents tool");
  const result = await tool.execute(
    { mode: "recover" },
    {
      city,
      asker,
      jobId: job.id,
      signal: session.signal,
      onSubagents: (request) => gate.delegate(opts, request, session.signal),
    },
  );
  expect(result).toEqual([{ status: "completed", result: "First review" }, { status: "aborted" }]);
  expect(launches).toBe(0);
  expect(store.previousWorkflow(lease, "someone-else")).toBeUndefined();
  expect(() => store.previousWorkflow(first, asker)).toThrow(/expired/);
});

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

test("the gate preserves inline image parts and never silently drops an image", async () => {
  const src = "data:image/png;base64,QUJD";
  const { request } = fixture(async (req) => {
    expect(req.messages[0]).toMatchObject({ content: "Read", images: [src] });
    return answer;
  });
  const message = (url: string) => ({
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Read" },
          { type: "image_url", image_url: { url } },
        ],
      },
    ],
  });
  expect((await request(message(src))).status).toBe(200);
  expect((await request(message("https://example.org/picture"))).status).toBe(400);
});

test("the shared Neon route keeps images in the Pi declaration and the subsequent tool conversation", async () => {
  const model = "google/gemini-4-neon";
  const image = "data:image/png;base64,QUJD";
  const received: AgentChatRequest[] = [];
  const { run, request } = fixture(
    async (req) => {
      received.push(req);
      return { ...answer, model };
    },
    { modelForSlot: () => ({ provider: "openrouter", model, zdr: true }) },
  );
  const files = new Map<string, string>();
  await run(end("Done", "stop"), 0, async (_, staged) => {
    for (const file of staged) files.set(file.path, Buffer.from(file.bytes).toString());
  });
  const declared = JSON.parse(files.get(".pol/agent-dir/models.json") ?? "{}").providers["pol-gate"].models;
  expect(declared).toMatchObject([{ id: model, input: ["text", "image"], contextWindow: 1_048_576 }]);
  const res = await request({
    model,
    messages: [
      { role: "user", content: "Read the slide" },
      { role: "assistant", content: "", tool_calls: [{ id: "pic", type: "function", function: { name: "read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "pic", content: "Slide" },
      { role: "user", content: [{ type: "image_url", image_url: { url: image } }] },
    ],
  });
  expect(res.status).toBe(200);
  expect(received[0]?.messages.at(-1)).toMatchObject({ role: "user", images: [image] });
});

async function imageConversation(gate: AgentGate, session: GateRunSession) {
  const dir = mkdtempSync(join(tmpdir(), "pi-context-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const bridge = join(dir, "bridge.mjs");
  writeFileSync(bridge, gate.bridgeSource(session));
  const plugin = await import(pathToFileURL(bridge).href);
  const model: Model<"openai-completions"> = {
    id: "google/gemini-4-neon",
    name: "Test",
    provider: "pol-gate",
    api: "openai-completions",
    baseUrl: `${gateUrl}/v1`,
    input: ["text", "image"],
    reasoning: true,
    contextWindow: 1_048_576,
    maxTokens: 1000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  type Projection = (event: { messages: Message[] }, ctx: { model: typeof model }) => { messages: Message[] } | undefined;
  let project: Projection = () => undefined;
  plugin.default({
    registerTool() {},
    on(key: string, hook: Projection) {
      if (key === "context_with_system") project = hook;
    },
  });
  const apiKey = gate.issueToken(session);
  return async (history: Message[]) => {
    const messages = (await project({ messages: history }, { model }))?.messages ?? history;
    return stream(model, normalizeContext({ messages }), {
      apiKey,
      fetch: async (url, init) => gate.handle(new Request(url, init)),
    }).result();
  };
}

test("Pi sends fresh images, keeps references in later text steps and revisits the latest batch on a follow-up", async () => {
  const seen: AgentChatRequest[] = [];
  const { gate, session, meter } = fixture(async (req) => {
    seen.push(req);
    const name = ["read", "write", "", "read"][seen.length - 1];
    if (!name) return answer;
    return {
      ...answer,
      text: ["The title is red.", "The chart rises.", "", "Checking the slide again."][seen.length - 1] ?? "",
      calls: [{ id: `call${seen.length}`, type: "function", function: { name, arguments: '{"path":"slide.png"}' } }],
    };
  });
  const ask = await imageConversation(gate, session);
  const image = { type: "image", mimeType: "image/png", data: "QUJD" } satisfies ImageContent;
  const chart = { ...image, data: "REVG" };
  const history: Message[] = [
    { role: "system", content: "Check slides", timestamp: 0 },
    { role: "user", content: [image], timestamp: 1 },
  ];
  const slides = [image, chart];
  const read = {
    role: "toolResult",
    toolCallId: "call1",
    toolName: "read",
    content: slides,
    isError: false,
    timestamp: 2,
  } satisfies Message;
  history.push(await ask(history), read);
  history.push(await ask(history), {
    ...read,
    toolCallId: "call2",
    toolName: "write",
    content: [{ type: "text", text: "Saved notes.md" }],
  });
  history.push(await ask(history), { role: "user", content: "What else?", timestamp: 3 });
  history.push(await ask(history), { ...read, toolCallId: "call4", content: [image] });
  expect((await ask(history)).stopReason).toBe("stop");
  const a = "data:image/png;base64,QUJD";
  const b = "data:image/png;base64,REVG";
  expect(seen.map((req) => req.messages.flatMap((m) => m.images ?? []))).toEqual([[a], [a, b], [], [a, b], [a]]);
  expect(seen.map(agentChatPurpose)).toEqual(["vision", "vision", "writing", "vision", "vision"]);
  expect(seen[2]?.messages).toMatchObject([
    { role: "system", content: "Check slides" },
    { role: "user", content: expect.stringMatching(/image.*omitted/i) },
    {
      role: "assistant",
      content: "The title is red.",
      tool_calls: [{ id: "call1", function: { arguments: expect.stringContaining("slide.png") } }],
    },
    { role: "tool", tool_call_id: "call1", content: expect.stringMatching(/image.*omitted/i) },
    { role: "assistant", content: "The chart rises.", tool_calls: [{ id: "call2" }] },
    { role: "tool", tool_call_id: "call2", content: "Saved notes.md" },
  ]);
  expect(history[1]).toMatchObject({ content: [image] });
  expect(read.content).toEqual([image, chart]);
  expect(meter.used(asker)).toBe(5 * answer.tokens);
});

test("changing models does not replay an entire previously answered gallery", async () => {
  const seen: AgentChatRequest[] = [];
  const { gate, session } = fixture(async (request) => {
    seen.push(request);
    return answer;
  });
  const ask = await imageConversation(gate, session);
  const reply = await ask([{ role: "user", content: "Read the gallery", timestamp: 0 }]);
  const history: Message[] = [{ role: "system", content: "Gallery", timestamp: 0 }];
  for (let i = 0; i < 90; i++) {
    history.push(
      {
        role: "user",
        content: [{ type: "image", mimeType: "image/png", data: Buffer.from([i]).toString("base64") }],
        timestamp: 2 * i + 1,
      },
      { ...reply, model: "deepseek-flash", timestamp: 2 * i + 2 },
    );
  }
  history.push({ role: "user", content: "Read the last picture again", timestamp: 181 });
  history.push(await ask(history), { role: "user", content: "Finish", timestamp: 183 });
  await ask(history);
  expect(seen.map((req) => req.messages.flatMap((m) => m.images ?? []))).toEqual([[], ["data:image/png;base64,WQ=="], []]);
});

test("Pi retains interrupted image inputs and one tool-only hop, then stops replaying them", async () => {
  const seen: AgentChatRequest[] = [];
  const { gate, session } = fixture(async (req) => {
    seen.push(req);
    if (seen.length === 1) return { ...answer, text: "Partial", cut: true };
    if (seen.length > 3) return answer;
    return { ...answer, text: "", calls: [{ id: `step${seen.length}`, function: { name: "ls", arguments: "{}" } }] };
  });
  const ask = await imageConversation(gate, session);
  const history: Message[] = [
    { role: "system", content: "Check slides", timestamp: 0 },
    {
      role: "user",
      content: [
        { type: "text", text: "Inspect the chart" },
        { type: "image", mimeType: "image/png", data: "QUJD" },
      ],
      timestamp: 1,
    },
  ];
  const cut = await ask(history);
  expect(cut.stopReason).toBe("length");
  history.push(cut);
  for (const step of [2, 3]) {
    const call = await ask(history);
    expect(call.stopReason).toBe("toolUse");
    history.push(call, {
      role: "toolResult",
      toolName: "ls",
      toolCallId: `step${step}`,
      content: [{ type: "text", text: `file${step}` }],
      isError: false,
      timestamp: step,
    });
  }
  history.push(await ask(history), { role: "user", content: [{ type: "image", mimeType: "image/png", data: "REVG" }], timestamp: 4 });
  expect((await ask(history)).stopReason).toBe("stop");
  const a = "data:image/png;base64,QUJD";
  expect(seen.map((req) => req.messages.flatMap((m) => m.images ?? []))).toEqual([[a], [a], [a], [], ["data:image/png;base64,REVG"]]);
  expect(seen[3]?.messages[1]?.content).toContain("Inspect the chart");
});

test.each(["QUJD", "REVG"])("Pi compares screenshot contents when checking repeated tool rounds (%s)", async (secondImage) => {
  const seen: AgentChatRequest[] = [];
  const { gate, session } = fixture(async (req) => {
    seen.push(req);
    const name = seen.length % 2 ? "read" : "ls";
    return { ...answer, calls: [{ id: `t${seen.length}`, function: { name, arguments: "{}" } }] };
  });
  const ask = await imageConversation(gate, session);
  const history: Message[] = [
    { role: "system", content: "Watch progress", timestamp: 0 },
    { role: "user", content: "Check again", timestamp: 1 },
  ];
  for (const [i, data] of ["QUJD", "", secondImage, ""].entries()) {
    history.push(await ask(history), {
      role: "toolResult",
      toolName: data ? "read" : "ls",
      toolCallId: `t${i + 1}`,
      content: data ? [{ type: "image", mimeType: "image/png", data }] : [{ type: "text", text: "chart.png" }],
      isError: false,
      timestamp: i + 2,
    });
  }
  await ask(history);
  expect(seen[4]?.messages[0]?.content).toBe("Watch progress");
  const trailing = seen[4]?.messages.at(-1);
  if (secondImage === "QUJD") {
    expect(trailing?.role).toBe("system");
    expect(trailing?.content).toMatch(/same tool calls returned the same results/i);
  } else {
    expect(trailing?.role).not.toBe("system");
  }
});

test("Pi sees the same output ceiling that the gate applies to the writing model", async () => {
  const model = "google/gemini-4-neon";
  const { run, request, session } = fixture(
    async (req) => {
      expect(req.maxTokens).toBe(16_384);
      return answer;
    },
    { modelForSlot: () => ({ provider: "openrouter", model, zdr: true }) },
    { defaultStepTokens: 16_384, tokenCap: 1_000_000 },
  );
  const files = new Map<string, string>();
  await run(end("Done", "stop"), 0, async (_, staged) => {
    for (const file of staged) files.set(file.path, Buffer.from(file.bytes).toString());
  });
  const [declared] = JSON.parse(files.get(".pol/agent-dir/models.json") ?? "{}").providers["pol-gate"].models;
  const reply: AssistantMessage = {
    role: "assistant",
    api: "openai-completions",
    provider: "pol-gate",
    model,
    timestamp: 0,
    content: [],
    stopReason: "length",
    usage: {
      input: 128_000,
      output: 16_384,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 144_384,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  expect(isRecoverableLength(reply, declared.maxTokens)).toBe(false);
  expect(isRecoverableLength({ ...reply, usage: { ...reply.usage, output: 16383 } }, declared.maxTokens)).toBe(true);
  expect(declared.contextWindow).toBe(1_048_576);
  expect(declared.thinkingLevelMap).toMatchObject({ high: "medium", off: "low" });
  expect((await request({ max_tokens: 65536 })).status).toBe(200);
  expect(session.stepsUsed).toBe(1);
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
      expect(declared).toMatchObject({ contextWindow: 1_000_000, maxTokens: session.defaultStepTokens, input: ["text", "image"] });
      expect(declared.cost.input).toBeGreaterThan(0);
    } else {
      expect(declared.contextWindow).toBeUndefined();
      expect(declared.cost).toBeUndefined();
    }
    expect(JSON.parse(files.get(".pol/agent-dir/settings.json") ?? "{}")).toMatchObject({
      defaultModel: model,
      retry: { enabled: false },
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

test("the caller pays for a city-owned bot, regardless of role", async () => {
  const quota = memoryQuota(() => 0);
  const meter = quota.register({ ...agentMeter(Config({})), perPerson: 125, perCity: 250 }).meter;
  const { request } = fixture(async () => ({ ...answer, usage }), { meter });
  expect((await request()).status).toBe(200);
  expect(meter.used(asker)).toBe(125);
  expect(meter.used(city)).toBe(0);
  expect((await request()).status).toBe(403);
  expect(quota.overview().monthMicros).toBe(49);
});

test("Pi bounds CLI JSON before it enters history and retains full data, cursor and sync status in the VM", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-cli-output-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const handle = await createPiToolResultHook(dir);
  const result = (text: string, details?: object) =>
    handle({ toolName: "bash", input: { command: "pol archive list --json" }, content: [{ type: "text", text }], details }, { cwd: dir });
  expect(await result('{"ok":true}')).toBeUndefined();
  const ref = "full-reference-".repeat(16);
  const cursor = "next-".repeat(55);
  const large = JSON.stringify({ data: { items: [{ ref, id: ref, body: "b".repeat(19000) }], nextCursor: cursor } });
  const clipped = await result(large);
  expect(JSON.parse(clipped?.content[0]?.text ?? "{}").data).toMatchObject({ items: [{ ref, id: ref }], nextCursor: cursor });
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
    expect(parsed.data).toHaveProperty("truncated", true);
    expect(text).not.toContain("文");
  }
  const page = JSON.stringify({
    ok: true,
    data: { items: Array.from({ length: 100 }, () => ({ ref, version: ref, title: "Long" })), nextCursor: cursor },
  });
  const event = (text: string, command: string) => ({ toolName: "bash", input: { command }, content: [{ type: "text", text }] });
  const overflow = await handle(event(page, "pol archive index --json"), { cwd: dir });
  const retry = JSON.parse(overflow?.content[0]?.text ?? "{}");
  expect(retry.data).toMatchObject({ truncated: true });
  expect(retry.data).not.toHaveProperty("nextCursor");
  expect(retry.data).not.toHaveProperty("items");
  expect(readFileSync(retry.fullOutputPath, "utf8")).toBe(page);
  const range = JSON.stringify({ ok: true, data: { ref, version: ref, content: "🚲".repeat(6000), nextOffset: 6000 } });
  const selected = await handle(event(range, "pol archive readRange --json"), { cwd: dir });
  const selectedRetry = JSON.parse(selected?.content[0]?.text ?? "{}");
  expect(selectedRetry.data).not.toHaveProperty("nextOffset");
  expect(readFileSync(selectedRetry.fullOutputPath, "utf8")).toBe(range);
  const blocked = JSON.stringify({ ok: false, error: { code: "forbidden", field: "ref" } });
  expect(await handle({ ...event(blocked, "pol archive readRange --json"), isError: true }, { cwd: dir })).toBeUndefined();
  const source = JSON.stringify({
    ok: true,
    data: { items: [{ ref, snapshot: cursor, permissions: [ref], body: "x".repeat(20000) }], nextCursor: cursor },
  });
  const generic = await handle(event(source, "pol events list --json"), { cwd: dir });
  expect(JSON.parse(generic?.content[0]?.text ?? "{}").data).toMatchObject({
    truncated: true,
    items: [{ ref, snapshot: cursor, permissions: [ref] }],
    nextCursor: cursor,
  });
});

test("a 500-source Pi trace preserves archive evidence without returning selected passages to the host log", async () => {
  const { run, store, session } = fixture();
  const trace: string[] = [];
  const append = (command: string, data: object) => {
    const tool = { toolName: "bash", toolCallId: `read-${trace.length}` };
    trace.push(JSON.stringify({ type: "tool_execution_start", ...tool, args: { command } }));
    const text = JSON.stringify({ ok: true, data, sync: { settled: true } });
    trace.push(JSON.stringify({ type: "tool_execution_end", ...tool, result: { content: [{ type: "text", text }] } }));
  };
  const refs = Array.from({ length: 500 }, (_, i) => `did:web:resident.example.org~${i === 19 ? "x".repeat(512) : `record-${i}`}`);
  const snapshot = "s".repeat(64);
  let cursor = "";
  for (let start = 0; start < refs.length; start += 20) {
    const items = refs.slice(start, start + 20).map((ref, i) => ({
      ref,
      id: "x".repeat(64),
      version: "v".repeat(64),
      title: `Event ${start + i}.`,
      kind: i % 2 ? "link" : "text",
      summary: "source".repeat(30),
      state: "open",
      pending: false,
      private: false,
    }));
    const nextCursor = start + items.length < refs.length ? `${snapshot}:${items.at(-1)?.ref}` : undefined;
    append(`pol archive index --json${cursor}`, {
      items,
      snapshot,
      count: items.length,
      nextCursor,
      hasMore: !!nextCursor,
      syncing: false,
    });
    if (nextCursor) cursor = ` --cursor '${nextCursor}'`;
  }
  append(`pol archive readRange --json --ref '${refs[19]}'`, { ref: refs[19], content: "SELECTED".repeat(200), hasMore: false });
  const text = [refs[0], refs[19], refs.at(-1)].join("\n");
  const input = `${trace.join("\n")}\n${end(text, "stop")}`;
  const filtered = spawnSync(process.execPath, ["--input-type=module", "-e", PI_OUTPUT_FILTER], { input, encoding: "utf8" });
  expect(filtered.status, filtered.stderr).toBe(0);
  expect(Buffer.byteLength(filtered.stdout)).toBeLessThan(130_000);
  expect(await run(filtered.stdout)).toMatchObject({ text });
  const events = store.eventsAfter(session.jobId, 0);
  const verdict = verifyDelivery({
    goal: { kind: "shortlist", count: 3 },
    text,
    events,
    deliverables: [],
    readable: () => false,
    published: [],
    pending: false,
  });
  expect(verdict).toEqual({ ok: true, references: [refs[0], refs[19], refs.at(-1)] });
  expect(filtered.stdout).not.toContain("SELECTED");
  const pages = events.filter((row) => row.kind === "tool_result").map((row) => JSON.parse(JSON.parse(row.data).result.output));
  expect(pages.flatMap((page) => page.data.items?.map((item: { ref: string }) => item.ref) ?? [])).toEqual(refs);
});

test("the host retains the failure when a provider stream breaks and a Pi error omits the reason", async () => {
  let retry = false;
  const { request, session, run } = fixture(async (req) => {
    if (retry) return answer;
    req.onDelta?.("partial");
    throw new ProviderError("Private", 402, "confidential response");
  });
  const response = await request({ stream: true });
  const wire = await response.text();
  expect(wire).not.toMatch(/Private|confidential/);
  expect(session.interruption).toMatchObject({ kind: "provider_payment", message: expect.stringMatching(/provider.*coordinator/i) });
  expect(await run(end("", "error"), 1)).toMatchObject({ interruption: { kind: "provider_payment" } });
  retry = true;
  expect((await request()).status).toBe(200);
  expect(session.interruption).toBeUndefined();
  expect((await run(end("Good", "stop"))).text).toBe("Good");
});

test("only a missing final response following a failed tool identifies that interruption as a plugin failure", async () => {
  const { run } = fixture();
  const bad = `${JSON.stringify({
    type: "tool_execution_end",
    toolName: "bash",
    toolCallId: "bad",
    isError: true,
    result: { content: "private tool error" },
  })}\n`;
  expect(await run(bad + end("", "toolUse"))).toMatchObject({
    interruption: { kind: "tool", message: expect.stringMatching(/tool.*try again/i) },
  });
  expect((await run(bad + end("Done", "stop"))).text).toBe("Done");
  expect(await run(bad + end("Partial", "length"))).toMatchObject({ interruption: { kind: "output" } });
});

test("only the sandbox timeout flag marks the turn as out of time", async () => {
  const { run } = fixture();
  expect(await run(end("Partial", "stop"), 1, undefined, true)).toMatchObject({ text: "", interruption: { kind: "turn_time" } });
  expect(await run(end("timed out", "error"), 1)).toMatchObject({ text: "", interruption: { kind: "incomplete" } });
});

test.each([
  [new Error("private vendor response"), "tool"],
  [new ProviderError("private provider", 402, "private vendor response"), "provider_payment"],
] as const)("paid plugin errors are safe on the RPC wire and in the task log", async (error, kind) => {
  const tools = new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 4000 }));
  const { gate, session, store, run } = fixture(undefined, {
    tools,
    drawIllustration: async () => {
      throw error;
    },
  });
  const reply = await gate.handle(
    new Request(`${gateUrl}/rpc`, {
      method: "POST",
      headers: { authorization: `Bearer ${gate.issueToken(session)}`, "content-type": "application/json" },
      body: JSON.stringify({ tool: "draw_illustration", args: { prompt: "A hill" } }),
    }),
  );
  expect(await reply.text()).not.toContain("private");
  expect(JSON.stringify(store.eventsAfter(session.jobId, 0))).not.toContain("private");
  expect(await run(end("", "toolUse"))).toMatchObject({ interruption: { kind } });
  expect((await run(end("Recovered", "stop"))).text).toBe("Recovered");
});

const exhausted = {
  ...answer,
  cut: true,
  text: "",
  tokens: 1112,
  usage: { ...usage, outputTokens: 1000, reasoningTokens: 1000 },
};

test.each([false, true])("an exhausted thinking step can recover once without exposing a partial tool (stream=%s)", async (stream) => {
  const seen: AgentChatRequest[] = [];
  const { session, request, meter, run } = fixture(
    async (req) => {
      seen.push(req);
      if (seen.length === 1)
        return {
          ...exhausted,
          calls: [{ id: "cut", function: { name: "publish_city_notice", arguments: '{"text":' } }],
        };
      req.onDelta?.(answer.text);
      return { ...answer, usage };
    },
    {},
    { think: true },
  );
  const image = "data:image/png;base64,QUJD";
  const wire = await (
    await request({
      stream,
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: image } }] }],
    })
  ).text();
  expect(wire).toContain("Delivered");
  expect(wire).not.toMatch(/publish_city_notice|"length"/);
  expect(seen.map((r) => r.think)).toEqual([true, false]);
  expect(seen[1]?.messages.find((m) => m.role === "user")?.images).toEqual([image]);
  expect(seen[1]?.messages.at(-1)?.role).toBe("system");
  expect(seen[1]?.messages).not.toEqual(seen[0]?.messages);
  expect(session.stepsUsed).toBe(2);
  expect(session.tokensUsed).toBe(exhausted.tokens + answer.tokens);
  expect(meter.used(asker)).toBe(session.tokensUsed);
  expect(await run(end(answer.text, "stop"))).toMatchObject({ text: answer.text });
});

test("a reasoning-only Neon recovery preserves the entire image prompt and cannot start a recovery loop", async () => {
  const model = "google/gemini-4-neon";
  const seen: AgentChatRequest[] = [];
  const { request, session } = fixture(
    async (req) => {
      seen.push(req);
      return seen.length === 2 ? { ...answer, model } : { ...exhausted, model };
    },
    { modelForSlot: () => ({ provider: "openrouter", model, zdr: true }) },
    { think: true },
  );
  const messages = [
    { role: "system", content: "Write" },
    { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } }] },
  ];
  expect(await (await request({ messages })).text()).toContain("Delivered");
  expect(seen[1]?.messages).toEqual(seen[0]?.messages);
  expect(await (await request({ messages })).text()).toContain('"finish_reason":"length"');
  expect(seen.map((r) => r.think)).toEqual([true, false, false]);
  expect(session.interruption?.kind).toBe("output");
});

test("an unsuccessful recovery terminates before Pi can pay for a summary or submit a partial tool", async () => {
  const { session, request, run } = fixture(async () => exhausted, {}, { think: true });
  const wire = await (await request()).text();
  expect(wire).toContain('"finish_reason":"length"');
  expect(session.stepsUsed).toBe(2);
  const summary = await request({ messages: [{ role: "system", content: "You are a context summarization assistant." }] });
  expect(summary.ok).toBe(false);
  expect(await summary.json()).toMatchObject({ error: { type: "agent_limit_error" } });
  expect(session.stepsUsed).toBe(2);
  expect(await run(end("Summary", "stop"))).toMatchObject({ text: "", interruption: { kind: "output" } });
});

test("a recovery instruction needs extra input headroom even if the original request fits twice", async () => {
  const { session, request } = fixture(
    async () => ({ ...exhausted, calls: [{ id: "cut", function: { name: "write", arguments: '{"text":' } }] }),
    {},
    { think: true, tokenCap: 2 * exhausted.tokens },
  );
  expect(await (await request()).text()).toContain('"finish_reason":"length"');
  expect(session.stepsUsed).toBe(1);
  expect(session.tokensUsed).toBe(exhausted.tokens);
});

test("the gate checks the daily service balance again before paying for recovery", async () => {
  const { meter } = memoryQuota(() => 0).register({ ...agentMeter(Config({})), perPerson: exhausted.tokens });
  let sent = 0;
  const { session, request } = fixture(
    async () => {
      sent++;
      return exhausted;
    },
    { meter },
    { think: true },
  );
  expect((await request()).status).toBe(403);
  expect(session.interruption?.kind).toBe("daily");
  expect(sent).toBe(1);
  expect(meter.used(asker)).toBe(exhausted.tokens);
});

test("a premature stop is still recoverable by Pi, but a summary alone never proves completion", async () => {
  let first = true;
  const { request, session } = fixture(async () => {
    if (!first) return answer;
    first = false;
    return { ...answer, cut: true, text: "Part", usage };
  });
  expect(await (await request()).text()).toContain('"finish_reason":"length"');
  const summary = await request({ messages: [{ role: "system", content: "You are a context summarization assistant." }] });
  expect(summary.ok).toBe(true);
  expect(session.interruption?.kind).toBe("output");
  expect(session.previousReply).toBeUndefined();
  expect((await request()).status).toBe(200);
  expect(session.interruption).toBeUndefined();
  expect(session.previousReply).toBe("Delivered");
});

test.each(["steps", "tokens", "cancel", "partial", "early", "summary"])("no automatic output retry for %s", async (mode) => {
  const controller = new AbortController();
  const { session, request } = fixture(
    async (req) => {
      if (mode === "cancel") controller.abort();
      if (mode === "partial") {
        req.onDelta?.("First part");
        return { ...exhausted, text: "First part", usage: { ...exhausted.usage, reasoningTokens: 750 } };
      }
      if (mode === "early") return { ...exhausted, usage: { ...exhausted.usage, outputTokens: 999, reasoningTokens: 999 } };
      return exhausted;
    },
    {},
    { think: true, signal: controller.signal, tokenCap: mode === "tokens" ? 1200 : 5000 },
  );
  if (mode === "steps") session.stepsUsed = session.stepCap - 1;
  const start = session.stepsUsed;
  const body = mode === "summary" ? { messages: [{ role: "system", content: "You are a context summarization assistant." }] } : {};
  const wire = await (await request({ ...body, stream: true })).text();
  expect(wire).toContain('"finish_reason":"length"');
  expect(session.stepsUsed).toBe(start + 1);
});

test.each(["plain", "buffered", "incremental"])("%s cut replies never expose an executable tool call", async (mode) => {
  const { session, request, run, store } = fixture(async (req) => {
    if (mode === "incremental") req.onDelta?.("Partial draft");
    return {
      ...answer,
      text: "Partial draft",
      cut: true,
      calls: [
        { id: "cut", type: "function", function: { name: "publish_city_notice", arguments: JSON.stringify({ text: "Do not publish" }) } },
      ],
    };
  });
  const wire = await (await request({ stream: mode !== "plain" })).text();
  expect(wire).toContain('"finish_reason":"length"');
  expect(wire).not.toMatch(/tool_calls|publish_city_notice|Do not publish/);
  expect(session.tokensUsed).toBe(answer.tokens);
  const events = store.eventsAfter(session.jobId, 0);
  expect(events.map((event) => event.kind)).toEqual(["user", "assistant"]);
  expect(events.at(-1)?.data).toContain('"calls":0');
  expect(await run(end("Partial draft", "stop"))).toMatchObject({ text: "", interruption: { kind: "output" } });
});
