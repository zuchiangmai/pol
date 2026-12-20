import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import * as app from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { methodExamples } from "../src/work.ts";

const city = "did:zu:city",
  me = "did:zu:me";
const method = { name: "Slides", steps: "Compare two charts.", checks: "Find the same labels.", exception: "Ask about conflicts." };
function setup() {
  const calls: ValueMap[] = [];
  const dev = start(app, {
    city,
    me,
    roles: ["coordinator"],
    services: {
      workflow: async (cmd, args): Promise<ValueMap> => {
        if (cmd === "act") calls.push(args);
        return {
          board: {
            city,
            me,
            primary: "one",
            consent: false,
            coordinators: [me],
            agents: [{ id: "slides", name: "Slides", status: "active" }],
            editorial: [
              {
                event: "older + event",
                title: "First talk",
                owner: me,
                assignment: "needs_slides",
                replay: "ready",
                href: "/archive/b/talk",
                canOpen: true,
                updatedAt: 2,
              },
              {
                event: "other",
                title: "Another talk",
                owner: "other",
                assignment: "writing",
                replay: "processing",
                href: "//unsafe",
                canOpen: true,
                updatedAt: 3,
              },
            ],
            methods: [{ ...args, id: "method", contributor: me }],
            rules: [],
            materials: [],
            rooms: [
              {
                id: "r",
                owner: me,
                taskId: "t",
                bot: "one",
                state: "open",
                messages: [{ author: "bot", role: "agent", text: "Question", at: 3 }],
                deadline: 5,
              },
              { id: "private", owner: "else", taskId: "t", messages: [] },
            ],
            tasks: [
              {
                id: "t",
                agentId: "slides",
                href: "/archive/b/talk",
                charges: [{ agentId: "source" }, { agentId: "source" }, { agentId: "slides" }],
                stage: "Check sources",
                updatedAt: 4,
                roomId: "r",
                title: "Slides",
                owner: me,
                revision: 2,
                summary: "Check charts",
                status: "consulting",
              },
            ],
          },
        };
      },
    },
  });
  onTestFinished(() => dev.dispose());
  return { dev, commands: dev.model<DemosModel>("demos").commands, calls };
}

test("pages of private skills and city work keep the full assistant view and stop at the longest list", async () => {
  const { dev, commands, calls } = setup();
  await dev.settle();
  await commands.saveBot.run({ id: "one", name: "One" });
  await commands.configure.run({ bot: "one" });
  for (const name of ["Compare", "Verify"]) await commands.saveSkill.run({ bot: "one", ...method, name });
  const all = await commands.skills.run({});
  const first = await commands.skills.run({ limit: 1 });
  if (!first.ok || !all.ok || !first.data.nextCursor) throw Error("Missing skill page");
  const last = await commands.skills.run({ limit: 1, cursor: first.data.nextCursor });
  if (!last.ok) throw Error("Missing next skill");
  expect(first.data.items).toHaveLength(1);
  expect([...first.data.items, ...last.data.items]).toEqual(all.data.items);
  expect(last.data.nextCursor).toBeUndefined();
  const page = await commands.workInbox.run({ cityId: city, limit: 1 });
  if (!page.ok || !page.data.nextCursor) throw Error("Missing work page");
  expect(page.data.editorial.map((row) => row.event)).toEqual(["older + event"]);
  const next = await commands.workInbox.run({ cityId: city, limit: 1, cursor: page.data.nextCursor });
  if (!next.ok) throw Error("Missing next event");
  expect(next.data.editorial.map((row) => row.event)).toEqual(["other"]);
  expect(next.data.tasks).toHaveLength(0);
  expect(next.data.items).toHaveLength(0);
  expect(next.data.nextCursor).toBeUndefined();
  expect((await commands.workInbox.run({ cityId: "other", cursor: page.data.nextCursor })).ok).toBe(false);
  expect(calls).toHaveLength(0);
});

test("a saved private skill is scoped to one assistant and its approved copy contains no examples or private references", async () => {
  const { dev, commands, calls } = setup();
  await dev.settle();
  expect((await commands.saveBot.run({ id: "one", name: "One" })).ok).toBe(true);
  await commands.configure.run({ bot: "one" });
  const draft = await commands.saveSkill.run({ bot: "one", ...method });
  if (!draft.ok) throw Error(draft.error.code);
  const { id, revision } = draft.data;
  expect(calls).toHaveLength(0);
  expect((await commands.shareSkill.run({ id, revision, bot: "one", confirmed: false })).ok).toBe(false);
  expect((await commands.saveSkill.run({ id, revision: 0, bot: "one", ...method })).ok).toBe(false);
  expect((await commands.shareSkill.run({ id, revision, bot: "one", confirmed: true })).ok).toBe(true);
  expect(calls).toEqual([{ action: "share", confirmed: true, requestId: expect.any(String), ...method }]);
  await commands.saveBot.run({ id: "two", name: "Two" });
  await commands.configure.run({ bot: "two" });
  expect(await commands.skills.run({})).toMatchObject({ ok: true, data: { items: [] } });
  expect((await commands.shareSkill.run({ id, revision, bot: "one", confirmed: true })).ok).toBe(false);
});

test("private references and a stale reviewed version cannot be shared", async () => {
  const { dev, commands, calls } = setup();
  await dev.settle();
  await commands.saveBot.run({ id: "one", name: "One" });
  await commands.configure.run({ bot: "one" });
  const first = await commands.saveSkill.run({ bot: "one", ...method });
  if (!first.ok) throw Error(first.error.code);
  const { id, revision } = first.data;
  const next = await commands.saveSkill.run({ bot: "one", ...method, id, revision, steps: "Ask someone@example.test about the files." });
  if (!next.ok) throw Error(next.error.code);
  for (const n of [revision, next.data.revision])
    expect((await commands.shareSkill.run({ bot: "one", id, revision: n, confirmed: true })).ok).toBe(false);
  expect(calls).toEqual([]);
  expect((await commands.removeSkill.run({ bot: "one", id, revision: next.data.revision, confirmed: true })).ok).toBe(true);
  expect(await commands.skills.run({})).toMatchObject({ ok: true, data: { items: [] } });
});

test("work chats only return the current owner’s rooms and send a human decision tied to one revision", async () => {
  const { dev, commands, calls } = setup();
  await dev.settle();
  expect((await commands.workInbox.run({ cityId: "different" })).ok).toBe(false);
  const inbox = await commands.workInbox.run({ cityId: city });
  expect(inbox).toMatchObject({ ok: true, data: { items: [{ id: "r", taskId: "t", revision: 2 }] } });
  expect(inbox).toMatchObject({
    ok: true,
    data: {
      tasks: [{ id: "t", agent: "Slides", event: "older + event", contributors: ["source"], stage: "Check sources", status: "consulting" }],
      editorial: [
        { event: "older + event", canOpen: true, href: "/archive/b/talk" },
        { event: "other", canOpen: false, href: "" },
      ],
    },
  });
  expect((await commands.workDecision.run({ action: "approve", id: "t", revision: 2, confirmed: false })).ok).toBe(false);
  expect((await commands.workDecision.run({ action: "reply", id: "t", revision: 2, confirmed: true, text: "Ask the host" })).ok).toBe(true);
  expect(calls).toEqual([{ action: "reply", id: "t", text: "Ask the host", revision: 2, confirmed: true, requestId: expect.any(String) }]);
});

test("only completed personal actions in this project count and repeat saves add no evidence", () => {
  const receipt = {
    key: "r",
    by: me,
    scope: "self" as const,
    job: "j",
    bot: "one",
    cid: "cid",
    pending: false,
    at: 2,
    deliverableId: "d",
    target: "archive_item" as const,
    targetKeys: ["object"],
    title: "Private event",
    role: "editor" as const,
    kind: "archive_batch" as const,
  };
  const task = {
    job: "j",
    bot: "one",
    scope: "self" as const,
    owner: me,
    role: "editor" as const,
    state: "done",
    events: [],
    deliverables: [],
    ask: "Private",
    steps: 2,
    tokens: 2,
    plan: [],
    checkpoints: [],
    createdAt: 1,
    updatedAt: 2,
  };
  const all = [receipt, receipt, { ...receipt, pending: true }, { ...receipt, by: "else" }, { ...receipt, outcome: "partial" as const }];
  expect(methodExamples(all, [task], me, "one", ["j"])).toHaveLength(1);
  const two = methodExamples([...all, { ...receipt, targetKeys: ["second"] }], [task], me, "one", ["j"]);
  expect(two.map((x) => x.count)).toEqual([2, 2]);
  expect(methodExamples(all, [task], me, "one", [])).toHaveLength(0);
  expect(methodExamples(all, [{ ...task, events: [{ kind: "routine", seq: 1, data: "{}", at: 1 }] }], me, "one", ["j"])).toHaveLength(0);
});
