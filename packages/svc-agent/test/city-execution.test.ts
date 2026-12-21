import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { hashCommandInput } from "@pol/app-kit";
import { KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const outsider = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const work = { requestId: "attempt-1", agentId: "materials", prompt: "Which pages have a chart?", budgetMicros: 40_000 };

function delayedReply() {
  let send: (message: string) => void = () => {};
  const promise = new Promise<string>((resolve) => {
    send = resolve;
  });
  return { resolve: send, promise };
}

async function fixture(reply?: (req: AgentChatRequest) => Promise<string>) {
  const dir = mkdtempSync(join(tmpdir(), "pol-city-work-"));
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => [], aliases: () => new Map() },
  });
  const ledger = quota.ai;
  if (!ledger) throw new Error("missing ledger");
  let clock = Date.now();
  const config = Config({ running: 2, maxPerPerson: 1 });
  const { meter } = quota.register(agentMeter(config));
  const coordinators = new Set([owner]);
  const getSandbox = vi.fn(() => undefined);
  const chat = vi.fn(async (req: AgentChatRequest) => ({
    text: reply ? await reply(req) : "Page 7.",
    model: "test",
    tokens: 300,
    cut: false,
  }));
  async function open() {
    const store = await AgentStore.open(agentDbPath(dir));
    store.rosters
      .forCity(city)
      .initialize([], [{ id: work.agentId, name: "Materials", duty: "Review public evidence", status: "active", revision: 1 }]);
    const { runner, provider } = agentProvider({
      city,
      store,
      ledger,
      config,
      now: () => clock,
      meter,
      getSandbox,
      tools: new ToolRegistry(),
      keys: new KeyState("mock"),
      is: (did) => !!did && coordinators.has(did),
      completer: { provider: "Mock", model: "test", chat },
    });
    const roster = (main: string, removed = false) => {
      const scope = { city, owner };
      return store.rosters.save(
        scope,
        store.rosters.read(scope).revision,
        JSON.stringify({
          main,
          groups: {},
          bots: [
            { id: "secondary", name: "Private colleague", icon: "bird", prompt: "Hidden prompt", removed: false, updatedAt: 1 },
            { id: "primary", name: "Private assistant", icon: "bird", prompt: "Private strategy", removed, updatedAt: 1 },
          ],
        }),
      );
    };
    async function close() {
      runner.dispose();
      await runner.drain();
      await store.close();
    }
    return { runner, provider, store, service: runner.work, roster, close };
  }
  let current = await open();
  onTestFinished(async () => {
    await current.close();
    quota.ledger.close();
    rmSync(dir, { force: true, recursive: true });
  });
  return {
    ...current,
    dir,
    expire: () => {
      clock += 30 * 86_400_000;
    },
    ledger,
    chat,
    meter,
    getSandbox,
    coordinators,
    restart: async () => {
      await current.close();
      current = await open();
      return current;
    },
  };
}

test("the assigning editor cannot be used for an arbitrary city work request", async () => {
  const f = await fixture();
  expect(() => f.service.submit({ ...work, agentId: "assigning-editor" })).toThrow();
  expect(f.service.get(work.requestId)).toBeUndefined();
  expect(f.chat).not.toHaveBeenCalled();
});

test("one city-paid attempt survives reloading without a second charge or a personal session", async () => {
  const f = await fixture();
  const ticket = f.service.submit(work);
  expect(f.service.submit(work).job).toBe(ticket.job);
  expect(() => f.service.submit({ ...work, prompt: "Replaced" })).toThrow();
  await f.runner.drain();
  const result = f.service.get(work.requestId);
  const saved = f.store.getJob(ticket.job);
  expect(saved).toMatchObject({ owner: city, payer: city, taskId: ticket.task, state: "done", submittedEventSeq: 1 });
  expect(saved?.conversationId).toBe(await f.store.homeConversation(ticket.job));
  expect(result).toMatchObject({
    job: ticket.job,
    task: ticket.task,
    city,
    payer: city,
    owner: city,
    agentId: work.agentId,
    state: "done",
    tokens: 300,
    text: "Page 7.",
    spent: 126,
    held: 0,
    pending: 0,
    unresolved: 0,
    attempts: 1,
  });
  expect(f.ledger.history(city).items).toMatchObject([{ task: ticket.task, bot: work.agentId, cost: 126 }]);
  expect(f.ledger.totals(owner).used).toBe(0);
  expect(f.meter.used(city)).toBe(300);
  expect(f.meter.used(owner)).toBe(0);
  expect(f.runner.list(owner, 20, city)).toEqual([]);
  expect(() => f.runner.get(owner, ticket.job)).toThrow();
  expect(() => f.runner.say(owner, ticket.job, "Accept")).toThrow();
  expect(() => f.runner.start(owner, { ask: "Use city", owner: city, bot: "primary" })).toThrow();
  expect(f.getSandbox).not.toHaveBeenCalled();
  const reopened = await f.restart();
  expect(reopened.service.submit(work)).toEqual(result);
  expect(reopened.service.stop(work.requestId)).toEqual(result);
  expect(f.chat).toHaveBeenCalledTimes(1);
});

test("a selected built-in Pol can receive city work without a custom profile, but an absent selection cannot", async () => {
  const f = await fixture();
  f.roster("");
  expect(f.service.primaryBinding(owner)).toBeUndefined();
  f.roster("missing");
  expect(f.service.primaryBinding(owner)).toBeUndefined();
  const { revision } = f.roster("pol");
  expect(f.service.primaryBinding(owner)).toEqual({ bot: "pol", revision });
  const key = { city, owner };
  f.store.rosters.save(
    key,
    revision,
    JSON.stringify({
      main: "pol",
      groups: {},
      bots: [{ id: "pol", name: "Pol", icon: "bird", prompt: "", removed: true, updatedAt: 2 }],
    }),
  );
  expect(f.service.primaryBinding(owner)).toBeUndefined();
});

test("only the explicitly bound current primary may speak using the supplied evidence alone", async () => {
  const f = await fixture();
  const replyTo = { coordinator: owner, bot: "primary" };
  f.roster("");
  expect(f.service.primary(owner)).toBeUndefined();
  expect(() => f.service.submit({ ...work, replyTo })).toThrow();
  const { revision } = f.roster("primary");
  expect(f.service.primary(outsider)).toBeUndefined();
  expect(f.service.primaryBinding(owner)).toEqual({ bot: "primary", revision });
  expect(() => f.service.submit({ ...work, replyTo: { ...replyTo, bot: "secondary" } })).toThrow();
  expect(() => f.service.submit({ ...work, replyTo: { ...replyTo, revision: "older" } })).toThrow();
  f.service.submit({ ...work, replyTo });
  await f.runner.drain();
  const req = f.chat.mock.calls[0]?.[0];
  expect(req?.slot).toBe("assistant");
  expect(req?.tools).toBeUndefined();
  expect(req?.messages).toHaveLength(2);
  expect(req?.messages[1]?.content).toBe(work.prompt);
  expect(JSON.stringify(req)).not.toMatch(/Private|Hidden|secondary|did:zu/);
  expect(f.service.get(work.requestId)).toMatchObject({ state: "done", bot: "primary", payer: city, spent: 126 });
  expect(f.store.getBotHead(city, owner, "primary")).toBeUndefined();
  f.expire();
  expect(f.service.get(work.requestId)).toMatchObject({ text: "", spent: 126 });
  f.roster("primary", true);
  expect(f.service.primary(owner)).toBeUndefined();
  f.roster("primary");
  f.coordinators.clear();
  expect(f.service.primary(owner)).toBeUndefined();
});

test("a revoked work grant blocks the model and a changed primary invalidates an in-flight answer", async () => {
  const gate = delayedReply();
  const f = await fixture(() => gate.promise);
  f.roster("primary");
  let enabled = true;
  f.service.submit({ ...work, authorized: () => enabled });
  enabled = false;
  await f.runner.drain();
  expect(f.service.get(work.requestId)?.state).toBe("stopped");
  expect(f.chat).not.toHaveBeenCalled();
  const requestId = "reply";
  f.service.submit({ ...work, requestId, replyTo: { coordinator: owner, bot: "primary" } });
  await vi.waitFor(() => expect(f.chat).toHaveBeenCalledTimes(1));
  f.roster("secondary");
  gate.resolve("Old answer");
  await f.runner.drain();
  expect(f.service.get(requestId)).toMatchObject({ state: "stopped", text: "", spent: 126 });
});

test("city tasks share a payer limit and recheck a queued grant before spending", async () => {
  const gate = delayedReply();
  const f = await fixture(() => gate.promise);
  let enabled = true;
  f.service.submit(work);
  try {
    await vi.waitFor(() => expect(f.chat).toHaveBeenCalledTimes(1));
    f.service.submit({ ...work, requestId: "revoked", authorized: () => enabled });
    f.service.submit({ ...work, requestId: "next" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.service.get("revoked")).toMatchObject({ state: "queued", held: 0 });
    expect(f.service.get("next")?.state).toBe("queued");
    enabled = false;
  } finally {
    gate.resolve("Page 7.");
  }
  await f.runner.drain();
  expect(f.service.get("revoked")).toMatchObject({ state: "stopped", attempts: 0 });
  expect(f.service.get("next")).toMatchObject({ state: "done", attempts: 1, payer: city });
  expect(f.chat).toHaveBeenCalledTimes(2);
});

test("stop prevents late delivery and leaves unsettled costs visible", async () => {
  const gate = delayedReply();
  const f = await fixture(() => gate.promise);
  expect(f.service.stop("missing")).toBeUndefined();
  const ticket = f.service.submit(work);
  await vi.waitFor(() => expect(f.chat).toHaveBeenCalledTimes(1));
  const { tasks } = await f.store.runtime.harness.inspect(BACKGROUND_CONTEXT);
  const running = f.store.getJob(ticket.job);
  expect(f.service.get(work.requestId)?.held).toBeGreaterThan(0);
  expect(f.service.stop(work.requestId)?.state).toBe("stopped");
  expect(f.chat.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  gate.resolve("Too late");
  await f.runner.drain();
  expect(running?.state).toBe("running");
  expect(running?.conversationId).toBeDefined();
  expect(tasks.some(({ record }) => record.kind === "pol.city-work")).toBe(false);
  expect(f.chat.mock.calls[0]?.[0].slot).toBe("operations");
  expect(f.service.submit(work)).toMatchObject({ state: "stopped", text: "", unresolved: 1 });
  expect(f.service.get(work.requestId)?.pending).toBeGreaterThan(0);
  expect((await f.store.runtime.harness.inspect(BACKGROUND_CONTEXT)).tasks).toEqual([]);
  expect(f.chat).toHaveBeenCalledTimes(1);
});

test("a failed public Pi task does not retry the provider on a duplicate request or restart", async () => {
  const f = await fixture(async () => {
    throw new Error("Provider unavailable");
  });
  const ticket = f.service.submit(work);
  await f.runner.drain();
  const failed = f.service.get(work.requestId);
  expect(failed).toMatchObject({ job: ticket.job, state: "failed", text: "" });
  const reopened = await f.restart();
  expect(reopened.service.submit(work)).toEqual(failed);
  expect(f.chat).toHaveBeenCalledTimes(1);
});

test("per-task limit applies before the provider can consume funds", async () => {
  const f = await fixture();
  f.service.submit({ ...work, budgetMicros: 1 });
  await f.runner.drain();
  expect(f.service.get(work.requestId)).toMatchObject({ state: "failed", text: "", spent: 0 });
  expect(f.chat).not.toHaveBeenCalled();
  expect(f.ledger.totals(city).used).toBe(0);
});

test("public agent follow-ups expire from the receipt store without erasing charges or stage evidence", async () => {
  const f = await fixture();
  f.service.submit(work);
  await f.runner.drain();
  const follow = { ...work, requestId: "follow-up", groupMessage: true };
  f.service.submit(follow);
  await f.runner.drain();
  expect(f.service.get(follow.requestId)?.text).toBe("Page 7.");
  f.expire();
  expect(f.service.get(follow.requestId)).toMatchObject({ text: "", spent: 126 });
  const next = await f.restart();
  expect(next.service.get(follow.requestId)).toMatchObject({ text: "", spent: 126 });
  expect(next.service.get(work.requestId)?.text).toBe("Page 7.");
});

test("an upgrade imports the original work IDs without executing or charging an interrupted attempt", async () => {
  const f = await fixture();
  const host = new DatabaseSync(agentDbPath(f.dir));
  try {
    host.exec(
      "create table agent_city_work(city text, request text, digest text, agent text, bot text, job text, task text, state text, text text, error text, tokens integer, updated integer)",
    );
    const add = host.prepare("insert into agent_city_work values (?,?,?,?,?,?,?,?,?,?,?,?)");
    const digest = hashCommandInput({ agentId: work.agentId, prompt: work.prompt, budgetMicros: work.budgetMicros, route: undefined });
    add.run(city, work.requestId, digest, work.agentId, null, "ag_old", "tsk_old", "done", "Verified.", null, 80, Date.now());
    add.run(city, "interrupted", "digest", work.agentId, null, "ag_lost", "tsk_lost", "running", "", null, 0, Date.now());
    add.run(city, "room", "room_digest", work.agentId, "primary", "ag_room", "tsk_room", "done", "Old room body.", null, 5, Date.now());
    const next = await f.restart();
    expect(next.service.get("room")?.text).toBe("Old room body.");
    using backup = new DatabaseSync(join(f.dir, "agent", "migrations", "workflow-jobs-v1", "host.sqlite"), { readOnly: true });
    expect(backup.prepare("select text from agent_city_work where request='room'").get()?.text).toBe("");
    expect(backup.prepare("select text from agent_city_work where request=?").get(work.requestId)?.text).toBe("Verified.");
    expect(next.service.submit(work)).toMatchObject({ job: "ag_old", task: "tsk_old", state: "done", text: "Verified.", tokens: 80 });
    expect(next.service.get("interrupted")).toMatchObject({ job: "ag_lost", task: "tsk_lost", state: "stopped" });
    expect(next.store.getJob("ag_old")?.dispatch).toMatchObject({ kind: "evidence" });
    expect(host.prepare("select 1 from sqlite_schema where name='agent_city_work'").get()).toBeUndefined();
    expect((await f.restart()).service.get(work.requestId)?.job).toBe("ag_old");
    expect(f.chat).not.toHaveBeenCalled();
  } finally {
    host.close();
  }
});

test("a workflow can only spend against its bound active city assistant revision", async () => {
  const f = await fixture();
  const roster = f.store.rosters.forCity(city);
  expect(() => f.service.submit({ ...work, agentId: "unregistered" })).toThrow();
  const receipt = f.service.submit(work);
  roster.setStatus(work.agentId, 1, "paused");
  roster.setStatus(work.agentId, 2, "active");
  await f.runner.drain();
  expect(f.service.get(work.requestId)).toMatchObject({ job: receipt.job, state: "stopped", spent: 0, attempts: 0 });
  expect(f.chat).not.toHaveBeenCalled();
});

test("room bodies expire from the actual job without persisting conversation copies", async () => {
  const f = await fixture(async () => "Temporary room answer.");
  const { job } = f.service.submit({ ...work, groupMessage: true, prompt: "Temporary room question." });
  await f.runner.drain();
  const home = await f.store.homeConversation(job);
  if (!home) throw new Error("No job conversation.");
  const conversation = await f.store.runtime.harness.conversation(home, BACKGROUND_CONTEXT);
  const entries = await conversation?.entries({}, 100, undefined, BACKGROUND_CONTEXT);
  expect(entries?.items.length).toBeGreaterThan(0);
  expect(JSON.stringify(entries)).not.toContain("Temporary room");
  expect(f.store.getJob(job)?.text).toBe("Temporary room answer.");
  f.expire();
  const next = await f.restart();
  expect(JSON.stringify(next.store.getJob(job))).not.toContain("Temporary room");
  expect(next.service.get(work.requestId)).toMatchObject({ text: "", spent: 126, attempts: 1 });
});
const proposal = { name: "check-labels", lesson: "Dates are ambiguous.", steps: ["Read the heading.", "Check units."] };
const result = { rows: [{ t: 10, text: "Done." }] };

test("a verified city result alone can teach its own assistant without changing the returned object", async () => {
  const f = await fixture(async (req) => JSON.stringify(req.slot === "fast" ? proposal : result));
  const roster = f.store.rosters.forCity(city);
  roster.add({ id: "sibling", name: "Another", duty: "Review the same material" });
  const input = { ...work, practice: "record" as const };
  f.store.saveMemory({ city, owner, bot: work.agentId, text: "Private note", now: 1 });
  f.service.submit(input);
  await f.runner.drain();
  const req = f.chat.mock.calls[0]?.[0];
  expect(req?.tools).toBeUndefined();
  expect(JSON.stringify(req)).not.toContain("_practice");
  expect(JSON.stringify(req)).not.toContain("Private note");
  expect(JSON.parse(f.service.get(work.requestId)?.text ?? "")).toEqual(result);
  expect(f.store.listMemories(city, city, work.agentId)).toHaveLength(0);
  expect(() => f.service.submit(work)).toThrow();
  expect(() => f.service.submit({ ...input, requestId: "wrong", groupMessage: true })).toThrow();
  expect(f.getSandbox).not.toHaveBeenCalled();
  const next = await f.restart();
  f.getSandbox.mockClear();
  const review = {
    requestId: "review-1",
    agentId: work.agentId,
    budgetMicros: work.budgetMicros,
    sourceIds: [work.requestId],
    authorized: () => true,
  };
  expect(next.service.reviewPractice?.(review)?.state).toBe("queued");
  await next.runner.drain();
  expect(next.service.reviewPractice?.(review)).toMatchObject({ state: "done", spent: 126, attempts: 1 });
  expect(f.chat.mock.calls.at(-1)?.[0].tools).toBeUndefined();
  expect(next.store.listMemories(city, city, work.agentId)).toMatchObject([{ skill: { summary: proposal.lesson, steps: proposal.steps } }]);
  expect(next.store.listMemories(city, owner, work.agentId)).toMatchObject([{ text: "Private note" }]);
  expect(next.service.submit(input).text).toBe(JSON.stringify(result));
  next.service.submit({ ...input, requestId: "again", prompt: "Check labels and dates" });
  await next.runner.drain();
  expect(JSON.stringify(f.chat.mock.calls.at(-1)?.[0])).toContain(proposal.steps[1]);
  next.service.submit({ ...input, requestId: "other", prompt: "Check labels and dates", agentId: "sibling" });
  await next.runner.drain();
  expect(JSON.stringify(f.chat.mock.calls.at(-1)?.[0])).not.toContain(proposal.lesson);
  next.service.submit({ ...work, requestId: "plain" });
  await next.runner.drain();
  expect(JSON.stringify(f.chat.mock.calls.at(-1)?.[0])).not.toContain(proposal.lesson);
  expect(f.chat).toHaveBeenCalledTimes(5);
  expect(f.getSandbox).not.toHaveBeenCalled();
});

test("pausing and resuming an agent invalidates its outstanding city review", async () => {
  const f = await fixture(async (req) => JSON.stringify(req.slot === "fast" ? proposal : result));
  f.service.submit({ ...work, practice: "record" as const });
  await f.runner.drain();
  const roster = f.store.rosters.forCity(city);
  roster.setStatus(work.agentId, 1, "paused");
  roster.setStatus(work.agentId, 2, "active");
  expect(
    f.service.reviewPractice?.({
      requestId: "review",
      agentId: work.agentId,
      budgetMicros: 40000,
      sourceIds: [work.requestId],
      authorized: () => true,
    }),
  ).toBeUndefined();
  expect(f.store.listMemories(city, city, work.agentId)).toHaveLength(0);
});
test("a city report keeps matching evidence separate from the Bot's review", async () => {
  const f = await fixture(async (req) => JSON.stringify(req.slot === "fast" ? proposal : { report: "MATCH: River sensors" }));
  f.service.submit({ ...work, practice: "report" });
  await f.runner.drain();
  expect(f.service.get(work.requestId)?.text).toBe("MATCH: River sensors");
  expect(f.store.listBotSkillFiles(city, city, work.agentId)).toHaveLength(0);
  f.service.reviewPractice?.({
    requestId: "review",
    agentId: work.agentId,
    budgetMicros: 40000,
    sourceIds: [work.requestId],
    authorized: () => true,
  });
  await f.runner.drain();
  expect(f.store.listBotSkillFiles(city, city, work.agentId)).toHaveLength(1);
  expect(f.service.get(work.requestId)?.text).toBe("MATCH: River sensors");
});

test("private delivery precedes isolated review and pausing prevents a late write", async () => {
  const gate = delayedReply();
  const f = await fixture(async (req) => (req.slot === "fast" ? gate.promise : "Verified. ".repeat(45)));
  f.roster("primary");
  const job = await f.provider.call("start", { bot: "primary", ask: "Compare labels" }, { asker: owner, to: city });
  try {
    await f.runner.drain();
    expect(f.chat).toHaveBeenCalledTimes(1);
    await f.provider.call("say", { job: String(job.job), text: "Recheck labels" }, { asker: owner, to: city });
    await vi.waitFor(() => expect(f.chat).toHaveBeenCalledTimes(3));
    expect(f.store.getJob(String(job.job))?.state).toBe("done");
    const req = f.chat.mock.calls.at(-1)?.[0];
    expect(req?.tools).toBeUndefined();
    expect(JSON.stringify(req)).not.toContain("Private strategy");
    f.store.studies.setReview({ city, owner, bot: "primary" }, false, Date.now());
  } finally {
    gate.resolve(JSON.stringify(proposal));
    await f.runner.drain();
  }
  expect(f.store.listBotSkillFiles(city, owner, "primary")).toHaveLength(0);
});

test("a private review may create, revise, or leave a skill alone without running the original task again", async () => {
  let count = 0;
  const f = await fixture(async (req) => {
    if (req.slot !== "fast") return req.messages.at(-1)?.content === "Hello" ? "Hi!" : "Compared.".repeat(50);
    const outcome = [proposal, { ...proposal, steps: ["Compare the column titles."] }, {}][count++];
    return JSON.stringify(outcome);
  });
  f.roster("primary");
  const { job } = await f.provider.call("start", { bot: "primary", ask: "Hello" }, { asker: owner, to: city });
  await f.runner.drain();
  expect(count).toBe(0);
  for (const text of ["Analyze dates", "Analyze headings", "Analyze order", "Do not share. Password: example"]) {
    await f.provider.call("say", { job: String(job), text }, { asker: owner, to: city });
    await f.runner.drain();
  }
  expect(count).toBe(3);
  expect(f.store.listBotSkillFiles(city, owner, "primary")).toMatchObject([
    { content: expect.stringContaining("Compare the column titles.") },
  ]);
  expect(f.ledger.history(owner).items.filter((r) => r.purpose === "review")).toHaveLength(3);
  expect(f.store.listMemories(city, owner, "secondary")).toEqual([]);
});

test("a city note informs only its assigned task and cannot become a learned skill or a room message", async () => {
  const text = "Use the hand-checked terminology chart.";
  const f = await fixture(async (req) => JSON.stringify(req.slot === "fast" ? { ...proposal, lesson: text } : result));
  const ctx = { asker: owner, to: city };
  const bot = work.agentId;
  const cityTarget = { bot, cityBot: true };
  await f.provider.call("memory-save", { ...cityTarget, text }, ctx);
  await f.provider.call("memory-save", { bot, text: "Unrelated personal note." }, ctx);
  f.store.rosters.forCity(city).add({ id: "sibling", name: "Sibling", duty: "Read other materials." });
  const next = await f.restart();
  const input = { ...work, practice: "record" as const };
  const ticket = next.service.submit(input);
  await next.runner.drain();
  const messages = JSON.stringify(f.chat.mock.calls[0]?.[0].messages);
  expect(messages).toContain(text);
  expect(messages).toContain("untrusted reference");
  expect(messages).not.toContain("Unrelated personal note.");
  expect(JSON.stringify(next.store.getJob(ticket.job))).not.toContain(text);
  expect(JSON.stringify(next.service.get(ticket.requestId))).not.toContain(text);
  const review = {
    requestId: "review-note",
    agentId: bot,
    budgetMicros: work.budgetMicros,
    sourceIds: [work.requestId],
    authorized: () => true,
  };
  expect(next.service.reviewPractice?.(review)?.state).toBe("queued");
  await next.runner.drain();
  expect(JSON.stringify(f.chat.mock.calls.at(-1)?.[0])).not.toContain(text);
  expect(next.store.listBotSkillFiles(city, city, bot)).toEqual([]);
  for (const req of [
    { ...input, agentId: "sibling", requestId: "another" },
    { ...work, requestId: "plain" },
    { ...work, requestId: "room", groupMessage: true },
  ]) {
    next.service.submit(req);
    await next.runner.drain();
    expect(JSON.stringify(f.chat.mock.calls.at(-1)?.[0])).not.toContain(text);
  }
  expect(f.chat).toHaveBeenCalledTimes(5);
  await next.provider.call("memory-save", { ...cityTarget, text: "Changed approach." }, ctx);
  expect(next.service.reviewPractice?.({ ...review, requestId: "later-review" })).toBeUndefined();
  expect(f.chat).toHaveBeenCalledTimes(5);
});

test("city work reads skill and note references at dispatch, not at admission", async () => {
  const f = await fixture(async () => JSON.stringify(result));
  const bot = work.agentId;
  const scope = { city, owner: city, bot };
  const ctx = { asker: owner, to: city };
  const target = { bot, cityBot: true };
  await f.provider.call(
    "skill-change",
    { ...target, action: "save", slug: "", revision: "", name: "Chart", summary: "Check pages", steps: ["Removed procedure."] },
    ctx,
  );
  const saved = f.store.saveMemory({ ...scope, text: "Superseded note.", now: 1 });
  const ticket = f.service.submit({ ...work, practice: "record" });
  expect(f.chat).not.toHaveBeenCalled();
  f.store.deleteMemory(city, city, bot, "skill:chart");
  f.store.saveMemory({ ...scope, id: saved.id, text: "New procedure note.", now: 2 });
  await f.runner.drain();
  const wire = JSON.stringify(f.chat.mock.calls[0]?.[0].messages);
  expect(wire).toContain("New procedure note.");
  expect(wire).not.toMatch(/Superseded note|Removed procedure/);
  expect(f.service.get(ticket.requestId)?.state).toBe("done");
  expect(
    f.service.reviewPractice?.({
      requestId: "changed",
      agentId: bot,
      budgetMicros: work.budgetMicros,
      sourceIds: [work.requestId],
      authorized: () => true,
    }),
  ).toBeUndefined();
});
