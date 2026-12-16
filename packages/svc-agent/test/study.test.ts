import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashCommandInput, type StudyEvidence, type StudyState } from "@pol/app-kit";
import { description } from "@pol/contract/svc/agent";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { retOf, valueProblem } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import * as recaps from "../src/recap-sources.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { reviewCommand } from "../src/study.ts";
import { ToolRegistry } from "../src/tools.ts";

import { writingDirections } from "../src/writing-skill.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const other = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const bot = "writer";
const ctx = { asker: owner, to: city };
const project = "a".repeat(24);
const home = { id: "", title: "", brief: "", jobs: [], excluded: [], examples: [], ignored: [], rules: [] };
const book = { revision: "", enabled: true, current: "", areas: [home] };
const clean = { book, evidence: [] };
const empty = { revision: "", state: "", learned: "[]", conflict: false, pending: false };

const close: (() => void)[] = [];
afterEach(() => {
  for (const dispose of [...close].reverse()) dispose();
  close.length = 0;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function start(path = ":memory:", interactive = false) {
  const store = new AgentStore(path);
  const config = Config({});
  const root = mkdtempSync(join(tmpdir(), "pol-study-material-"));
  const storage = new Storage(root);
  const allowed = vi.spyOn(recaps, "recapStillPublic").mockResolvedValue(true);
  const version = vi.spyOn(recaps, "recapVersion").mockReturnValue("original");
  const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
  const chat = vi.fn(async (): Promise<never> => {
    throw new Error("Review must not call a model");
  });
  const { provider, runner } = agentProvider({
    config,
    city,
    store,
    storage,
    meter,
    tools: new ToolRegistry(),
    keys: new KeyState("mock"),
    completer: { provider: "Mock", model: "test", chat },
    getSandbox: () => (interactive ? { name: "unused", exec: chat } : undefined),
    is: (asker) => asker === owner || asker === other,
  });
  const stop = () => {
    const index = close.indexOf(stop);
    if (index < 0) return;
    close.splice(index, 1);
    runner.dispose();
    store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  };
  close.push(stop);
  const read = () => provider.call("study-read", { bot }, ctx);
  const save = (state: StudyState, base = "") => provider.call("study-save", { bot, base, state: JSON.stringify(state) }, ctx);
  return { store, runner, provider, chat, read, save, stop, allowed, version };
}

test("review controls require a standalone unambiguous request", () => {
  for (const text of ["Pause automatic learning.", "请暂停自动复盘。", "暫停自動學習"]) expect(reviewCommand(text)?.enabled).toBe(false);
  for (const text of ["Please resume automatic review", "恢复自动学习", "請恢復自動復盤。"])
    expect(reviewCommand(text)?.enabled).toBe(true);
  for (const text of [
    "请翻译：暂停自动复盘",
    "不要恢复自动学习",
    "如果我说暂停自动复盘呢",
    "「恢復自動學習」",
    "恢復自動學習？",
    "恢复自动学习，发布草稿",
    "暂停",
    "Stop learning French",
    "Do not resume automatic review",
    "Please pause automatic review?",
    "Pause automatic learning.\nThen write.",
  ])
    expect(reviewCommand(text)).toBeUndefined();
});

test("an owner can pause and resume only this assistant in chat without invoking a model or replaying the command", async () => {
  const { store, provider, runner, read, chat } = start(":memory:", true);
  const request = { bot, id: "pause-1", ask: "请暂停自动复盘。", continueBot: true };
  const { job } = await provider.call("start", request, ctx);
  await runner.drain();
  expect(store.getJob(String(job))).toMatchObject({ state: "done", text: "已暂停自动复盘。", submittedEventSeq: 1 });
  expect(store.eventsAfter(String(job), 0).map((e) => e.kind)).toEqual(["user", "assistant", "done"]);
  const paused = await read();
  expect(JSON.parse(String(paused.state)).book).toMatchObject({ enabled: false, revision: expect.stringMatching(/^[a-f0-9]{32}$/) });
  expect(await provider.call("study-read", { bot: "another" }, ctx)).toEqual(empty);
  expect(await provider.call("study-read", { bot }, { ...ctx, asker: other })).toEqual(empty);
  await provider.call("say", { job: String(job), text: "請恢復自動學習。" }, ctx);
  await runner.drain();
  expect(store.getJob(String(job))).toMatchObject({ state: "done", text: "已恢復自動復盤。", submittedEventSeq: 4 });
  const resumed = await read();
  expect(JSON.parse(String(resumed.state)).book.enabled).toBe(true);
  expect(resumed.revision).not.toBe(paused.revision);
  await provider.call("start", request, ctx);
  await runner.drain();
  expect(await read()).toEqual(resumed);
  expect(chat).not.toHaveBeenCalled();
});

function article(
  store: AgentStore,
  event: string,
  options: { project?: string; owner?: string; bot?: string; verified?: boolean } = {},
): StudyEvidence {
  const author = options.owner ?? owner;
  const source = {
    id: hashCommandInput({ event }).slice(0, 32),
    event,
    from: ["recording"],
    reviewOnly: true,
    transcript: "transcript",
    pictures: [],
  };
  const row = store.createJob({
    city,
    asker: author,
    bot: options.bot ?? bot,
    ask: "Draft",
    slot: "writing",
    think: false,
    now: 1,
    ...(options.project ? { clientId: `personal-${hashCommandInput({ event })}-0-${options.project}` } : {}),
    deliverables: [
      {
        id: "article",
        kind: "post_article",
        title: "Notes",
        summary: "",
        createdAt: 1,
        body: JSON.stringify({ lang: "en", blocks: [{ kind: "paragraph", text: "An event." }] }),
      },
    ],
  }).job;
  store.appendEvent(row.id, "routine", { manual: true, recap: source }, 2);
  store.updateJob(row.id, { state: "done", updatedAt: 3 });
  store.appendEvent(row.id, "done", { verified: options.verified ?? true }, 3);
  const receipt = hashCommandInput({ viewer: author, city, event, recording: "recording", lang: "en" }).slice(0, 32);
  return {
    job: row.id,
    event: hashCommandInput({ event }),
    draftId: hashCommandInput({ draftId: `recap-${receipt}-en` }),
    version: hashCommandInput({ event, revision: 1 }),
    changed: ["question"],
    example: ["question"],
  };
}

test("a paused assistant keeps projects and manual choices while a stale device cannot silently resume or submit samples", async () => {
  const { store, provider, runner, save, read } = start(":memory:", true);
  const a = article(store, "first");
  const b = article(store, "second");
  const area = { ...home, id: project, title: "Workshop", jobs: [a.job], rules: ["headings" as const] };
  const data = { book: { ...book, current: project, areas: [home, area] }, evidence: [a] };
  const before = await save(data);
  const { job } = await provider.call("start", { bot, ask: "Pause automatic learning." }, ctx);
  await runner.drain();
  expect(store.getJob(String(job))?.text).toBe("Automatic review paused.");
  const paused = await read();
  const previous = JSON.parse(String(paused.state));
  expect(previous).toMatchObject({ book: { ...data.book, enabled: false, revision: expect.any(String) }, evidence: [a] });
  expect((await save(data, String(before.revision))).conflict).toBe(true);
  const merged = await save(
    { book: { ...data.book, areas: [home, { ...area, title: "Renamed" }] }, evidence: [a, b] },
    String(paused.revision),
  );
  expect(JSON.parse(String(merged.state))).toMatchObject({ book: { enabled: false }, evidence: [a] });
  await provider.call("say", { job: String(job), text: "Resume automatic learning." }, ctx);
  await runner.drain();
  const resumed = JSON.parse(String((await read()).state));
  expect(resumed.book.enabled).toBe(true);
  expect(resumed.book.revision).not.toBe(previous.book.revision);
  expect(resumed.book.areas[1]).toEqual({ ...area, title: "Renamed" });
  expect(resumed.evidence).toEqual([a]);
});

test("a delegated, group, quoted, tainted or attached message cannot change review", async () => {
  const { provider, runner, read } = start(":memory:", true);
  const ask = "Pause automatic learning.";
  const group = `dmr_${"e".repeat(24)}_${"f".repeat(24)}_0`;
  for (const input of [
    { id: group, continueBot: false },
    { ask: "My editor said: " + ask },
    { tainted: true },
    { attachments: [{ name: "notes.txt", mime: "text/plain", text: "A sample." }] },
  ]) {
    await provider.call("start", { bot, ask, ...input }, ctx);
    await runner.drain();
    expect(await read()).toEqual(empty);
  }
  const delegated = { ...ctx, holder: "guest", cap: "pass" };
  await provider.call("start", { bot, ask }, delegated);
  await runner.drain();
  expect(await read()).toEqual(empty);
});

test("review survives a host restart and finishes without a browser, model or another request", async () => {
  vi.useFakeTimers();
  const root = mkdtempSync(join(tmpdir(), "pol-study-"));
  close.push(() => rmSync(root, { recursive: true, force: true }));
  const path = agentDbPath(root);
  const first = start(path);
  const one = article(first.store, "one"),
    two = article(first.store, "two");
  const input = { book, evidence: [one, two] };
  const saved = await first.save(input);
  expect(saved).toMatchObject({ pending: true, learned: "[]", conflict: false });
  expect(valueProblem(retOf(description, "study-save"), saved)).toBeUndefined();
  expect(await first.read()).toEqual(saved);
  first.stop();
  const host = start(path);
  await vi.advanceTimersByTimeAsync(6500);
  const result = await host.read();
  expect(result).toMatchObject({ revision: saved.revision, pending: false, conflict: false });
  expect(JSON.parse(String(result.learned))).toEqual([
    {
      area: "",
      rule: "question",
      example: false,
      jobs: [one.job, two.job],
      id: hashCommandInput({ rule: "question", versions: [one.version, two.version].sort() }),
    },
  ]);
  expect(valueProblem(retOf(description, "study-read"), result)).toBeUndefined();
  const personal = { city, owner, bot, project: "" };
  expect(writingDirections(host.store, personal, true)).toContain("a question");
  expect(writingDirections(host.store, personal, false)).toBe("");
  expect(await host.save(input)).toEqual(result);
  expect(host.chat).not.toHaveBeenCalled();
  expect(host.store.listMemories(city, owner, bot)).toEqual([]);
  host.stop();
  const next = start(path);
  await vi.advanceTimersByTimeAsync(6500);
  expect(await next.read()).toEqual(result);
  next.store.updateJob(one.job, { state: "failed", updatedAt: Date.now() });
  expect((await next.read()).learned).toBe("[]");
  expect(writingDirections(next.store, personal, true)).toBe("");
  await vi.advanceTimersByTimeAsync(6500);
  expect(JSON.parse(String((await next.read()).state)).evidence).toEqual([two]);
});

test("only the authenticated owner can access a bot's project and a stale device cannot undo a pause", async () => {
  vi.useFakeTimers();
  const { read, save, provider } = start();
  expect(await read()).toEqual(empty);
  const initial = await save(clean);
  expect(await provider.call("study-read", { bot }, { ...ctx, asker: other })).toEqual(empty);
  expect(await provider.call("study-read", { bot: "other" }, ctx)).toEqual(empty);
  expect((await provider.call("bots-status", {}, ctx)).bots).toMatchObject([{ bot, owner, hasStudy: true }]);
  expect((await provider.call("bots-status", {}, { ...ctx, asker: other })).bots).toEqual([]);
  expect((await provider.call("bots-status", {}, { ...ctx, holder: "guest" })).bots).toEqual([]);
  for (const via of [{ holder: "guest" }, { cap: "pass" }, { asker: city }, { asker: "stranger" }, { to: other }]) {
    await expect(provider.call("study-read", { bot }, { ...ctx, ...via })).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("study-save", { bot, base: "", state: JSON.stringify(clean) }, { ...ctx, ...via })).rejects.toMatchObject({
      word: "deny",
    });
  }
  const off = await save({ ...clean, book: { ...book, enabled: false } }, String(initial.revision));
  expect(off.revision).not.toBe(initial.revision);
  expect(await save(clean, String(initial.revision))).toEqual({ ...off, conflict: true });
  expect(await read()).toEqual(off);
  await vi.advanceTimersByTimeAsync(6500);
  expect(await read()).toMatchObject({ pending: false, learned: "[]", revision: off.revision });
});

test("state accepts no extra draft fields, unbounded text or plaintext evidence at any level", async () => {
  const { read, store, provider } = start();
  const sample = article(store, "one");
  const extra = { text: "Private lead" };
  for (const value of [
    { ...clean, ...extra },
    { ...clean, book: { ...book, ...extra } },
    { ...clean, book: { ...book, areas: [{ ...home, ...extra }] } },
    { book, evidence: [{ ...sample, ...extra }] },
    { book, evidence: [{ ...sample, event: extra.text }] },
    { book, evidence: [{ ...sample, changed: ["publish"] }] },
    { ...clean, book: { ...book, areas: [{ ...home, brief: "b".repeat(601) }] } },
    { ...clean, book: { ...book, areas: [{ ...home, jobs: [extra.text] }] } },
    { book, evidence: [sample, sample] },
    { ...clean, book: { ...book, current: project } },
    { book, evidence: [{ ...sample, job: extra.text }] },
  ])
    await expect(provider.call("study-save", { bot, base: "", state: JSON.stringify(value) }, ctx)).rejects.toMatchObject({ word: "bad" });
  expect(await read()).toEqual(empty);
});

test("only verified personal deliveries count, within the originating project and once per event", async () => {
  vi.useFakeTimers();
  const { store, save, read } = start();
  const a = article(store, "first", { project }),
    b = article(store, "second", { project });
  const elsewhere = { ...home, id: project, title: "Archive", brief: "Use clear section headers.", jobs: [a.job, b.job] };
  const c = article(store, "third");
  const d = article(store, "third");
  const rejected = [
    article(store, "foreign", { owner: other }),
    article(store, "bot", { bot: "other" }),
    article(store, "failed", { verified: false }),
    { ...article(store, "spoof"), event: c.event },
    { ...article(store, "wrong"), draftId: a.draftId },
  ];
  const saved = await save({ book: { ...book, current: project, areas: [home, elsewhere] }, evidence: [a, b, c, d, ...rejected] });
  expect(JSON.parse(String(saved.state)).evidence).toEqual([a, b, c, d]);
  await vi.advanceTimersByTimeAsync(6500);
  const reviewed = await read();
  expect(JSON.parse(String(reviewed.learned))).toMatchObject([{ area: project, rule: "question", jobs: [a.job, b.job] }]);
  expect(writingDirections(store, { city, owner, bot, project: "" }, true)).toBe("");
  const renamed = await save(
    { book: { ...book, current: "", areas: [home, { ...elsewhere, title: "Updated" }] }, evidence: [a, b, c, d] },
    String(saved.revision),
  );
  expect(renamed).toMatchObject({ pending: false, conflict: false, learned: reviewed.learned });
  const disabled = { ...elsewhere, disabled: ["question" as const] };
  await save({ book: { ...book, areas: [home, disabled] }, evidence: [a, b] }, String(renamed.revision));
  expect((await read()).learned).toBe("[]");
  await vi.advanceTimersByTimeAsync(6500);
  expect((await read()).learned).toBe("[]");
});

test("new project tasks and continuing a chat preserve completed lessons across devices", async () => {
  vi.useFakeTimers();
  const { store, save, read } = start();
  const a = article(store, "first", { project }),
    b = article(store, "second", { project });
  const area = { ...home, id: project, title: "Workshop", jobs: [a.job, b.job] };
  await save({ book: { ...book, current: project, areas: [home, area] }, evidence: [a, b] });
  await vi.advanceTimersByTimeAsync(6500);
  const done = await read();
  const chat = store.createJob({
    city,
    asker: owner,
    bot,
    ask: "Continue",
    slot: "main",
    think: false,
    now: 4,
    clientId: `dmp_${project}_${"c".repeat(64)}`,
  }).job;
  store.updateJob(chat.id, { state: "done", updatedAt: 5 });
  const updated = await save(
    { book: { ...book, current: project, areas: [home, { ...area, jobs: [...area.jobs, chat.id] }] }, evidence: [a, b] },
    String(done.revision),
  );
  expect(updated).toMatchObject({ learned: done.learned, pending: false, conflict: false });
  store.updateJob(chat.id, { state: "running", updatedAt: 6 });
  expect(await read()).toEqual(updated);
  store.updateJob(a.job, { state: "done", updatedAt: 7 });
  expect(await read()).toEqual(updated);
});

test("status advertises only study identifiers to the direct owner, with no configuration or draft data", async () => {
  const { provider } = start();
  const id = `self-${"a".repeat(48)}-1234abcd`;
  await provider.call(
    "study-save",
    {
      bot: id,
      base: "",
      state: JSON.stringify({ ...clean, book: { ...book, areas: [home, { ...home, id: project, title: "Private project" }] } }),
    },
    ctx,
  );
  const status = await provider.call("bots-status", {}, ctx);
  expect(valueProblem(retOf(description, "bots-status"), status)).toBeUndefined();
  expect(status.bots).toMatchObject([{ bot: id, hasStudy: true }]);
  expect(JSON.stringify(status)).not.toContain("Private project");
  expect((await provider.call("bots-status", {}, { ...ctx, cap: "pass" })).bots).toEqual([]);
});

test("a withdrawn archive source stops contributing before the next read, with retry on temporary errors", async () => {
  vi.useFakeTimers();
  const { store, read, save, allowed, version } = start();
  const one = article(store, "first"),
    two = article(store, "second");
  await save({ book, evidence: [one, two] });
  await vi.advanceTimersByTimeAsync(6500);
  const complete = await read();
  expect(complete.learned).not.toBe("[]");
  expect(allowed).toHaveBeenCalledTimes(2);
  await read();
  expect(allowed).toHaveBeenCalledTimes(2);
  allowed.mockRejectedValueOnce(new Error("Archive not available"));
  version.mockReturnValue("retry");
  expect(await read()).toMatchObject({ pending: true, learned: "[]" });
  await vi.advanceTimersByTimeAsync(6500);
  expect(await read()).toMatchObject({ pending: true, learned: "[]", state: complete.state });
  await vi.advanceTimersByTimeAsync(65000);
  expect(await read()).toEqual(complete);
  version.mockReturnValue("withdrawn");
  allowed.mockImplementation(async (_options, source) => source.event !== "first");
  await vi.advanceTimersByTimeAsync(6500);
  expect(await read()).toMatchObject({ pending: false, learned: "[]" });
});

test("the owner's memory list and edits show live project names without relabeling private context", async () => {
  const { store, save, provider } = start();
  const study = (title: string) => ({ book: { ...book, areas: [home, { ...home, id: project, title }] }, evidence: [] });
  const initial = await save(study("Reading group"));
  const scope = { city, owner, bot, project };
  const observe = (area: string, text: string) => {
    const job = store.createJob({
      city,
      asker: owner,
      bot,
      ask: text,
      slot: "main",
      think: false,
      now: 1,
      ...(area && { clientId: `dmp_${area}_${"b".repeat(64)}` }),
    }).job;
    const target = { ...scope, project: area };
    store.observations.record(target, {
      job: job.id,
      seq: 1,
      now: 2,
      revision: store.observations.revision(target),
      facts: [{ kind: "goal", text }],
      forget: [],
    });
  };
  observe("", "Build a library.");
  observe(project, "Read more books.");
  const id = store.observations.list(scope)[0]?.id;
  if (!id) throw new Error("Missing project observation");
  const list = async () => (await provider.call("memory-list", { bot }, ctx)).memories;
  expect(await list()).toMatchObject([
    { id, kind: "project", topic: "Reading group", origin: "agent" },
    { kind: "profile", topic: "Long-term goals", text: "Build a library." },
  ]);
  await save(study("Book club"), String(initial.revision));
  const updated = { id, kind: "project", topic: "Book club", origin: "owner", text: "Read more poetry." };
  expect((await provider.call("memory-save", { bot, id, text: updated.text }, ctx)).memory).toMatchObject(updated);
  expect(await list()).toContainEqual(expect.objectContaining(updated));
  expect(store.observations.list(scope)).toMatchObject([{ id, kind: "profile", topic: "Long-term goals", text: updated.text }]);
  expect(store.observations.list({ ...scope, project: "" })).toMatchObject([{ text: "Build a library." }]);
});
