import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
    db,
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

test("a single Chinese relationship can be forgotten without losing a similarly worded relationship", async () => {
  const f = setup();
  const lin = "小林是我们的课程编辑。";
  const song = "我和小宋的合作关系是联合校对。";
  f.add(lin);
  f.add(song);
  await f.tick();
  const rows = f.store.observations.list(scope);
  for (const person of [song, lin]) {
    const target = rows.find((r) => r.text === person);
    if (!target) throw new Error("Expected both relationships");
    f.add("忘掉我和小林的合作关系。");
    f.complete.mockImplementationOnce(async (_owner, _bot, _task, content) => {
      const { job, seq } = JSON.parse(content).turns[0];
      return JSON.stringify({ facts: [], forget: [{ job, seq, id: target.id }] });
    });
    await f.tick(1_000_000);
    expect(f.store.observations.list(scope).map((r) => r.text)).toEqual(person === song ? [song, lin] : [song]);
  }
}, 20000);

test("a forgotten goal stays gone while other pending and concurrent turns survive a restart", async () => {
  const f = setup();
  const goal = "我的目标是整理教学资料。";
  const next = "我习惯在早上审稿。";
  const concurrent = "我喜欢提前收到议程。";
  f.add(goal);
  await f.tick();
  const id = f.store.observations.list(scope)[0]?.id;
  if (!id) throw new Error("Expected a goal");
  const old = new DatabaseSync(f.db);
  old.exec(`create trigger if not exists agent_reflections_owner_delete after delete on agent_observations
    when old.text is not null begin
    delete from agent_reflections where city=old.city and owner=old.owner_did and bot=old.bot_id and project=old.project;
    end;`);
  old.close();
  f.restart();
  f.add("忘掉整理教学资料这个目标。");
  for (let i = 0; i < 11; i++) f.add("现在几点？");
  f.add(next);
  f.add(goal);
  f.complete.mockImplementationOnce(async (_owner, _bot, _task, content) => {
    const { job, seq } = JSON.parse(content).turns[0];
    f.add(concurrent);
    return JSON.stringify({ facts: [], forget: [{ job, seq, id }] });
  });
  await f.tick(1_000_000);
  expect(f.store.observations.list(scope)).toEqual([]);
  f.restart();
  await f.tick(1_000_000);
  expect(f.store.observations.list(scope).map((r) => r.text)).toEqual([concurrent, next]);
  expect(f.complete).toHaveBeenCalledTimes(3);
  expect(f.complete.mock.calls[2]?.[3]).not.toContain(goal);
}, 20000);

test("manual edits protect against queued duplicates while keeping new subjects", async () => {
  const f = setup();
  f.add();
  await f.tick();
  const id = f.store.observations.list(scope)[0]?.id;
  if (!id) throw new Error("Expected a goal");
  const corrected = "My long-term goal is to open a reading room.";
  const other = "I prefer to review the agenda in advance.";
  f.add(ask);
  f.add(other);
  f.store.observations.edit(city, owner, bot, id, corrected, 62_000);
  await f.tick(1_000_000);
  expect(f.store.observations.list(scope).map((r) => r.text)).toEqual([other, corrected]);
  expect(f.complete.mock.calls[1]?.[3]).not.toContain(ask);
}, 20000);

test("removing a summary during review blocks its original source while keeping unrelated evidence", async () => {
  const f = setup();
  const text = "I prefer a brief written agenda.";
  const summary = "Prefers a brief written agenda";
  const other = "I plan to study drawing.";
  f.add(text);
  f.complete.mockImplementationOnce(async (_owner, _bot, _task, content) =>
    JSON.stringify({ facts: [{ ...JSON.parse(content).turns[0], kind: "habit", summary }], forget: [] }),
  );
  await f.tick();
  const note = f.store.observations.list(scope)[0];
  if (!note || note.text !== summary) throw new Error("Expected a summary");
  f.add(text);
  f.add(other);
  f.complete.mockImplementationOnce(async (_owner, _bot, _task, content) => {
    f.store.observations.remove(city, owner, bot, note.id);
    return JSON.stringify({ facts: [{ ...JSON.parse(content).turns[0], kind: "habit", summary }], forget: [] });
  });
  await f.tick(1_000_000);
  f.restart();
  await f.tick(1_000_000);
  expect(f.store.observations.list(scope).map((r) => r.text)).toEqual([other]);
  expect(f.complete.mock.calls[2]?.[3]).not.toContain(text);
  const db = new DatabaseSync(f.db);
  try {
    expect(db.prepare("select count(*) as n from agent_reflection_exclusions").get()?.n).toBe(0);
  } finally {
    db.close();
  }
}, 20000);

test("a name must identify a single record even outside the model's shortlist", async () => {
  const f = setup();
  f.add("小林是课程的主编。");
  for (let i = 0; i < 23; i++) f.add(`我和第${i}组的合作关系始于秋季。`);
  f.add("我和小林的合作关系始于夏季。");
  for (let i = 0; i < 3; i++) await f.tick(1_000_000);
  const before = f.store.observations.list(scope);
  expect(before).toHaveLength(25);
  f.add("忘掉我和小林的合作关系。");
  f.complete.mockImplementationOnce(async (_owner, _bot, _task, content) => {
    const { job, seq } = JSON.parse(content).turns[0];
    return JSON.stringify({ facts: [], forget: [{ job, seq, id: before[0]?.id }] });
  });
  await f.tick(1_000_000);
  expect(f.store.observations.list(scope)).toEqual(before);
}, 20000);
