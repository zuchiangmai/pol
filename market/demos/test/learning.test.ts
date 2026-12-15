import { hashCommandInput } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, onTestFinished, test } from "vitest";
import * as demos from "../src/index.ts";
import { createLearning } from "../src/learning.ts";
import type { LearningChange } from "../src/learning-types.ts";
import type { DemosModel, DemosSnapshot, DemosTaskDetail } from "../src/model.ts";

const city = "did:zu:city";
const me = "did:zu:reviewer";
const bot = "pol";
const question = "What makes a clock drift?";
function article(job: string, topic = job) {
  const event = `${city}~${topic}`;
  const recording = `${city}~take-${job}`;
  const lang = "en";
  const recap = {
    id: hashCommandInput({ job }).slice(0, 32),
    event,
    from: [recording],
    pictures: [],
    transcript: "captions",
    reviewOnly: true,
  };
  const id = `recap-${hashCommandInput({ viewer: me, city, event, recording, lang }).slice(0, 32)}-en`;
  const blocks = [{ id: "block", kind: "paragraph", text: "A clock on a north-facing wall gets little sunlight." }];
  const body = JSON.stringify({ edition: "story", lang, lead: "The session took place on June 3.", blocks });
  const task: DemosTaskDetail = {
    job,
    bot,
    owner: me,
    role: "editor",
    scope: "self",
    state: "done",
    ask: "Prepare an article",
    steps: 1,
    tokens: 1,
    plan: [],
    checkpoints: [],
    events: [
      { seq: 1, at: 1, kind: "routine", data: JSON.stringify({ manual: true, recap }) },
      { seq: 2, at: 2, kind: "done", data: JSON.stringify({ verified: true }) },
    ],
    deliverables: [{ id: "story", kind: "post_article", title: job, summary: "Summary", createdAt: 2, body, blobs: [] }],
    createdAt: 1,
    updatedAt: 2,
    postDraftId: id,
  };
  return {
    task,
    draft: {
      id,
      format: "article",
      lang,
      event,
      from: recap.from,
      title: job,
      lead: question,
      blocks,
      recapJob: job,
      recapVersion: recap.id,
    },
  };
}

async function setup() {
  const one = article("first");
  const two = article("second");
  const items = [one, article("repeat", "first"), two];
  const tasks = items.map((x) => x.task);
  const dev = start(demos, {
    city,
    me,
    roles: ["coordinator"],
    commandBus: {
      listApps: async () => [],
      describeApp: async () => undefined,
      async invoke(app, cmd, input) {
        const draft = items.find((x) => x.draft.id === input?.id)?.draft;
        if (app !== "post" || cmd !== "show" || !draft || input?.recapJob !== draft.recapJob || input.recapVersion !== draft.recapVersion)
          throw new Error("Missing receipt");
        return { ok: true, data: draft };
      },
    },
  });
  onTestFinished(() => dev.dispose());
  await dev.settle();
  const base = dev.model<DemosModel>("demos").sources.state.getSnapshot();
  const state = { bot, me, city, read: true };
  const learning = createLearning(
    dev.ctx,
    snapshot,
    () => tasks,
    () => {},
  );
  const view = () => learning.view(state.city, state.me, state.bot, tasks, state.read);
  function snapshot(): DemosSnapshot {
    const activeBot = { ...base.activeBot, id: state.bot };
    return {
      ...base,
      me: state.me,
      city: state.city,
      activeBot,
      bots: [base.activeBot, { ...base.activeBot, id: "other" }],
      learning: view(),
      disabledPlugins: state.read ? [] : ["post"],
    };
  }
  const run = (action: LearningChange) => learning.change({ ...action, bot: state.bot, revision: view().revision });
  const save = async (action: LearningChange) => expect(await run(action)).toMatchObject({ ok: true });
  function suggestion() {
    const [item] = view().suggestions;
    if (!item) throw new Error("Expected a suggestion");
    return item;
  }
  const rows = () => dev.ctx.data.read("demos/bots");
  return { learning, view, run, save, one, two, state, tasks, suggestion, rows };
}

test("review requires independent events, ignores date fixes and remembers a dismissal across reload", async () => {
  const { save, view, two, learning, rows, suggestion } = await setup();
  expect(view().enabled).toBe(true);
  two.draft.lead = "The session took place on June 4.";
  await save({ type: "refresh" });
  expect(view().sources.filter((row) => row.included)).toHaveLength(3);
  expect(view().suggestions).toEqual([]);
  two.draft.lead = question;
  await save({ type: "refresh" });
  expect(view().suggestions).toEqual([expect.objectContaining({ rule: "question", example: false, titles: ["first", "second"] })]);
  expect(await learning.styles(bot)).toEqual([]);
  await save({ type: "exclude", job: "second" });
  await save({ type: "refresh" });
  expect(view().suggestions).toEqual([]);
  await save({ type: "include", job: "second" });
  await save({ type: "dismiss", id: suggestion().id });
  const saved = await rows();
  expect(JSON.stringify(saved)).not.toContain(question);
  learning.load(saved, city, me);
  await save({ type: "refresh" });
  expect(view().suggestions).toEqual([]);
});

test("project review uses only linked drafts and respects explicit exclusions", async () => {
  const { save, view, learning, suggestion } = await setup();
  await save({ type: "create", title: "Course", brief: "For beginners" });
  const id = view().current;
  if (!id) throw new Error("Missing project");
  await learning.linkTask(id, "first");
  await save({ type: "refresh" });
  expect(view().suggestions).toEqual([]);
  await save({ type: "link", job: "second" });
  await save({ type: "refresh" });
  expect(suggestion().titles).toEqual(["first", "second"]);
  await save({ type: "exclude", job: "second" });
  await save({ type: "refresh" });
  expect(view().suggestions).toEqual([]);
  expect(view().projects[0]?.jobs).toContain("second");
});

test("stale confirmation and revoked access cannot activate writing styles", async () => {
  const { one, state, save, run, learning, suggestion, view } = await setup();
  await save({ type: "example", job: "first" });
  const id = suggestion().id;
  one.draft.lead = "What changes a clock's speed?";
  expect(await run({ type: "accept", id })).toMatchObject({ ok: false, error: { code: "conflict" } });
  const latest = suggestion().id;
  expect(latest).not.toBe(id);
  state.read = false;
  expect((await run({ type: "accept", id: latest })).ok).toBe(false);
  expect(view().suggestions).toEqual([]);
  expect(await learning.styles(bot)).toEqual([]);
});

test("a single example is opt-in, undoable and private to the account, assistant, city and project", async () => {
  const { save, view, learning, state, suggestion } = await setup();
  await save({ type: "review", enabled: false });
  await save({ type: "example", job: "first" });
  expect(suggestion()).toMatchObject({ example: true, rule: "question" });
  await save({ type: "accept", id: suggestion().id });
  await save({ type: "disable", rule: "question" });
  expect(await learning.styles(bot)).toEqual([]);
  await save({ type: "undo" });
  expect(await learning.styles(bot)).toEqual(["question"]);
  for (const key of ["bot", "city", "me"] as const) {
    const original = state[key];
    state[key] = "other";
    expect(view().rules).toEqual([]);
    expect(await learning.styles(state.bot)).toEqual([]);
    state[key] = original;
  }
  await save({ type: "create", title: "Course", brief: "For beginners" });
  expect(await learning.styles(bot)).toEqual([]);
  await save({ type: "select" });
  expect(await learning.styles(bot)).toEqual(["question"]);
});

test("a trial survives ordinary chat but is spent when the next personal article starts, even after a bot switch", async () => {
  const { save, learning, one, state, tasks, suggestion } = await setup();
  await save({ type: "example", job: "first" });
  await save({ type: "try", id: suggestion().id });
  const parent = { ...one.task, job: "chat", events: [], deliverables: [] };
  tasks.push(parent);
  await learning.sent(bot, parent.job, await learning.styles(bot));
  learning.observed(parent);
  expect(await learning.styles(bot)).toEqual(["question"]);
  tasks.splice(tasks.indexOf(parent), 1, { ...parent, state: "queued", events: [{ seq: -1, at: 3, kind: "user", data: "{}" }] });
  expect(await learning.styles(bot)).toEqual([]);
  expect(await learning.styles(bot, parent)).toEqual(["question"]);
  tasks.splice(-1, 1, parent);
  state.bot = "other";
  const data = JSON.stringify({ tool: "event_materials", result: { draft: { job: "article" } } });
  const done = { ...parent, events: [{ seq: 3, at: 3, kind: "tool_result", data }] };
  tasks.splice(tasks.indexOf(parent), 1, done);
  learning.observed(done);
  state.bot = bot;
  expect(await learning.styles(bot)).toEqual([]);
});
