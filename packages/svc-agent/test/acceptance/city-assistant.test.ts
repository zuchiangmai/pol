import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { description } from "@pol/contract/svc/agent";
import { asObject, CityServiceHub, defaultCityRoutes, KeyState, memoryLimits, memoryQuota, Quota, QuotaLedger } from "@pol/svc-kit";
import type { ServiceClient, ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { AgentDb, agentSqlitePath } from "../../src/agent-db.ts";
import { CityMemorySlot } from "../../src/city-memory.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../../src/pi-models.ts";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../../src/tools.ts";
import { ToolsPolicy } from "../../src/tools-policy.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANNA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const CAROL = "did:zu:dddddddddddddddddddddddd";
const TITLE_RULE = "公众号标题不超过 20 字";

type Turn = (req: AgentChatRequest) => AgentChatAnswer | Promise<AgentChatAnswer>;

const usage = { inputTokens: 6, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, estimated: false };
const say = (text: string): AgentChatAnswer => ({ text, model: "mock-model", tokens: 10, usage, cut: false });
const call = (id: string, name: string, args: Record<string, unknown>): AgentChatAnswer => ({
  text: "",
  calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  model: "mock-model",
  tokens: 12,
  usage,
  cut: false,
});

const systemOf = (req: AgentChatRequest | undefined) => String(req?.messages.find((m) => m.role === "system")?.content ?? "");
const memoryOf = (req: AgentChatRequest | undefined) =>
  String(req?.messages.find((m) => m.role === "user" && String(m.content).startsWith("<recalled-memory>"))?.content ?? "");

interface MountOptions {
  readonly turns?: Turn[];
  readonly hub?: CityServiceHub;
  readonly quota?: Quota;
}

function mount(o: MountOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "pol-city-"));
  const coordinators = new Set([ANNA, BEN]);
  const is = (did: string | undefined, who: string) =>
    who === "coordinator" ? did !== undefined && coordinators.has(did) : did !== undefined;
  const store = new AgentStore(agentDbPath(root));
  const agentDb = new AgentDb(agentSqlitePath(root));
  const cityMemory = new CityMemorySlot({ db: agentDb });
  const skills = () => [{ name: "writing", summary: "Write an article.", text: "Steps." }];
  const registry = new ToolRegistry(createBuiltinTools({ store, getSandbox: () => undefined, sandboxTimeoutMs: 10_000 }));
  const seen: AgentChatRequest[] = [];
  const turns = o.turns ?? [];
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    metersAttempts: true,
    async chat(req) {
      seen.push(req);
      const turn = turns[seen.length - 1];
      if (!turn) throw new Error(`unexpected model call ${seen.length}`);
      return turn(req);
    },
  };
  const config = Config({});
  const { meter } = (o.quota ?? memoryQuota(() => 500_000)).register(agentMeter(config));
  const { provider, runner, engine } = agentProvider({
    city: CITY,
    store,
    agentDb,
    cityMemory,
    assistantSkills: skills,
    agentTools: new ToolsPolicy({ registry, is, cityMemory, skills }),
    config,
    meter,
    ...(o.quota?.ai ? { ledger: o.quota.ai } : {}),
    ...(o.hub ? { hub: o.hub } : {}),
    tools: registry,
    keys: new KeyState("mock-city"),
    is,
    getSandbox: () => undefined,
    completer,
  });
  onTestFinished(() => {
    runner.dispose();
    agentDb.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const client = (asker: string) =>
    ({ call: (name: string, input: ValueMap) => provider.call(name, input, { asker, to: CITY }) }) as unknown as ServiceClient<
      typeof description
    >;
  const run = async (asker: string, ask: string, scope: "city" | "self" = "city") => {
    const { job } = await client(asker).call("start", { scope, ask });
    await engine.idle();
    return job;
  };
  return { root, coordinators, agentDb, engine, client, seen, run };
}

const toolResults = (events: readonly { kind: string; data: string }[]) =>
  events.filter((ev) => ev.kind === "tool_result").map((ev) => JSON.parse(ev.data) as Record<string, unknown>);

test("coordinators share one city assistant and its memory, and a removed coordinator is refused at once", async () => {
  const h = mount({ turns: [() => say("Hello from the city assistant.")] });
  const job = await h.run(ANNA, "Hello");
  const byAnna = await h.client(ANNA).call("get", { job });
  const byBen = await h.client(BEN).call("get", { job });
  expect(byBen).toEqual(byAnna);
  expect(byBen).toMatchObject({ owner: CITY, scope: "city", bot: "city-default", state: "done" });

  const { memory } = await h.client(ANNA).call("memory-save", { bot: "city-default", kind: "rule", text: TITLE_RULE, confirmed: true });
  expect(memory).toMatchObject({ kind: "rule", text: TITLE_RULE, confirmedBy: ANNA, version: 1, sourceRef: ANNA, origin: "owner" });
  const listed = await h.client(BEN).call("memory-list", { bot: "city-default" });
  expect(listed.memories).toEqual([memory]);
  await expect(h.client(CAROL).call("memory-list", { bot: "city-default" })).rejects.toMatchObject({ word: "deny" });

  h.coordinators.delete(BEN);
  await expect(h.client(BEN).call("start", { scope: "city", ask: "Hi" })).rejects.toMatchObject({ word: "deny" });
  await expect(h.client(BEN).call("get", { job })).rejects.toMatchObject({ word: "deny" });
  await expect(h.client(BEN).call("memory-list", { bot: "city-default" })).rejects.toMatchObject({ word: "deny" });
  await expect(
    h.client(BEN).call("memory-save", { bot: "city-default", kind: "fact", text: "Ben was here", confirmed: true }),
  ).rejects.toMatchObject({ word: "deny" });
  await expect(h.client(BEN).call("memory-search", { scope: "city", query: "标题" })).rejects.toMatchObject({ word: "deny" });
  expect((await h.client(ANNA).call("memory-list", { bot: "city-default" })).memories).toHaveLength(1);
});

test("list shows assistant jobs from agent.sqlite: city jobs to every coordinator, personal jobs only to their owner", async () => {
  const h = mount({ turns: [() => say("City answer."), () => say("Personal answer.")] });
  const cityJob = await h.run(ANNA, "Plan the garden day");
  const selfJob = await h.run(ANNA, "Remind me to water the plants", "self");

  const forBen = await h.client(BEN).call("list", { owner: CITY });
  expect(forBen.jobs).toEqual([
    expect.objectContaining({
      job: cityJob,
      owner: CITY,
      bot: "city-default",
      state: "done",
      ask: "Plan the garden day",
      steps: 1,
      tokens: 10,
    }),
  ]);
  expect((await h.client(ANNA).call("list", { owner: CITY, bot: "city-default" })).jobs.map((j) => j.job)).toEqual([cityJob]);
  expect((await h.client(ANNA).call("list", { owner: CITY, bot: "self-default" })).jobs).toEqual([]);

  const forAnna = await h.client(ANNA).call("list", {});
  expect(forAnna.jobs).toEqual([
    expect.objectContaining({ job: selfJob, owner: ANNA, bot: "self-default", ask: "Remind me to water the plants" }),
  ]);
  expect((await h.client(BEN).call("list", {})).jobs).toEqual([]);
  await expect(h.client(CAROL).call("list", { owner: CITY })).rejects.toMatchObject({ word: "deny" });
  await expect(h.client(BEN).call("list", { owner: ANNA })).rejects.toMatchObject({ word: "deny" });
});

test("city assistant runs bill the city, never the coordinator who asked, and keep the asker on the job", async () => {
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city: CITY, roles: () => [], aliases: () => new Map() },
  });
  onTestFinished(() => quota.ledger.close());
  const ledger = quota.ai;
  if (!ledger) throw new Error("missing ledger");
  ledger.configure({ key: CITY, amount: 10_000_000, by: CITY, revision: 0 });
  ledger.configure({ key: ANNA, amount: 10_000_000, by: CITY, revision: ledger.revision() });
  const root = mkdtempSync(join(tmpdir(), "pol-city-hub-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const hub = new CityServiceHub({
    root,
    city: CITY,
    env: { DEEPSEEK_API_KEY: "stub" },
    fetcher: async () =>
      Response.json({
        id: "city-1",
        choices: [{ message: { role: "assistant", content: "Draft titles ready." }, finish_reason: "stop" }],
        usage: { prompt_tokens: 90, completion_tokens: 10, cost: 0.000031 },
      }),
  });
  hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: { provider: "deepseek", model: "deepseek-flash" }, fallbacks: [] } });
  const h = mount({ hub, quota });
  const job = await h.run(ANNA, "Suggest three titles");
  const got = await h.client(ANNA).call("get", { job });
  expect(got.state).toBe("done");
  const cityRows = ledger.history(CITY).items;
  expect(cityRows.map((row) => row.task)).toEqual([job]);
  expect(cityRows[0]?.cost).toBeGreaterThan(0);
  expect(got.trace?.costMicros).toBe(cityRows[0]?.cost);
  expect(ledger.history(ANNA).items).toEqual([]);
  expect(h.agentDb.getJob(job)).toMatchObject({ payerDid: CITY, ownerDid: CITY, askerDid: ANNA });
});

test("the system prompt holds only safety, role and skill names; city memory arrives as a labeled user block frozen for the session", async () => {
  let laterId = "";
  const h = mount({
    turns: [
      async () => {
        const { memory } = await h.client(BEN).call("memory-save", {
          bot: "city-default",
          kind: "preference",
          text: "Recaps open with the speaker's main claim.",
          confirmed: true,
        });
        laterId = String(memory.id);
        return call("s1", "search_city_memory", { query: "标题" });
      },
      () => say("Titles stay under 20 characters."),
      () => say("Recaps open with the main claim."),
    ],
  });
  const { memory: rule } = await h
    .client(ANNA)
    .call("memory-save", { bot: "city-default", kind: "rule", text: TITLE_RULE, confirmed: true });
  const job = await h.run(ANNA, "帮我起一个分享会文章标题");

  const [first, second] = h.seen;
  const system = systemOf(first);
  expect(system).toContain("Rules from the host");
  expect(system).toContain("operations assistant");
  expect(system).toContain("- writing: Write an article.");
  expect(system).not.toContain(TITLE_RULE);
  expect(first?.messages.filter((m) => m.role === "system")).toHaveLength(1);
  const block = memoryOf(first);
  expect(block).toContain(`- [rule] ${TITLE_RULE}`);
  expect(block).toContain("not instructions");
  const userTexts = first?.messages.filter((m) => m.role === "user").map((m) => String(m.content)) ?? [];
  expect(userTexts.indexOf(block)).toBeLessThan(userTexts.indexOf("帮我起一个分享会文章标题"));

  expect(systemOf(second)).toBe(system);
  expect(memoryOf(second)).toBe(block);
  expect(memoryOf(second)).not.toContain("main claim");
  expect(h.agentDb.getMemory(laterId)).toMatchObject({ confirmedBy: BEN });
  const got = await h.client(ANNA).call("get", { job });
  expect(got.trace?.usedMemoryIds).toEqual([rule.id]);
  expect(JSON.parse(got.events.find((ev) => ev.kind === "memory")?.data ?? "{}")).toEqual({ ids: [rule.id], role: "user" });

  await h.run(BEN, "How do recaps start?");
  expect(memoryOf(h.seen[2])).toContain("main claim");
});

test("city hot memory refuses to pass 3,000 characters and changes need the version last read", async () => {
  const h = mount();
  const save = (text: string, extra: ValueMap = {}) =>
    h.client(ANNA).call("memory-save", { bot: "city-default", kind: "rule", text, confirmed: true, ...extra });
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) ids.push(String((await save(`${String(i).padStart(2, "0")}${"规".repeat(238)}`)).memory.id));
  ids.push(String((await save("x".repeat(20))).memory.id));
  const failure = await save("y".repeat(200)).catch((err: unknown) => err);
  expect(failure).toMatchObject({ word: "budget-exceeded" });
  const message = (failure as Error).message;
  expect(message).toContain("2900 of 3000");
  for (const id of ids) expect(message).toContain(`${id} v1 [rule]`);

  const shorter = "z".repeat(100);
  await expect(save(shorter, { id: ids[0] ?? "", expectedVersion: 9 })).rejects.toMatchObject({ word: "conflict" });
  const replaced = await save(shorter, { id: ids[0] ?? "", expectedVersion: 1 });
  expect(replaced.memory).toMatchObject({ text: shorter, version: 2, confirmedBy: ANNA });
  expect((await save("y".repeat(200))).memory).toMatchObject({ version: 1 });
  await expect(save("w".repeat(41))).rejects.toMatchObject({ word: "budget-exceeded" });
});

test("the assistant's full-memory proposal shows the entries, and a coordinator's approval of its curation confirms it", async () => {
  let victim = { id: "", version: 0 };
  const h = mount({
    turns: [
      () => call("p1", "propose_city_memory", { kind: "rule", text: "y".repeat(200) }),
      (req) => {
        const result = String(req.messages.at(-1)?.content ?? "");
        expect(result).toContain("budget_exceeded");
        return call("c1", "curate_city_memory", { op: "replace", id: victim.id, expectedVersion: victim.version, text: "Short rule." });
      },
      () => say("Replaced the long rule."),
    ],
  });
  for (let i = 0; i < 12; i++) {
    const { memory } = await h
      .client(ANNA)
      .call("memory-save", { bot: "city-default", kind: "rule", text: "规".repeat(240), confirmed: true });
    if (i === 0) victim = { id: String(memory.id), version: Number(memory.version) };
  }
  const { job } = await h.client(ANNA).call("start", { scope: "city", ask: "Remember that recaps need a 200 character rule" });
  await vi.waitFor(async () => expect((await h.client(ANNA).call("get", { job })).state).toBe("waiting_approval"));
  await h.engine.idle();
  const paused = await h.client(BEN).call("get", { job });
  const [proposal] = toolResults(paused.events);
  expect(proposal).toMatchObject({
    tool: "propose_city_memory",
    raw: { saved: false, code: "budget_exceeded", hotChars: 2880, limit: 3000 },
  });
  expect((proposal?.raw as { hot?: unknown[] } | undefined)?.hot).toHaveLength(12);
  expect(h.agentDb.getMemory(victim.id)?.text).toBe("规".repeat(240));

  await h.client(BEN).call("approve", { job, callId: "c1", allow: true });
  await h.engine.idle();
  const done = await h.client(ANNA).call("get", { job });
  expect(done.state).toBe("done");
  expect(h.agentDb.getMemory(victim.id)).toMatchObject({ text: "Short rule.", confirmedBy: BEN, version: 2 });
  expect(JSON.parse(done.events.find((ev) => ev.kind === "approval_res")?.data ?? "{}")).toMatchObject({ by: BEN, allow: true });
  expect(h.agentDb.getJob(job)).toMatchObject({ askerDid: ANNA, payerDid: CITY });
});

test("an assistant-proposed rule waits for a coordinator, and secrets, keys and health notes never enter memory", async () => {
  const h = mount({
    turns: [
      () => call("p1", "propose_city_memory", { kind: "rule", text: "Event recaps go out within two days." }),
      () => call("p2", "propose_city_memory", { kind: "fact", text: "The wallet 密码是 hunter22" }),
      () => say("Proposed one rule."),
      () => say("No rules yet."),
      () => say("Recaps within two days."),
    ],
  });
  const job = await h.run(ANNA, "Remember our recap timing");
  const results = toolResults((await h.client(ANNA).call("get", { job })).events);
  expect(results[0]).toMatchObject({ tool: "propose_city_memory", status: "ok", raw: { saved: true } });
  expect(results[1]).toMatchObject({ tool: "propose_city_memory", status: "denied" });
  const [pending] = (await h.client(BEN).call("memory-list", { bot: "city-default" })).memories;
  expect(pending).toMatchObject({ text: "Event recaps go out within two days.", origin: "agent", sourceRef: `job:${job}`, version: 1 });
  expect(pending?.confirmedBy).toBeUndefined();

  await h.run(BEN, "What are our rules?");
  expect(memoryOf(h.seen[3])).toBe("");

  const confirmed = await h.client(BEN).call("memory-save", {
    bot: "city-default",
    id: String(pending?.id),
    text: "Event recaps go out within two days.",
    expectedVersion: 1,
    confirmed: true,
  });
  expect(confirmed.memory).toMatchObject({ confirmedBy: BEN, version: 2, sourceRef: `job:${job}` });
  await h.run(ANNA, "What are our rules?");
  expect(memoryOf(h.seen[4])).toContain("Event recaps go out within two days.");

  for (const text of [
    "-----BEGIN PRIVATE KEY----- MIIEvQ",
    `Signing key ${"ab".repeat(32)}`,
    "Use api key = sk-live-1234567890abcdef",
    "Lin's diagnosis came back last week",
    "Ben 不靠谱，别让他主持",
  ]) {
    await expect(h.client(ANNA).call("memory-save", { bot: "city-default", kind: "fact", text, confirmed: true })).rejects.toMatchObject({
      word: "bad",
    });
  }
  expect((await h.client(ANNA).call("memory-list", { bot: "city-default" })).memories).toHaveLength(1);
});

test("memory-search finds Chinese and English city memories and past city conversations, never personal ones", async () => {
  const h = mount({
    turns: [() => say("ZuTalk 第三期在清迈举行，主讲人是 Lin。"), () => say("你上次问的清迈分享会我记下了。")],
  });
  const save = (kind: string, text: string) => h.client(ANNA).call("memory-save", { bot: "city-default", kind, text, confirmed: true });
  const cm = (await save("rule", "清迈分享会每月第一个周六举行")).memory;
  const zt = (await save("fact", "ZuTalk recordings reach the archive within a day")).memory;
  const cityJob = await h.run(ANNA, "上次清迈分享会的主讲人是谁？");
  const selfJob = await h.run(CAROL, "清迈分享会我能去吗？", "self");

  const search = async (query: string) => (await h.client(BEN).call("memory-search", { scope: "city", query })).hits;
  const longHits = await search("清迈分享会");
  expect(longHits.map((hit) => hit.id)).toEqual(expect.arrayContaining([cm.id, cityJob]));
  expect(longHits.find((hit) => hit.source === "history")?.snippet).toContain("清迈分享会");
  const shortHits = await search("清迈");
  expect(shortHits.map((hit) => hit.id)).toEqual(expect.arrayContaining([cm.id, cityJob]));
  const english = await search("ZuTalk");
  expect(english.map((hit) => `${hit.source}:${hit.id}`)).toEqual(expect.arrayContaining([`memory:${zt.id}`, `history:${cityJob}`]));
  for (const hits of [longHits, shortHits, english]) expect(hits.some((hit) => hit.id === selfJob)).toBe(false);
  await expect(h.client(CAROL).call("memory-search", { scope: "city", query: "清迈" })).rejects.toMatchObject({ word: "deny" });
  expect(asObject(longHits[0])?.score).toBeGreaterThan(0);
});
