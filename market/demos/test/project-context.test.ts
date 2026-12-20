import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import * as demos from "../src/index.ts";
import type { LearningChange, StudyProject } from "../src/learning-types.ts";
import type { DemosModel } from "../src/model.ts";
import { canContinueProject, projectContext, selectedProject } from "../src/project-context.ts";
import type { RemoteAgentGetPayload } from "../src/remote.ts";

const bot = "pol";
const owner = "did:zu:member";
const first: StudyProject = { id: "a", title: "Course", brief: "Write for beginners", jobs: ["lesson"] };
const second: StudyProject = { id: "b", title: first.title, brief: "For mentors", jobs: ["training"] };

function task(job: string) {
  return { job, bot, owner, state: "done", steps: 1, tokens: 120, events: [], text: "private conversation" };
}

function setup() {
  return {
    owner,
    bot,
    readable: (_job: string) => true,
    get: vi.fn(async (job: string): Promise<RemoteAgentGetPayload | undefined> => task(job)),
    draft: vi.fn(async (_job: string): Promise<string | undefined> => undefined),
    event: vi.fn((_ref: string): string | undefined => undefined),
  };
}

test("same-name projects follow the selected identifier and only their own conversations can continue", async () => {
  const view = { bot, current: first.id, projects: [first, second] };
  expect(selectedProject(view, bot)).toEqual(first);
  expect(selectedProject({ ...view, current: second.id }, bot)).toEqual(second);
  expect(selectedProject(view, "other")).toBeUndefined();
  expect(selectedProject({ ...view, current: "removed" }, bot)).toBeUndefined();
  expect(canContinueProject(first, first.id, "lesson")).toBe(true);
  expect(canContinueProject(second, first.id, "lesson")).toBe(false);
  expect(canContinueProject(first, first.id, "deleted")).toBe(false);
  expect(canContinueProject(first, undefined, "lesson")).toBe(false);
  expect(canContinueProject(undefined, first.id, "lesson")).toBe(false);
  expect(canContinueProject(undefined, undefined, "ordinary")).toBe(true);
  const deps = setup();
  const a = await projectContext(first, deps);
  const b = await projectContext(second, deps);
  expect(deps.get.mock.calls).toEqual([["lesson"], ["training"]]);
  expect(a).toContain(first.brief);
  expect(a).not.toContain(second.brief);
  expect(b).toContain(second.brief);
  expect(b).not.toContain(first.brief);
  expect(await projectContext(first, deps)).toEqual(a);
});

test("follow-ups load recent event and draft titles afresh without copying conversation or article bodies", async () => {
  const deps = setup();
  const event = "event-1";
  const recap = {
    id: "ab".repeat(16),
    event,
    from: ["picture"],
    pictures: [{ cid: "photo", mime: "image/jpeg", size: 500, ref: "picture" }],
  };
  const remote = {
    ...task("lesson"),
    events: [{ seq: 2, kind: "routine", at: 1, data: JSON.stringify({ recap }) }],
    deliverables: [{ id: "private", kind: "post_article", title: "Outdated", summary: "secret", body: "hidden article", createdAt: 1 }],
  };
  deps.get.mockResolvedValueOnce({ ...task("lesson"), state: "running" }).mockResolvedValue(remote);
  const waiting = await projectContext(first, deps);
  expect(waiting).toContain("running");
  deps.draft.mockResolvedValueOnce("New lesson").mockResolvedValueOnce("Renamed");
  deps.event.mockReturnValueOnce("Opening workshop").mockReturnValueOnce("New workshop");
  const ready = await projectContext(first, deps);
  expect(ready).toContain("New lesson");
  expect(ready).toContain("Opening workshop");
  expect(ready).not.toMatch(/Outdated|hidden article|secret|private conversation/);
  expect(deps.event).toHaveBeenCalledWith(event);
  const updated = await projectContext(first, deps);
  expect(updated).toContain("Renamed");
  expect(updated).toContain("New workshop");
  expect(updated).not.toContain("New lesson");
  const deleted = await projectContext(first, deps);
  expect(deleted).toContain("unknown");
  expect(deleted).not.toMatch(/Opening workshop|New workshop|Renamed|Outdated/);
  deps.draft.mockClear().mockResolvedValue("Revoked draft");
  deps.get.mockResolvedValueOnce({ ...remote, deliverables: [] });
  expect(await projectContext(first, deps)).not.toContain("Revoked draft");
  expect(deps.draft).not.toHaveBeenCalled();
});

test("removed, revoked, foreign and unavailable tasks cannot reveal a title or fall back to cached results", async () => {
  const deps = setup();
  deps.readable = () => false;
  const hidden = await projectContext(first, deps);
  expect(deps.get).not.toHaveBeenCalled();
  deps.readable = () => true;
  deps.get
    .mockResolvedValueOnce({ ...task("lesson"), owner: "other" })
    .mockResolvedValueOnce({ ...task("lesson"), bot: "other" })
    .mockResolvedValueOnce(task("other"))
    .mockRejectedValueOnce(new Error("Offline"))
    .mockImplementationOnce(async () => {
      deps.readable = () => false;
      return task("lesson");
    });
  for (let i = 0; i < 5; i++) expect(await projectContext(first, deps)).toEqual(hidden);
  expect(hidden).toContain("unknown");
  expect(hidden).not.toMatch(/lesson|done/);
  expect(deps.draft).not.toHaveBeenCalled();
});

test("empty and large projects keep a fixed read and UTF-8 budget", async () => {
  const deps = setup();
  await projectContext({ ...first, jobs: [] }, deps);
  expect(deps.get).not.toHaveBeenCalled();
  const jobs = Array.from({ length: 100 }, (_, i) => `task-${i}`);
  const long = '教学\n"🪴'.repeat(500);
  deps.draft.mockResolvedValue(long);
  const text = await projectContext({ ...first, title: long, brief: long, jobs }, deps);
  expect(deps.get).toHaveBeenCalledTimes(4);
  expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(4096);
  expect(JSON.parse(text)).toHaveProperty("tasks");
});

test("Demos starts separate project conversations, reopens the first and never sends its context to the second or Home", async () => {
  let next = 0;
  const dev = start(demos, {
    me: owner,
    city: "did:zu:city",
    roles: ["coordinator"],
    services: {
      agent: async (method, args) => {
        if (method === "state") return { key: "ok", shortTexts: true };
        if (method === "list") return { jobs: [] };
        if (method === "bots-status") return { bots: [] };
        if (method === "start") return { job: `work-${++next}`, owner, bot, state: "done" };
        if (method === "say") return { job: String(args.job), state: "done" };
        if (method === "get")
          return {
            job: String(args.job),
            owner,
            bot,
            state: "done",
            steps: 1,
            tokens: 10,
            text: "private conversation",
            events: [{ seq: 1, at: 1, kind: "user", data: JSON.stringify({ text: "Work", inChat: true }) }],
          };
        return {};
      },
    },
  });
  try {
    await dev.settle();
    const { commands, sources, learning } = dev.model<DemosModel>("demos");
    const view = () => sources.state.getSnapshot();
    const change = async (action: LearningChange) => {
      const revision = view().learning?.revision;
      if (!revision || !learning) throw new Error("Learning settings unavailable");
      expect(await learning({ ...action, bot, revision })).toMatchObject({ ok: true });
      await dev.settle();
    };
    const begin = async (ask: string) => {
      expect(await commands.dispatch.run({ ask, bot, continueBot: true })).toMatchObject({ ok: true });
      await dev.settle();
      return dev.calls.findLast((call) => call.call === "start")?.input;
    };
    expect(await commands.saveBot.run({ id: bot, name: view().activeBot.name, replyMode: "messages" })).toMatchObject({ ok: true });
    await change({ type: "create", title: first.title, brief: first.brief });
    const id = view().learning?.current;
    if (!id) throw new Error("Project not selected");
    const a = await begin("Start");
    expect(a?.replyMode).toBe("messages");
    expect(a).toMatchObject({ continueBot: false, ask: "Start", id: expect.stringMatching(new RegExp(`^dmp_${id}_[0-9a-f]{64}$`)) });
    expect(a?.projectContext).toContain(first.brief);
    expect(a?.soul).not.toContain(first.brief);
    expect((await dev.ctx.data.read("demos/tasks")).find((row) => row.key === "work-1")?.value.projectId).toBe(id);
    await change({ type: "create", title: second.title, brief: second.brief });
    const b = await begin("Start");
    expect(b?.continueBot).toBe(false);
    expect(b?.projectContext).toContain(second.brief);
    expect(b?.projectContext).not.toContain(first.brief);
    expect(b?.id).not.toEqual(a?.id);
    expect((await commands.steer.run({ job: "work-1", text: "Wrong project" })).ok).toBe(false);
    expect((await commands.open.run({ job: "work-1" })).ok).toBe(false);
    expect((await commands.restore.run({ job: "work-1", seq: 1, ask: "Continue" })).ok).toBe(false);
    expect(dev.calls.some((call) => call.call === "restore")).toBe(false);
    expect((await commands.dispatch.run({ ask: "Do not fork", fromJob: "work-1", fromCheckpoint: 1 })).ok).toBe(false);
    expect(dev.calls.some((call) => call.call === "say")).toBe(false);
    await change({ type: "select", id });
    expect((await commands.steer.run({ job: "work-1", text: "Continue" })).ok).toBe(true);
    const reply = dev.calls.findLast((call) => call.call === "say")?.input;
    expect(reply).toMatchObject({ job: "work-1", text: "Continue", replyMode: "messages" });
    expect(reply?.projectContext).toContain(first.brief);
    expect(reply?.projectContext).toContain("work-1");
    expect(reply?.projectContext).not.toMatch(/work-2|mentors|private conversation/);
    expect(reply?.botGrants).toMatchObject({ bot, plugins: expect.arrayContaining(["archive"]) });
    await commands.configure.run({ disabledPlugins: ["archive"] });
    expect(await commands.steer.run({ job: "work-1", text: "Continue without Archive" })).toMatchObject({
      ok: true,
      data: { job: "work-1" },
    });
    expect(dev.calls.findLast((call) => call.call === "say")?.input).toMatchObject({
      job: "work-1",
      text: "Continue without Archive",
      botGrants: { bot, plugins: expect.not.arrayContaining(["archive"]) },
    });
    await change({ type: "select" });
    expect((await commands.steer.run({ job: "work-1", text: "Wrong chat" })).ok).toBe(false);
    const home = await begin("Hello");
    expect(home?.continueBot).toBe(true);
    expect(home?.projectContext).toBeUndefined();
    expect(home?.id).not.toMatch(/^dmp_/);
  } finally {
    dev.dispose();
  }
});

const projectId = "a".repeat(24);
const otherId = "b".repeat(24);

async function freshDevice(jobs: string[], read: (job: string) => Promise<ValueMap>, current = projectId, assistant = bot) {
  const empty = { title: "", id: "", brief: "", jobs: [], excluded: [], examples: [], ignored: [], rules: [] };
  const areas = [empty, { ...empty, id: projectId, title: "Course", jobs }, { ...empty, id: otherId, title: "Other" }];
  let saved = JSON.stringify({ book: { areas, current, enabled: true, revision: "c".repeat(32) }, evidence: [] });
  const recent = Array.from({ length: 50 }, (_, i) => ({
    job: `newer-${i}`,
    owner,
    bot: assistant,
    projectId: otherId,
    role: "general",
    state: "done",
    ask: "Unrelated",
    steps: 1,
    tokens: 1,
    createdAt: 200 - i,
    updatedAt: 200 - i,
  }));
  const device = start(demos, {
    city: "did:zu:city",
    me: owner,
    roles: ["coordinator"],
    services: {
      agent: async (method, args) => {
        if (method === "state") return { key: "ok" };
        if (method === "bots-status") return { bots: [] };
        if (method === "roster-read" && assistant !== bot) {
          const profile = {
            id: assistant,
            name: "Reader",
            icon: "seal:aegean",
            prompt: "",
            preferredApps: ["archive"],
            removed: false,
            updatedAt: 1,
          };
          return { revision: "1".repeat(32), state: JSON.stringify({ bots: [profile], main: assistant, groups: {} }), conflict: false };
        }
        if (method === "start") return { job: "fresh-lesson", owner, bot: assistant, state: "done" };
        if (method === "study-read" || method === "study-save") {
          if (args.bot !== assistant) return { revision: "", state: "", pending: false, conflict: false, learned: "[]" };
          if (method === "study-save") saved = String(args.state);
          return { revision: "1", state: saved, pending: false, conflict: false, learned: "[]" };
        }
        if (method === "list") return { jobs: recent.slice(0, Number(args.limit)) };
        if (method === "get") {
          const id = String(args.job);
          return id.startsWith("newer-") ? { ...task(id), bot: assistant, projectId: otherId } : read(id);
        }
        if (method === "say") return { job: String(args.job), state: "done" };
        return {};
      },
    },
  });
  onTestFinished(() => device.dispose());
  const model = device.model<DemosModel>("demos");
  const view = () => model.sources.state.getSnapshot();
  async function select(id: string) {
    const revision = view().learning?.revision;
    if (!revision || !model.learning) throw new Error("Missing project");
    expect(await model.learning({ bot: assistant, revision, type: "select", id })).toMatchObject({ ok: true });
  }
  await vi.waitFor(() => expect(view().learning?.current).toBe(current));
  async function addRemoteJob(job: string) {
    jobs.push(job);
    saved = JSON.stringify({ book: { areas, current, enabled: true, revision: "d".repeat(32) }, evidence: [] });
    const revision = view().learning?.revision;
    if (!revision || !model.learning) throw new Error("Missing project");
    await model.learning({ bot: assistant, revision, type: "refresh" });
  }
  return { model, view, device, select, addRemoteJob };
}

function oldLesson(id: string) {
  return {
    ...task(id),
    projectId,
    events: [{ seq: 1, at: 1, kind: "user", data: JSON.stringify({ text: "Our previous lesson", inChat: true }) }],
    plan: [{ title: "Prepare", status: "done" }],
  };
}

test.each([projectId, otherId])("a new device restores a selected project outside the latest 50 jobs, starting in %s", async (initial) => {
  const read = vi.fn(async (job: string) => oldLesson(job));
  const { model, view, device, select } = await freshDevice(["oldest", "one", "two", "three", "lesson"], read, initial);
  await vi.waitFor(() => expect(view().syncingHistory).toBe(false));
  if (initial === otherId) {
    expect(read).not.toHaveBeenCalled();
    await select(projectId);
  }
  await vi.waitFor(() => expect(view().active?.ask).toBe("Our previous lesson"));
  expect(
    view()
      .libraryTasks.map((item) => item.job)
      .sort(),
  ).toEqual(["lesson", "one", "three", "two"]);
  expect(read).toHaveBeenCalledTimes(4);
  expect((await model.commands.steer.run({ job: "lesson", text: "Continue" })).ok).toBe(true);
  const request = device.calls.findLast((c) => c.call === "say")?.input;
  expect(request?.projectContext).toContain('"completedSteps":1');
  expect(request?.projectContext).not.toMatch(/"tasks":\["unknown"|private conversation|newer-|oldest/);
  expect(device.calls.filter((c) => c.call === "list").map((c) => c.input.limit)).toEqual([50]);
});

test("a project cannot restore unrelated, missing or revoked remote references", async () => {
  const read = vi.fn(async (id: string) => {
    const detail = oldLesson(id);
    if (id === "assistant") return { ...detail, bot: "other" };
    if (id === "account") return { ...detail, owner: "other" };
    return { ...detail, projectId: otherId };
  });
  const { view, device } = await freshDevice(["assistant", "account", "project"], read);
  await vi.waitFor(() => expect(view().syncingHistory).toBe(false));
  expect(read).toHaveBeenCalledTimes(3);
  expect(view().libraryTasks).toEqual([]);
  expect(view().active).toBeUndefined();
  expect((await device.ctx.data.read("demos/tasks")).every((row) => row.key.startsWith("newer-"))).toBe(true);
});

function delayedLesson() {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(() => release());
  return { waiting, release };
}

test("restoring the project resumes its last conversation regardless of network order", async () => {
  const slow = delayedLesson();
  const { view } = await freshDevice(["first", "last"], async (id) => {
    if (id === "first") await slow.waiting;
    const detail = oldLesson(id);
    return { ...detail, events: detail.events.map((item) => ({ ...item, at: id === "first" ? 10 : 20 })) };
  });
  await vi.waitFor(() => expect(view().active?.job).toBe("last"));
  slow.release();
  await vi.waitFor(() => expect(view().syncingHistory).toBe(false));
  expect(view().active?.job).toBe("last");
  expect(view().libraryTasks.map((item) => item.job)).toEqual(["last", "first"]);
});

test("switching projects before a late response never stores that conversation", async () => {
  const slow = delayedLesson();
  const read = vi.fn(async () => {
    await slow.waiting;
    return oldLesson("lesson");
  });
  const { view, device, select } = await freshDevice(["lesson"], read, otherId);
  await vi.waitFor(() => expect(view().syncingHistory).toBe(false));
  await select(projectId);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  await select(otherId);
  slow.release();
  await device.settle();
  expect(view().learning?.current).toBe(otherId);
  expect((await device.ctx.data.read("demos/tasks")).some((row) => row.key === "lesson")).toBe(false);
});

test("a cloud update to the selected project picks up newly linked conversations without reopening it", async () => {
  const read = vi.fn(async (id: string) => oldLesson(id));
  const { view, addRemoteJob } = await freshDevice([], read);
  await vi.waitFor(() => expect(view().syncingHistory).toBe(false));
  await addRemoteJob("new-lesson");
  await vi.waitFor(() => expect(view().learning?.projects[0]?.jobs).toContain("new-lesson"));
  await vi.waitFor(() => expect(view().active?.job).toBe("new-lesson"));
  expect(read).toHaveBeenCalledOnce();
});

const restoredBot = "self-reader";

async function recoveredLesson(state: "done" | "waiting_approval" | "stopped") {
  const read = vi.fn(async (job: string): Promise<ValueMap> => {
    const detail = {
      ...oldLesson(job),
      bot: restoredBot,
      deliverables: [
        {
          id: "prior",
          kind: "post_article",
          title: "Restricted title",
          summary: "Restricted summary",
          body: "Restricted article",
          createdAt: 1,
        },
      ],
    };
    if (job !== "lesson") return detail;
    if (state === "waiting_approval") return { ...detail, state, pending: { tool: "archive", callId: "review", input: "{}" } };
    if (state === "stopped") return { ...detail, state, events: [...detail.events, { seq: 2, at: 2, kind: "stopped", data: "{}" }] };
    return detail;
  });
  const session = await freshDevice(["lesson"], read, projectId, restoredBot);
  await vi.waitFor(() => expect(session.view().active).toMatchObject({ job: "lesson", state }));
  expect(session.view().activeBot).toMatchObject({ id: restoredBot, restored: true, plugins: [], preferredApps: ["archive"] });
  expect(read).toHaveBeenCalledWith("lesson");
  return session;
}

test.each(["initial", "reload", "legacy"] as const)(
  "a recovered assistant continues an older project with fresh device permissions (%s)",
  async (reload) => {
    const { model, device, view } = await recoveredLesson("done");
    if (reload !== "initial") {
      await device.settle();
      const rows = await device.ctx.data.read("demos/tasks");
      const stored = rows.find((row) => row.key === "lesson")?.value;
      if (!stored) throw new Error("The recovered project conversation was not cached");
      expect(stored.grantsKnown).not.toBe(true);
      if (reload === "legacy") await device.ctx.data.write("demos/tasks", "lesson", { ...stored, grantedPlugins: [], home: false });
      device.as("", []);
      await device.settle();
      device.as(owner, ["coordinator"]);
      await vi.waitFor(() => expect(view().active?.job).toBe("lesson"));
      await vi.waitFor(() => expect(view().syncingHistory).toBe(false));
      expect(view().activeBot).toMatchObject({ id: restoredBot, restored: true, plugins: [], preferredApps: ["archive"] });
    }
    const result = await model.commands.steer.run({ job: "lesson", text: "Continue this project" });
    expect(device.calls.filter(({ call }) => call === "say")).toEqual([]);
    expect(result).toMatchObject({ ok: true, data: { job: "fresh-lesson" } });
    const request = device.calls.filter(({ call }) => call === "start").map(({ input }) => input);
    expect(request).toHaveLength(1);
    expect(request[0]).toMatchObject({ bot: restoredBot, ask: "Continue this project", plugins: [], continueBot: false });
    expect(request[0]?.id).toMatch(new RegExp(`^dmp_${projectId}_`));
    expect(request[0]?.projectContext).toContain("Course");
    expect(request[0]?.projectContext).not.toMatch(/Restricted|private conversation|Our previous lesson/);
    expect(request[0]?.projectContext).toContain('"completedSteps":1');
    expect(request[0]?.fromJob).toBeUndefined();
  },
);

test.each(["waiting_approval", "stopped"] as const)(
  "a recovered project cannot reuse a different device's permissions for %s",
  async (state) => {
    const { model, device } = await recoveredLesson(state);
    const result =
      state === "waiting_approval"
        ? await model.commands.answer.run({ job: "lesson", callId: "review", allow: true })
        : await model.commands.resume.run({ job: "lesson", seq: 2 });
    expect(device.calls.filter(({ call }) => ["approve", "resume", "say", "start"].includes(call))).toEqual([]);
    expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
  },
);
