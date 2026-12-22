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
import { useTestNames } from "./names.ts";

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
  const guide = vi.fn();
  const learning = vi.fn<NonNullable<DemosModel["learning"]>>().mockResolvedValue({ ok: true, data: { saved: true } });
  const render = (view: LearningView = base, patch: Partial<DemosSnapshot> = {}) =>
    flushSync(() =>
      root.render(
        <DemosPage
          {...standardKit()}
          useNames={useTestNames}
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
          saveMemory={send}
          deleteMemory={send}
          runAction={send}
          adopt={send}
          stop={send}
          remove={send}
          learning={learning}
          guideChannel={guide}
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
  const more = () => {
    const back = host.querySelector<HTMLButtonElement>(".dm-manage-cover button");
    if (back) return flushSync(() => back.click());
    if (!host.querySelector(".dm-drawer")) open();
    flushSync(() => host.querySelector<HTMLButtonElement>(".dm-bot-settings")?.click());
  };
  return { snap, host, render, click, change, open, more, button, learning, store, send, guide };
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
      /Learning|Memory|Personal Style|Project Style|Pause Review|Post Drafts|First essay|Second essay|Open with a question|Reading Notes/,
    );
    expect(host.querySelector(".dm-learning, [data-memory-id]")).toBeNull();
  };
  await vi.waitFor(() => expect(learning).toHaveBeenCalledExactlyOnceWith({ bot: "pol", revision: "first", type: "refresh" }));
  quiet();
  more();
  quiet();
  await click("New Project");
  quiet();
  expect(host.querySelectorAll(".dm-project-form input, .dm-project-form textarea")).toHaveLength(2);
  expect(host.querySelector(".dm-manage-view")?.textContent).not.toMatch(/Find in Chat|Duplicate Bot/);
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

test("the Settings page switches personal projects directly and focuses the correct composer", async () => {
  const { render, host, click, learning, store, more: show } = await setup();
  const menu = () => host.querySelector(".dm-project-list");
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
  expect(document.activeElement).toBe(host.querySelector(".dm-bot-settings"));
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

test("pending project changes appear only in Settings and saves do not double-submit", async () => {
  const { render, host, more, click, change, learning, button } = await setup();
  const view = { ...base, current: project.id, unsent: true, sources: [] };
  render(view);
  expect(host.querySelector(".dm-agent-capsule .unsent")).toBeNull();
  more();
  const status = () => host.querySelector(".dm-manage-view .unsent");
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
  await vi.waitFor(() => expect(host.querySelector(".dm-manage-view")).toBeNull());
  expect(document.activeElement).toBe(host.querySelector(".dm-bot-settings"));
});

test("projects that share a name stay distinguishable in Settings and the header", async () => {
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
  more();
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
  expect(host.querySelector(".dm-manage-view [role=alert]")?.textContent).toContain("Settings changed.");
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

test("The details gear opens Settings and only an explicit Knowledge visit reveals the private Bot’s writing preferences", async () => {
  const { host, render, more, click, button, learning } = await setup();
  const privateView: LearningView = {
    ...base,
    rules: ["question"],
    sources: [source, { ...source, title: "Private exclusion", job: "excluded", included: false }],
  };
  render(privateView);
  more();
  expect(host.querySelector(".dm-share-menu")).toBeNull();
  expect(host.querySelector(".dm-shell > .dm-manage-view")).not.toBeNull();
  expect(button("Settings")?.getAttribute("aria-pressed")).toBe("true");
  expect(button("Edit Bot avatar")).toBeDefined();
  expect(button("Connect Apps")).toBeDefined();
  expect(host.textContent).not.toContain("Reading Notes");
  await click("Knowledge");
  expect(host.textContent).toContain("Reading Notes");
  expect(host.textContent).not.toContain("Private exclusion");
  const choice = host.querySelector<HTMLInputElement>('.dm-bot-knowledge input[type="checkbox"]');
  expect(choice?.checked).toBe(true);
  flushSync(() => choice?.click());
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "disable", rule: "question" });
  render({ ...privateView, bot: "other" });
  expect(button("Knowledge")).toBeUndefined();
  expect(host.textContent).not.toContain("Reading Notes");
});

test("Settings keeps one directory link, no app controls, and preserves the project and scroll position", async () => {
  const { host, render, open, more, guide, click, button } = await setup();
  render();
  open();
  expect(host.querySelector(".dm-drawer-top button:first-child")?.getAttribute("aria-label")).toBe("Settings");
  more();
  const management = host.querySelector(".dm-manage-view") as HTMLElement;
  const group = management.querySelector(".dm-manage-connectors") as HTMLElement;
  expect(group.querySelector("h2")?.textContent).toBe("Bot Connectors");
  expect(group.querySelectorAll("button")).toHaveLength(1);
  const trigger = group.querySelector("button");
  expect(trigger?.textContent).toBe("Connect Apps");
  expect(group.querySelector("p")?.textContent).toBe("This Bot also uses your own connectors.");
  expect(group.querySelector("p svg")).not.toBeNull();
  expect(group.querySelector("p button, p a")).toBeNull();
  expect(management.querySelector('[role="switch"], input, textarea, .dm-plugin-toggle, [data-im-platform]')).toBeNull();
  expect(management.textContent).not.toMatch(/Telegram|App Permissions|Web Search/);
  expect(host.querySelector(".dm-manage-more")?.hasAttribute("open")).toBe(false);
  expect(button("New Project")).toBeDefined();
  expect(host.querySelector(".dm-share-menu")).toBeNull();
  await click("Edit");
  expect(host.querySelector(".dm-creator-sheet .dm-seg-bar, .dm-creator-sheet .dm-bot-connectors-box")).toBeNull();
  expect(host.querySelector(".dm-creator-sheet textarea")).not.toBeNull();
  flushSync(() => host.querySelector<HTMLButtonElement>(".dm-modal-backdrop .dm-backdrop-close")?.click());
  management.scrollTop = 87;
  const scrollTop = management.scrollTop;
  flushSync(() => trigger?.click());
  const directory = host.querySelector(".dm-connectors-sheet");
  expect(directory).not.toBeNull();
  expect(directory?.querySelector('input:not([type="search"]), textarea, select')).toBeNull();
  expect(directory?.querySelector('input[type="search"]')).not.toBeNull();
  expect(directory?.textContent).not.toMatch(/MCP|Auto-Ready|Cloud Computer/);
  expect(guide).not.toHaveBeenCalled();
  flushSync(() => directory?.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click());
  expect(host.querySelector(".dm-manage-view")).toBe(management);
  expect(management.scrollTop).toBe(scrollTop);
  expect(document.activeElement).toBe(trigger);
  expect(host.querySelector(".dm-manage-tabs button")?.getAttribute("aria-pressed")).toBe("true");
  await click("New Project");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Project Name");
});

test("the Bot title opens details, the left gear opens Settings and Back preserves the Library tab and focus", async () => {
  const { host, open, render, click } = await setup();
  render();
  expect(host.querySelector(".dm-mast .dm-share-pill, .dm-mast .dm-bot-settings")).toBeNull();
  expect(host.querySelector(".dm-mast .dm-roster-toggle")?.getAttribute("aria-label")).toBe("All Bots");
  const title = host.querySelector(".dm-agent-capsule");
  open();
  const gear = host.querySelector<HTMLButtonElement>(".dm-drawer-top button:first-child");
  const close = host.querySelector<HTMLButtonElement>(".dm-drawer-top button:last-child");
  expect(gear?.getAttribute("aria-label")).toBe("Settings");
  expect(close?.getAttribute("aria-label")).toBe("Close");
  await click("Library");
  const tab = host.querySelector(".dm-drawer .dm-seg-btn[aria-pressed=true]");
  expect(tab?.textContent).toBe("Library");
  flushSync(() => gear?.click());
  expect(host.querySelector(".dm-manage-view")).not.toBeNull();
  expect(host.querySelector(".dm-drawer-scrim")).toBeNull();
  expect(document.activeElement).toBe(host.querySelector(".dm-manage-cover button"));
  flushSync(() => host.querySelector<HTMLButtonElement>(".dm-manage-cover button")?.click());
  expect(host.querySelector(".dm-drawer .dm-seg-btn[aria-pressed=true]")).toBe(tab);
  expect(document.activeElement).toBe(gear);
  const pressEscape = () =>
    flushSync(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  flushSync(() => gear?.click());
  pressEscape();
  expect(document.activeElement).toBe(gear);
  expect(host.querySelector(".dm-manage-view")).toBeNull();
  pressEscape();
  expect(host.querySelector(".dm-drawer")).toBeNull();
  expect(document.activeElement).toBe(title);
  open();
  flushSync(() => host.querySelector<HTMLButtonElement>(".dm-drawer-top button:last-child")?.click());
  expect(host.querySelector(".dm-drawer")).toBeNull();
  expect(document.activeElement).toBe(title);
  open();
  flushSync(() => host.querySelector<HTMLButtonElement>(".dm-roster-toggle")?.click());
  expect(host.querySelector(".dm-drawer, .dm-manage-view")).toBeNull();
  const roster = host.querySelector('[role="dialog"][aria-label="All Bots"]');
  expect(roster).not.toBeNull();
  expect(document.activeElement).toBe(roster?.querySelector('input[type="search"]'));
  pressEscape();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test("a routine suggestion only prepares the current project draft, once, and can be hidden for this Bot", async () => {
  const { host, open, render, click, store, send, snap, button } = await setup();
  render({ ...base, current: project.id });
  const owner = JSON.stringify(["pol", project.id]);
  const original = "Discuss the workshop";
  flushSync(() => {
    store.actions.setDraft("pol", "Another draft");
    store.actions.setDraft(owner, original);
  });
  open();
  expect(host.querySelector(".dm-routine-suggestion")?.textContent).toContain("Suggestions");
  expect(host.querySelector(".dm-drawer")?.textContent).not.toMatch(/No activity yet|No task selected/);
  await click("Create Routine");
  const input = host.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  expect(input?.value).toBe(`${original}\n\nHelp me set up a routine. Ask what it should do and when it should run.`);
  const expected = input?.value;
  expect(document.activeElement).toBe(input);
  expect(input?.selectionStart).toBe(expected?.length);
  expect(host.querySelector(".dm-drawer")).toBeNull();
  open();
  await click("Create Routine");
  expect(input?.value).toBe(expected);
  expect(send).not.toHaveBeenCalled();
  open();
  await click("Hide");
  expect(button("Create Routine")).toBeUndefined();
  open();
  render();
  expect(host.querySelector<HTMLTextAreaElement>(".dm-capsule-input")?.value).toBe("Another draft");
  open();
  expect(button("Create Routine")).toBeUndefined();
  render({ ...base, bot: "other" }, { activeBot: { ...snap.activeBot, scope: "self", id: "other" } });
  if (!host.querySelector(".dm-drawer")) open();
  expect(button("Create Routine")).toBeDefined();
});
test("a real routine replaces the suggestion and an assistant outside the personal scope never offers it", async () => {
  const { host, open, render, snap } = await setup();
  render(base, {
    routines: [
      {
        id: "weekly",
        bot: "pol",
        owner: snap.me,
        role: "general",
        triggerKind: "schedule",
        createdAt: 1,
        enabled: true,
        name: "Weekly review",
        schedule: "daily:08:00",
        prompt: "Review",
        updatedAt: 2,
      },
    ],
  });
  open();
  expect(host.querySelector('[data-routine-id="weekly"]')?.textContent).toContain("Weekly review");
  expect(host.querySelector(".dm-routine-suggestion")).toBeNull();
  render(base, { activeBot: { ...snap.activeBot, id: "pol", scope: "city" } });
  expect(host.querySelector(".dm-routine-suggestion")).toBeNull();
});
