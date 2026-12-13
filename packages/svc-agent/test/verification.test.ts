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

test("missing illustrated recaps require matched event evidence, not a title from a generic search", () => {
  const goal = requestedGoal("你看这周有哪些活动同时有录音和课件，还没有合成图文稿？");
  expect(goal).toMatchObject({ kind: "shortlist", count: 1 });
  const input = { goal, text: "City talks", deliverables: [], readable: () => false, published: [], pending: false };
  const result = (tool: string, items: unknown[]) => ({
    seq: 1,
    at: 1,
    kind: "tool_result" as const,
    data: JSON.stringify({ tool, result: { items } }),
  });
  const row = { ref: "a~talk", title: "City talks", session: "key", article: "missing", ready: true };
  expect(verifyDelivery({ ...input, events: [result("search_records", [row])] }).ok).toBe(false);
  expect(verifyDelivery({ ...input, events: [result("event_materials", [{ ...row, article: "published" }])] }).ok).toBe(false);
  expect(verifyDelivery({ ...input, events: [result("event_materials", [row])] }).ok).toBe(true);
});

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

test("a notice requested only in chat finishes without creating a draft", async () => {
  const ask = "只在这里写一条不超过 40 个字的通知，不要发布。周六读书会照常 15:00 开始，地点从小厅改到东厅。";
  const text = "周六读书会照常 15:00 开始，地点由小厅改为东厅。";
  const h = mount({ text });
  expect((await h.request(ask)).job).toMatchObject({ state: "done", text });
  expect(requestedGoal("Write a notice only in this chat.")).toEqual({ kind: "answer" });
  expect(requestedGoal("写一条通知，不要发布。")).toMatchObject({ kind: "draft", expected: "bulletin_notice" });
  expect(requestedGoal("只在这里写通知，另存为草稿。")).toMatchObject({ kind: "draft" });
  const pending = requestedGoal("写两条通知草稿。");
  expect(requestedGoal(ask, pending)).toEqual(pending);
});

test("asking about a writing preference accepts an answer and keeps actual delivery requirements", async () => {
  const question = "今天要写一篇社群稿件，默认用什么语言？";
  const h = mount({ text: "英文。" }, { text: "英文。" });
  expect((await h.request(question)).job).toMatchObject({ state: "done", text: "英文。" });
  expect((await h.request("请用默认语言写一篇文章。")).job.state).toBe("stopped");
  for (const ask of [
    "我写一篇文章默认用什么语言？",
    "我们团队写文章默认用什么语言",
    "寫一篇社群稿件時，預設用什麼語言？",
    "我们写图文稿时，一般用哪种格式？",
    "以后我们团队写文章默认用英文。",
    "我们团队以后写文章默认用英文。",
    "以后你负责写图文稿。",
    "Which language do we use by default when we write articles?",
  ]) {
    expect(requestedGoal(ask), ask).toEqual({ kind: "answer" });
  }
  const pending = requestedGoal("帮我写两篇图文稿，附来源。");
  expect(requestedGoal(question, pending)).toEqual(pending);
  for (const ask of [
    "请帮我用默认语言写一篇社群稿件，暂不发布。",
    "帮我按默认语言写一篇图文稿好吗？",
    "请写一篇文章，默认用什么语言？",
    "写一篇关于默认用什么语言的文章。",
    "以后我们团队写文章默认用英文。现在写一篇图文稿。",
    "以后你负责写稿，先写两篇文章。",
    "以后你负责写两篇文章。",
    "写一篇文章，标题是《默认用什么语言？》",
    "我们写文章默认用什么语言？按这个规则写一篇。",
    "Can you write an article in our default language?",
  ]) {
    expect(requestedGoal(ask), ask).toMatchObject({ kind: "draft" });
  }
});

test("quoted title text cannot require, block or resize a draft", () => {
  expect(requestedGoal("请只改写标题，标题用《写一篇社群稿件》。")).toEqual({ kind: "answer" });
  expect(requestedGoal('Edit the title: "Write two articles"')).toEqual({ kind: "answer" });
  expect(requestedGoal("写一篇文章，标题用《请写两篇图文稿》。")).toMatchObject({ kind: "draft", count: 1, illustrated: false });
  expect(requestedGoal("标题用《默认用什么语言？》，写两篇文章。")).toMatchObject({ kind: "draft", count: 2 });
});

test("a title and opening requested in chat are a reply, not a full draft", async () => {
  const ask = "请根据讲座内容写一个中文标题及一段不超过120字的开场。只在此处回复草稿，不用工具、不发布。";
  const h = mount({ text: "同样长的两晚，睡在同一时段吗？把两晚的记录上下对齐，就能看到差别。" });
  expect((await h.request(ask)).job.state).toBe("done");
  expect(requestedGoal("只写这篇图文稿的标题和导语，给我看看草稿。")).toEqual({ kind: "answer" });
  expect(requestedGoal("Draft a title and an opening for this article.")).toEqual({ kind: "answer" });
  expect(requestedGoal("写一篇图文稿，附上标题和导语。")).toMatchObject({ kind: "draft", illustrated: true });
  expect(requestedGoal("Write an article with a title and opening.")).toMatchObject({ kind: "draft" });
  const pending = requestedGoal("请写两篇文章。");
  expect(requestedGoal(ask, pending)).toEqual(pending);
});

test("asking which event materials could become an article needs grounded candidates, not a finished draft", async () => {
  const question = "现在有什么活动，素材可以整理为图文稿。";
  const reply = { text: "社区工作坊有幻灯片和录音，可以整理为图文稿。" };
  const h = mount(search(), reply, reply, search(), reply);
  await h.addSource("workshop", "社区工作坊", "幻灯片和录音");
  expect((await h.request(question)).job.state).toBe("done");
  expect((await h.request(question)).job.state).toBe("stopped");
  expect((await h.request("把社区工作坊的素材整理为图文稿。")).job.state).toBe("stopped");
  expect(requestedGoal("哪些演讲适合写成整理稿？")).toEqual({ kind: "shortlist", count: 1 });
  expect(requestedGoal("哪些演讲适合整理成文章？")).toEqual({ kind: "shortlist", count: 1 });
  expect(requestedGoal(question, { kind: "shortlist", count: 3 })).toEqual({ kind: "shortlist", count: 3 });
  const pending = requestedGoal("把社区工作坊的素材整理为图文稿。");
  expect(requestedGoal(question, pending)).toEqual(pending);
  expect(requestedGoal("看看有哪些活动，把其中一场整理为图文稿。")).toMatchObject({ kind: "draft", illustrated: true });
  expect(requestedGoal("有哪些活动可以整理为图文稿？帮我写一篇。")).toMatchObject({ kind: "draft", illustrated: true });
});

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

test("checking one event's materials and existing articles requires evidence, without a new article", async () => {
  const link = "/archive/e/garden-0123456789";
  const questions = [
    "Only list the latest public materials for this event. Check recording and transcript coverage, slide access, photos and existing articles. Flag any gaps. Don’t write or publish anything.",
    "只整理这场活动最新的公开素材清单。核对录音和转写是否完整、课件是否可读、有哪些照片和已有文章，列出缺项。不要写稿或发布。",
    "只整理這場活動最新的公開素材清單。核對錄音和轉寫是否完整、課件是否可讀、有哪些照片和已有文章，列出缺項。不要寫稿或發佈。",
  ];
  for (const question of questions) {
    const goal = requestedGoal(`${question}\n${link}`);
    expect(goal, question).toEqual({ kind: "shortlist", count: 1 });
    const input = { goal, text: "Garden workshop", deliverables: [], readable: () => false, published: [], pending: false };
    expect(verifyDelivery({ ...input, events: [] }).ok).toBe(false);
    const row = { ref: "a~talk", title: "Garden workshop", path: link, article: "published", ready: false };
    const events = [
      {
        seq: 1,
        at: 1,
        kind: "tool_result" as const,
        data: JSON.stringify({ tool: "event_materials", result: { items: [row], total: 1 } }),
      },
    ];
    expect(verifyDelivery({ ...input, events }).ok).toBe(true);
  }
  expect(requestedGoal(`请核实这场活动的素材清单，写一篇文章。\n${link}`).kind).toBe("draft");
});

test("a short post from the event card requires one sourced article in each chat language", () => {
  for (const ask of [
    "Write a short article with sources using only verified public materials from this event. Ask me for missing details. Don’t publish.",
    "Write a short article with sources introducing the original public article for this event. Ask me if you can’t find it. Don’t edit the original or publish anything.",
    "请根据这场活动已有的公开文章，写一篇附来源的简介。找不到原文先问我，不要改动原文或发布。",
    "請根據這場活動已有的公開文章，寫一篇附來源的簡介。找不到原文先問我，不要改動原文或發佈。",
    "请只用这场活动中能核实的公开素材，写一篇附来源的活动短文。缺少信息先问我，不要发布。",
    "請只用這場活動中能核實的公開素材，寫一篇附來源的活動短文。缺少信息先問我，不要發佈。",
  ]) {
    const goal = requestedGoal(`${ask}\n/archive/e/garden-0123456789`);
    expect(goal, ask).toEqual({ kind: "draft", expected: "post_article", count: 1, illustrated: false, sourced: true });
  }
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

test("pi can specify the delivery in any language and must back it with fresh source evidence", async () => {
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

test("pi cannot downgrade user requirements or turn review into publication", async () => {
  const simple = declare({ kind: "draft", expected: "post_article", count: 1 });
  const publish = declare({ kind: "publish", target: "notice/post" });
  const h = mount(simple, draft, { text: "Ready." }, simple, draft, { text: "Ready." }, publish, { text: "Published." });
  expect((await h.request("起草三篇文章。")).job.state).toBe("stopped");
  expect((await h.request("Write an illustrated article.")).job.stopReason).toMatch(/image/);
  expect((await h.request("Draft a notice for my review.")).job.stopReason).toMatch(/draft/);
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

test.each([
  ["Write an illustrated article for my review.", "I will start writing."],
  ["Synthesize recording and PPT into an illustrated article", "I will start writing."],
  ["Polish talk transcript into a clean publishable article", "On it."],
  ["Only a draft for my review.", "Ready."],
  ["能帮我写三篇图文稿吗？", "马上开始。"],
  ["先只要候选列表，三场就好。", "完成。"],
  ["请写三篇图文稿，先给我审。", "开始写。"],
  ["起草三篇文章。", "已完成。"],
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

test("asking for an edited illustrated article in either wording requires one illustrated draft", () => {
  for (const ask of ["帮我写一篇整理稿", "帮我生成整理稿", "请写图文稿", "整理稿和图文稿，写一篇就好"]) {
    expect(requestedGoal(ask)).toMatchObject({ kind: "draft", count: 1, expected: "post_article", illustrated: true });
  }
  expect(requestedGoal("帮我做整理稿，先只要纯文字")).toMatchObject({ illustrated: false });
});

test("a notice cannot be substituted with an unrelated article", async () => {
  const h = mount(draft, { text: "Ready." });
  expect((await h.request("Draft a Friday venue notice.")).job.state).toBe("stopped");
});

test("user corrections can change the quantity without erasing other delivery requirements", () => {
  const initial = requestedGoal("起草十二篇图文稿，附出处。");
  expect(initial).toEqual({ kind: "draft", count: 12, expected: "post_article", illustrated: true, sourced: true });
  expect(requestedGoal("写十二篇文章。")).toMatchObject({ kind: "draft", count: 12 });
  expect(requestedGoal("改成两篇。", initial)).toEqual({ ...initial, count: 2 });
  expect(requestedGoal("参考一场讲座。", initial)).toEqual(initial);
  expect(requestedGoal("Write two drafts.")).toMatchObject({ kind: "draft", count: 2 });
  expect(requestedGoal("改成纯文字，仍需附出处。", initial)).toEqual({ ...initial, illustrated: false });
});

test("a declared goal survives replay and can only be reduced by a new user instruction on a live run", () => {
  const root = mkdtempSync(join(tmpdir(), "pol-agent-goal-"));
  const path = agentDbPath(root);
  const store = new AgentStore(path);
  cleanup.push(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { job } = store.createJob({ city, asker, ask: "Redacta tres artículos.", slot: "main", think: false, messages: [], now: 100 });
  const lease = store.inbox.claim(job.id, 101, () => 102);
  if (!lease) throw new Error("Missing lease");
  store.inbox.dispatch(lease, 102);
  const goal = { kind: "draft", count: 3, expected: "post_article", illustrated: true, sourced: true };
  const first = store.receipts.declare(lease, goal);
  expect(store.receipts.requestsPictures(lease)).toBe(false);
  store.appendEvent(job.id, "plan", { steps: [] }, 103);
  expect(store.receipts.declare(lease, goal)).toEqual(first);
  const second = new AgentStore(path);
  try {
    expect(second.receipts.evidence(lease)).toMatchObject({ goal, events: [{ kind: "plan" }] });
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
    expect(() => store.receipts.declare(lease, invalid)).toThrow();
  }
  expect(store.receipts.evidence(lease).goal).toEqual(goal);
  store.inbox.acknowledge(lease, 104);
  store.inbox.enqueue({ jobId: job.id, asker, prompt: "改成一篇，纯文字。", at: 105 }, "steer");
  expect(() => store.receipts.declare(lease, goal)).toThrow(/changed/);
  store.inbox.dispatch(lease, 106);
  const corrected = { ...goal, count: 1, illustrated: false };
  expect(store.receipts.evidence(lease)).toMatchObject({ goal: corrected, events: [] });
  expect(store.receipts.declare(lease, corrected).version).toBeGreaterThan(first.version);
  store.inbox.relinquish(lease);
  expect(() => store.receipts.declare(lease, corrected)).toThrow(/expired/);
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

test("a decision about future drafts cannot replace work due in the same turn", () => {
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
    goal: requestedGoal("Prepare drafts for every public event."),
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
  for (const tool of ["declare_goal", "deliver_draft", "synthesize_deck_article", "handoff_to_bot"]) {
    expect(check([event("tool_call", { tool }), ...reviewed])).toBe(false);
  }
  for (const ask of ["Write a report.", "Write three illustrated articles.", "Publish a notice."]) {
    expect(verifyDelivery({ ...input, goal: requestedGoal(ask), events: reviewed }).ok).toBe(false);
  }
});
