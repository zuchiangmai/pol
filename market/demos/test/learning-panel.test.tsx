// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { hookOf, standardKit } from "@pol/ui/testing";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { onChatFind } from "../src/client/find-shortcut.ts";
import { DemosPage } from "../src/client/page.tsx";
import { onDraftReview } from "../src/client/review-events.ts";
import { demosUiStore } from "../src/client/store.ts";
import * as demos from "../src/index.ts";
import type { LearningView } from "../src/learning-types.ts";
import type { DemosModel, DemosSnapshot } from "../src/model.ts";

const project = { id: "series", title: "Reading Club", brief: "Share notes", jobs: [] };
const source = { job: "sample", title: "Reading Notes", linked: false, included: true, example: false, available: true };
const base: LearningView = {
  bot: "pol",
  revision: "first",
  enabled: true,
  projects: [project],
  sources: [source],
  learned: [],
  disabled: [],
  rules: [],
  undo: false,
};

async function setup() {
  const device = start(demos, { me: "did:zu:writer", city: "did:zu:city", roles: ["coordinator"] });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    root.unmount();
    host.remove();
    device.dispose();
  });
  await device.settle();
  const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
  const store = demosUiStore().create();
  const send = vi.fn();
  const learning = vi.fn<NonNullable<DemosModel["learning"]>>().mockResolvedValue({ ok: true, data: { saved: true } });
  const render = (view: LearningView = base, patch: Partial<DemosSnapshot> = {}) =>
    flushSync(() =>
      root.render(
        <DemosPage
          {...standardKit()}
          useFactorySlot={() => () => null}
          onChatFind={onChatFind}
          onDraftReview={onDraftReview}
          usePanelInfo={(pick) =>
            pick({
              path: "/demos",
              activePanelId: "demos",
              app: null,
              rest: "",
              missing: null,
              from: undefined,
              hash: "",
              search: "",
              move: 1,
              moved: false,
              y: 0,
            })
          }
          useDemos={hookOf({
            ...snap,
            mode: "agent",
            scope: "self",
            activeBot: { ...snap.activeBot, id: "pol", scope: "self" },
            learning: view,
            ...patch,
          })}
          useStore={hookOf(store)}
          actions={store.actions}
          home={false}
          sub=""
          useMinute={hookOf(100)}
          useCalendar={hookOf(null)}
          useCityDesk={hookOf({ busy: false, items: [] })}
          usePersonal={hookOf({
            synced: true,
            busy: false,
            profile: [],
            notes: [],
            conflicts: [],
            hotChars: 0,
            hotLimit: 2000,
            category: "general",
            attached: [],
            removed: [],
            attachedNotes: [],
            reminders: [],
          })}
          useMaterials={hookOf(new Map())}
          renderSlot={() => null}
          t={(key) => key}
          configure={send}
          saveBot={send}
          gardenDraft={send}
          cityItems={send}
          cityItem={send}
          cityJob={send}
          cityRevise={send}
          cityConfirm={send}
          personalMemory={send}
          personalRemember={send}
          personalForget={send}
          personalResolve={send}
          personalRecall={send}
          personalTurn={send}
          personalAsk={send}
          personalJob={send}
          personalConfirm={send}
          personalReminders={send}
          previewGarden={send}
          saveGarden={send}
          open={send}
          dispatch={send}
          answer={send}
          resume={send}
          steer={send}
          restore={send}
          branchCheckpoint={send}
          saveRoutine={send}
          deleteRoutine={send}
          runRoutine={send}
          saveMemory={send}
          deleteMemory={send}
          handoffBot={send}
          runAction={send}
          adopt={send}
          stop={send}
          remove={send}
          learning={learning}
        />,
      ),
    );
  const button = (text: string) =>
    Array.from(host.querySelectorAll("button")).find((b) => b.textContent === text || b.getAttribute("aria-label") === text);
  const click = async (text: string) => {
    await vi.waitFor(() => expect(button(text)?.disabled, text).toBe(false));
    flushSync(() => button(text)?.click());
  };
  const change = (label: string, value: string) => {
    const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`);
    if (!field) throw new Error(label);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, value);
    flushSync(() => field.dispatchEvent(new Event("input", { bubbles: true })));
  };
  const open = () => flushSync(() => host.querySelector<HTMLButtonElement>(".dm-agent-capsule")?.click());
  const more = () => flushSync(() => host.querySelector<HTMLButtonElement>(".dm-share-pill")?.click());
  return { snap, host, render, click, change, open, more, button, learning, store, send };
}

test("projects stay with their personal Bot and keep replies, files and messages separate", async () => {
  const { snap, host, render, more, click, button, store, learning } = await setup();
  render({ ...base, bot: "another", current: project.id });
  more();
  expect(button("New Project")).toBeUndefined();
  more();
  expect(host.textContent).not.toContain(project.title);
  render({ ...base, current: project.id }, { activeBot: { ...snap.activeBot, id: "pol", scope: "city" } });
  more();
  expect(button("New Project")).toBeUndefined();
  more();
  expect(host.textContent).not.toContain(project.title);
  render();
  flushSync(() => {
    store.actions.setDraft("pol", "Personal message");
    store.actions.addAttachments("pol", [{ name: "notes.txt", mime: "text/plain", text: "notes" }]);
    store.actions.setReplyQuote("pol", "Personal reply");
  });
  more();
  await click(project.title);
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "select", id: project.id });
  render({ ...base, current: project.id });
  expect(host.querySelector(".dm-agent-capsule")?.textContent).toContain(project.title);
  const composer = () => host.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  expect(composer()?.value).toBe("");
  expect(host.textContent).not.toMatch(/notes.txt|Personal reply/);
  more();
  await click("No Project");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "select" });
  render();
  expect(composer()?.value).toBe("Personal message");
  expect(host.textContent).toContain("notes.txt");
  expect(host.textContent).toContain("Personal reply");
});

test("project edits require a name, preserve a conflicting change and confirm removal", async () => {
  const { render, more, click, button, change, learning, host } = await setup();
  render({ ...base, projects: [] });
  more();
  expect(button("Edit Project")).toBeUndefined();
  await click("New Project");
  expect(button("Create")?.disabled).toBe(true);
  change("Project Name", "  Reading Club  ");
  change("Description (Optional)", " Share notes ");
  await click("Create");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "create", title: project.title, brief: project.brief });
  await vi.waitFor(() => expect(button("Create")).toBeUndefined());
  render({ ...base, current: project.id, revision: "second" });
  more();
  await click("Edit Project");
  change("Project Name", "Team Notes");
  learning.mockResolvedValueOnce({ ok: false, error: { code: "conflict", retryable: true, messageKey: "private-error" } });
  await click("Save");
  expect(learning).toHaveBeenLastCalledWith({
    bot: "pol",
    revision: "second",
    type: "edit",
    id: project.id,
    title: "Team Notes",
    brief: project.brief,
  });
  await vi.waitFor(() => expect(host.textContent).toContain("Settings changed."));
  expect(host.textContent).not.toContain("private-error");
  expect(host.querySelector<HTMLInputElement>('[aria-label="Project Name"]')?.value).toBe("Team Notes");
  await click("Delete Project");
  expect(learning.mock.calls.some(([a]) => a.type === "remove")).toBe(false);
  await click("Delete");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "remove", id: project.id });
});

test("automatic review keeps private sources and styles out of chat, More and Activity", async () => {
  const { render, more, open, click, learning, host } = await setup();
  render({
    ...base,
    rules: ["question"],
    learned: [{ id: "learned", rule: "question", example: false, titles: ["First essay", "Second essay"] }],
    disabled: ["idea"],
    undo: true,
  });
  const quiet = () => {
    expect(host.textContent).not.toMatch(
      /Learning|Memory|Knowledge|Personal Style|Project Style|Pause Review|Post Drafts|First essay|Second essay|Open with a question|Reading Notes/,
    );
    expect(host.querySelector(".dm-learning, [data-memory-id]")).toBeNull();
  };
  await vi.waitFor(() => expect(learning).toHaveBeenCalledExactlyOnceWith({ bot: "pol", revision: "first", type: "refresh" }));
  quiet();
  more();
  quiet();
  await click("New Project");
  quiet();
  expect(host.querySelectorAll(".dm-share-menu input, .dm-share-menu textarea")).toHaveLength(2);
  expect(host.querySelector(".dm-share-menu")?.textContent).not.toMatch(/Find in Chat|Duplicate Bot/);
  await click("Cancel");
  more();
  open();
  quiet();
  expect(learning).toHaveBeenCalledTimes(1);
});

test("returning to the window checks other devices even with review paused or no local evidence", async () => {
  const { render, learning } = await setup();
  const excluded = { ...base, sources: [{ ...source, included: false }] };
  const paused = { ...base, enabled: false };
  const fresh = { ...base, projects: [], sources: [] };
  for (const view of [excluded, paused, fresh]) {
    learning.mockClear();
    render(view);
    expect(learning).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(learning).toHaveBeenCalledExactlyOnceWith({ type: "refresh", bot: "pol", revision: "first" }));
    render({ ...view, revision: "second" });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(learning).toHaveBeenCalledTimes(2));
    expect(learning).toHaveBeenLastCalledWith({ type: "refresh", bot: "pol", revision: "second" });
  }
  learning.mockClear();
  render(base);
  await vi.waitFor(() => expect(learning).toHaveBeenCalledTimes(1));
  render({ ...base, revision: "second" });
  expect(learning).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(learning).toHaveBeenCalledTimes(2));
  expect(learning).toHaveBeenLastCalledWith({ type: "refresh", bot: "pol", revision: "second" });
  render({ ...base, bot: "other" });
  window.dispatchEvent(new Event("focus"));
  expect(learning).toHaveBeenCalledTimes(2);
});

test("a conflicting background review stays silent and does not block creating projects", async () => {
  const { render, more, click, learning, host } = await setup();
  let release: (() => void) | undefined;
  learning.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { ok: false, error: { code: "conflict", retryable: true, messageKey: "private-error" } };
  });
  render();
  await vi.waitFor(() => expect(release).toBeDefined());
  more();
  await click("New Project");
  release?.();
  await vi.waitFor(() => expect(learning.mock.settledResults[0]?.type).toBe("fulfilled"));
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).not.toMatch(/private-error|Settings changed/);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Project Name");
});

test("the chat menu switches personal projects directly and focuses the correct composer", async () => {
  const { render, host, click, learning, store } = await setup();
  const more = () => host.querySelector<HTMLButtonElement>(".dm-share-pill");
  const menu = () => host.querySelector(".dm-project-list");
  const show = () => flushSync(() => more()?.click());
  const key = (name: string) =>
    flushSync(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })));
  render({ ...base, projects: [] });
  show();
  expect(menu()).toBeNull();
  key("Escape");
  render({ ...base, bot: "other" });
  show();
  expect(menu()).toBeNull();
  key("Escape");
  render();
  flushSync(() => store.actions.setDraft("pol", "Personal note"));
  show();
  expect(menu()?.querySelector('[aria-pressed="true"]')?.textContent).toBe("No Project");
  key("ArrowDown");
  expect(menu()?.contains(document.activeElement)).toBe(true);
  key("Escape");
  expect(document.activeElement).toBe(more());
  expect(menu()).toBeNull();
  show();
  await click(project.title);
  expect(learning).toHaveBeenLastCalledWith({ type: "select", id: project.id, bot: "pol", revision: "first" });
  render({ ...base, current: project.id, revision: "second" });
  const composer = () => host.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  expect(menu()).toBeNull();
  expect(host.querySelector(".dm-learning")).toBeNull();
  expect(composer()?.value).toBe("");
  expect(document.activeElement).toBe(composer());
  show();
  expect(menu()?.querySelector('[aria-pressed="true"]')?.textContent).toBe(project.title);
  await click("No Project");
  expect(learning).toHaveBeenLastCalledWith({ type: "select", bot: "pol", revision: "second" });
  render();
  expect(composer()?.value).toBe("Personal note");
  expect(document.activeElement).toBe(composer());
});

test("Escape backs out of project editing one step at a time and leaves composing text alone", async () => {
  const { render, host, click, more, button, learning } = await setup();
  const pressEscape = (isComposing = false) =>
    flushSync(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing, bubbles: true })));
  const title = () => host.querySelector('[aria-label="Project Name"]');
  render({ ...base, current: project.id });
  more();
  await click("New Project");
  expect(document.activeElement).toBe(title());
  for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    document.activeElement?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(title());
  }
  pressEscape(true);
  expect(title()).not.toBeNull();
  pressEscape();
  expect(title()).toBeNull();
  expect(document.activeElement).toBe(button("New Project"));
  await click("Edit Project");
  expect(document.activeElement).toBe(title());
  await click("Delete Project");
  expect(document.activeElement).toBe(button("Cancel"));
  pressEscape();
  expect(document.activeElement).toBe(title());
  pressEscape();
  expect(document.activeElement).toBe(button("Edit Project"));
  expect(learning.mock.calls.some(([action]) => action.type !== "refresh")).toBe(false);
});

test("pending project changes appear only in More and saves do not double-submit", async () => {
  const { render, host, more, click, change, learning, button } = await setup();
  const view = { ...base, current: project.id, unsent: true, sources: [] };
  render(view);
  expect(host.querySelector(".dm-agent-capsule .unsent")).toBeNull();
  more();
  const status = () => host.querySelector(".dm-share-menu .unsent");
  expect(status()).not.toBeNull();
  render({ ...view, unsent: false });
  expect(status()).toBeNull();
  await click("Edit Project");
  change("Project Name", "Renamed");
  let release: (() => void) | undefined;
  learning.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { ok: true, data: { saved: true } };
  });
  await click("Save");
  expect(button("Save")?.disabled).toBe(true);
  expect(button("Delete Project")?.disabled).toBe(true);
  expect(learning).toHaveBeenCalledExactlyOnceWith({
    type: "edit",
    id: project.id,
    bot: "pol",
    revision: "first",
    title: "Renamed",
    brief: project.brief,
  });
  release?.();
  await vi.waitFor(() => expect(host.querySelector(".dm-share-menu")).toBeNull());
  expect(document.activeElement).toBe(host.querySelector(".dm-share-pill"));
});

test("projects that share a name stay distinguishable in More and the header", async () => {
  const { render, host, more, click, learning } = await setup();
  const title = "P".repeat(80);
  const projects = [
    { ...project, title },
    { ...project, title, id: "another" },
  ];
  const view = { ...base, current: project.id, projects };
  render(view);
  const active = () => host.querySelector(".dm-capsule-project")?.textContent;
  expect(active()).toBe(`1 · ${title}`);
  flushSync(() => host.querySelector<HTMLButtonElement>(".dm-share-pill")?.click());
  await click(`2 · ${title}`);
  expect(learning).toHaveBeenLastCalledWith({ type: "select", id: "another", bot: "pol", revision: "first" });
  render({ ...view, current: "another" });
  expect(active()).toBe(`2 · ${title}`);
  more();
  expect(Array.from(host.querySelectorAll(".dm-project-list bdi"), (entry) => entry.textContent)).toEqual([
    "No Project",
    `1 · ${title}`,
    `2 · ${title}`,
  ]);
});

test("an open editor leaves a remote project edit intact and keeps unsaved text available", async () => {
  const { render, host, more, click, button, change, learning } = await setup();
  const first = { ...base, current: project.id };
  render(first);
  more();
  await click("Edit Project");
  change("Project Name", "My local change");
  render({ ...first, revision: "remote", projects: [{ ...project, title: "Edited elsewhere" }] });
  expect(host.querySelector<HTMLInputElement>('[aria-label="Project Name"]')?.value).toBe("My local change");
  expect(host.querySelector(".dm-share-menu [role=alert]")?.textContent).toContain("Settings changed.");
  expect(button("Save")?.disabled).toBe(true);
  expect(button("Delete Project")?.disabled).toBe(true);
  await click("Cancel");
  expect(host.querySelector('.dm-project-list [aria-pressed="true"]')?.textContent).toBe("Edited elsewhere");
  expect(learning.mock.calls.some(([action]) => action.type !== "refresh")).toBe(false);
});

test("Activity never exposes private facts or controls for learning, knowledge or memory", async () => {
  const { host, render, open, click, button, send } = await setup();
  const fact = {
    id: "obs_abc",
    bot: "pol",
    topic: "Work habits",
    text: "Reviews in the morning.",
    updatedAt: 1,
    tainted: false,
    origin: "agent",
    kind: "profile",
  } as const;
  render(base, { memories: [fact] });
  const hidden = () => {
    expect(host.querySelector("[data-memory-id]")).toBeNull();
    expect(host.textContent).not.toMatch(/Reviews in the morning|Work habits|From chats and tasks|Personal preference/);
    for (const label of ["Learning", "Memory", "Knowledge", "New Project", "Edit Project"]) expect(button(label)).toBeUndefined();
  };
  open();
  hidden();
  await click("Library");
  await click("Activity");
  hidden();
  expect(send).not.toHaveBeenCalled();
});
