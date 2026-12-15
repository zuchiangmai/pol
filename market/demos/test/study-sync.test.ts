import { type StudyBook, type StudyEvidence, type StudyState, studyLessons } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { projectPersonalBotRoster } from "../src/bots.ts";
import * as demos from "../src/index.ts";
import type { LearningChange } from "../src/learning-types.ts";
import { type DemosModel, resolveBotConnectedPlugins } from "../src/model.ts";
import type { DemosCtx } from "../src/studio.ts";
import { mergeSignals, mergeStudyBook, studySignal } from "../src/study-sync.ts";

const home = { id: "", title: "", brief: "", jobs: [], excluded: [], examples: [], ignored: [], rules: [] };
const course = { ...home, id: "1".repeat(24), title: "Course", brief: "For beginners", jobs: ["first", "second"] };
const base: StudyBook = { areas: [home, course], revision: "a".repeat(32), enabled: true, current: course.id };
const fact = (job: string): StudyEvidence =>
  studySignal(job, {
    event: "private event " + job,
    draftId: "private draft " + job,
    version: job.padEnd(64, "a"),
    changed: ["question"],
    example: ["question"],
    title: "private title",
  });
const evidence = [fact("first"), fact("second")];

test("only fixed features and opaque references cross the device boundary", () => {
  expect(JSON.stringify(evidence)).not.toContain("private");
  expect(evidence[0]?.event).toMatch(/^[a-f0-9]{64}$/);
  expect(evidence[0]?.draftId).toMatch(/^[a-f0-9]{64}$/);
  expect(Object.keys(evidence[0] ?? {}).sort()).toEqual(["changed", "draftId", "event", "example", "job", "version"]);
  expect(studyLessons(course, evidence)).toMatchObject([{ area: course.id, rule: "question", jobs: ["first", "second"] }]);
});

test("re-delivery on a clean device, stale retraction and fresh edits never remove a peer's work", () => {
  expect(mergeSignals([], [], evidence)).toEqual(evidence);
  const stale = { ...fact("first"), version: "c".repeat(64) };
  expect(mergeSignals([stale], [], evidence)).toEqual(evidence);
  expect(mergeSignals(evidence, [fact("first")], evidence)).toEqual([fact("first")]);
  expect(mergeSignals(evidence, evidence, [])).toEqual([]);
  expect(mergeSignals([], [fact("third")], evidence)).toEqual([...evidence, fact("third")]);
  expect(mergeSignals([], [{ ...stale, changed: [] }], evidence)).toEqual(evidence);
});

test("concurrent task links survive a peer's rename and privacy controls, and deleted projects stay deleted", () => {
  const mine: StudyBook = { ...base, revision: "b", areas: [home, { ...course, jobs: [...course.jobs, "third"] }] };
  const other: StudyBook = {
    ...base,
    revision: "c",
    enabled: false,
    areas: [home, { ...course, title: "New name", disabled: ["question"], excluded: ["second"] }],
  };
  const merged = mergeStudyBook(base, mine, other);
  expect(merged).toMatchObject({
    enabled: false,
    areas: [home, { title: "New name", jobs: ["first", "second", "third"], disabled: ["question"], excluded: ["second"] }],
  });
  expect(mergeStudyBook(base, mine, { ...other, current: "", areas: [home] })).toMatchObject({ current: "", areas: [home] });
  expect(mergeStudyBook(base, mine, base)).toEqual(mine);
  expect(mergeStudyBook(base, base, other)).toEqual(other);
});

test("a remote assistant with study data is recognizable without copying permissions, hidden bots or prompts", () => {
  const roster = projectPersonalBotRoster([], (id) => id === "hidden", ["pol", "self-reading", "hidden"]);
  expect(roster.bots.map((b) => b.id)).toEqual(["pol", "self-reading"]);
  const bot = roster.bots[1];
  if (!bot) throw new Error("Missing assistant");
  expect(bot.prompt).toBe("");
  expect(resolveBotConnectedPlugins(bot, [])).toEqual([]);
});

function reply(data: StudyState, revision = "1", conflict = false) {
  return { revision, state: JSON.stringify(data), pending: false, conflict, learned: JSON.stringify(studyLessons(course, data.evidence)) };
}
async function session(
  handler: FakeService,
  rows: readonly { key: string; value: ValueMap }[] = [],
  bots: readonly { bot: string; owner: string; hasStudy: boolean; updatedAt: number }[] = [],
) {
  const device = start(
    {
      ...demos,
      apply(ctx: DemosCtx) {
        for (const row of rows) void ctx.data.write("demos/bots", row.key, row.value);
        demos.apply(ctx);
      },
    },
    {
      city: "did:zu:study",
      me: "did:zu:reader",
      roles: ["coordinator"],
      services: {
        agent: async (call, input) => {
          if (call === "state") return { key: "ok" };
          if (call === "bots-status") return { bots: [...bots] };
          if (call === "start") return { job: "new", bot: "pol", owner: "did:zu:reader", state: "done" };
          if (call === "get")
            return { job: String(input.job), owner: "did:zu:reader", bot: "pol", state: "done", events: [], steps: 1, tokens: 1 };
          if (call === "list") return { jobs: [] };
          if (call === "routine-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "study-save" || call === "study-read") return handler(call, input);
          return {};
        },
      },
    },
  );
  onTestFinished(() => device.dispose());
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const view = () => model.sources.state.getSnapshot().learning;
  const act = async (action: LearningChange) => {
    const state = view();
    if (!state || !model.learning) throw new Error("No personal assistant");
    const result = await model.learning({ ...action, bot: state.bot, revision: state.revision });
    expect(result.ok).toBe(true);
  };
  return { model, view, act, device, rows: () => device.ctx.data.read("demos/bots") };
}

test("a fresh device restores its project and completed lessons without creating a new write", async () => {
  const writes: string[] = [];
  const app = await session(async (call, input) => {
    if (call === "study-save") writes.push(String(input.state));
    return reply({ book: base, evidence });
  });
  await vi.waitFor(() =>
    expect(app.view()).toMatchObject({
      current: course.id,
      projects: [{ id: course.id, title: course.title, brief: course.brief, jobs: course.jobs }],
      rules: ["question"],
    }),
  );
  expect(writes).toEqual([]);
  expect(app.view()?.unsent).toBeFalsy();
  expect(JSON.stringify(await app.rows())).not.toContain("private title");
});

test("a changed server revision merges independent work on retry and respects a concurrently paused review", async () => {
  const writes: StudyState[] = [];
  let server = reply({ book: base, evidence: [] });
  const app = await session(async (call, input) => {
    if (call === "study-read") return server;
    const value = JSON.parse(String(input.state));
    writes.push(value);
    if (writes.length === 1) {
      server = reply({ book: { ...base, enabled: false, revision: "c".repeat(32) }, evidence: [] }, "2", true);
      return server;
    }
    server = reply(value, "3");
    return server;
  });
  await vi.waitFor(() => expect(app.view()?.current).toBe(course.id));
  await app.act({ type: "edit", id: course.id, title: "Renamed", brief: "New class" });
  await vi.waitFor(() => expect(app.view()?.enabled).toBe(false));
  expect(app.view()?.projects[0]?.title).toBe("Renamed");
  expect(app.view()?.unsent).toBeFalsy();
  expect(writes).toHaveLength(2);
  expect(writes[1]?.book.enabled).toBe(false);
});

test("offline project changes survive restart and synchronize before a second device resumes", async () => {
  const a = await session(async () => {
    throw new Error("Offline");
  });
  await a.act({ type: "create", title: "Learning offline", brief: "Return to lesson two" });
  expect(a.view()?.unsent).toBe(true);
  const current = a.view()?.current;
  const rows = await a.rows();
  a.device.dispose();
  let stored = { revision: "", state: "", pending: false, conflict: false, learned: "[]" };
  const service: FakeService = async (call, input) => {
    if (call === "study-save") stored = reply(JSON.parse(String(input.state)));
    return stored;
  };
  const b = await session(service, rows);
  await vi.waitFor(() => expect(stored.state).toContain("Learning offline"));
  await vi.waitFor(() => expect(b.view()?.unsent).toBeFalsy());
  const c = await session(service);
  await vi.waitFor(() => expect(c.view()?.current).toEqual(current));
  expect(c.view()?.projects[0]?.title).toBe("Learning offline");
});

test("concurrent project titles retain the saved change and undo cannot revive another device's disabled style", () => {
  const mine: StudyBook = {
    ...base,
    revision: "b",
    areas: [home, { ...course, title: "Older title", rules: ["headings"], previous: [], previousDisabled: [] }],
  };
  const other: StudyBook = { ...base, revision: "c", areas: [home, { ...course, title: "Saved title", disabled: ["question"] }] };
  const merged = mergeStudyBook(base, mine, other).areas[1];
  expect(merged).toMatchObject({ title: "Saved title", disabled: ["question"], rules: ["headings"] });
  expect(merged?.previous).toBeUndefined();
  const later = { ...fact("first"), version: "e".repeat(64) };
  expect(mergeSignals([{ ...later, version: "d".repeat(64) }], [later], evidence)).toContainEqual(later);
});

test("a rename or a same-name creation never reconnects restored assistants to local apps", async () => {
  const restored = { bot: "self-reader", owner: "did:zu:reader", hasStudy: true, updatedAt: 1 };
  const noStudy: FakeService = async () => ({ revision: "", state: "", learned: "[]", pending: false, conflict: false });
  const a = await session(noStudy, [], [restored]);
  const bot = () => a.model.sources.state.getSnapshot().bots.find((x) => x.id === restored.bot);
  await vi.waitFor(() => expect(bot()?.restored).toBe(true));
  const created = await a.model.commands.saveBot.run({ name: "Reader" });
  expect(created.ok && created.data.bot.id).not.toEqual(restored.bot);
  expect(created.ok).toBe(true);
  expect(await a.model.commands.saveBot.run({ id: restored.bot, name: "New name" })).toMatchObject({ ok: true });
  expect(bot()?.restored).toBe(true);
  const b = await session(noStudy, await a.rows());
  const reloaded = b.model.sources.state.getSnapshot().bots.find((x) => x.id === restored.bot);
  if (!reloaded) throw new Error("Missing saved assistant");
  expect(reloaded.name).toBe("New name");
  expect(resolveBotConnectedPlugins(reloaded, [])).toEqual([]);
});

test("a pause on another device takes effect before the next request even without a focus change", async () => {
  let remote = reply({ book: base, evidence });
  const app = await session(async (call, input) => {
    if (call === "study-save") remote = reply(JSON.parse(String(input.state)));
    return remote;
  });
  await vi.waitFor(() => expect(app.view()?.rules).toEqual(["question"]));
  remote = { ...reply({ book: { ...base, enabled: false, revision: "c".repeat(32) }, evidence }), learned: "[]" };
  const sent = await app.model.commands.dispatch.run({ bot: "pol", ask: "Continue the next article" });
  expect(sent.ok).toBe(true);
  const req = app.device.calls.findLast((x) => x.call === "start")?.input;
  expect(req?.projectContext).toContain("For beginners");
  expect(req?.articleStyles).toBeUndefined();
  expect(app.view()?.enabled).toBe(false);
});

test("sending while the article loads first resumes the project conversation, never its writing child", async () => {
  const me = "did:zu:reader";
  const job = (id: string) => ({
    job: id,
    owner: me,
    bot: "pol",
    role: id === "first" ? "general" : "editor",
    projectId: course.id,
    state: "done",
    ask: "Write",
    steps: 1,
    tokens: 1,
    createdAt: id === "first" ? 1 : 2,
    updatedAt: id === "first" ? 1 : 2,
  });
  let release = () => {};
  const parent = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = false;
  const device = start(demos, {
    me,
    city: "did:zu:study",
    roles: ["coordinator"],
    services: {
      agent: async (call, input) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs: [job("second"), job("first")] };
        if (call === "study-read") return reply({ book: base, evidence: [] });
        if (call === "get") {
          const id = String(input.job);
          if (id === "first") {
            waiting = true;
            await parent;
          }
          const events =
            id === "first"
              ? [{ seq: 1, at: 1, kind: "user", data: JSON.stringify({ text: "Continue", inChat: true }) }]
              : [{ seq: 1, at: 2, kind: "routine", data: JSON.stringify({ manual: true }) }];
          return { ...job(id), events, text: "Ready" };
        }
        if (call === "say") return { job: String(input.job), state: "done" };
        return {};
      },
    },
  });
  onTestFinished(() => {
    release();
    device.dispose();
  });
  const model = device.model<DemosModel>("demos");
  const view = () => model.sources.state.getSnapshot();
  await vi.waitFor(() => expect(waiting && view().libraryTasks.some((t) => t.job === "second" && !t.summaryOnly)).toBe(true));
  expect(view().syncingHistory).toBe(true);
  expect(view().active?.job).not.toBe("second");
  const ask = model.commands.dispatch.run({ bot: "pol", ask: "The next lesson", keepSelection: true, continueBot: true });
  await Promise.resolve();
  release();
  expect(await ask).toMatchObject({ ok: true, data: { job: "first" } });
  expect(device.calls.filter((x) => x.call === "say").map((x) => x.input.job)).toEqual(["first"]);
  expect(device.calls.some((x) => x.call === "start")).toBe(false);
});
