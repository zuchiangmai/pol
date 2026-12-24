// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { standardKit } from "@pol/ui/testing";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { projectChat } from "../src/chat.ts";
import { promptsBeforeActions } from "../src/client/event-rules.ts";
import { HomeChatStage } from "../src/client/home-chat.tsx";
import { publishedPrompts } from "../src/client/prompt-history.ts";
import { demosUiStore, draftFor } from "../src/client/store.ts";
import * as demos from "../src/index.ts";
import type { DemosDeliverable, DemosModel, DemosReceipt, DemosTaskDetail } from "../src/model.ts";
import { actionReceiptKey } from "../src/units.ts";
import { testNames } from "./names.ts";
import { withEntries } from "./test-entries.ts";

const action = { id: "publish", app: "events", command: "create" };
const card: DemosDeliverable = {
  id: "card",
  kind: "plugin_actions",
  title: "Reading Group",
  summary: "",
  body: JSON.stringify({ actions: [action] }),
  createdAt: 3,
  blobs: [],
};
const receipt: DemosReceipt = {
  scope: "self",
  kind: card.kind,
  role: "general",
  target: "plugin_command",
  targetKeys: ["events.create", action.id, "reading-group"],
  by: "did:zu:owner",
  bot: "demos",
  job: "job",
  deliverableId: card.id,
  key: "receipt",
  cid: "local:receipt",
  title: card.title,
  at: 5,
  pending: false,
};
const viewer = { me: "did:zu:owner", scope: "self" as const, activeBot: { id: "demos" }, receipts: [receipt] };
function conversation(text = "Please confirm to publish.", deliverables = [card]) {
  const task: DemosTaskDetail = {
    scope: "self",
    role: "general",
    job: "job",
    bot: "demos",
    owner: "did:zu:owner",
    ask: "Create a reading group",
    state: "done",
    plan: [],
    steps: 1,
    tokens: 10,
    createdAt: 1,
    updatedAt: 4,
    deliverables,
    checkpoints: [],
    events: [
      { seq: 1, kind: "user", at: 1, data: JSON.stringify({ text: "Create a reading group", inChat: true }) },
      ...deliverables.map(({ id }, i) => ({ seq: 2 + i, kind: "deliverable", at: 3, data: JSON.stringify({ id }) })),
      { seq: 4, kind: "done", at: 4, data: JSON.stringify({ text, verified: true }) },
    ],
  };
  return promptsBeforeActions(projectChat(withEntries(task), []).rows);
}

test("a published event moves only its obsolete reminder into receipt history", () => {
  for (const prompt of ["请确认发布。", "請確認後再發佈。", "Please confirm to publish."]) {
    const rows = conversation(prompt);
    expect(rows.map((row) => row.turn.kind)).toEqual(["user", "assistant", "deliverable"]);
    expect(publishedPrompts(rows, viewer).get(1)).toEqual({ visible: "", prompt, key: rows[1]?.key });
    expect(rows[1]?.turn).toMatchObject({ text: prompt });
  }
});

test("an exact local action receipt survives device clock skew", () => {
  const key = actionReceiptKey(receipt.job, receipt.deliverableId, action.id);
  expect(publishedPrompts(conversation(), { ...viewer, receipts: [{ ...receipt, key, cid: "local:" + key, at: 1 }] }).size).toBe(1);
});

test("keeps attribution and useful details in the original chat bubble", () => {
  const visible = "「读书会」活动卡已生成，简介采用 @阅读助手 的原文。";
  for (const prompt of [
    "你可以在卡片中核对和修改，确认后才会发布。",
    "你可以先检查或修改，确认后再发布。",
    "你可以在下方活动卡中核对或修改信息，确认后才会发布。",
  ]) {
    expect(publishedPrompts(conversation(visible + prompt), viewer).get(1)).toMatchObject({ visible, prompt });
  }
});

test("never compresses failed, ambiguous, mismatched, or unconfirmed work", () => {
  const rows = conversation();
  for (const change of [
    { pending: true },
    { outcome: "partial" },
    { outcome: "waiting" },
    { outcome: "declined" },
    { scope: "city" },
    { by: "someone" },
    { bot: "another" },
    { job: "another" },
    { deliverableId: "other" },
    { targetKeys: ["events.create", "other", "event"] },
    { targetKeys: ["events.create", action.id] },
    { targetKeys: ["events.create", action.id, "/broken"] },
    { at: 2 },
  ] satisfies Partial<DemosReceipt>[]) {
    expect(publishedPrompts(rows, { ...viewer, receipts: [{ ...receipt, ...change }] }).size).toBe(0);
  }
  expect(publishedPrompts(rows, { ...viewer, receipts: [] }).size).toBe(0);
  expect(publishedPrompts(rows, { ...viewer, me: "someone" }).size).toBe(0);
  expect(publishedPrompts(rows, { ...viewer, activeBot: { id: "another" } }).size).toBe(0);
  expect(publishedPrompts(conversation(undefined, [card, { ...card, id: "second" }]), viewer).size).toBe(0);
  const multi = { ...card, body: JSON.stringify({ actions: [action, { ...action, id: "second" }] }) };
  expect(publishedPrompts(conversation(undefined, [multi]), viewer).size).toBe(0);
  for (const text of ["请确认发布另一场活动。", "请先确认报名人数后再发布。", "Please confirm to publish the article.", "“请确认发布。”"]) {
    expect(publishedPrompts(conversation(text), viewer).size).toBe(0);
  }
});

test("receiving a successful receipt folds the prompt into the card and finding the message reveals it", async () => {
  const device = start(demos, { me: viewer.me, city: "did:zu:city" });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await device.settle();
    const base = device.model<DemosModel>("demos").sources.state.getSnapshot();
    const { useFile } = standardKit();
    const store = demosUiStore().create();
    const find = { current: null as (() => void) | null };
    const input = { current: null as HTMLTextAreaElement | null };
    const runAction = vi.fn();
    const noop = vi.fn();
    const visible = "Description by @Reader.";
    const prompt = "Please confirm to publish.";
    const task = conversation(`${visible} ${prompt}`)[0]?.task;
    if (!task) throw new Error("Missing task");
    const show = (receipts: DemosReceipt[]) =>
      flushSync(() =>
        root.render(
          <HomeChatStage
            names={testNames}
            cityName="Zuzalu"
            find={find}
            target={undefined}
            context={undefined}
            composerInputRef={input}
            useFile={useFile}
            snap={{ ...base, mode: "agent", scope: "self", activeBot: { ...base.activeBot, id: task.bot }, receipts }}
            activeForCurrentBot={task}
            ui={{ ...store.getSnapshot(), ...draftFor(store.getSnapshot(), task.bot) }}
            uiActions={store.actions}
            configure={noop}
            dispatch={noop}
            answer={noop}
            resume={noop}
            steer={noop}
            saveRoutine={noop}
            toggleDrafts={noop}
            runRoutine={noop}
            onOpenTask={noop}
            runAction={runAction}
            adopt={noop}
            stop={noop}
            go={noop}
            toast={noop}
            t={(key) => key}
          />,
        ),
      );
    show([]);
    expect(host.querySelector(".dm-bot-bubble")?.textContent).toContain(prompt);
    expect(host.querySelector(".dm-prompt-history")).toBeNull();
    show([receipt]);
    expect(host.querySelector(".dm-bot-bubble")?.textContent).toBe(visible);
    const details = host.querySelector<HTMLDetailsElement>('[data-committed="true"] details.dm-prompt-history');
    if (!details) throw new Error("Missing receipt");
    expect(details.open).toBe(false);
    expect(details.querySelector("[data-chat-message]")?.textContent).toBe(prompt);
    flushSync(() => find.current?.());
    const search = host.querySelector<HTMLInputElement>(".dm-find input");
    if (!search) throw new Error("Missing Find");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "confirm to publish");
    flushSync(() => search.dispatchEvent(new Event("input", { bubbles: true })));
    expect(details.open).toBe(true);
    expect(details.querySelector('[data-find="current"]')?.textContent).toBe(prompt);
    expect(runAction).not.toHaveBeenCalled();
  } finally {
    root.unmount();
    host.remove();
    device.dispose();
  }
});
