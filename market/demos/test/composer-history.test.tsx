// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { hookOf, standardKit } from "@pol/ui/testing";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { projectChat } from "../src/chat.ts";
import { HomeComposer } from "../src/client/composer.tsx";
import { onChatFind } from "../src/client/find-shortcut.ts";
import { DemosPage } from "../src/client/page.tsx";
import { demosUiStore, draftFor } from "../src/client/store.ts";
import * as demos from "../src/index.ts";
import type { DemosModel, DemosTaskDetail } from "../src/model.ts";
import { mergeRemoteTaskSnapshot } from "../src/remote.ts";
import { useTestNames } from "./names.ts";

test("ArrowUp recalls only the current Bot’s last visible request as an editable draft", async () => {
  const device = start(demos, { me: "did:zu:writer", city: "did:zu:city", roles: ["coordinator"] });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await device.settle();
    const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
    const { actions, getSnapshot } = demosUiStore().create();
    const { id } = snap.activeBot;
    const send = vi.fn();
    const task = mergeRemoteTaskSnapshot({
      jobId: "daily",
      cityDid: "did:zu:city",
      now: 100,
      appendEvents: false,
      remote: {
        bot: id,
        state: "done",
        steps: 2,
        tokens: 100,
        events: [
          { seq: 1, kind: "user", at: 10, data: JSON.stringify({ text: "First" }) },
          { seq: 2, kind: "steer", at: 20, data: JSON.stringify({ text: "Last\nrequest" }) },
          { seq: 3, kind: "user", at: 30, data: JSON.stringify({ text: "Resume", resumeSeq: 2 }) },
          { seq: 4, kind: "assistant", at: 40, data: JSON.stringify({ text: "Answer" }) },
        ],
      },
    });
    const draft = () => draftFor(getSnapshot(), id);
    const render = (active: DemosTaskDetail = task) => {
      flushSync(() =>
        root.render(
          <HomeComposer
            attachmentInput={{ takeFiles: send, onPaste: send }}
            snap={snap}
            activeForCurrentBot={active}
            rows={projectChat(active, []).rows}
            ui={{ ...getSnapshot(), ...draft() }}
            skipQuestion={false}
            uiActions={actions}
            configure={send}
            dispatch={send}
            answer={send}
            steer={send}
            resume={send}
            stop={send}
            toast={send}
            t={(key) => key}
          />,
        ),
      );
      const input = box.querySelector("textarea");
      if (!input) throw new Error("Missing composer");
      return input;
    };
    const input = render();
    const key = (init: KeyboardEventInit = {}) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true, ...init }));
    for (const init of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { key: "Process" }]) {
      expect(key(init)).toBe(true);
    }
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(key()).toBe(true);
    expect(key({ key: "Enter" })).toBe(true);
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    render({ ...task, state: "waiting_approval" });
    expect(key()).toBe(true);
    render({ ...task, bot: "another" });
    expect(key()).toBe(true);
    actions.addAttachments(id, [{ name: "note.txt", mime: "text/plain", text: "note" }]);
    render();
    expect(key()).toBe(true);
    actions.removeAttachment(id, "note.txt");
    actions.setReplyQuote(id, "Keep the quote");
    render();
    expect(key()).toBe(true);
    actions.setReplyQuote(id, "");
    expect(draft().draft).toBe("");
    render();
    expect(key()).toBe(false);
    expect(render().value).toBe("Last\nrequest");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "Edited");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    render();
    expect(key()).toBe(true);
    expect(draft().draft).toBe("Edited");
    expect(draftFor(getSnapshot(), "another").draft).toBe("");
    expect(send).not.toHaveBeenCalled();
  } finally {
    root.unmount();
    box.remove();
    device.dispose();
  }
});

test("one visible draft follows the reader out of the drawer and clears after a successful reply", async () => {
  const device = start(demos, { me: "did:zu:writer", city: "did:zu:city", roles: ["coordinator"] });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await device.settle();
    const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
    const { actions, getSnapshot } = demosUiStore().create();
    const { id } = snap.activeBot;
    actions.syncDraftBot(id);
    const send = vi.fn().mockResolvedValue({ ok: true, data: {} });
    const task = mergeRemoteTaskSnapshot({
      jobId: "daily",
      cityDid: "did:zu:city",
      now: 100,
      appendEvents: false,
      remote: {
        bot: id,
        state: "done",
        steps: 1,
        tokens: 10,
        events: [{ seq: 1, kind: "user", at: 1, data: JSON.stringify({ text: "Prepare both", inChat: true }) }],
        deliverables: ["article", "source"].map((id) => ({ id, kind: "post_article", title: id, summary: "", body: "{}", createdAt: 1 })),
      },
    });
    const render = (active = task, skip = false) => {
      flushSync(() =>
        root.render(
          <HomeComposer
            attachmentInput={{ takeFiles: send, onPaste: send }}
            snap={{ ...snap, mode: "agent", busy: false }}
            activeForCurrentBot={active}
            rows={projectChat(active, []).rows}
            ui={{ ...getSnapshot(), ...draftFor(getSnapshot(), id) }}
            skipQuestion={skip}
            uiActions={actions}
            configure={send}
            dispatch={send}
            answer={send}
            steer={send}
            resume={send}
            stop={send}
            toast={send}
            t={(key) => key}
          />,
        ),
      );
      return box.querySelector("blockquote")?.textContent;
    };
    const ref = { job: task.job, deliverableId: "article" };
    actions.openCanvas({ ...ref, deliverableId: "source" });
    expect(render()).toBe("source");
    actions.openCanvas(ref);
    actions.setDrawerOpen(false);
    expect(render()).toBe("article");
    expect(render({ ...task, state: "waiting_approval" })).toBeUndefined();
    expect(render({ ...task, bot: "other" })).toBeUndefined();
    expect(render()).toBe("article");
    box.querySelector<HTMLButtonElement>('[aria-label="Remove Draft Reference"]')?.click();
    expect(render()).toBeUndefined();
    actions.openCanvas(ref);
    actions.setDraft(id, "这篇不要学");
    actions.addAttachments(id, [{ name: "private.txt", mime: "text/plain", text: "Private note" }]);
    render();
    box.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith("Send the writing request on its own.", true));
    expect(draftFor(getSnapshot(), id).attachments.map((file) => file.name)).toEqual(["private.txt"]);
    expect(draftFor(getSnapshot(), id).draft).toBe("这篇不要学");
    expect(getSnapshot().draftRef).toEqual(ref);
    actions.removeAttachment(id, "private.txt");
    send.mockClear();
    render();
    box.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith("Open one Post draft or use its exact title.", true));
    expect(getSnapshot().draftRef).toEqual(ref);
    expect(draftFor(getSnapshot(), id).draft).toBe("这篇不要学");
    send.mockClear();
    actions.setDraft(id, "Make it shorter.");
    render();
    box.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(getSnapshot().draftRef).toBeNull());
    expect(send).toHaveBeenCalledExactlyOnceWith({ job: task.job, text: "Make it shorter.", draftRef: ref });
    expect(render()).toBeUndefined();
    send.mockClear();
    const file = { name: "slides.txt", mime: "text/plain", text: "Chapter 1" };
    actions.addAttachments(id, [file]);
    render(
      {
        ...task,
        state: "waiting_approval",
        pending: { tool: "ask_owner", callId: "inputs-test", input: JSON.stringify({ waitForFiles: [file.name] }) },
      },
      true,
    );
    box.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledExactlyOnceWith({ job: task.job, text: "Review the attachment.", attachments: [file] }),
    );
    actions.openCanvas(ref);
    actions.syncDraftBot("another");
    expect(getSnapshot().draftRef).toBeNull();
  } finally {
    root.unmount();
    box.remove();
    device.dispose();
  }
});

test("Find stays inside the visible Bot chat, holds a match through updates and preserves the draft", async () => {
  const device = start(demos, { me: "did:zu:writer", city: "did:zu:city", roles: ["coordinator"] });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const key = (target: EventTarget, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    flushSync(() => target.dispatchEvent(event));
    return event.defaultPrevented;
  };
  try {
    await device.settle();
    const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
    const store = demosUiStore().create();
    const { id } = snap.activeBot;
    const send = vi.fn();
    const task = (job: string, at: number, text: string, answer: string) =>
      mergeRemoteTaskSnapshot({
        jobId: job,
        cityDid: "did:zu:city",
        now: at,
        appendEvents: false,
        remote: {
          bot: id,
          owner: snap.me,
          state: "done",
          steps: 2,
          tokens: 10,
          events: [
            { seq: 1, kind: "user", at, data: JSON.stringify({ text, inChat: true }) },
            { seq: 2, kind: "done", at: at + 1, data: JSON.stringify({ verified: true, text: answer }) },
          ],
        },
      });
    const earlier = task("early", 10, "早上 A+B", "OK");
    const now = task("late", 20, "Today", "下午 **a**+b [link](https://example.org/private)");
    const excluded = task("hidden", 15, "A+B", "private");
    const libraryTasks = [earlier, now, { ...excluded, bot: "different" }, { ...excluded, job: "other", owner: "different" }];
    const render = (active = now, search = "", home = true, syncingHistory = false) =>
      flushSync(() =>
        root.render(
          <DemosPage
            {...standardKit()}
            useNames={useTestNames}
            useFactorySlot={() => () => null}
            onChatFind={onChatFind}
            usePanelInfo={(pick) =>
              pick({
                path: home ? "/" : "/demos",
                activePanelId: home ? "shell.home" : "demos",
                app: null,
                rest: "",
                missing: null,
                from: undefined,
                hash: "",
                search,
                move: 1,
                moved: false,
                y: 0,
              })
            }
            useDemos={hookOf({ ...snap, mode: "agent", active, libraryTasks, syncingHistory })}
            useStore={hookOf(store)}
            actions={store.actions}
            home={home}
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
          />,
        ),
      );
    render();
    const input = host.querySelector("textarea");
    const feed = host.querySelector<HTMLElement>(".dm-chat-scroll");
    if (!input || !feed) throw new Error("Missing chat");
    Object.defineProperties(feed, { clientHeight: { value: 300 }, scrollHeight: { value: 900 } });
    flushSync(() => store.actions.setDraft(id, "Draft A+B"));
    input.focus();
    input.setSelectionRange(1, 4);
    const cmd = { metaKey: true };
    expect(key(input, "f", { ...cmd, isComposing: true })).toBe(false);
    expect(key(input, "f", { ...cmd, shiftKey: true })).toBe(false);
    expect(key(input, "k", cmd)).toBe(false);
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    dialog.setAttribute("open", "");
    expect(key(dialog, "f", cmd)).toBe(false);
    dialog.remove();
    expect(key(input, "f", cmd)).toBe(true);
    const search = host.querySelector<HTMLInputElement>(".dm-find input");
    if (!search) throw new Error("Missing Find");
    expect(document.activeElement).toBe(search);
    const find = (text: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, text);
      flushSync(() => search.dispatchEvent(new Event("input", { bubbles: true })));
    };
    const highlights = new Map<string, Set<Range>>();
    vi.stubGlobal("CSS", { ...CSS, highlights });
    vi.stubGlobal("Highlight", Set);
    const hit = () => host.querySelector('[data-find="current"]')?.textContent;
    find("private");
    expect(host.textContent).toContain("No matches");
    render(now, "", true, true);
    expect(host.querySelector(".dm-find output")?.textContent).toBe("Syncing…");
    render();
    find("A+B");
    expect(host.querySelector(".dm-find")?.textContent).toContain("2 / 2");
    expect(hit()).toContain("下午");
    expect(Array.from(highlights.get("dm-find-current") ?? [], (range) => range.toString())).toEqual(["a+b"]);
    expect(key(search, "Enter", { isComposing: true })).toBe(false);
    expect(hit()).toContain("下午");
    expect(key(search, "Enter")).toBe(true);
    expect(hit()).toContain("早上");
    key(search, "Enter", { shiftKey: true });
    expect(hit()).toContain("下午");
    feed.scrollTop = 120;
    render(task("incoming", 25, "A+B", "OK"));
    expect(feed.scrollTop).toBe(120);
    expect(hit()).toContain("下午");
    expect(key(search, "Escape", { isComposing: true })).toBe(false);
    expect(key(search, "Escape")).toBe(true);
    expect(host.querySelector(".dm-find")).toBeNull();
    expect(hit()).toBeUndefined();
    expect(highlights.size).toBe(0);
    expect(document.activeElement).toBe(input);
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["Draft A+B", 1, 4]);
    flushSync(() => host.querySelector<HTMLButtonElement>(".dm-agent-capsule")?.click());
    flushSync(() => host.querySelector<HTMLButtonElement>(".dm-bot-settings")?.click());
    flushSync(() => host.querySelector<HTMLElement>(".dm-manage-more summary")?.click());
    flushSync(() => [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Find in Chat"))?.click());
    expect(host.querySelector(".dm-find")).not.toBeNull();
    const link = (job: string) => {
      const row = projectChat(now, libraryTasks).rows.find((row) => row.task.job === job && row.turn.kind === "user");
      if (!row) throw new Error("Missing message");
      return `?bot=${id}&message=${encodeURIComponent(row.key)}`;
    };
    render(now, link("early"));
    const arrival = () => host.querySelector("[data-arrival]")?.textContent;
    await vi.waitFor(() => expect(host.querySelector(".dm-find")).toBeNull());
    expect(arrival()).toContain("早上");
    render(now, link("late"));
    await vi.waitFor(() => expect(arrival()).toContain("Today"));
    render(now, link("early"), false);
    await vi.waitFor(() => expect(arrival()).toContain("早上"));
    expect(key(document.body, "f", { ctrlKey: true })).toBe(true);
    expect(send).not.toHaveBeenCalled();
  } finally {
    root.unmount();
    host.remove();
    vi.unstubAllGlobals();
    device.dispose();
  }
  expect(key(document.body, "f", { metaKey: true })).toBe(false);
});

test("Telegram secrets never replace a safe draft, reach a guide or send to the model", async () => {
  const device = start(demos, { me: "did:zu:writer", city: "did:zu:city", roles: ["coordinator"] });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await device.settle();
    const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
    const { actions, getSnapshot } = demosUiStore().create();
    const { id } = snap.activeBot;
    const send = vi.fn().mockResolvedValue({ ok: true });
    const guide = vi.fn(async (text: string) => text === "Connect Telegram" || text === "[redacted]");
    actions.syncDraftBot(id);
    const draft = () => draftFor(getSnapshot(), id);
    const render = (override?: string) => {
      flushSync(() =>
        root.render(
          <HomeComposer
            attachmentInput={{ takeFiles: send, onPaste: send }}
            snap={{ ...snap, mode: "agent", busy: false }}
            rows={[]}
            ui={{ ...getSnapshot(), ...draft(), draft: override ?? draft().draft }}
            skipQuestion={false}
            uiActions={actions}
            configure={send}
            dispatch={send}
            answer={send}
            steer={send}
            resume={send}
            stop={send}
            toast={send}
            t={(key) => key}
            onTelegram={guide}
          />,
        ),
      );
      const input = box.querySelector("textarea");
      if (!input) throw new Error("Missing composer");
      return input;
    };
    actions.setDraft(id, "Safe draft");
    const input = render();
    const secret = `Token 123456:${"x".repeat(35)}`;
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", secret);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: clipboard });
    input.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, secret);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input.value).toBe("Safe draft");
    expect(draft().draft).toBe("Safe draft");
    const enter = () => input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    render(secret);
    enter();
    expect(guide.mock.calls).toEqual([["[redacted]"], ["[redacted]"], ["[redacted]"]]);
    expect(send).not.toHaveBeenCalled();
    actions.setDraft(id, "Connect Telegram");
    render();
    enter();
    await vi.waitFor(() => expect(draft().draft).toBe(""));
    expect(guide).toHaveBeenLastCalledWith("Connect Telegram");
    expect(send).not.toHaveBeenCalled();
    actions.setDraft(id, "Write a poem");
    render();
    enter();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  } finally {
    root.unmount();
    box.remove();
    device.dispose();
  }
});
