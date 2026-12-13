// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { projectChat } from "../src/chat.ts";
import { HomeComposer } from "../src/client/composer.tsx";
import { demosUiStore, draftFor } from "../src/client/store.ts";
import * as demos from "../src/index.ts";
import type { DemosModel, DemosTaskDetail } from "../src/model.ts";
import { mergeRemoteTaskSnapshot } from "../src/remote.ts";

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
            snap={snap}
            activeForCurrentBot={active}
            rows={projectChat(active, []).rows}
            ui={{ ...getSnapshot(), ...draft() }}
            skipQuestion={false}
            isWebLocked={Boolean(active.tainted)}
            uiActions={actions}
            configure={send}
            dispatch={send}
            answer={send}
            steer={send}
            resume={send}
            handoffBot={send}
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
    const render = (active = task) => {
      flushSync(() =>
        root.render(
          <HomeComposer
            snap={{ ...snap, mode: "agent", busy: false }}
            activeForCurrentBot={active}
            rows={projectChat(active, []).rows}
            ui={{ ...getSnapshot(), ...draftFor(getSnapshot(), id) }}
            skipQuestion={false}
            isWebLocked={Boolean(active.tainted)}
            uiActions={actions}
            configure={send}
            dispatch={send}
            answer={send}
            steer={send}
            resume={send}
            handoffBot={send}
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
    expect(render({ ...task, tainted: true })).toBeUndefined();
    expect(render({ ...task, state: "waiting_approval" })).toBeUndefined();
    expect(render({ ...task, bot: "other" })).toBeUndefined();
    expect(render()).toBe("article");
    box.querySelector<HTMLButtonElement>('[aria-label="Remove Draft Reference"]')?.click();
    expect(render()).toBeUndefined();
    actions.openCanvas(ref);
    actions.setDraft(id, "Make it shorter.");
    render();
    box.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(getSnapshot().draftRef).toBeNull());
    expect(send).toHaveBeenCalledExactlyOnceWith({ job: task.job, text: "Make it shorter.", draftRef: ref });
    expect(render()).toBeUndefined();
    actions.openCanvas(ref);
    actions.syncDraftBot("another");
    expect(getSnapshot().draftRef).toBeNull();
  } finally {
    root.unmount();
    box.remove();
    device.dispose();
  }
});
