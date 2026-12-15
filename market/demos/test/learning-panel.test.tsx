// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { hookOf, standardKit } from "@pol/ui/testing";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { onChatFind } from "../src/client/find-shortcut.ts";
import { WritingQuestion } from "../src/client/learning-panel.tsx";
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
  suggestions: [],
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
  const question = (view: LearningView) =>
    flushSync(() => root.render(<WritingQuestion view={view} change={learning} disabled={false} t={(key) => key} />));
  return { snap, host, render, click, change, open, button, learning, store, question };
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
  const drafts = button("Refresh")?.closest("details");
  expect(drafts?.open).toBe(false);
  drafts?.querySelector("summary")?.click();
  const control = button("Pause Review");
  const info = control?.closest("details");
  expect(info?.open).toBe(false);
  expect(info?.parentElement?.lastElementChild).toBe(info);
  expect(control?.getAttribute("aria-checked")).toBe("false");
  expect(info?.textContent).toContain("this device");
  expect(info?.textContent).toContain("two drafts");
  expect(info?.textContent).toContain("your approval");
  expect(host.querySelector(".dm-learning-source summary")?.textContent).toBe(source.title);
  info?.querySelector("summary")?.click();
  await click("Pause Review");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "review", enabled: false });
  render({ ...base, enabled: false });
  expect(control?.getAttribute("aria-checked")).toBe("true");
  await click("Pause Review");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "review", enabled: true });
  render({ ...base, sources: [{ ...source, included: false }] });
  expect(host.querySelector(".dm-learning-source summary")?.textContent).toContain("Excluded");
  host.querySelector<HTMLElement>(".dm-learning-source summary")?.click();
  await click("Restore");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "include", job: source.job });
});

test("a single link includes a draft in project review and the Learning tab flags suggestions", async () => {
  const { render, open, click, button, learning, host } = await setup();
  const view = { ...base, revision: "second", current: project.id, sources: [{ ...source, included: false }] };
  render(view);
  open();
  expect(button("Pause Review")?.closest("details")?.textContent).toContain("this project");
  expect(button("Learning")?.querySelector(".dm-learning-dot")).toBeNull();
  expect(button("Link Draft")?.closest("details")?.open).toBe(false);
  host.querySelector<HTMLElement>(".dm-learning-drafts > summary")?.click();
  expect(button("Set Example")).toBeUndefined();
  await click("Link Draft");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "link", job: source.job });
  const linked = { ...source, linked: true };
  render({ ...view, sources: [linked] });
  expect(host.querySelector(".dm-learning-source summary")?.textContent).toBe(source.title);
  host.querySelector<HTMLElement>(".dm-learning-source summary")?.click();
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
    suggestions: [{ id: "learn", rule: "question", example: false, titles: ["First essay", "Second essay"] }],
  });
  expect(button("Learning")?.querySelector(".dm-learning-dot")).not.toBeNull();
  expect(host.textContent).toContain("First essay");
  expect(host.textContent).toContain("Second essay");
  expect(host.textContent).toContain("Should I open this project’s recaps with a question?");
  expect(host.querySelector(".dm-learning .dm-writing-details")?.textContent).toContain("First essay");
  expect(button("Try Once")?.closest("details")?.open).toBe(false);
  host.querySelector<HTMLElement>(".dm-learning .dm-writing-details > summary")?.click();
  for (const [text, type] of [
    ["Try Once", "try"],
    ["Remember", "accept"],
    ["No Thanks", "dismiss"],
  ] as const) {
    await click(text);
    expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type, id: "learn" });
  }
  await click("Exclude");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "exclude", job: source.job });
  render({ ...view, rules: ["quotes"], trial: "idea", undo: true });
  expect(button("Learning")?.querySelector(".dm-learning-dot")).toBeNull();
  await click("Cancel Trial");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "cancel-trial" });
  await click("Disable");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "disable", rule: "quotes" });
  await click("Undo");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "second", type: "undo" });
});

test("automatic review skips excluded drafts and rechecks on return with the latest revision", async () => {
  const { render, learning } = await setup();
  render({ ...base, sources: [{ ...source, included: false }] });
  window.dispatchEvent(new Event("focus"));
  expect(learning).not.toHaveBeenCalled();
  const selected = { ...base, enabled: false };
  render(selected);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(learning).not.toHaveBeenCalled();
  render({ ...selected, enabled: true });
  await vi.waitFor(() => expect(learning).toHaveBeenCalledTimes(1));
  render({ ...selected, enabled: true, revision: "second" });
  expect(learning).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(learning).toHaveBeenCalledTimes(2));
  expect(learning).toHaveBeenLastCalledWith({ type: "refresh", bot: "pol", revision: "second" });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(learning).toHaveBeenCalledTimes(3));
  render(selected);
  window.dispatchEvent(new Event("focus"));
  expect(learning).toHaveBeenCalledTimes(3);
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
  const panel = host.querySelector(".dm-learning");
  expect(panel?.querySelector('[role="alert"]')).toBeNull();
  expect(panel?.textContent).not.toContain(source.job);
  expect(panel?.textContent).toContain("Unavailable");
  await click("Exclude");
  expect(learning).toHaveBeenLastCalledWith({ bot: "pol", revision: "first", type: "exclude", job: source.job });
});

test.each([
  ["Remember", "accept"],
  ["No Thanks", "dismiss"],
  ["Try Once", "try"],
] as const)("the chat asks once and stops after %s", async (label, type) => {
  const { question, learning, host, click } = await setup();
  const view: LearningView = {
    ...base,
    trial: "idea",
    suggestions: [
      { id: "trial", rule: "idea", titles: ["Trial"], example: true },
      { id: "first", rule: "question", titles: ["Notes"], example: true },
      { id: "next", rule: "quotes", titles: ["Article"], example: true },
    ],
  };
  question(view);
  expect(host.textContent).toContain("Should I open future event recaps with a question?");
  expect(host.textContent).not.toMatch(/Article|Trial/);
  const details = host.querySelector("details");
  expect(details?.open).toBe(false);
  expect(details?.textContent).toContain("Notes");
  expect([...host.querySelectorAll("button")].filter((b) => !b.closest("details")).map((b) => b.textContent)).toEqual([
    "Remember",
    "No Thanks",
  ]);
  if (type === "try") details?.querySelector("summary")?.click();
  await click(label);
  expect(learning).toHaveBeenCalledExactlyOnceWith({ bot: "pol", revision: "first", type, id: "first" });
  await vi.waitFor(() => expect(host.textContent).toBe(""));
  question({ ...view, suggestions: view.suggestions.slice(2), revision: "second" });
  expect(host.textContent).toBe("");
});
