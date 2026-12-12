import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, Cid, encode, RAW, randomSecretKey, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatAnswer } from "../src/loop.ts";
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

test("a grounded shortlist and an explicit shortfall are accepted only when the search covers the reported results", async () => {
  const h = mount(
    search(),
    { text: "Town hall and Seed swap." },
    search(),
    { text: "Only Town hall and Seed swap were found." },
    search(1),
    { text: "Only Town hall was found." },
  );
  await h.addSource("one", "Town hall");
  await h.addSource("two", "Seed swap");
  expect((await h.request("List two events.")).job.state).toBe("done");
  expect((await h.request("List three events.")).job.state).toBe("done");
  expect((await h.request("List three events.")).job.state).toBe("stopped");
  expect(h.meter.used(asker)).toBe(60);
});

test("an empty search cannot verify invented candidates under a shortfall claim", async () => {
  const h = mount(search(), { text: "Only Town hall was found." }, search(), { text: "No matching events were found." });
  expect((await h.request("List three events.")).job.state).toBe("stopped");
  expect((await h.request("List three events.")).job.state).toBe("done");
});

test("two references with the same title still need distinct evidence in the answer", async () => {
  const h = mount(search(), { text: "Town hall" }, search(), { text: [`${asker}/arc/item/one`, `${asker}/arc/item/two`].join("\n") });
  await h.addSource("one", "Town hall");
  await h.addSource("two", "Town hall");
  expect((await h.request("List two events.")).job.state).toBe("stopped");
  expect((await h.request("List two events.")).job.state).toBe("done");
});

test("a source required in a draft must refer to an actual result", async () => {
  const h = mount(
    search(),
    deliver([{ kind: "paragraph", text: "An event we attended." }]),
    { text: "Ready." },
    search(),
    deliver([{ kind: "paragraph", text: "We attended the Town hall." }]),
    { text: "Ready." },
  );
  await h.addSource("one", "Town hall");
  expect((await h.request("Write an article with sources.")).job.state).toBe("stopped");
  expect((await h.request("Write an article with sources.")).job.state).toBe("done");
  expect(h.meter.used(asker)).toBe(60);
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

const paragraph = { kind: "paragraph", text: "We tested the new workshop format together." };
const draft = deliver([paragraph]);

test.each([
  ["Write an illustrated article for my review.", "I will start writing."],
  ["Synthesize recording and PPT into an illustrated article", "I will start writing."],
  ["Polish talk transcript into a clean publishable article", "On it."],
  ["Only a draft for my review.", "Ready."],
  ["能帮我写三篇图文稿吗？", "马上开始。"],
  ["先只要候选列表，三场就好。", "完成。"],
  ["请写三篇图文稿，先给我审。", "开始写。"],
  ["Publish this notice to the bulletin.", "Published!"],
  ["列出三场可写稿的活动，附出处。", "已整理好三场。"],
])("cannot complete %s on the strength of a model assertion alone", async (ask, text) => {
  const h = mount({ text });
  const { job, events } = await h.request(ask);
  expect(job.state).toBe("stopped");
  expect(job.stopReason).toBeTruthy();
  expect(job.text).toBeUndefined();
  expect(events.some((event) => event.kind === "done")).toBe(false);
  expect(h.meter.used(asker)).toBe(10);
});

test("a notice cannot be substituted with an unrelated article", async () => {
  const h = mount(draft, { text: "Ready." });
  expect((await h.request("Draft a Friday venue notice.")).job.state).toBe("stopped");
});

test("restoring a draft checkpoint without a verified final answer keeps it unfinished", async () => {
  const h = mount(draft, { text: "Still needs a picture." });
  const { job } = await h.request("Write an illustrated article.");
  expect(job.state).toBe("stopped");
  const cp = job.checkpoints.at(-1);
  if (!cp) throw new Error("Missing checkpoint");
  expect((await h.runner.restore(asker, { job: job.id, seq: cp.seq })).state).toBe("stopped");
  expect(h.runner.get(asker, job.id).job.text).toBeUndefined();
  expect(h.meter.used(asker)).toBe(20);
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

test("the same persistent editor can answer questions about drafts and publishing without an artifact", async () => {
  const h = mount({ text: "Use the notice editor." }, { text: "可以。" });
  expect((await h.request("How do I publish a draft article?")).job.state).toBe("done");
  expect((await h.request("我可以先写草稿，再决定是否发布吗？")).job.state).toBe("done");
  expect(h.meter.used(asker)).toBe(20);
});

test("only fresh, distinct drafts count for a delivery even at equal timestamps", async () => {
  const h = mount(draft, { text: "Ready." }, { text: "Ready again." }, draft, draft, { text: "Both ready." });
  const first = await h.request("Write an article for review.");
  expect(first.job.state).toBe("done");
  expect(first.job.deliverables).toHaveLength(1);
  const second = await h.request("Write another article for review.");
  expect(second.job.id).toBe(first.job.id);
  expect(second.job.state).toBe("stopped");
  const batch = await h.request("Write two articles for review.");
  expect(batch.job.state).toBe("stopped");
  expect(h.meter.used(asker)).toBe(60);
});

test("two copies of one article with different titles do not satisfy a batch", async () => {
  const h = mount(
    draft,
    deliver([paragraph], "Another title"),
    { text: "Ready." },
    draft,
    deliver([{ kind: "paragraph", text: "We planned a different workshop." }], "Another title"),
    { text: "Ready." },
  );
  expect((await h.request("Write two articles.")).job.state).toBe("stopped");
  expect((await h.request("Write two articles.")).job.state).toBe("done");
});

test.each([
  ["empty article", [], "Write an article."],
  ["no picture", [paragraph], "Write an illustrated article."],
  ["missing path", [paragraph, { kind: "image", mediaPath: "missing.png" }], "Write an article."],
  ["missing bytes", [paragraph, { kind: "image", cid: Cid.of(RAW, new Uint8Array([1])).toString(), size: 1234 }], "Write an article."],
])("rejects %s even if the tool returned a deliverable ID", async (_case, blocks, ask) => {
  const h = mount(deliver(blocks), { text: "Done." });
  const { job } = await h.request(ask);
  expect(job.state).toBe("stopped");
  expect(job.stopReason).toMatch(/draft|article|image|file/i);
  expect(h.meter.used(asker)).toBe(20);
});

test("a failed plugin only explains an interruption when the requested delivery is missing", async () => {
  const badTool = { calls: [{ id: "bad", type: "function", function: { name: "deliver_draft", arguments: "{}" } }] };
  const failure = await mount(badTool, { text: "Done." }).request("Write an article.");
  expect(failure.job.state).toBe("stopped");
  expect(failure.job.stopReason).toMatch(/draft.*tool.*try again/i);
  const repaired = await mount(badTool, draft, { text: "Done." }).request("Write an article.");
  expect(repaired.job.state).toBe("done");
});

test("illustrated drafts take precedence over finding the sources and respect an explicit text-only request", () => {
  expect(requestedGoal("Find three talks and write three illustrated articles for my review.")).toMatchObject({
    kind: "draft",
    count: 3,
    illustrated: true,
  });
  expect(requestedGoal("挑出三场演讲，写成图文稿，先给我审。")).toMatchObject({ kind: "draft", count: 3, illustrated: true });
  expect(requestedGoal("只列出三场可写成图文稿的演讲，不要写。")).toMatchObject({ kind: "shortlist", count: 3 });
  expect(requestedGoal("Find ten talks and write three illustrated articles.")).toMatchObject({ kind: "draft", count: 3 });
  expect(requestedGoal("从8场讲座中挑选，写一篇图文稿。")).toMatchObject({ kind: "draft", count: 1 });
  expect(requestedGoal("写文章，不要配图。")).toMatchObject({ kind: "draft", illustrated: false });
  expect(requestedGoal("Write three articles without illustrations.")).toMatchObject({ kind: "draft", count: 3, illustrated: false });
});
