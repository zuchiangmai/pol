import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, Cid, encode, RAW, randomSecretKey, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatAnswer } from "../src/pi-models.ts";
import { type AgentEventRow, AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { requestedGoal, verifyDelivery } from "../src/verification.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

function mount(...responses: Partial<AgentChatAnswer>[]) {
  const root = mkdtempSync(join(tmpdir(), "pol-agent-verification-"));
  const storage = new Storage(root);
  const store = new AgentStore(agentDbPath(root));
  const vm = createPiVm(join(root, "vm"));
  const sandbox = vm.sandbox();
  const config = Config({});
  const toolMessages: string[] = [];
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(config));
  const { runner, gate } = agentProvider({
    city,
    config,
    store,
    storage,
    meter,
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "verification",
      async chat(req) {
        toolMessages.push(...req.messages.filter((m) => m.role === "tool").map((m) => m.content));
        const next = responses.shift();
        if (!next) throw new Error("Unexpected model call");
        return { model: "verification", tokens: 10, cut: false, text: "", ...next };
      },
    },
    is: () => true,
    now: () => 10_000,
  });
  vm.attach(gate);
  cleanup.push(() => {
    runner.dispose();
    store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    runner,
    store,
    meter,
    toolMessages,
    async addSource(key: string, title: string, text = "") {
      const body = { title, text };
      const cid = bodyCid(body);
      const header = await signRecord(
        { by: asker, to: city, type: "arc/item", key, at: 1000, prev: [], body: cid },
        secretKeySigner(randomSecretKey()),
      );
      storage.write(() => {
        storage.catalog.add(recordCid(header), encode(header), header, false);
        storage.catalog.putBody(asker, cid, encode(body));
      }, 1000);
    },
    async request(ask: string) {
      const { job } = runner.start(asker, { ask, bot: "content", continueBot: true });
      await runner.drain();
      return runner.get(asker, job);
    },
  };
}

function deliver(blocks: unknown[], title = "The Commons") {
  const args = { kind: "post_article", title, body: { title, blocks } };
  return { calls: [{ id: "article", type: "function", function: { name: "deliver_draft", arguments: JSON.stringify(args) } }] };
}

function search(limit = 10) {
  const args = { type: "arc/item", limit };
  return { calls: [{ id: "source", type: "function", function: { name: "search_records", arguments: JSON.stringify(args) } }] };
}

function declare(args: Record<string, unknown>) {
  return { calls: [{ id: "goal", type: "function", function: { name: "pol_declare_goal", arguments: JSON.stringify(args) } }] };
}

const paragraph = { kind: "paragraph", text: "We tested the new workshop format together." };
const draft = deliver([paragraph]);

test("conversational prompts never regex-guess draft or shortlist goals and never kill chat replies", async () => {
  for (const ask of [
    "想写一篇关于睡眠的文章，先跟我聊聊思路，不用动笔",
    "你平时帮我整理文章时能做哪些事？",
    "如果我要写两篇活动报告，你需要我提供什么材料？",
    "我刚写了一篇文章，你能帮我看看逻辑通不通吗？",
    "今天先不写文章了，帮我查查下周有什么活动",
    "Write an illustrated article for my review.",
    "起草三篇文章。",
    "列出三场可写稿的活动，附出处。",
  ]) {
    expect(requestedGoal(ask)).toEqual({ kind: "answer" });
  }
  const h = mount({ text: "我们可以先从睡眠节律和日常恢复两个角度切入。" }, { text: "可以。" });
  expect((await h.request("想写一篇关于睡眠的文章，先跟我聊聊思路，不用动笔")).job).toMatchObject({
    state: "done",
    text: "我们可以先从睡眠节律和日常恢复两个角度切入。",
  });
  expect((await h.request("我可以先写草稿，再决定是否发布吗？")).job).toMatchObject({ state: "done", text: "可以。" });
});

test("explicit missing-recap shortlist requires matched event evidence, not a title from a generic search", () => {
  const goal = { kind: "shortlist" as const, count: 1, missingOnly: true as const };
  const input = { goal, text: "City talks", deliverables: [], readable: () => false, published: [], pending: false };
  const result = (tool: string, items: unknown[]) => ({
    seq: 1,
    at: 1,
    kind: "tool_result" as const,
    data: JSON.stringify({ tool, result: { items, missingOnly: true } }),
  });
  const row = { ref: "a~talk", title: "City talks", session: "key", article: "missing", ready: true };
  expect(verifyDelivery({ ...input, events: [result("search_records", [row])] }).ok).toBe(false);
  expect(verifyDelivery({ ...input, events: [result("event_materials", [{ ...row, article: "published" }])] }).ok).toBe(false);
  expect(verifyDelivery({ ...input, events: [result("event_materials", [row])] }).ok).toBe(true);
});

test("explicit shortlist goals enforce grounded candidates, shortfalls, and distinct evidence", async () => {
  const listTwo = declare({ kind: "shortlist", count: 2 });
  const listThree = declare({ kind: "shortlist", count: 3 });
  const h = mount(
    listTwo,
    search(),
    { text: "Town hall and Seed swap." },
    listThree,
    search(),
    { text: "Only Town hall and Seed swap were found." },
    listThree,
    search(1),
    { text: "Only Town hall was found." },
  );
  await h.addSource("one", "Town hall");
  await h.addSource("two", "Seed swap");
  expect((await h.request("List two events.")).job.state).toBe("done");
  expect((await h.request("List three events.")).job.state).toBe("done");
  expect((await h.request("List three events.")).job.state).toBe("stopped");

  const emptyH = mount(listThree, search(), { text: "Only Town hall was found." }, listThree, search(), {
    text: "No matching events were found.",
  });
  expect((await emptyH.request("List three events.")).job.state).toBe("stopped");
  expect((await emptyH.request("List three events.")).job.state).toBe("done");

  const sameTitle = mount(listTwo, search(), { text: "Town hall" }, listTwo, search(), {
    text: [`${asker}/arc/item/one`, `${asker}/arc/item/two`].join("\n"),
  });
  await sameTitle.addSource("one", "Town hall");
  await sameTitle.addSource("two", "Town hall");
  expect((await sameTitle.request("List two events.")).job.state).toBe("stopped");
  expect((await sameTitle.request("List two events.")).job.state).toBe("done");
});

test("archive discovery does not copy unselected record bodies into Pi or task events", async () => {
  const h = mount(search(), { text: "Town hall." });
  await h.addSource("one", "Town hall", "NOT_SELECTED".repeat(4000));
  const { job, events } = await h.request("Shortlist only. Find one candidate from the archive.");
  expect(job.state).toBe("done");
  const result = events.find((row) => row.kind === "tool_result");
  expect(result?.data).toContain("Town hall");
  expect(result?.data.includes("NOT_SELECTED")).toBe(false);
  expect(h.toolMessages.length).toBeGreaterThan(0);
  expect(h.toolMessages.join("").includes("NOT_SELECTED")).toBe(false);
});

test.each([
  ["complete", true],
  ["wrong cursor", false],
  ["missing first page", false],
  ["changed snapshot", false],
  ["partial preview", false],
  ["sync in progress", false],
  ["missing items", false],
  ["local first page", false],
  ["missing reference", false],
] as const)("archive shortfalls require consecutive complete pages (%s)", (scenario, expected) => {
  const events: AgentEventRow[] = [];
  const page = (cursor: string, data: object, truncated = false) => {
    const callId = `p${events.length}`;
    const local = scenario === "local first page" ? " --local" : "";
    const command = `pol archive index --json${local}${cursor ? ` --cursor '${cursor}'` : ""}`;
    const sync = !cursor && !local ? { settled: true } : undefined;
    const output = JSON.stringify({ ok: true, data, truncated, sync });
    events.push(
      { kind: "tool_call", seq: events.length + 1, at: 10, data: JSON.stringify({ tool: "bash", callId, input: { command } }) },
      { kind: "tool_result", seq: events.length + 2, at: 11, data: JSON.stringify({ tool: "bash", callId, result: { output } }) },
    );
  };
  if (scenario !== "missing first page")
    page("", {
      snapshot: "one",
      items: [{ ref: scenario === "missing reference" ? undefined : "talk~one", title: "Seed swap" }],
      count: 1,
      hasMore: true,
      nextCursor: "one:talk~one",
      syncing: scenario === "sync in progress",
    });
  page(
    scenario === "wrong cursor" ? "one:talk~skipped" : "one:talk~one",
    {
      snapshot: scenario === "changed snapshot" ? "two" : "one",
      items: [{ ref: "talk~two", title: "Town hall" }],
      count: scenario === "missing items" ? 2 : 1,
      hasMore: false,
    },
    scenario === "partial preview",
  );
  const text = scenario === "missing first page" ? "Only Town hall." : "Only Seed swap and Town hall.";
  expect(
    verifyDelivery({
      goal: { kind: "shortlist", count: 3 },
      text,
      events,
      deliverables: [],
      readable: () => false,
      published: [],
      pending: false,
    }).ok,
  ).toBe(expected);
});

test("pi can opt in to strict delivery checks with pol_declare_goal and must back it with fresh source evidence", async () => {
  const goal = declare({ kind: "draft", expected: "post_article", count: 1, sourced: true });
  const article = deliver([{ kind: "paragraph", text: "We attended the Town hall." }]);
  const h = mount(goal, search(), article, { text: "Listo." }, goal, article, { text: "Listo." }, { text: "Sí." });
  await h.addSource("one", "Town hall");
  const first = await h.request("Redacta un artículo con fuentes.");
  expect(first.job.state).toBe("done");
  expect(h.toolMessages.join("")).toContain('"sourced":true');
  const second = await h.request("Redacta otro artículo con fuentes.");
  expect(second.job.state).toBe("stopped");
  expect(second.job.stopReason).toMatch(/source reference/);
  expect((await h.request("¿Puedo revisarlo?")).job.state).toBe("done");
});

test("declaring a publication target neither redirects nor confirms an unapproved write", async () => {
  const notice = declare({ kind: "publish", target: "notice/post" });
  const archive = declare({ kind: "publish", target: "arc/item" });
  const h = mount(notice, archive, { text: "Published." });
  const { job } = await h.request("Publish this notice.");
  expect(h.toolMessages.join("")).toContain('"target":"notice/post"');
  expect(h.toolMessages.join("")).toContain("Only the requested publication destination");
  expect(job.state).toBe("stopped");
  expect(job.stopReason).toMatch(/publication was not confirmed/i);
});

test("a malformed pi declaration cannot complete as an answer, and retrying with a grounded shortlist works", async () => {
  const invalid = declare({ kind: "shortlist", count: "one" });
  const valid = declare({ kind: "shortlist", count: 1 });
  const h = mount(invalid, { text: "Listo." }, invalid, valid, search(), { text: "Town hall." });
  await h.addSource("one", "Town hall");
  expect((await h.request("Elige una charla.")).job.state).toBe("stopped");
  expect((await h.request("Elige una charla.")).job.state).toBe("done");
});

test("a declared goal survives replay and rejects downgrades on the same run", () => {
  const root = mkdtempSync(join(tmpdir(), "pol-agent-goal-"));
  const path = agentDbPath(root);
  const store = new AgentStore(path);
  cleanup.push(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { job } = store.createJob({ city, asker, ask: "Redacta tres artículos.", slot: "main", think: false, now: 100 });
  if (!job.taskId) throw new Error("Missing taskId");
  store.updateJob(job.id, { state: "running", updatedAt: 102 });
  const scope1 = { jobId: job.id, taskId: job.taskId, version: job.taskVersion };
  const goal = { kind: "draft", count: 3, expected: "post_article", illustrated: true, sourced: true };
  const first = store.receipts.declare(scope1, goal);
  store.appendEvent(job.id, "plan", { steps: [] }, 103);
  expect(store.receipts.declare(scope1, goal)).toEqual(first);
  const second = new AgentStore(path);
  try {
    expect(second.receipts.evidence(scope1)).toMatchObject({ goal, events: [{ kind: "plan" }] });
  } finally {
    second.close();
  }
  for (const invalid of [
    { kind: "answer" },
    { kind: "publish" },
    { ...goal, count: 1 },
    { ...goal, count: 3.5 },
    { ...goal, expected: "report" },
    { ...goal, illustrated: false },
    { ...goal, sourced: false },
    { ...goal, version: 1 },
  ]) {
    expect(() => store.receipts.declare(scope1, invalid)).toThrow();
  }
  expect(store.receipts.evidence(scope1).goal).toEqual(goal);
  const v2 = store.receipts.beginTurn({ jobId: job.id, taskId: job.taskId, prompt: "改成一篇，纯文字。" });
  expect(() => store.receipts.declare(scope1, goal)).toThrow(/changed/);
  const scope2 = { jobId: job.id, taskId: job.taskId, version: v2 };
  const corrected = { ...goal, count: 1, illustrated: false };
  expect(store.receipts.declare(scope2, corrected).version).toBeGreaterThan(first.version);
  store.updateJob(job.id, { state: "done", updatedAt: 107 });
  expect(() => store.receipts.declare(scope2, corrected)).toThrow(/active task/);
});

test("restoring a draft checkpoint without a verified final answer keeps it unfinished", async () => {
  const goal = declare({ kind: "draft", expected: "post_article", count: 1, illustrated: true });
  const h = mount(goal, draft, { text: "Still needs a picture." });
  const { job } = await h.request("Write an illustrated article.");
  expect(job.state).toBe("stopped");
  const cp = job.checkpoints.at(-1);
  if (!cp) throw new Error("Missing checkpoint");
  expect((await h.runner.restore(asker, { job: job.id, seq: cp.seq })).state).toBe("stopped");
  expect(h.runner.get(asker, job.id).job.text).toBeUndefined();
});

test.each([
  ["pol archive index --json", true, true],
  ["pol archive index --json", false, false],
  ["printf 'mocked data'", true, false],
])("only a settled, genuine archive result can substantiate an explicit shortfall (%s, settled=%s)", (command, settled, ok) => {
  const output = JSON.stringify({
    ok: true,
    data: { items: [{ ref: "talk~one", title: "Seed swap" }], hasMore: false, syncing: !settled },
    sync: { settled },
  });
  expect(
    verifyDelivery({
      goal: { kind: "shortlist", count: 2 },
      text: "Only Seed swap was found.",
      deliverables: [],
      readable: () => false,
      published: [],
      pending: false,
      events: [
        { kind: "tool_call", seq: 1, at: 10, data: JSON.stringify({ tool: "bash", callId: "query", input: { command } }) },
        { kind: "tool_result", seq: 2, at: 11, data: JSON.stringify({ tool: "bash", callId: "query", result: { output } }) },
      ],
    }).ok,
  ).toBe(ok);
});

test("only fresh, distinct drafts satisfy an explicit declared batch", async () => {
  const one = declare({ kind: "draft", expected: "post_article", count: 1 });
  const two = declare({ kind: "draft", expected: "post_article", count: 2 });
  const h = mount(
    one,
    draft,
    { text: "Ready." },
    one,
    { text: "Ready again." },
    two,
    draft,
    deliver([paragraph], "Another title"),
    { text: "Ready." },
    two,
    draft,
    deliver([{ kind: "paragraph", text: "We planned a different workshop." }], "Another title"),
    { text: "Ready." },
  );
  const first = await h.request("Write an article for review.");
  expect(first.job.state).toBe("done");
  expect(first.job.deliverables).toHaveLength(1);
  expect((await h.request("Write another article for review.")).job.state).toBe("stopped");
  expect((await h.request("Write two articles.")).job.state).toBe("stopped");
  expect((await h.request("Write two articles.")).job.state).toBe("done");
});

test.each([
  ["empty article", [], false],
  ["no picture", [paragraph], true],
  ["missing path", [paragraph, { kind: "image", mediaPath: "missing.png" }], false],
  ["missing bytes", [paragraph, { kind: "image", cid: Cid.of(RAW, new Uint8Array([1])).toString(), size: 1234 }], false],
])("rejects %s even if the tool returned a deliverable ID", async (_case, blocks, illustrated) => {
  const responses = illustrated
    ? [declare({ kind: "draft", expected: "post_article", count: 1, illustrated: true }), deliver(blocks), { text: "Done." }]
    : [deliver(blocks), { text: "Done." }];
  const h = mount(...responses);
  const { job } = await h.request("Write an article.");
  expect(job.state).toBe("stopped");
  expect(job.stopReason).toMatch(/draft|article|image|file/i);
});

test("a failed plugin only explains an interruption when an explicit delivery goal is missing", async () => {
  const one = declare({ kind: "draft", expected: "post_article", count: 1 });
  const badTool = { calls: [{ id: "bad", type: "function", function: { name: "deliver_draft", arguments: "{}" } }] };
  const failure = await mount(one, badTool, { text: "Done." }).request("Write an article.");
  expect(failure.job.state).toBe("stopped");
  expect(failure.job.stopReason).toMatch(/draft.*tool.*try again/i);
  const repaired = await mount(one, badTool, draft, { text: "Done." }).request("Write an article.");
  expect(repaired.job.state).toBe("done");
});

test("a decision about future drafts cannot replace work due in an explicit draft goal", () => {
  const event = (kind: AgentEventRow["kind"], data: object): AgentEventRow => ({
    kind,
    seq: 1,
    at: 1,
    data: JSON.stringify({ tool: "routine_save", callId: "schedule", ...data }),
  });
  const schedule = "after-event:30";
  const request = event("approval_req", { input: JSON.stringify({ schedule }) });
  const approved = event("approval_res", { allow: true });
  const saved = event("tool_result", { result: { ok: true, routine: { bot: "pol", schedule, enabled: true } } });
  const reviewed = [request, approved, saved];
  const input = {
    goal: { kind: "draft" as const, count: 2, expected: "post_article" as const, illustrated: false, sourced: false },
    text: "Scheduled.",
    deliverables: [],
    published: [],
    readable: () => false,
    pending: false,
  };
  const check = (events: AgentEventRow[]) => verifyDelivery({ ...input, events }).ok;
  expect(check(reviewed)).toBe(true);
  expect(check([request, approved])).toBe(false);
  expect(check([request, event("approval_res", { allow: false }), saved])).toBe(false);
  expect(check([event("approval_req", { input: JSON.stringify({ schedule: "after-event:60" }) }), approved, saved])).toBe(false);
  expect(check([request, event("approval_res", { allow: true, callId: "other" }), saved])).toBe(false);
  expect(check([request, approved, event("tool_result", { result: { error: "Failed to save" } })])).toBe(false);
  for (const tool of ["declare_goal", "deliver_draft", "handoff_to_bot"]) {
    expect(check([event("tool_call", { tool }), ...reviewed])).toBe(false);
  }
  expect(
    verifyDelivery({
      ...input,
      goal: { kind: "draft", count: 3, expected: "post_article", illustrated: true, sourced: false },
      events: reviewed,
    }).ok,
  ).toBe(false);
  expect(verifyDelivery({ ...input, goal: { kind: "publish", target: "notice/post" }, events: reviewed }).ok).toBe(false);
});
