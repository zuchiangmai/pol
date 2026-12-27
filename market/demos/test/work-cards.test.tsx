// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { flushSync } from "react-dom";
import { expect, onTestFinished, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as app from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { projectHomeTurns, resolveLiveActivityStatus } from "../src/turns.ts";
import { projectWorkLogs } from "../src/work-log.ts";
import { eventsToEntries, mergeTestSnapshot } from "./test-entries.ts";

const me = "did:zu:holder";
const city = "did:zu:city";
const report =
  "Multiple slide decks. Which one belongs to this recording?\nA / B\nApproval records a report only. No slides will be changed.";

async function setup(route = "/demos", source?: string, waiting = false, agent?: (call: string, input: ValueMap) => ValueMap) {
  await applyLanguages(["en"]);
  const bot = "one";
  const calls: ValueMap[] = [];
  const saved: ValueMap[] = [];
  const runs: ValueMap[] = [];
  const device = start(app, {
    me,
    city,
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (agent && (/^skills-/.test(call) || (input.owner === city && call.startsWith("memory-")))) return agent(call, input);
        if (call === "settings-get") return { key: "ok" };
        if (call === "routines-save") {
          saved.push(input);
          return {
            routine: {
              id: "routine",
              ownerDid: String(input.owner ?? me),
              botId: String(input.bot ?? bot),
              name: String(input.name ?? ""),
              prompt: String(input.prompt ?? ""),
              enabled: input.enabled !== false,
              ...(typeof input.schedule === "string" ? { schedule: input.schedule } : {}),
              createdAt: 1,
              updatedAt: 2,
            },
          };
        }
        if (call === "routines-run") {
          runs.push(input);
          return { state: "idle", reason: "No new slides", skipped: true };
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
      workflow: async (call, args): Promise<ValueMap> => {
        if (call === "act") calls.push(args);
        return {
          board: {
            city,
            me,
            primary: bot,
            consent: false,
            coordinators: [me],
            methods: [{ ...args, id: "method", contributor: me }],
            agents: [
              { id: "slides", name: "Slides", status: "active" },
              { id: bot, name: "Other city agent", status: "active" },
            ],
            materials: [{ id: "talk", href: source ?? "", slides: ["A", "B"] }],
            editorial: [],
            tasks: [
              {
                id: "t",
                agentId: "slides",
                stage: "Check sources",
                updatedAt: 4,
                roomId: "r",
                owner: me,
                title: "Compare slides",
                revision: 4,
                materialId: "talk",
                href: source ?? "",
                summary: source ? report : "Conflicting sources",
                status: "consulting",
                canReturn: false,
              },
            ],
            rooms: [
              {
                id: "r",
                taskId: "t",
                owner: me,
                bot,
                state: "open",
                messages: source
                  ? [
                      { author: "slides", role: "agent", text: ["Compare slides", report, source].join("\n"), at: 1 },
                      { author: bot, role: "bot", text: "Let me check.", at: 2 },
                      { author: me, role: "human", text: "Keep this original wording.", at: 3 },
                    ]
                  : [{ author: "agent", role: "agent", text: "Which version?", at: 1 }],
              },
            ],
          },
        };
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: bot, name: "Personal" });
  await model.commands.configure.run({ bot, mainBot: bot });
  await device.settle();

  if (waiting) device.serve("workflow", undefined);

  const root = new Context();
  onTestFinished(async () => {
    await root.fiber.dispose();
    device.dispose();
  });
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  root.layout.page({ key: "demos", exact: ["/demos"], prefixes: ["/demos/"], title: () => undefined });
  const go = vi.spyOn(root.layout, "go");
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  root.layout.go(route);
  const { box } = frame;
  const button = (text: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>(".dm-work button")).find((b) => b.textContent === text);
  const click = async (text: string) => {
    await vi.waitFor(() => expect(button(text)?.disabled).toBe(false));
    button(text)?.click();
  };
  return { calls, saved, runs, button, click, go, device, model, box, frame };
}

test("a direct ?room=r link opens the work room in the main chat stage without a Sheet and requires two-click revision approval", async () => {
  const { calls, button, click, box } = await setup("/demos?room=r");
  await vi.waitFor(() => expect(box.querySelector("[data-work-stage='r']")?.textContent).toContain("Which version?"));
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(box.querySelector("[data-work-room-id='r']")).not.toBeNull();
  expect(button("Return")).toBeUndefined();
  await click("Approve");
  expect(calls).toHaveLength(0);
  await click("Confirm Approval");
  await vi.waitFor(() => expect(calls).toMatchObject([{ action: "approve", id: "t", confirmed: true, revision: 4 }]));
});

test("stopping assigned work in the main work stage needs confirmation for the current revision", async () => {
  const { calls, click, box } = await setup("/demos?room=r");
  await vi.waitFor(() => expect(box.querySelector("[data-work-stage='r']")).not.toBeNull());
  await click("Stop Task");
  expect(calls).toHaveLength(0);
  expect(box.textContent).toContain("Stop this task without changing the recording?");
  await click("Confirm Stop");
  await vi.waitFor(() => expect(calls).toMatchObject([{ action: "defer", id: "t", revision: 4, confirmed: true }]));
});

test("a source request shows the candidates once, opens the recording and keeps assistant identities separate", async () => {
  const { button, click, go, box } = await setup("/demos?room=r", "/archive/b/talk");
  await vi.waitFor(() => expect(box.textContent).toContain("Let me check."));
  expect(box.textContent?.match(/A \/ B/g)).toHaveLength(1);
  expect(box.textContent).toContain("Which slides go with this recording?");
  expect(box.textContent).toContain("Approval saves the report and leaves the slides unchanged.");
  expect(box.textContent).not.toContain("/archive/b/talk");
  expect([...box.querySelectorAll('[role="log"] article strong')].map((node) => node.textContent)).toEqual(["Slides", "Personal", "You"]);
  expect(box.textContent).toContain("Keep this original wording.");
  expect(button("Open Recording")).toBeDefined();
  await click("Open Recording");
  expect(go).toHaveBeenCalledWith("/archive/b/talk");
});

test.each(["//other.example/recording", "/archive/b/../../other"])(
  "untrusted source %s cannot turn into a recording action",
  async (url) => {
    const { button, box } = await setup("/demos?room=r", url);
    await vi.waitFor(() => expect(box.textContent).toContain("Let me check."));
    expect(button("Open Recording")).toBeUndefined();
  },
);

test("a direct work room waits quietly for service discovery and retries cleanly on failure", async () => {
  const { device, click, box } = await setup("/demos?room=r", undefined, true);
  await vi.waitFor(() => expect(box.querySelector('[data-work-stage="r"] [aria-busy="true"]')).toBeTruthy());
  expect(box.textContent).not.toContain("Couldn’t open city work.");

  const workflow = vi.fn(async () => ({
    board: {
      city,
      me,
      primary: "one",
      consent: false,
      coordinators: [],
      tasks: [
        {
          id: "t",
          agentId: "slides",
          stage: "Check",
          updatedAt: 4,
          roomId: "r",
          owner: me,
          title: "Compare slides",
          revision: 4,
          materialId: "",
          href: "",
          summary: "",
          status: "waiting_review",
          canReturn: false,
        },
      ],
      rooms: [
        {
          id: "r",
          taskId: "t",
          owner: me,
          bot: "one",
          state: "waiting_review",
          messages: [{ author: "slides", role: "agent", text: "Recovered room.", at: 1 }],
        },
      ],
      agents: [{ id: "slides", name: "Slides", status: "active" }],
      editorial: [],
    },
  }));
  workflow.mockRejectedValueOnce(new Error("down"));
  device.serve("workflow", workflow);
  await vi.waitFor(() => expect(box.textContent).toContain("Couldn’t open city work."));
  await click("Retry");
  await vi.waitFor(() => expect(box.textContent).toContain("Recovered room."));
});

const scope = { owner: me, cityId: city };

test("assistant mail RPCs are retired in v2: teamInbox returns empty without mail-* RPCs, teamAction returns unavailable, and composer stays enabled", async () => {
  const { model, box, device } = await setup("/demos");

  const inbox = await model.commands.teamInbox.run(scope);
  expect(inbox.ok).toBe(true);
  if (inbox.ok) {
    expect(inbox.data.items).toEqual([]);
    expect(inbox.data.nextCursor).toBeUndefined();
  }

  expect((await model.commands.teamAction.run({ ...scope, action: "accept", id: "incoming-ask", confirmed: false })).ok).toBe(false);
  expect(
    (await model.commands.teamAction.run({ ...scope, owner: "did:zu:peer", action: "accept", id: "incoming-ask", confirmed: true })).ok,
  ).toBe(false);

  const actResult = await model.commands.teamAction.run({
    ...scope,
    action: "accept",
    id: "incoming-ask",
    confirmed: true,
  });
  expect(actResult.ok).toBe(false);
  if (!actResult.ok) {
    expect(actResult.error.code).toBe("unavailable");
  }

  expect(device.calls.some((c) => c.service === "demos" && c.call.startsWith("mail-"))).toBe(false);
  expect(box.querySelector("[data-handoff-mail]")).toBeNull();
  const composer = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  expect(composer?.disabled).toBe(false);
});

test("pol_assistant_mail tool calls fold quietly into work logs and specialist peer exchange turns", () => {
  const events = [
    { seq: 1, at: 1000, kind: "user", data: JSON.stringify({ text: "Check with Reviewer and draft to peer" }) },
    { seq: 2, at: 2000, kind: "tool_call", data: JSON.stringify({ callId: "c1", tool: "pol_assistant_mail", input: { action: "team" } }) },
    {
      seq: 3,
      at: 2500,
      kind: "tool_result",
      data: JSON.stringify({ callId: "c1", tool: "pol_assistant_mail", result: [{ id: "review", name: "Reviewer" }] }),
    },
    {
      seq: 4,
      at: 3000,
      kind: "tool_call",
      data: JSON.stringify({
        callId: "c2",
        tool: "pol_assistant_mail",
        input: { action: "draft", kind: "ask", bot: "review", text: "Check terminology." },
      }),
    },
  ];
  const runningTask = {
    ...mergeTestSnapshot({
      jobId: "j-mail",
      cityDid: city,
      now: 3000,
      appendEvents: false,
      remote: { state: "running", bot: "demos", steps: 1, tokens: 10, events },
    }),
    owner: me,
    bot: "demos",
    scope: "self" as const,
  };
  expect(resolveLiveActivityStatus(runningTask, projectHomeTurns(runningTask))).toMatchObject({
    visual: "bot",
    labelKey: "Working…",
    participants: ["review"],
  });

  const finishedEvents = [
    ...events,
    {
      seq: 5,
      at: 4000,
      kind: "tool_result",
      data: JSON.stringify({
        callId: "c2",
        tool: "pol_assistant_mail",
        result: { id: "m1", bot: "review", state: "replied", reply: "Terminology verified." },
      }),
    },
    {
      seq: 6,
      at: 5000,
      kind: "tool_call",
      data: JSON.stringify({
        callId: "c3",
        tool: "pol_assistant_mail",
        input: { action: "draft", kind: "ask", to: "did:zu:peer", text: "External question" },
      }),
    },
    {
      seq: 7,
      at: 5500,
      kind: "tool_result",
      data: JSON.stringify({ callId: "c3", tool: "pol_assistant_mail", result: { id: "m2", state: "draft" } }),
    },
    { seq: 8, at: 6000, kind: "done", data: JSON.stringify({ verified: true, text: "All set." }) },
  ];
  const finishedTask = {
    ...runningTask,
    state: "done" as const,
    events: finishedEvents,
    entries: eventsToEntries(finishedEvents),
  };
  const turns = projectHomeTurns(finishedTask);
  expect(turns.map((t) => t.kind)).toEqual(["user", "collaboration", "assistant"]);
  const collab = turns[1];
  if (collab?.kind !== "collaboration") throw new Error("Expected collaboration turn");
  expect(collab.participants).toEqual([{ bot: "review", name: "review", status: "completed" }]);
  expect(collab.read("review", { owner: me, bot: "demos" })).toEqual({
    request: "Check terminology.",
    answer: "Terminology verified.",
  });

  const [log] = [...projectWorkLogs(finishedTask, turns, me).values()];
  expect(log?.steps).toMatchObject([
    { labelKey: "Ask other Bots", state: "done" },
    { labelKey: "Ask other Bots", state: "done" },
    { labelKey: "Preparing draft", kind: "draft", state: "done" },
  ]);
});

test("a personal skill can run privately, pause and share the reviewed copy without its prompt metadata", async () => {
  const { calls, saved, runs, button, click } = await setup("/demos?skills=1");
  await click("New Skill");
  const fields = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(".dm-work input,.dm-work textarea")];
  expect(fields).toHaveLength(4);
  const values = ["Check slides", "Compare titles", "Verify citations", "Stop on conflicts"];
  fields.forEach((f, index) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), "value")?.set?.call(f, values[index]);
    flushSync(() => {
      f.dispatchEvent(new Event("input", { bubbles: true }));
    });
  });
  await click("Save Skill");
  await click("Test Run");
  await vi.waitFor(() => expect(runs).toHaveLength(1));
  expect(saved[0]).toMatchObject({
    bot: "one",
    name: "Check slides",
    schedule: "daily:09:00",
    enabled: false,
    prompt: expect.stringContaining("Compare titles"),
  });
  await click("Enable");
  await vi.waitFor(() => expect(button("Share Copy")?.disabled).toBe(true));
  await click("Pause");
  await click("Share Copy");
  expect(calls).toHaveLength(0);
  await click("Share Copy");
  await vi.waitFor(() =>
    expect(calls).toEqual([
      {
        requestId: expect.any(String),
        action: "share",
        confirmed: true,
        name: "Check slides",
        steps: "Compare titles",
        checks: "Verify citations",
        exception: "Stop on conflicts",
      },
    ]),
  );
});

test("city skill edits require the selected city assistant, a revision and review", async () => {
  const writes: ValueMap[] = [];
  const skill = {
    slug: "translate",
    name: "Translate",
    summary: "Subtitle",
    steps: ["Check names"],
    revision: "v1",
    learned: true,
    canRestore: true,
  };
  const { click, model } = await setup("/demos?citySkills=slides", undefined, false, (call, input) => {
    if (call === "skills-save") writes.push(input);
    return { skills: [skill] };
  });
  await vi.waitFor(() => expect(document.querySelector(".dm-work-item")?.textContent).toContain("Translate"));
  document.querySelector<HTMLButtonElement>(".dm-work-item")?.click();
  await click("Save");
  expect(writes).toHaveLength(0);
  await click("Confirm");
  await vi.waitFor(() =>
    expect(writes[0]).toMatchObject({
      bot: "slides",
      owner: city,
      slug: "translate",
      revision: "v1",
      steps: ["Check names"],
    }),
  );
  expect((await model.commands.botSkills.run({ ...scope, cityId: "did:zu:elsewhere", bot: "slides", cityBot: true })).ok).toBe(false);
});

test("team mail commands stay closed to writes when the assistant service is offline", async () => {
  const { model, device } = await setup("/demos");
  device.serve("demos", undefined);
  await device.settle();
  expect((await model.commands.teamInbox.run(scope)).ok).toBe(false);
  expect((await model.commands.teamAction.run({ ...scope, id: "m", action: "accept", confirmed: true })).ok).toBe(false);
});

test("a city note deletion is scoped to the reviewed assistant and version", async () => {
  const writes: ValueMap[] = [];
  const note = { id: "n", bot: "slides", topic: "Spelling", text: "Keep names", updatedAt: 123 };
  const { click } = await setup("/demos?citySkills=slides", undefined, false, (call, input) => {
    if (call === "skills-list") return { skills: [] };
    if (call === "memory-list") return { memories: writes.length ? [] : [note] };
    if (call === "memory-remove") {
      writes.push(input);
      return { removed: true };
    }
    return {};
  });
  await click("Memory");
  await vi.waitFor(() => expect(document.querySelector(".dm-work-item")?.textContent).toContain("Keep names"));
  document.querySelector<HTMLButtonElement>(".dm-work-item")?.click();
  await click("Delete");
  expect(writes).toEqual([]);
  await click("Confirm Deletion");
  await vi.waitFor(() => expect(writes).toEqual([{ owner: city, bot: "slides", id: "n", expectedUpdatedAt: 123 }]));
});

test("assistant lists expose working cursors while the default list keeps all entries", async () => {
  const { model } = await setup("/demos", undefined, false, (call) => {
    if (call === "memory-list") {
      return {
        memories: ["a", "b", "c"].map((id) => ({
          id,
          bot: "slides",
          topic: `Topic ${id}`,
          text: id,
          updatedAt: 1,
        })),
      };
    }
    return {};
  });
  const list = model.commands.cityBotNotes;
  const first = await list.run({ ...scope, bot: "slides", limit: 2 });
  if (!first.ok || !first.data.nextCursor) throw Error("missing continuation");
  expect(first.data.memories.map((item) => item.id)).toEqual(["a", "b"]);
  const next = await list.run({ ...scope, bot: "slides", limit: 2, cursor: first.data.nextCursor });
  if (!next.ok) throw Error();
  expect(next.data.memories.map((item) => item.id)).toEqual(["c"]);
  expect(next.data.nextCursor).toBeUndefined();
  expect(await list.run({ ...scope, bot: "slides" })).toMatchObject({
    ok: true,
    data: { memories: [{ id: "a" }, { id: "b" }, { id: "c" }] },
  });
});
