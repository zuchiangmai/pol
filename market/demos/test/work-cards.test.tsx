// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { bindCommands } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { ValueMap } from "@pol/zu";
import { useMemo } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { demosUiStore } from "../src/client/store.ts";
import { useWorkPanel } from "../src/client/work.tsx";
import * as app from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

function Harness({ model, search, go }: { model: DemosModel; search: string; go: (href: string) => void }) {
  const useSnap = hookOf(model.sources.state);
  const snap = useSnap((s) => s);
  const cmds = useMemo(() => bindCommands(model.commands, "demos"), [model]);
  const store = useMemo(() => demosUiStore().create(), []);
  const props = useMemo<Parameters<typeof useWorkPanel>[0]>(
    () => ({
      ...standardKit(),
      go,
      actions: store.actions,
      home: false,
      work: cmds,
      configure: cmds.configure,
      open: (job) => cmds.open({ job }),
      saveRoutine: cmds.saveRoutine,
      runRoutine: cmds.runRoutine,
      dispatch: cmds.dispatch,
      t: (key) => key,
    }),
    [cmds, store, go],
  );
  return useWorkPanel(props, snap, true, search).dialog;
}

const report =
  "Multiple slide decks. Which one belongs to this recording?\nA / B\nApproval records a report only. No slides will be changed.";
async function setup(search: string, source?: string) {
  const me = "did:zu:holder",
    city = "did:zu:city",
    bot = "one";
  const calls: ValueMap[] = [],
    saved: ValueMap[] = [],
    runs: ValueMap[] = [];
  const device = start(app, {
    me,
    city,
    roles: ["coordinator"],
    services: {
      agent: async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "routine-save") {
          saved.push(input);
          return { routine: { ...input, id: "routine", triggerKind: "schedule", createdAt: 1, updatedAt: 2 } };
        }
        if (call === "routine-run") {
          runs.push(input);
          return { state: "skipped", reason: "No new slides", skipped: true };
        }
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
            editorial: [
              {
                event: "older + event",
                title: "First talk",
                owner: me,
                assignment: "needs_slides",
                replay: "ready",
                href: "/archive/e/talk",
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
  await model.commands.configure.run({ bot });

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    root.unmount();
    host.remove();
    device.dispose();
  });
  const go = vi.fn();
  flushSync(() => root.render(<Harness model={model} search={search} go={go} />));
  const button = (text: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>(".dm-work button")).find((b) => b.textContent === text);
  const click = async (text: string) => {
    await vi.waitFor(() => expect(button(text)?.disabled).toBe(false));
    flushSync(() => button(text)?.click());
  };
  return { calls, saved, runs, button, click, go };
}

test("a direct work room link opens the assigned question, with review of a single revision before approval", async () => {
  const { calls, button, click } = await setup("?room=r");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Which version?"));
  expect(button("Return")).toBeUndefined();
  await click("Approve");
  expect(calls).toHaveLength(0);
  await click("Confirm Approval");
  expect(calls).toMatchObject([{ action: "approve", id: "t", confirmed: true, revision: 4 }]);
});

test("a personal skill can run privately, pause and share the reviewed copy without its prompt metadata", async () => {
  const { calls, saved, runs, button, click } = await setup("?skills=1");
  await click("New Skill");
  const fields = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(".dm-work input,.dm-work textarea")];
  expect(fields).toHaveLength(4);
  const values = ["Check slides", "Compare titles", "Verify citations", "Stop on conflicts"];
  fields.forEach((f, index) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), "value")?.set?.call(f, values[index]);
    flushSync(() => f.dispatchEvent(new Event("input", { bubbles: true })));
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

test("city work shows the current agent and both editorial stages in Demos", async () => {
  const { button } = await setup("?work=1");
  await vi.waitFor(() => expect(button("City Board")).toBeDefined());
  for (const label of [
    "First talk",
    "Replay agent",
    "Assigning editor",
    "Slides needed",
    "Preparing draft",
    "Check sources",
    "Asking an assistant",
  ])
    expect(document.body.textContent).toContain(label);
});

test("a board event link focuses that event without opening a different conversation", async () => {
  await setup("?work=1&eventRef=older%20%2B%20event");
  await vi.waitFor(() => expect(document.body.textContent).toContain("First talk"));
  expect(document.body.textContent).toContain("Slides needed");
  expect(document.body.textContent).not.toContain("Another talk");
});

test("stopping assigned work in Demos needs confirmation for the current revision", async () => {
  const { calls, click } = await setup("?room=r");
  await click("Stop Task");
  expect(calls).toHaveLength(0);
  expect(document.body.textContent).toContain("Stop this task without changing the recording?");
  await click("Confirm Stop");
  expect(calls).toMatchObject([{ action: "defer", id: "t", revision: 4, confirmed: true }]);
});

test("a source request shows the candidates once, opens the recording and keeps assistant identities separate", async () => {
  const { button, click, go } = await setup("?room=r", "/archive/b/talk");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Let me check."));
  expect(document.body.textContent?.match(/A \/ B/g)).toHaveLength(1);
  expect(document.body.textContent).toContain("Which slides go with this recording?");
  expect(document.body.textContent).toContain("Approval saves the report and leaves the slides unchanged.");
  expect(document.body.textContent).not.toContain("/archive/b/talk");
  expect(button("Open Recording")).toBeDefined();
  await click("Open Recording");
  expect(go).toHaveBeenCalledExactlyOnceWith("/archive/b/talk");
  expect([...document.querySelectorAll('[role="log"] article strong')].map((node) => node.textContent)).toEqual([
    "Slides",
    "Personal",
    "You",
  ]);
  expect(document.body.textContent).toContain("Keep this original wording.");
});
test.each(["//other.example/recording", "/archive/b/../../other"])(
  "untrusted source %s cannot turn into a recording action",
  async (url) => {
    const { button } = await setup("?room=r", url);
    await vi.waitFor(() => expect(document.body.textContent).toContain("Let me check."));
    expect(button("Open Recording")).toBeUndefined();
  },
);
