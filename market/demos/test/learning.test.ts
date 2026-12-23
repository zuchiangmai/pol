import { hashCommandInput } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, onTestFinished, test } from "vitest";
import * as demos from "../src/index.ts";
import { createLearning } from "../src/learning.ts";
import type { LearningChange } from "../src/learning-types.ts";
import type { DemosModel, DemosSnapshot, DemosTaskDetail } from "../src/model.ts";
import { eventDraftRequest, privateWritingChat } from "../src/writing-skill.ts";

const city = "did:zu:city";
const me = "did:zu:reviewer";
const bot = "pol";

function makeTask(job: string, children: readonly string[] = []): DemosTaskDetail {
  return {
    job,
    bot,
    owner: me,
    role: "editor",
    scope: "self",
    state: "done",
    ask: "Prepare notes",
    steps: 1,
    tokens: 1,
    plan: [],
    checkpoints: [],
    events: children.map((child, idx) => ({
      seq: idx + 1,
      at: idx + 1,
      kind: "tool_result",
      data: JSON.stringify({ tool: "draft_child", result: { job: child } }),
    })),
    deliverables: [],
    createdAt: 1,
    updatedAt: 2,
  };
}

async function setup() {
  const dev = start(demos, {
    city,
    me,
    roles: ["coordinator"],
  });
  onTestFinished(() => dev.dispose());
  await dev.settle();
  const base = dev.model<DemosModel>("demos").sources.state.getSnapshot();
  const state = { bot, me, city };
  const learning = createLearning(dev.ctx, snapshot, () => {});
  const view = () => learning.view(state.city, state.me, state.bot);
  function snapshot(): DemosSnapshot {
    const activeBot = { ...base.activeBot, id: state.bot };
    return {
      ...base,
      me: state.me,
      city: state.city,
      activeBot,
      bots: [base.activeBot, { ...base.activeBot, id: "other" }],
      learning: view(),
    };
  }
  const run = (action: LearningChange) => learning.change({ ...action, bot: state.bot, revision: view().revision });
  const save = async (action: LearningChange) => expect(await run(action)).toMatchObject({ ok: true });
  const rows = () => dev.ctx.data.read("demos/bots");
  return { learning, view, snapshot, run, save, state, rows, data: dev.ctx.data };
}

test("projects support create, edit, select, link, unlink, and remove while isolating per account, assistant, and city", async () => {
  const { save, view, learning, state } = await setup();
  expect(view().projects).toEqual([]);
  expect(view().current).toBeUndefined();

  await save({ type: "create", title: "Course", brief: "For beginners" });
  const id = view().current;
  expect(id).toBeTruthy();
  if (!id) throw new Error("Missing project");
  expect(view().projects).toEqual([{ id, title: "Course", brief: "For beginners", jobs: [] }]);

  await learning.linkTask(id, "first");
  expect(view().projects[0]?.jobs).toEqual(["first"]);

  await save({ type: "link", job: "second" });
  expect(view().projects[0]?.jobs).toEqual(["first", "second"]);

  await save({ type: "unlink", job: "first" });
  expect(view().projects[0]?.jobs).toEqual(["second"]);

  await save({ type: "edit", id, title: "Advanced Course", brief: "Updated brief" });
  expect(view().projects[0]).toMatchObject({ id, title: "Advanced Course", brief: "Updated brief" });

  for (const key of ["bot", "city", "me"] as const) {
    const original = state[key];
    state[key] = "other";
    expect(view().projects).toEqual([]);
    expect(view().current).toBeUndefined();
    state[key] = original;
  }

  await save({ type: "select" });
  expect(view().current).toBeUndefined();
  await save({ type: "select", id });
  expect(view().current).toBe(id);

  await save({ type: "remove", id });
  expect(view().projects).toEqual([]);
  expect(view().current).toBeUndefined();
});

test("legacy stored project rows with deprecated writing rule fields load cleanly without losing project areas", async () => {
  const { learning, view, rows, data, save } = await setup();
  const key = "learning." + hashCommandInput({ city, owner: me, bot });
  const legacyState = {
    revision: "rev-legacy",
    enabled: true,
    current: "proj1",
    areas: [
      { id: "", title: "", brief: "", jobs: [], excluded: [], examples: [], ignored: [], rules: ["quotes"] },
      {
        id: "proj1",
        title: "Workshop Notes",
        brief: "Weekly salon",
        jobs: ["job-1", "job-2"],
        excluded: ["job-2"],
        examples: ["job-1"],
        ignored: [],
        rules: ["question"],
      },
    ],
  };
  await data.write("demos/bots", key, { kind: "learning", bot, state: JSON.stringify(legacyState) });
  learning.load(await rows(), city, me);
  expect(view().current).toBe("proj1");
  expect(view().projects).toEqual([{ id: "proj1", title: "Workshop Notes", brief: "Weekly salon", jobs: ["job-1", "job-2"] }]);

  await save({ type: "edit", id: "proj1", title: "Salon Archive", brief: "Weekly salon" });
  expect(view().projects[0]?.title).toBe("Salon Archive");
  expect(makeTask("job-1").job).toBe("job-1");
});

test("eventDraftRequest and privateWritingChat preserve automatic event draft toggles", async () => {
  const { snapshot } = await setup();
  expect(eventDraftRequest("Enable automatic event drafts")).toBe(true);
  expect(eventDraftRequest("请开启活动自动成稿。")).toBe(true);
  expect(eventDraftRequest("Pause automatic event drafts")).toBe(false);
  expect(eventDraftRequest("暂停活动自动成稿")).toBe(false);
  expect(eventDraftRequest("Write an article")).toBeUndefined();
  expect(privateWritingChat(snapshot())).toBe(true);
  expect(privateWritingChat({ ...snapshot(), cityClosed: true })).toBe(false);
});
