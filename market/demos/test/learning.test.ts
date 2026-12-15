import { cell, derive, hashCommandInput } from "@pol/app-kit";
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

async function setup(onRead?: (job: string) => void) {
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
        onRead?.(draft.recapJob);
        return { ok: true, data: draft };
      },
    },
  });
  onTestFinished(() => dev.dispose());
  const edits = cell(0);
  if (onRead) dev.ctx.provide("domain.post", { edits: derive([edits], (x) => x) });
  await dev.settle();
  const base = dev.model<DemosModel>("demos").sources.state.getSnapshot();
  const state = { bot, me, city, read: true, ownerOpening: false };
  const learning = createLearning(
    dev.ctx,
    snapshot,
    () => tasks,
    () => {},
  );
  const view = () => learning.view(state.city, state.me, state.bot, tasks, state.read, state.ownerOpening);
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
  const rows = () => dev.ctx.data.read("demos/bots");
  return { edits, learning, view, run, save, one, two, state, tasks, items, rows, data: dev.ctx.data };
}

test("an earlier draft edited during a batch invalidates the entire inference", async () => {
  let interrupt = false;
  const { learning, view, edits, one, items, tasks } = await setup((job) => {
    if (interrupt && job === "second") {
      one.draft.lead = "A clock on a wall.";
      edits.set(2);
    }
  });
  items.splice(1, 1);
  tasks.splice(1, 1);
  expect(await learning.styles(bot)).toEqual(["question"]);
  edits.set(1);
  interrupt = true;
  expect(await learning.styles(bot)).toEqual([]);
  expect(view().learned).toEqual([]);
  interrupt = false;
  expect(await learning.styles(bot)).toEqual([]);
});

test("unchanged turns reuse verified drafts until the tasks or Post edits change", async () => {
  const reads: string[] = [];
  const { learning, tasks, edits, one, two, state } = await setup((job) => reads.push(job));
  expect(await learning.styles(bot)).toEqual(["question"]);
  expect(await learning.styles(bot)).toEqual(["question"]);
  expect(reads).toEqual(["first", "repeat", "second"]);
  state.read = false;
  expect(await learning.styles(bot)).toEqual([]);
  state.read = true;
  tasks[0] = { ...one.task };
  expect(await learning.styles(bot)).toEqual(["question"]);
  expect(reads).toHaveLength(6);
  two.draft.lead = "The session took place on June 4.";
  edits.set(1);
  expect(await learning.styles(bot)).toEqual([]);
  expect(reads).toHaveLength(9);
});

test("two independent edits reach the next article without a question or a settings write", async () => {
  const { learning, rows, two, view } = await setup();
  const initial = await rows();
  two.draft.lead = "The session took place on June 4.";
  expect(await learning.styles(bot)).toEqual([]);
  two.draft.lead = question;
  expect(await learning.styles(bot)).toEqual(["question"]);
  expect(view().rules).toEqual(["question"]);
  expect(await rows()).toEqual(initial);
});

test("the drawer shows only verified sources and a retracted edit stops applying before the next turn", async () => {
  const { save, view, two, learning, run, state } = await setup();
  expect(view().enabled).toBe(true);
  await save({ type: "refresh" });
  expect(view().learned).toEqual([expect.objectContaining({ rule: "question", example: false, titles: ["first", "second"] })]);
  two.draft.lead = "A leading sentence about the session.";
  expect((await run({ type: "disable", rule: "question" })).ok).toBe(false);
  expect(view().rules).toEqual([]);
  two.draft.lead = question;
  expect(await learning.styles(bot)).toEqual(["question"]);
  two.draft.recapVersion = "revoked";
  expect(await learning.styles(bot)).toEqual([]);
  await save({ type: "example", job: "first" });
  expect(view().rules).toEqual(["question"]);
  state.read = false;
  expect(view().learned).toEqual([]);
  expect(await learning.styles(bot)).toEqual([]);
});

test("disabling a learned style survives reload and new evidence, and restoring it still needs live sources", async () => {
  const { save, learning, view, rows, two } = await setup();
  await save({ type: "refresh" });
  await save({ type: "disable", rule: "question" });
  const saved = await rows();
  expect(JSON.stringify(saved)).not.toContain(question);
  learning.load(saved, city, me);
  two.draft.lead = "How does the clock work?";
  expect(await learning.styles(bot)).toEqual([]);
  expect(view().disabled).toEqual(["question"]);
  await save({ type: "restore", rule: "question" });
  expect(await learning.styles(bot)).toEqual(["question"]);
  await save({ type: "undo" });
  expect(await learning.styles(bot)).toEqual([]);
  await save({ type: "exclude", job: "second" });
  await save({ type: "restore", rule: "question" });
  expect(await learning.styles(bot)).toEqual([]);
  await save({ type: "include", job: "second" });
  expect(await learning.styles(bot)).toEqual(["question"]);
});

test("a project learns only from linked drafts and respects explicit exclusions", async () => {
  const { save, view, learning } = await setup();
  await save({ type: "create", title: "Course", brief: "For beginners" });
  const id = view().current;
  if (!id) throw new Error("Missing project");
  await learning.linkTask(id, "first");
  expect(await learning.styles(bot)).toEqual([]);
  await save({ type: "link", job: "second" });
  expect(view().learned[0]?.titles).toEqual(["first", "second"]);
  expect(await learning.styles(bot)).toEqual(["question"]);
  await save({ type: "exclude", job: "second" });
  expect(await learning.styles(bot)).toEqual([]);
  expect(view().projects[0]?.jobs).toContain("second");
});

test("a chosen example is private to the account, assistant, city and project, and pausing suspends it", async () => {
  const { save, view, learning, state, two } = await setup();
  two.draft.lead = "";
  await save({ type: "example", job: "first" });
  expect(view().learned[0]).toMatchObject({ example: true, rule: "question" });
  await save({ type: "review", enabled: false });
  expect(await learning.styles(bot)).toEqual([]);
  await save({ type: "review", enabled: true });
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

test("incompatible openings are skipped unless an example or manual choice resolves them", async () => {
  const { save, learning, items, tasks, state } = await setup();
  for (const id of ["third", "fourth"]) {
    const extra = article(id);
    extra.draft.lead = "The main idea is to practice.";
    items.push(extra);
    tasks.push(extra.task);
  }
  expect(await learning.styles(bot)).toEqual([]);
  await save({ type: "example", job: "third" });
  expect(await learning.styles(bot)).toEqual(["idea"]);
  state.ownerOpening = true;
  expect(await learning.styles(bot)).toEqual([]);
  state.ownerOpening = false;
  await save({ type: "enable", rule: "example" });
  expect(await learning.styles(bot)).toEqual(["example"]);
  await save({ type: "undo" });
  expect(await learning.styles(bot)).toEqual(["idea"]);
});

test.each(["ignored", "trial"])("an old %s is not silently adopted on upgrade", async (kind) => {
  const { save, learning, view, rows, data } = await setup();
  await save({ type: "example", job: "first" });
  const id = view().learned[0]?.id;
  expect(id).toBeTruthy();
  const row = (await rows()).find((row) => row.value.kind === "learning");
  if (!row) throw new Error("No device book");
  const saved = JSON.parse(String(row.value.state));
  const area = saved.areas[0];
  if (kind === "ignored") area.ignored = [id];
  else area.trial = { rule: "question", id, requests: [] };
  area.rules = ["quotes"];
  await data.write("demos/bots", row.key, { ...row.value, state: JSON.stringify(saved) });
  learning.load(await rows(), city, me);
  expect(await learning.styles(bot)).toEqual(["quotes"]);
  await save({ type: "disable", rule: "quotes" });
  expect(await learning.styles(bot)).toEqual([]);
  await save({ type: "undo" });
  expect(await learning.styles(bot)).toEqual(["quotes"]);
});

test("a legacy disabled style stays off after a title edit and undo restores the manual choice", async () => {
  const { save, learning, view, rows, data, one } = await setup();
  await save({ type: "example", job: "first" });
  const row = (await rows()).find((row) => row.value.kind === "learning");
  if (!row) throw new Error("No device book");
  const saved = JSON.parse(String(row.value.state));
  const area = saved.areas[0];
  area.ignored = [view().learned[0]?.id];
  area.previous = ["quotes", "question"];
  area.rules = ["quotes"];
  await data.write("demos/bots", row.key, { ...row.value, state: JSON.stringify(saved) });
  learning.load(await rows(), city, me);
  one.draft.title = "New title";
  expect(await learning.styles(bot)).toEqual(["quotes"]);
  expect(view().disabled).toEqual(["question"]);
  await save({ type: "undo" });
  learning.load(await rows(), city, me);
  expect(await learning.styles(bot)).toEqual(["quotes", "question"]);
  expect(view().disabled).toEqual([]);
  expect(view().learned).toEqual([]);
});
