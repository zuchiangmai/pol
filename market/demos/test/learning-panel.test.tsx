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
  const refreshMemories = vi.fn();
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
          useMaterials={hookOf(new Map())}
          renderSlot={() => null}
          t={(key) => key}
          configure={send}
          saveBot={send}
          gardenDraft={send}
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
          refreshMemories={refreshMemories}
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
    Array.from(host.querySelector(".dm-learning")?.querySelectorAll("button") ?? [])
      .concat(Array.from(host.querySelectorAll("button")))
      .find((b) => b.textContent === text || b.getAttribute("aria-label") === text);
  const click = async (text: string) => {
    await vi.waitFor(() => expect(button(text)?.disabled, text).toBe(false));
    flushSync(() => button(text)?.click());
  };
  const change = (label: string, value: string) => {
    const field = host.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[aria-label="${label}"]`);
    if (!field) throw new Error(label);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, value);
    flushSync(() => field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })));
  };
  const open = () => flushSync(() => host.querySelector<HTMLButtonElement>(".dm-agent-capsule")?.click());
  return { snap, host, render, click, change, open, button, learning, store, send, refreshMemories };
}

test("only the current personal Bot can learn, and each project keeps its own unsent work", async () => {
  const { snap, host, render, open, click, button, store, change, learning } = await setup();
  render({ ...base, bot: "another", current: project.id });
  open();
  expect(button("Learning")).toBeUndefined();
  expect(host.textContent).not.toContain(project.title);
  render({ ...base, current: project.id }, { activeBot: { ...snap.activeBot, id: "pol", scope: "city" } });
  expect(button("Learning")).toBeUndefined();
  expect(host.textContent).not.toContain(project.title);
  render();
  flushSync(() => {
    store.actions.setDraft("pol", "Personal message");
    store.actions.addAttachments("pol", [{ name: "notes.txt", mime: "text/plain", text: "notes" }]);
    store.actions.setReplyQuote("pol", "Personal reply");
  });
  await click("Learning");
  expect(learning).toHaveBeenCalledWith({ bot: "pol", revision: "first", type: "refresh" });
  await vi.waitFor(() => expect(button("New Project")?.disabled).toBe(false));
  change("Project", project.id);
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "select", id: project.id });
  render({ ...base, current: project.id });
  expect(host.querySelector(".dm-agent-capsule")?.textContent).toContain(project.title);
  const composer = () => host.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  expect(composer()?.value).toBe("");
  expect(host.textContent).not.toMatch(/notes.txt|Personal reply/);
  open();
  open();
  await vi.waitFor(() => expect(button("Edit Project")?.disabled).toBe(false));
  change("Project", "");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "select" });
  render();
  expect(composer()?.value).toBe("Personal message");
  expect(host.textContent).toContain("notes.txt");
  expect(host.textContent).toContain("Personal reply");
});

test("project edits require a name, preserve a conflicting change and confirm removal", async () => {
  const { render, open, click, button, change, learning, host } = await setup();
  render();
  open();
  await click("Learning");
  await click("New Project");
  expect(button("Create")?.disabled).toBe(true);
  change("Project Name", "  Reading Club  ");
  change("Description (Optional)", " Share notes ");
  await click("Create");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "create", title: project.title, brief: project.brief });
  render({ ...base, current: project.id, revision: "second" });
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

test("reviews are automatic, can be paused for this Bot and allow individual exclusions", async () => {
  const { render, open, click, button, learning, host } = await setup();
  render({ ...base, projects: [] });
  await vi.waitFor(() => expect(learning).toHaveBeenCalledExactlyOnceWith({ bot: "pol", revision: "first", type: "refresh" }));
  open();
  await click("Learning");
  expect(host.querySelector(".dm-learning select")).toBeNull();
  expect(button("New Project")).toBeDefined();
  expect(host.querySelector(".dm-learning details")).toBeNull();
  expect(button("Post Drafts")?.getAttribute("aria-expanded")).toBe("false");
  await click("Post Drafts");
  expect(button("Post Drafts")?.getAttribute("aria-expanded")).toBe("true");
  const control = button("Pause Review");
  expect(control?.closest("details")).toBeNull();
  expect(control?.getAttribute("aria-checked")).toBe("false");
  expect(host.querySelector(".dm-source-title")?.textContent).toBe(source.title);
  await click("Pause Review");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "review", enabled: false });
  render({ ...base, enabled: false });
  expect(control?.getAttribute("aria-checked")).toBe("true");
  await click("Pause Review");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "review", enabled: true });
  render({ ...base, sources: [{ ...source, included: false }] });
  expect(host.querySelector(".dm-source-title")?.textContent).toContain("Excluded");
  await click("Restore");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "include", job: source.job });
});

test("project styles can be inspected and adjusted only in the drawer, without a badge", async () => {
  const { render, open, click, button, learning, host } = await setup();
  const view = { ...base, revision: "second", current: project.id, sources: [{ ...source, included: false }] };
  render(view);
  open();
  await click("Learning");
  expect(button("Learning")?.querySelector(".dm-learning-dot")).toBeNull();
  expect(button("Link Draft")).toBeUndefined();
  await click("Post Drafts");
  expect(button("Set Example")).toBeUndefined();
  await click("Link Draft");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "link", job: source.job });
  const linked = { ...source, linked: true };
  render({ ...view, sources: [linked] });
  expect(host.querySelector(".dm-source-title")?.textContent).toBe(source.title);
  for (const [text, type] of [
    ["Unlink Draft", "unlink"],
    ["Set Example", "example"],
  ] as const) {
    await click(text);
    expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type, job: source.job });
  }
  render({
    ...view,
    sources: [{ ...linked, example: true }],
    learned: [{ id: "learn", rule: "question", example: false, titles: ["First essay", "Second essay"] }],
    rules: ["question"],
  });
  expect(button("Learning")?.querySelector(".dm-learning-dot")).toBeNull();
  expect(host.querySelector(".dm-learning-titles")?.textContent).toContain("First essay");
  expect(host.querySelector(".dm-learning-titles")?.textContent).toContain("Second essay");
  expect(host.querySelector(".dm-learning")?.textContent).not.toMatch(/Should I|Try Once|Remember|No Thanks|Details/);
  await click("Edit Project Style");
  await click("Enable");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "enable", rule: "example" });
  await click("Done");
  await click("Exclude");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "exclude", job: source.job });
  render({ ...view, disabled: ["question"], rules: ["quotes"], undo: true });
  await click("Restore");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "restore", rule: "question" });
  await click("Disable");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "disable", rule: "quotes" });
  await click("Undo");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "undo" });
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

test("a stale refresh stays quiet and a missing source can be excluded without exposing its job", async () => {
  const { render, open, click, learning, host } = await setup();
  let release: (() => void) | undefined;
  learning.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { ok: false, error: { code: "conflict", retryable: true, messageKey: "private-error" } };
  });
  render({ ...base, sources: [{ ...source, title: source.job, available: false, included: true }] });
  open();
  await click("Learning");
  await vi.waitFor(() => expect(host.querySelector(".dm-learning")?.getAttribute("aria-busy")).toBe("true"));
  release?.();
  await vi.waitFor(() => expect(host.querySelector(".dm-learning")?.getAttribute("aria-busy")).toBe("false"));
  await click("Post Drafts");
  const panel = host.querySelector(".dm-learning");
  expect(panel?.querySelector('[role="alert"]')).toBeNull();
  expect(panel?.textContent).not.toContain(source.job);
  expect(panel?.textContent).toContain("Unavailable");
  await click("Exclude");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "exclude", job: source.job });
});

test("a learned style leaves the chat alone and does not open the drawer", async () => {
  const { render, host, open, click } = await setup();
  render({
    ...base,
    rules: ["question"],
    learned: [{ id: "learned", rule: "question", example: false, titles: ["First essay", "Second essay"] }],
  });
  expect(host.querySelector(".dm-learning")).toBeNull();
  expect(host.textContent).not.toMatch(/Should I|First essay|Second essay|Try Once|Remember|No Thanks|Open with a question/);
  open();
  expect(host.querySelector(".dm-learning-dot")).toBeNull();
  await click("Learning");
  expect(host.querySelector(".dm-learning")?.textContent).toContain("Open with a question.");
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
  const { render, host, click, open, button, learning } = await setup();
  const pressEscape = (isComposing = false) =>
    flushSync(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing, bubbles: true })));
  const title = () => host.querySelector('[aria-label="Project Name"]');
  render({ ...base, current: project.id });
  open();
  await click("New Project");
  expect(document.activeElement).toBe(title());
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

test("pending changes stay in Learning and a first writing style is editable before review", async () => {
  const { render, host, open, click, learning } = await setup();
  const view = { ...base, unsent: true, projects: [], sources: [] };
  render(view);
  expect(host.querySelector(".dm-agent-capsule .unsent")).toBeNull();
  open();
  await click("Learning");
  const status = () => host.querySelector(".dm-learning .unsent");
  expect(status()).not.toBeNull();
  await click("Edit Personal Style");
  await click("Enable");
  expect(learning).toHaveBeenLastCalledWith({ type: "enable", bot: "pol", revision: "first", rule: "question" });
  render({ ...view, unsent: false });
  expect(status()).toBeNull();
});

test("projects that share a name stay distinguishable across the menu, header and learning drawer", async () => {
  const { render, host, open, click, learning } = await setup();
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
  open();
  expect(Array.from(host.querySelectorAll(".dm-learning option"), (entry) => entry.textContent)).toEqual([
    "No Project",
    `1 · ${title}`,
    `2 · ${title}`,
  ]);
});

test("an open editor leaves a remote project edit intact and keeps unsaved text available", async () => {
  const { render, host, open, click, button, change, learning } = await setup();
  const first = { ...base, current: project.id };
  render(first);
  open();
  await click("Edit Project");
  change("Project Name", "My local change");
  render({ ...first, revision: "remote", projects: [{ ...project, title: "Edited elsewhere" }] });
  expect(host.querySelector<HTMLInputElement>('[aria-label="Project Name"]')?.value).toBe("My local change");
  expect(host.querySelector(".dm-learning [role=alert]")?.textContent).toContain("Settings changed.");
  expect(button("Save")?.disabled).toBe(true);
  expect(button("Delete Project")?.disabled).toBe(true);
  await click("Cancel");
  const picker = host.querySelector<HTMLSelectElement>(".dm-learning select");
  expect(picker?.value).toBe(project.id);
  expect(picker?.options[picker.selectedIndex]?.textContent).toBe("Edited elsewhere");
  expect(learning.mock.calls.some(([action]) => action.type !== "refresh")).toBe(false);
});

test("shows the source in Activity, edits a learned fact in place, and refreshes on each visit", async () => {
  const { host, render, open, click, button, change, refreshMemories, send } = await setup();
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
  expect(refreshMemories).not.toHaveBeenCalled();
  open();
  await vi.waitFor(() => expect(refreshMemories).toHaveBeenCalledWith({ bot: "pol" }));
  const row = () => host.querySelector("[data-memory-id]");
  expect(row()?.textContent).toContain("Work habits");
  expect(row()?.textContent).toContain("From chats and tasks");
  expect(row()?.textContent).not.toContain("Personal preference");
  await click("Edit");
  expect(row()?.querySelector("textarea")?.maxLength).toBe(240);
  change("Work habits", "Different");
  await click("Cancel");
  expect(row()?.textContent).toContain(fact.text);
  await click("Edit");
  expect(row()?.querySelector("textarea")?.value).toBe(fact.text);
  change("Work habits", "   ");
  expect(button("Save")?.disabled).toBe(true);
  change("Work habits", "Reviews in the evening.");
  send.mockResolvedValueOnce({ ok: false, error: { messageKey: "Offline" } });
  await click("Save");
  await vi.waitFor(() => expect(button("Save")?.disabled).toBe(false));
  expect(row()?.querySelector("textarea")?.value).toBe("Reviews in the evening.");
  send.mockResolvedValueOnce({ ok: true });
  await click("Save");
  expect(send).toHaveBeenLastCalledWith({ bot: "pol", id: fact.id, text: "Reviews in the evening." });
  render(base, { memories: [{ ...fact, origin: "owner", text: "Reviews in the evening.", updatedAt: 2 }] });
  expect(row()?.textContent).toContain("Edited by you");
  await click("Library");
  await click("Activity");
  expect(refreshMemories).toHaveBeenCalledTimes(2);
});
