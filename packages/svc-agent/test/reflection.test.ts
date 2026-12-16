import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatRequest } from "../src/pi-models.ts";
import { personalContext } from "../src/reflection.ts";
import { AgentStore } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { ToolRegistry } from "../src/tools.ts";

const city = "test-city",
  owner = "author",
  bot = "editor";
const scope = { city, owner, bot, project: "" };
const ask = "My long-term goal is to build a library.";
const clean: Array<() => void> = [];
afterEach(() => {
  for (const fn of clean.splice(0).reverse()) fn();
});
function setup() {
  const root = mkdtempSync(join(tmpdir(), "pol-reflect-"));
  const db = join(root, "store.db");
  const vm = createPiVm(join(root, "vm"));
  const sandbox = vm.sandbox();
  let store = new AgentStore(db);
  let now = 1000;
  let allowed = true;
  const stage = vi.spyOn(sandbox, "stageFiles");
  const run = sandbox.exec.bind(sandbox);
  const exec = vi.spyOn(sandbox, "exec");
  const complete = vi.fn(async (_owner: string, _bot: string, _task: string, content: string) => {
    const { turns } = JSON.parse(content);
    return JSON.stringify({ facts: turns.map((item: Record<string, unknown>) => ({ ...item, kind: "goal" })), forget: [] });
  });
  function add(text = ask) {
    const job = store.createJob({ city, asker: owner, bot, ask: text, slot: "main", think: false, now }).job;
    store.updateJob(job.id, { state: "done", updatedAt: now });
    store.reflections.enqueue(job, 1, now);
    return job;
  }
  const tick = async (ms = 61_000) => {
    now += ms;
    await store.reflections.tick(
      { city, now: () => now, allowed: () => allowed, getSandbox: () => sandbox, complete },
      new AbortController().signal,
    );
  };
  clean.push(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    get store() {
      return store;
    },
    add,
    sandbox,
    stage,
    exec,
    run,
    complete,
    tick,
    vm,
    revoke() {
      allowed = false;
    },
    restart() {
      store.close();
      store = new AgentStore(db);
    },
  };
}

test("review resumes without a client, uses an isolated sandbox once, and recalls only on the matching private scope", async () => {
  const f = setup();
  const job = f.add();
  await f.tick(1000);
  expect(f.complete).not.toHaveBeenCalled();
  f.restart();
  await f.tick();
  expect(f.complete).toHaveBeenCalledOnce();
  expect(f.stage).toHaveBeenCalled();
  expect(f.stage.mock.calls.every((c) => c[4] === false)).toBe(true);
  expect(f.exec.mock.calls.every(([req]) => req.allowNet === false)).toBe(true);
  expect(f.vm.createdVms).toHaveLength(1);
  expect(f.vm.removedVms).toHaveLength(1);
  expect(personalContext(f.store, job)).toContain(ask);
  expect(personalContext(f.store, { ...job, bot: "other" })).toBe("");
  expect(personalContext(f.store, { ...job, clientId: "dmp_" + "a".repeat(24) + "_" + "b".repeat(64) })).toBe("");
  for (const clientId of ["dmr_" + "3".repeat(24) + "_" + "4".repeat(24) + "_0", "handoff_task"]) {
    const foreign = f.store.createJob({ city, asker: owner, bot, ask, clientId, slot: "main", think: false, now: 3 }).job;
    expect(personalContext(f.store, foreign)).toBe("");
    f.store.reflections.enqueue(foreign, 1, 4);
    f.store.reflections.enqueue({ ...foreign, clientId: "private" }, 1, 5);
  }
  expect(f.store.getMemoryMarkdown(city, owner, bot)).not.toContain("library");
  await f.tick(2_000_000);
  expect(f.complete).toHaveBeenCalledOnce();
}, 20000);

test("do not send credentials, delegated requests or paused changes to a review VM", async () => {
  const f = setup();
  f.add("My password is abcd.");
  const job = f.store.createJob({
    city,
    asker: owner,
    bot,
    ask,
    slot: "main",
    think: false,
    holder: "third-party",
    cap: "pass",
    now: 1,
  }).job;
  f.store.reflections.enqueue(job, 1, 1);
  await f.tick();
  expect(f.stage).not.toHaveBeenCalled();
  f.add();
  f.revoke();
  await f.tick();
  expect(f.stage).not.toHaveBeenCalled();
});

test("stale model replies cannot change an owner's edit or resurrect a removed fact", async () => {
  const f = setup();
  f.add();
  await f.tick();
  const first = f.store.observations.list(scope)[0]!;
  expect(first.text).toBe(ask);
  f.complete.mockImplementationOnce(async (_owner, _bot, _task, content) => {
    f.store.observations.remove(city, owner, bot, first.id);
    return JSON.stringify({ facts: [{ ...JSON.parse(content).turns[0], kind: "goal" }], forget: [] });
  });
  f.add("My long-term goal is to build two libraries.");
  await f.tick(1_000_000);
  expect(f.complete).toHaveBeenCalledTimes(2);
  expect(f.store.observations.list(scope)).toEqual([]);
  expect(f.vm.removedVms).toHaveLength(2);
}, 20000);
test("a late retry after a manual change must not restore old context", async () => {
  const f = setup();
  f.add();
  await f.tick();
  const id = f.store.observations.list(scope)[0]!.id;
  expect(() => f.store.observations.edit(city, owner, bot, id, "My password is 0123.", 1)).toThrow();
  f.add();
  f.store.observations.remove(city, owner, bot, id);
  await f.tick(1_000_000);
  expect(f.complete).toHaveBeenCalledOnce();
  expect(f.store.observations.list(scope)).toEqual([]);
}, 20000);

test("the agent cannot substitute a different person or forget an unrelated note", async () => {
  const f = setup();
  const text = "蓝叶是我的搭档，负责审稿。";
  f.add(text);
  f.add(ask);
  f.complete.mockImplementationOnce(async (_owner, _bot, _task, content) => {
    const { turns } = JSON.parse(content);
    return JSON.stringify({
      facts: [
        { ...turns[0], kind: "person", summary: "其他编辑是我的下属。" },
        { ...turns[1], kind: "goal" },
      ],
      forget: [],
    });
  });
  await f.tick();
  const current = f.store.observations.list(scope);
  expect(current.map((t) => t.text)).toContain(text);
  const wrong = current.find((r) => r.topic === "People")!;
  const target = current.find((r) => r.topic === "Long-term goals")!;
  const forget = (id: string) =>
    f.complete.mockImplementationOnce(async (_owner, _bot, _task, content) => {
      const { job, seq } = JSON.parse(content).turns[0];
      return JSON.stringify({ facts: [], forget: [{ job, seq, id }] });
    });
  forget(wrong.id);
  f.add("Please forget my goal to build a library.");
  await f.tick(1_000_000);
  expect(f.store.observations.list(scope)).toHaveLength(2);
  forget(target.id);
  f.add("Please forget my goal to build a library.");
  await f.tick(1_000_000);
  expect(f.store.observations.list(scope).map((r) => r.id)).toEqual([wrong.id]);
}, 20000);

test("a first pause drops older queued sources, even after resume", async () => {
  const f = setup();
  f.add();
  const book = {
    revision: "",
    enabled: false,
    current: "",
    areas: [{ id: "", title: "", brief: "", jobs: [], excluded: [], examples: [], ignored: [], rules: [] }],
  };
  const save = (base: string) => f.store.studies.save(scope, base, JSON.stringify({ book, evidence: [] }), 5000);
  const rev = save("").revision;
  book.enabled = true;
  book.revision = "a".repeat(32);
  save(rev);
  await f.tick();
  expect(f.stage).not.toHaveBeenCalled();
});

test("empty, failed, and malformed reviews are bounded and always close their workspace", async () => {
  const f = setup();
  await f.tick();
  expect(f.stage).not.toHaveBeenCalled();
  f.add();
  f.complete.mockResolvedValue("not json");
  for (let i = 0; i < 5; i++) await f.tick(1_000_000);
  expect(f.complete).toHaveBeenCalledTimes(3);
  expect(f.vm.removedVms).toHaveLength(3);
  expect(f.store.observations.list(scope)).toEqual([]);
}, 20000);

test("a shared category label never outweighs the requested subject of a deletion", async () => {
  const f = setup();
  f.add("我的长期目标是整理教学资料。");
  f.add("我希望能开放一间图书馆。");
  await f.tick();
  const both = f.store.observations.list(scope);
  const teaching = both.find((r) => r.text.includes("教学"))!;
  const library = both.find((r) => r.text.includes("图书馆"))!;
  for (const target of [teaching, library]) {
    f.complete.mockImplementationOnce(async (_owner, _bot, _task, content) => {
      const { job, seq } = JSON.parse(content).turns[0];
      return JSON.stringify({ facts: [], forget: [{ job, seq, id: target.id }] });
    });
    f.add("请忘掉我的长期目标图书馆。");
    await f.tick(1_000_000);
    expect(f.store.observations.list(scope)).toEqual(target === teaching ? both : [teaching]);
  }
}, 20000);

test("review checks the owner's budget before launch and before inference, then bills only the owner", async () => {
  const f = setup();
  const start = vi.spyOn(f.store.reflections, "start");
  const config = Config({});
  const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
  let now = 1_000,
    permitted = false;
  const check = vi.spyOn(meter, "check").mockImplementation((payer) => {
    expect(payer).toBe(owner);
    if (!permitted) throw new Error("No budget");
  });
  const charge = vi.spyOn(meter, "add");
  const chat = vi.fn(async (req: AgentChatRequest) => {
    expect(req.messages[0]?.content.startsWith("Review private memory")).toBe(true);
    expect(req.tools).toBeUndefined();
    return { text: await f.complete(owner, bot, "task", req.messages.at(-1)!.content), tokens: 12, model: "test", cut: false };
  });
  const { runner, provider } = agentProvider({
    city,
    config,
    meter,
    store: f.store,
    tools: new ToolRegistry(),
    keys: new KeyState("local"),
    completer: { provider: "local", model: "test", chat },
    getSandbox: () => f.sandbox,
    is: () => true,
    now: () => now,
  });
  clean.push(() => runner.dispose());
  const opts = start.mock.calls[0]![0];
  const tick = async () => {
    now += 1_000_000;
    await f.store.reflections.tick(opts, new AbortController().signal);
  };
  f.add();
  for (let i = 0; i < 4; i++) await tick();
  expect(check).toHaveBeenCalledTimes(4);
  expect(f.stage).not.toHaveBeenCalled();
  permitted = true;
  await tick();
  expect(chat).toHaveBeenCalledOnce();
  expect(charge).toHaveBeenCalledWith(owner, 12, undefined);
  const direct = { asker: owner, to: city };
  const { memories } = await provider.call("memory-list", { bot }, direct);
  expect(memories).toHaveLength(1);
  const id = f.store.observations.list(scope)[0]!.id;
  expect(memories).toMatchObject([{ id, text: ask }]);
  for (const via of [{ cap: "pass" }, { holder: "other" }, { to: "elsewhere" }]) {
    const caller = { ...direct, ...via };
    expect((await provider.call("memory-list", { bot }, caller)).memories).toEqual([]);
    await expect(provider.call("memory-save", { bot, id, text: "New" }, caller)).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("memory-delete", { bot, id }, caller)).rejects.toMatchObject({ word: "deny" });
  }
  f.add("I prefer a written agenda.");
  const original = f.run;
  f.exec.mockImplementationOnce(async (...args) => {
    permitted = false;
    return original(...args);
  });
  await tick();
  expect(chat).toHaveBeenCalledOnce();
  expect(f.vm.removedVms).toHaveLength(2);
  expect((await provider.call("memory-save", { bot, id, text: "I prefer books." }, direct)).memory).toMatchObject({ origin: "owner" });
  expect((await provider.call("memory-delete", { bot, id }, direct)).deleted).toBe(true);
}, 20000);
