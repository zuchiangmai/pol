import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import * as demos from "../src/index.ts";
import type { LearningChange, StudyProject } from "../src/learning-types.ts";
import type { DemosModel } from "../src/model.ts";
import { canContinueProject, projectContext, selectedProject } from "../src/project-context.ts";
import type { RemoteAgentGetPayload } from "../src/remote.ts";

const bot = "pol";
const owner = "did:zu:member";
const first: StudyProject = { id: "a", title: "Course", brief: "Write for beginners", jobs: ["lesson"] };
const second: StudyProject = { id: "b", title: first.title, brief: "For mentors", jobs: ["training"] };

function task(job: string): RemoteAgentGetPayload {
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

test("removed, revoked, foreign, unavailable and tainted tasks cannot reveal a title or fall back to cached results", async () => {
  const deps = setup();
  deps.readable = () => false;
  const hidden = await projectContext(first, deps);
  expect(deps.get).not.toHaveBeenCalled();
  deps.readable = () => true;
  deps.get
    .mockResolvedValueOnce({ ...task("lesson"), owner: "other" })
    .mockResolvedValueOnce({ ...task("lesson"), bot: "other" })
    .mockResolvedValueOnce(task("other"))
    .mockResolvedValueOnce({ ...task("lesson"), tainted: true })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockImplementationOnce(async () => {
      deps.readable = () => false;
      return task("lesson");
    });
  for (let i = 0; i < 6; i++) expect(await projectContext(first, deps)).toEqual(hidden);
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
        if (method === "state") return { key: "ok" };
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
    await change({ type: "create", title: first.title, brief: first.brief });
    const id = view().learning?.current;
    if (!id) throw new Error("Project not selected");
    const a = await begin("Start");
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
    expect(reply).toMatchObject({ job: "work-1", text: "Continue" });
    expect(reply?.projectContext).toContain(first.brief);
    expect(reply?.projectContext).toContain("work-1");
    expect(reply?.projectContext).not.toMatch(/work-2|mentors|private conversation/);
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
