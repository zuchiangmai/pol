// @vitest-environment happy-dom

import { readInteraction } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { standardKit } from "@pol/ui/testing";
import { Profiler, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { loadAppSchema } from "../../../packages/bundle-cli/src/catalog.ts";
import { projectChat } from "../src/chat.ts";
import { ActionDrafts } from "../src/client/action-drafts.tsx";
import { actionName, ReviewValue } from "../src/client/action-review.tsx";
import { actionTime } from "../src/client/action-time.ts";
import { HomeComposer } from "../src/client/composer.tsx";
import { HomeChatStage, InlinePluginActionsCard } from "../src/client/home-chat.tsx";
import { Markdown } from "../src/client/markdown.tsx";
import { Message, UserText } from "../src/client/message-actions.tsx";
import { tableCsv, tableHtml, tableText } from "../src/client/message-export.ts";
import type { DemosFace } from "../src/client/shared.ts";
import { demosUiStore, draftFor, draftOwner } from "../src/client/store.ts";
import * as demos from "../src/index.ts";
import type { CardBridge, SignupPreview } from "../src/interaction-loop.ts";
import { type DemosModel, type DemosTaskDetail, previewDeliverable } from "../src/model.ts";
import { mergeRemoteTaskSnapshot } from "../src/remote.ts";
import { testNames } from "./names.ts";

let root: Root | undefined;

afterEach(() => {
  root?.unmount();
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function render(node: ReactNode): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  root.render(node);
  return host;
}

function get(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}

function choose(label: string): void {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === label);
  if (!item) throw new Error(`Missing menu entry ${label}`);
  item.click();
}

function rightClick(at: HTMLElement): boolean {
  return at.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }));
}

test("renders a mixed checklist as read-only and leaves ordinary items alone", async () => {
  const host = render(<Markdown text={"- [x] Ready\n- [ ] Review [notes](https://example.org/)\n- Later"} />);
  await vi.waitFor(() => expect(host.querySelectorAll("li")).toHaveLength(3));
  expect([...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((item) => [item.checked, item.disabled])).toEqual([
    [true, true],
    [false, true],
  ]);
  expect(host.querySelector("a")?.href).toBe("https://example.org/");
  expect(host.querySelector("li:last-child")?.textContent).toBe("Later");
});

test("renders bare web addresses without surrounding punctuation, nested links or code links", async () => {
  const source =
    "See https://example.org/a_b_c。 (https://example.org/b). [https://example.org/c](https://example.org/d) `https://example.org/e`";
  const host = render(<Markdown text={source} />);
  await vi.waitFor(() => expect(host.querySelectorAll("a")).toHaveLength(3));
  expect([...host.querySelectorAll("a")].map((a) => a.href)).toEqual([
    "https://example.org/a_b_c",
    "https://example.org/b",
    "https://example.org/d",
  ]);
  expect(host.querySelector("a a")).toBeNull();
  expect(host.querySelector("code")?.textContent).toBe("https://example.org/e");
  expect(host.textContent).toContain("。 (https://example.org/b).");
});

test("renders same-origin city paths as clickable links via onNavigate while blocking unsafe schemes and protocol-relative URLs", async () => {
  const navigate = vi.fn();
  const source = [
    "[Opening Keynote](/events/opening-keynote-abc1?tab=details#top)",
    "[JS](javascript:alert(1))",
    "[Data](data:text/html,hi)",
    "[ProtoRel](//evil.example/p)",
    "[Backslash](/\\evil.example/p)",
  ].join(" ");
  const host = render(<Markdown text={source} onNavigate={navigate} />);
  await vi.waitFor(() => expect(host.querySelectorAll("a")).toHaveLength(1));
  const link = host.querySelector("a");
  expect(link?.getAttribute("href")).toBe("/events/opening-keynote-abc1?tab=details#top");
  expect(link?.getAttribute("target")).toBeNull();
  link?.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      metaKey: true,
    }),
  );
  expect(navigate).not.toHaveBeenCalled();
  link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenCalledWith("/events/opening-keynote-abc1?tab=details#top");
  expect(host.textContent).toContain("JS");
  expect(host.textContent).toContain("ProtoRel");
  expect(host.textContent).toContain("Backslash");
});

test("table controls copy just their own rendered values, safe HTML or the original Markdown, with no network", async () => {
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const source = "| Row | # |\n| :--- | ---: |\n| **A** \\| B | 3 |\n| <text> & C | 5 |";
  render(<Markdown text={`Intro\n\n${source}\n\nNote`} />);
  await vi.waitFor(() => get(".dm-table-tools button"));
  get(".dm-table-tools button").click();
  expect(write).toHaveBeenCalledWith("Row\t#\nA | B\t3\n<text> & C\t5");
  const tableMenu = async () => {
    get('[aria-label="Copy Options"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => get('[role="menu"]'));
  };
  await tableMenu();
  choose("Copy as HTML");
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith(expect.stringContaining("<td>&lt;text&gt; &amp; C</td>")));
  await tableMenu();
  choose("Copy as Markdown");
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith(source));
  expect(write).toHaveBeenCalledTimes(3);
  const anchor = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:csv");
  await tableMenu();
  choose("Download CSV");
  await vi.waitFor(() => expect(anchor).toHaveBeenCalledTimes(1));
  const content = create.mock.calls[0]?.[0];
  expect(content instanceof Blob && content.type).toContain("text/csv");
  expect(content instanceof Blob && (await content.text())).toContain("Row,#\r\nA | B,3\r\n<text> & C,5");
});

test("spreadsheet exports keep commas, quotes and numeric data without activating expressions", () => {
  const rows = [
    ["Title", "Number"],
    ['A, "Z"', "-8"],
    ["=1+1", " +TOTAL()"],
  ];
  expect(tableCsv(rows)).toBe('\uFEFFTitle,Number\r\n"A, ""Z""",-8\r\n\'=1+1,\' +TOTAL()\r\n');
  expect(tableText(rows)).toContain("'=1+1\t' +TOTAL()");
  expect(tableHtml([["<b>"], ["& <input />"]])).toBe(
    "<table><thead><tr><th>&lt;b&gt;</th></tr></thead><tbody><tr><td>&amp; &lt;input /&gt;</td></tr></tbody></table>",
  );
});

test("tilde and long code fences copy only the code, even when the code contains a shorter fence", async () => {
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const host = render(<Markdown text={"Intro\n~~~~ js\nconst n = 2;\n~~~\n~~~~\nAfter"} />);
  await vi.waitFor(() => expect(host.querySelector("pre code")?.textContent).toBe("const n = 2;\n~~~"));
  expect(host.querySelector(".dm-md-codelang")?.textContent).toBe("js");
  get('[aria-label="Copy Code"]').click();
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith("const n = 2;\n~~~"));
  expect(host.textContent).toContain("After");
});

test("a denied clipboard write never claims the code was copied", async () => {
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
  render(<Markdown text={"```ts\nconst n = 2;\n```"} />);
  await vi.waitFor(() => get('[aria-label="Copy Code"]'));
  get('[aria-label="Copy Code"]').click();
  await vi.waitFor(() => expect(get(".dm-md-copybtn").textContent).toBe("Couldn’t copy."));
});

test("a user reply separates the quote, retains both texts when copied without exposing execution identifiers", async () => {
  const text = "> From A\n> \n> and B\n\nExport this.";
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const reply = vi.fn();
  render(
    <Message text={text} kind="user" toast={vi.fn()} t={(key) => key} onReply={reply}>
      <UserText text={text} />
    </Message>,
  );
  await vi.waitFor(() => expect(get("blockquote").textContent).toBe("From A\n\nand B"));
  expect(get(".dm-message > span").textContent).toBe("Export this.");
  expect(rightClick(get("blockquote"))).toBe(false);
  await vi.waitFor(() => get('[role="menu"]'));
  expect([...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toEqual(["Reply", "Copy"]);
  expect(document.querySelector('[role="menuitemcheckbox"]')).toBeNull();
  choose("Copy");
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith(text));
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  get('[aria-label="Message Actions"]').click();
  await vi.waitFor(() => get('[role="menu"]'));
  expect(get('[role="menu"]').textContent).not.toMatch(/task id|job-345/i);
  expect(write).toHaveBeenCalledTimes(1);
  expect(reply).not.toHaveBeenCalled();
});

test("the bot menu supports keyboard, reactions and quoting, leaving a link or selected text to the browser", async () => {
  const text = "Read [the notes](https://example.org/)";
  const reply = vi.fn();
  render(
    <Message text={text} kind="assistant" toast={vi.fn()} t={(key) => key} onReply={reply}>
      <Markdown text={text} />
    </Message>,
  );
  await vi.waitFor(() => get("a"));
  expect(rightClick(get("a"))).toBe(true);
  const range = document.createRange();
  range.selectNodeContents(get("p"));
  document.getSelection()?.addRange(range);
  expect(rightClick(get("p"))).toBe(true);
  document.getSelection()?.removeAllRanges();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  get(".dm-message-trigger").dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll('[role="menuitemcheckbox"]')).toHaveLength(5));
  get('[role="menuitemcheckbox"]').click();
  await vi.waitFor(() => expect(get('[aria-label="Remove Reaction"]').textContent).toBe("👍"));
  get('[aria-label="Remove Reaction"]').click();
  await vi.waitFor(() => expect(document.querySelector(".dm-message-reaction")).toBeNull());
  expect(rightClick(get("p"))).toBe(false);
  await vi.waitFor(() => get('[role="menu"]'));
  get('[role="menuitem"]').dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
  expect(document.activeElement?.textContent).toBe("Copy");
  choose("Reply");
  expect(reply).toHaveBeenCalledWith(text);
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
});

test("a completed reply offers one copy action and retry through its message menu", async () => {
  const retry = vi.fn();
  render(
    <Message
      text="Ready"
      kind="assistant"
      toast={vi.fn()}
      t={(key) => key}
      onReply={vi.fn()}
      taskActions={{ followUp: false, disabled: false, onRetry: retry }}
    >
      <span>Ready</span>
    </Message>,
  );
  await vi.waitFor(() => get(".dm-message-trigger"));
  expect(document.body.textContent).toBe("Ready");
  get(".dm-message-trigger").click();
  await vi.waitFor(() => get('[role="menu"]'));
  expect([...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toEqual(["Reply", "Copy", "Retry"]);
  expect(retry).not.toHaveBeenCalled();
  expect(rightClick(get(".dm-message"))).toBe(false);
  await vi.waitFor(() => get('[role="menu"]'));
  choose("Retry");
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  expect(retry).toHaveBeenCalledTimes(1);
});

test("a generated file offers a local download without opening the attachment", async () => {
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download);
  });
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local");
  const open = vi.fn();
  render(
    <Message kind="file" fileName="A/B.md" text="# Brief" toast={vi.fn()} t={(key) => key} onReply={vi.fn()}>
      <button type="button" onClick={open}>
        Open
      </button>
    </Message>,
  );
  await vi.waitFor(() => get(".dm-message > button"));
  expect(rightClick(get(".dm-message > button"))).toBe(false);
  await vi.waitFor(() => get('[role="menu"]'));
  expect(document.querySelectorAll('[role="menuitemcheckbox"]')).toHaveLength(5);
  choose("Download Markdown");
  expect(names).toEqual(["A-B.md"]);
  expect(open).not.toHaveBeenCalled();
  const content = create.mock.calls[0]?.[0];
  expect(content instanceof Blob && (await content.text())).toBe("# Brief");
});

test("touch scrolling cancels a long press, holding opens the menu and suppresses the tap", async () => {
  const open = vi.fn();
  render(
    <Message kind="file" fileName="Example" text="# Report" toast={vi.fn()} t={(key) => key} onReply={vi.fn()}>
      <button type="button" onClick={open}>
        Open
      </button>
    </Message>,
  );
  await vi.waitFor(() => get(".dm-message > button"));
  const target = get(".dm-message > button");
  const press = (type: string, x: number) =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch", clientX: x, clientY: 30 }));
  vi.useFakeTimers();
  try {
    press("pointerdown", 50);
    press("pointermove", 70);
    await vi.advanceTimersByTimeAsync(750);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    press("pointerdown", 50);
    press("pointermove", 51);
    await vi.advanceTimersByTimeAsync(750);
  } finally {
    vi.useRealTimers();
  }
  await vi.waitFor(() => get('[role="menu"]'));
  press("pointerup", 50);
  target.click();
  expect(open).not.toHaveBeenCalled();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  expect(document.activeElement).toBe(get(".dm-message-trigger"));
});

test("asks permission to reuse an approach and shows what the Bot proposes to do", async () => {
  const proposal = { name: "Event recap", summary: "Check the source material", steps: ["Find the date", "Confirm the speaker"] };
  const t = (key: string) => key;
  const host = render(
    <section>
      <h3>{actionName("skill_save", t)}</h3>
      <ReviewValue value={proposal} t={t} />
    </section>,
  );
  await vi.waitFor(() => expect(host.querySelector("h3")?.textContent).toBe("Use this approach next time?"));
  expect(host.textContent).toContain(proposal.name);
  expect(host.textContent).toContain(proposal.summary);
  expect([...host.querySelectorAll("li")].map((item) => item.textContent)).toEqual(proposal.steps);
  expect(host.textContent).not.toMatch(/skill|memory|soul/i);
  expect(actionName("pol_skill_save", t)).toBe("Use this approach next time?");
  expect(actionName("publish_city_notice", t)).toBe("Post to Notices");
  expect(actionName("publish_city_archive", t)).toBe("Save to Archive");
});

test("composer keeps Stop side-by-side with Send while steering and stops on Escape only when empty and closed", async () => {
  const device = start(demos, { me: "did:zu:writer", city: "did:zu:city", roles: ["coordinator"] });
  const box = document.createElement("div");
  document.body.append(box);
  const localRoot = createRoot(box);
  try {
    await device.settle();
    const baseSnap = { ...device.model<DemosModel>("demos").sources.state.getSnapshot(), mode: "agent" as const, busy: false };
    const { actions, getSnapshot } = demosUiStore().create();
    const { id } = baseSnap.activeBot;
    const stop = vi.fn().mockResolvedValue({ ok: true, data: {} });
    const steer = vi.fn().mockResolvedValue({ ok: true, data: {} });
    const noop = vi.fn().mockResolvedValue({ ok: true, data: {} });
    const runningTask = mergeRemoteTaskSnapshot({
      jobId: "run_steer_1",
      cityDid: "did:zu:city",
      now: 100,
      appendEvents: false,
      remote: {
        bot: id,
        state: "running",
        steps: 1,
        tokens: 20,
        events: [{ seq: 1, kind: "user", at: 10, data: JSON.stringify({ text: "Summarize notes" }) }],
      },
    });
    const idleTask: DemosTaskDetail = { ...runningTask, state: "done" };
    const draw = (active: DemosTaskDetail | undefined) => {
      flushSync(() =>
        localRoot.render(
          <HomeComposer
            attachmentInput={{ takeFiles: noop, onPaste: noop }}
            snap={baseSnap}
            {...(active ? { activeForCurrentBot: active } : {})}
            rows={active ? projectChat(active, []).rows : []}
            ui={{ ...getSnapshot(), ...draftFor(getSnapshot(), id) }}
            skipQuestion={false}
            uiActions={actions}
            configure={noop}
            dispatch={noop}
            answer={noop}
            steer={steer}
            resume={noop}
            stop={stop}
            toast={noop}
            t={(key) => key}
          />,
        ),
      );
    };
    const stopBtn = () => box.querySelector<HTMLButtonElement>(".dm-stop-pill");
    const submitBtn = () => box.querySelector<HTMLButtonElement>('button[type="submit"]');
    const input = () => box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
    const pressEscape = () => {
      const ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      input()?.dispatchEvent(ev);
      return ev;
    };

    draw(idleTask);
    expect(stopBtn()).toBeNull();
    expect(submitBtn()).not.toBeNull();
    expect(submitBtn()?.hidden).toBe(true);
    expect(pressEscape().defaultPrevented).toBe(false);
    expect(stop).not.toHaveBeenCalled();

    draw(runningTask);
    expect(stopBtn()).not.toBeNull();
    expect(submitBtn()).toBeNull();

    actions.setPlusOpen(true);
    draw(runningTask);
    expect(pressEscape().defaultPrevented).toBe(false);
    expect(stop).not.toHaveBeenCalled();

    actions.setPlusOpen(false);
    actions.setDraft(id, "Focus on day 2");
    draw(runningTask);
    expect(stopBtn()).not.toBeNull();
    expect(submitBtn()).not.toBeNull();
    expect(submitBtn()?.hidden).toBe(false);
    expect(submitBtn()?.disabled).toBe(false);
    expect(pressEscape().defaultPrevented).toBe(false);
    expect(stop).not.toHaveBeenCalled();

    actions.setDraft(id, "");
    draw(runningTask);
    expect(stopBtn()).not.toBeNull();
    expect(submitBtn()).toBeNull();
    expect(pressEscape().defaultPrevented).toBe(true);
    expect(stop).toHaveBeenCalledExactlyOnceWith("run_steer_1");
  } finally {
    localRoot.unmount();
    box.remove();
    device.dispose();
  }
});

test("100-message transcript with 20 streaming draftText updates keeps bounded commits and preserves prior DOM nodes", async () => {
  const device = start(demos, { me: "did:zu:writer", city: "did:zu:city", roles: ["coordinator"] });
  const box = document.createElement("div");
  document.body.append(box);
  const localRoot = createRoot(box);
  try {
    await device.settle();
    const baseSnap = { ...device.model<DemosModel>("demos").sources.state.getSnapshot(), mode: "agent" as const, busy: false };
    const { actions, getSnapshot } = demosUiStore().create();
    const { id } = baseSnap.activeBot;
    const noop = vi.fn().mockResolvedValue({ ok: true, data: {} });
    const go = vi.fn();
    const toast = vi.fn();
    const t = (key: string) => key;
    const { useFile } = standardKit();
    const findRef = { current: null as (() => void) | null };
    const inputRef = { current: null as HTMLTextAreaElement | null };

    const events = Array.from({ length: 100 }, (_, i) => {
      const seq = i + 1;
      return i % 2 === 0
        ? { seq, at: 1_000 + seq * 1_000, kind: "user", data: JSON.stringify({ text: `Question ${seq}`, inChat: true }) }
        : { seq, at: 1_000 + seq * 1_000, kind: "assistant", data: JSON.stringify({ text: `Answer **${seq}** with \`code\`.` }) };
    });
    const baseTask = mergeRemoteTaskSnapshot({
      jobId: "perf_100",
      cityDid: "did:zu:city",
      now: 200_000,
      appendEvents: false,
      remote: {
        bot: id,
        state: "running",
        steps: 50,
        tokens: 5_000,
        draftText: "",
        events,
      },
    });
    const ui = { ...getSnapshot(), ...draftFor(getSnapshot(), id) };
    let commits = 0;
    const renderStage = (active: DemosTaskDetail) => {
      flushSync(() =>
        localRoot.render(
          <Profiler
            id="home-chat-stream"
            onRender={() => {
              commits += 1;
            }}
          >
            <HomeChatStage
              names={testNames}
              cityName="Zuzalu"
              find={findRef}
              target={undefined}
              context={undefined}
              composerInputRef={inputRef}
              useFile={useFile}
              snap={baseSnap}
              activeForCurrentBot={active}
              ui={ui}
              uiActions={actions}
              configure={noop}
              dispatch={noop}
              answer={noop}
              resume={noop}
              steer={noop}
              saveRoutine={noop}
              toggleDrafts={noop}
              runRoutine={noop}
              onOpenTask={vi.fn()}
              runAction={noop}
              adopt={noop}
              stop={noop}
              go={go}
              toast={toast}
              t={t}
            />
          </Profiler>,
        ),
      );
    };

    renderStage(baseTask);
    const initialNodes = [...box.querySelectorAll<HTMLElement>("[data-chat-message]")];
    expect(initialNodes).toHaveLength(100);
    const commitsAfterMount = commits;

    let draft = "";
    for (let step = 1; step <= 20; step++) {
      draft = draft ? `${draft}\n\nchunk-${step}` : `chunk-${step}`;
      renderStage({ ...baseTask, draftText: draft, updatedAt: 200_000 + step * 50 });
    }

    const finalNodes = [...box.querySelectorAll<HTMLElement>("[data-chat-message]")];
    expect(finalNodes).toHaveLength(101);
    for (let i = 0; i < 100; i++) {
      expect(finalNodes[i]).toBe(initialNodes[i]);
    }
    expect(finalNodes[100]?.textContent).toContain("chunk-19");
    expect(finalNodes[100]?.textContent).not.toContain("chunk-20");
    expect(box.querySelector(".dm-thinking-row")?.textContent).toBe("Replying");
    expect(commits - commitsAfterMount).toBeLessThanOrEqual(22);
  } finally {
    localRoot.unmount();
    box.remove();
    device.dispose();
  }
});

test("generated action fields follow the proposal order, keep all arguments visible and defer to command types", async () => {
  const action = {
    app: "spaces",
    command: "book",
    args: { room: "Garden", notes: "Quiet", hours: 2, floor: "East" },
    fields: [
      { key: "notes", label: "Event notes", control: "textarea" },
      { key: "hours", label: "Duration", control: "textarea" },
      { key: "room", label: "Venue" },
      { key: "invented", label: "Unknown property" },
      { key: "apiKey", label: "Credentials" },
    ],
  };
  const deliverable = {
    id: "booking",
    title: "Book",
    summary: "Room",
    kind: "plugin_actions" as const,
    body: JSON.stringify({ actions: [action] }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "plugin_actions") throw new Error("Missing proposal");
  const runAction = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, data: { executed: false } })
    .mockResolvedValue({ ok: true, data: { executed: true } });
  const host = render(
    <InlinePluginActionsCard
      job="room"
      deliverable={deliverable}
      preview={preview}
      plugins={[
        {
          app: "spaces",
          title: "Spaces",
          summary: "",
          commands: {
            book: {
              doc: "",
              effect: "write",
              args: {
                type: "map",
                req: ["hours", "seat"],
                fields: {
                  room: { type: "string", enum: ["Garden", "Hall"] },
                  notes: { type: "string" },
                  hours: { type: "integer" },
                  seat: { type: "string" },
                  unused: { type: "string" },
                  apiKey: { type: "string" },
                },
              },
            },
          },
        },
      ]}
      receipts={[]}
      cityClosed={false}
      busy={false}
      runAction={runAction}
      t={(key) => key}
    />,
  );
  await vi.waitFor(() => expect(host.querySelector("textarea")).not.toBeNull());
  const fields = [...host.querySelectorAll(".dm-schema-field")];
  expect(fields.map((field) => field.querySelector("span")?.textContent)).toEqual(["Event notes", "Duration", "Venue", "Floor", "Seat"]);
  expect(fields[0]?.querySelector("textarea")?.value).toBe("Quiet");
  expect(fields[1]?.querySelector("input")?.type).toBe("number");
  expect(fields[2]?.querySelector("select")?.value).toBe("Garden");
  const submit = host.querySelector<HTMLButtonElement>("button[data-variant=primary]");
  if (!submit) throw new Error("Missing submit");
  expect(submit.disabled).toBe(true);
  const edit = (field: Element | undefined, value: string) => {
    const el = field?.querySelector("input,textarea");
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) throw new Error("Missing input");
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  edit(fields[4], "A");
  await vi.waitFor(() => expect(submit.disabled).toBe(false));
  edit(fields[1], "");
  await vi.waitFor(() => expect(submit.disabled).toBe(true));
  edit(fields[1], "3");
  edit(fields[0], "Quiet\nProjector");
  await vi.waitFor(() => expect(submit.disabled).toBe(false));
  submit.click();
  submit.click();
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
  expect(runAction).toHaveBeenCalledOnce();
  expect(JSON.parse(runAction.mock.calls[0]?.[0].argsJson)).toEqual({ ...action.args, hours: 3, seat: "A", notes: "Quiet\nProjector" });
  submit.click();
  await vi.waitFor(() => expect(host.textContent).toContain("Signed Off"));
  expect(host.querySelector("textarea,button")).toBeNull();
});

test("legacy action cards never display or execute sensitive arguments from untrusted proposals", async () => {
  const deliverable = {
    id: "booking",
    title: "Book",
    summary: "Room",
    kind: "plugin_actions" as const,
    body: JSON.stringify({ actions: [{ app: "spaces", command: "book", args: { account: { access_token: "do-not-display" } } }] }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "plugin_actions") throw new Error("Missing proposal");
  const host = render(
    <InlinePluginActionsCard
      job="room"
      deliverable={deliverable}
      preview={preview}
      plugins={[]}
      receipts={[]}
      cityClosed={false}
      busy={false}
      runAction={vi.fn()}
      t={(key) => key}
    />,
  );
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
  expect(host.innerHTML).not.toContain("do-not-display");
  expect(host.querySelector("input,textarea,button")).toBeNull();
});

test("a space proposal updates both timestamps together and runs only the reviewed slot", async () => {
  const start = Date.UTC(2030, 1, 2, 10);
  const hour = 3600000;
  const action = {
    app: "spaces",
    command: "book",
    label: "Choose a slot",
    args: { space: "hall", title: "Reading" },
    choices: [
      { id: "am", label: "Morning", args: { start, end: start + hour } },
      { id: "pm", label: "Afternoon", args: { start: start + 4 * hour, end: start + 5 * hour } },
    ],
  };
  const deliverable = {
    id: "room_pick",
    title: "Book space",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({ actions: [action] }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "plugin_actions") throw new Error("Missing proposal");
  const runAction = vi.fn().mockResolvedValue({ ok: true, data: { executed: true } });
  const host = render(
    <InlinePluginActionsCard
      job="room"
      deliverable={deliverable}
      preview={preview}
      plugins={[
        {
          app: "spaces",
          title: "Spaces",
          summary: "",
          commands: {
            book: {
              doc: "",
              effect: "write",
              args: {
                type: "map",
                req: ["space", "start", "end", "title"],
                fields: { space: { type: "string" }, title: { type: "string" }, start: { type: "integer" }, end: { type: "integer" } },
              },
            },
          },
        },
      ]}
      receipts={[]}
      cityClosed={false}
      busy={false}
      runAction={runAction}
      t={(s) => s}
    />,
  );
  await vi.waitFor(() => expect(host.querySelectorAll('input[type="datetime-local"]')).toHaveLength(2));
  const pm = host.querySelector<HTMLInputElement>("[data-field=slots] input[value=pm]");
  if (!pm) throw new Error("Missing second slot");
  pm.click();
  await vi.waitFor(() => expect(pm.checked).toBe(true));
  expect(runAction).not.toHaveBeenCalled();
  host.querySelector<HTMLButtonElement>("button[data-generated-primary]")?.click();
  await vi.waitFor(() => expect(runAction).toHaveBeenCalledOnce());
  expect(JSON.parse(runAction.mock.calls[0]?.[0].argsJson)).toEqual({ ...action.args, start: start + 4 * hour, end: start + 5 * hour });
});

test("a booking slug resolves through the plugin before comparing identically named rooms", async () => {
  const action = { app: "spaces", command: "book", label: "Book", args: { space: "garden-long", start: 500, end: 1500 } };
  const deliverable = {
    id: "booking",
    title: "Book",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({ actions: [action] }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "plugin_actions") throw new Error("Missing proposal");
  const run = vi.fn().mockResolvedValue({ ok: true, data: { executed: true } });
  const change = vi.fn();
  const host = render(
    <InlinePluginActionsCard
      job="room"
      deliverable={deliverable}
      preview={preview}
      cards={{
        change,
        form: async () => ({ name: "Garden", detail: "West", id: "hall" }),
        venues: async () => [
          { id: "a", name: "Garden", detail: "East", state: "busy" },
          { id: "hall", name: "Garden", detail: "West", state: "available" },
        ],
        upload: vi.fn(),
        telegram: vi.fn(),
      }}
      plugins={[
        {
          app: "spaces",
          title: "Spaces",
          summary: "",
          commands: {
            book: {
              doc: "",
              effect: "write",
              confirm: true,
              args: {
                type: "map",
                req: ["space", "start", "end"],
                fields: { space: { type: "string" }, start: { type: "integer" }, end: { type: "integer" } },
                interaction: {
                  action: "book",
                  lookup: { command: "show", field: "space", argument: "id", id: "space.id", name: "space.name" },
                  fields: {
                    space: { control: "place", localOnly: true, source: "venueOptions" },
                    start: { control: "datetime" },
                    end: { control: "datetime", after: "start" },
                  },
                },
              },
            },
          },
        },
      ]}
      receipts={[]}
      cityClosed={false}
      busy={false}
      runAction={run}
      t={(s) => s}
    />,
  );
  await vi.waitFor(() => expect(host.querySelector("[data-status=available]")).not.toBeNull());
  expect(host.textContent).toContain("West");
  expect(host.textContent).not.toMatch(/East|garden-long/);
  get("[data-generated-primary]").click();
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(JSON.parse(run.mock.calls[0]?.[0].argsJson)).toEqual(action.args);
});

test("event proposals check expected attendance, unlink free text and retire a stale venue even without an end time", async () => {
  const action = { app: "events", command: "create", label: "Publish", args: { place: "Room", space: "hall", plan: 8, start: 900 } };
  const deliverable = {
    id: "event",
    title: "Event",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({ actions: [action] }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "plugin_actions") throw new Error("Missing proposal");
  const run = vi.fn().mockResolvedValue({ ok: false, error: { code: "conflict", conflict: { space: "long" } } });
  const change = vi.fn();
  const counts: number[] = [];
  const host = render(
    <InlinePluginActionsCard
      job="room"
      deliverable={deliverable}
      preview={preview}
      cards={{
        change,
        form: vi.fn(),
        venues: async (_source, { count }) => {
          if (count !== undefined) counts.push(count);
          return [
            { id: "hall", name: "Room", state: "small" },
            { id: "long", name: "Gallery", state: run.mock.calls.length ? "busy" : "available" },
          ];
        },
        upload: vi.fn(),
        telegram: vi.fn(),
      }}
      plugins={[
        {
          app: "events",
          title: "Events",
          summary: "",
          commands: {
            create: {
              doc: "",
              effect: "write",
              confirm: true,
              args: {
                type: "map",
                req: ["start"],
                fields: {
                  space: { type: "string" },
                  place: { type: "string" },
                  start: { type: "integer" },
                  end: { type: "integer" },
                  plan: { type: "integer" },
                },
                interaction: {
                  action: "publish",
                  fields: {
                    place: { control: "place", binding: "space", expectedField: "plan", source: "venueOptions" },
                    start: { control: "datetime" },
                    end: { control: "datetime", after: "start" },
                    plan: { control: "stepper" },
                  },
                },
              },
            },
          },
        },
      ]}
      receipts={[]}
      cityClosed={false}
      busy={false}
      runAction={run}
      t={(s) => s}
    />,
  );
  const submit = () => host.querySelector<HTMLButtonElement>("[data-generated-primary]");
  await vi.waitFor(() => expect(host.querySelector("[data-status=small]")).not.toBeNull());
  expect(counts).toEqual([8]);
  expect(submit()?.disabled).toBe(true);
  expect(host.textContent).not.toContain("hall");
  get(".ui-venue-trigger").click();
  await vi.waitFor(() => expect(host.querySelector("[role=option]:not([disabled])")).not.toBeNull());
  get("[role=option]:not([disabled])").click();
  await vi.waitFor(() => expect(submit()?.disabled).toBe(false));
  submit()?.click();
  await vi.waitFor(() => expect(host.querySelector("[data-status=busy]")).not.toBeNull());
  expect(submit()?.disabled).toBe(true);
  expect(host.textContent).not.toMatch(/Available|Try Again/);
  expect(JSON.parse(run.mock.calls[0]?.[0].argsJson)).toEqual({ ...action.args, space: "long", place: "Gallery" });
  get(".ui-venue-trigger").click();
  await vi.waitFor(() => expect(host.querySelector("[role=listbox][aria-busy=false]")).not.toBeNull());
  const input = get(".ui-venue-query input");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "North entrance");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(host.querySelector("[data-place-use]")).not.toBeNull());
  get("[data-place-use]").click();
  await vi.waitFor(() => expect(submit()?.disabled).toBe(false));
  const last = JSON.parse(JSON.stringify(change.mock.calls.at(-1)?.[0]?.args));
  expect(last).toEqual({ place: "North entrance", plan: 8, start: 900 });
});

function scheduledCard(
  run: DemosFace["runAction"],
  {
    owner = "demos",
    job = "talk",
    id = "publish",
    account = "city/self",
    cards,
    ...patch
  }: {
    owner?: string;
    job?: string;
    id?: string;
    account?: string;
    cards?: CardBridge;
    space?: string;
    place?: string;
    allDay?: boolean;
    tz?: string;
  } = {},
) {
  const args = { title: "Open studio", place: "Hall", start: Date.UTC(2060, 0, 1, 15), tz: "UTC", ...patch };
  const deliverable = {
    id,
    title: "Create",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({ actions: [{ app: "events", command: "create", label: "Publish", args }] }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "plugin_actions") throw new Error("Missing proposal");
  return (
    <ActionDrafts key={account} owner={owner}>
      <InlinePluginActionsCard
        job={job}
        deliverable={deliverable}
        preview={preview}
        {...(cards ? { cards } : {})}
        plugins={[
          {
            app: "events",
            title: "Events",
            summary: "",
            commands: {
              create: {
                doc: "",
                effect: "write",
                args: {
                  type: "map",
                  fields: {
                    title: { type: "string" },
                    place: { type: "string" },
                    space: { type: "string" },
                    start: { type: "integer" },
                    end: { type: "integer" },
                    tz: { type: "string" },
                    allDay: { type: "boolean" },
                    scope: { type: "string", enum: ["public", "polis", "link"] },
                  },
                  req: ["title", "start"],
                  interaction: {
                    action: "publish",
                    persistDraft: true,
                    fields: {
                      title: { control: "text" },
                      place: cards ? { control: "place", binding: "space", source: "venueOptions" } : { control: "text" },
                      start: { control: "datetime" },
                      end: { control: "datetime", after: "start" },
                      tz: { control: "timezone" },
                      allDay: { control: "boolean" },
                      scope: { control: "slots", defaultChoice: "public" },
                    },
                  },
                },
              },
            },
          },
        ]}
        receipts={[]}
        cityClosed={false}
        busy={false}
        runAction={run}
        t={(s) => s}
      />
    </ActionDrafts>
  );
}

function eventVenueCard(args: { place: string; space?: string }, venues: NonNullable<CardBridge["venues"]>) {
  const run = vi.fn().mockResolvedValue({ ok: true, data: { executed: true, resultJson: "{}" } });
  const change = vi.fn();
  const cards = { change, venues, form: vi.fn(), upload: vi.fn(), telegram: vi.fn() };
  const host = render(scheduledCard(run, { ...args, cards }));
  const submit = () => host.querySelector<HTMLButtonElement>("[data-generated-primary]");
  return { host, submit, run, change };
}

test.each([{ place: "hall" }, { place: "Old name", space: "hall" }])(
  "an event uses a verified venue ID and the current name — %o",
  async (args) => {
    const read = vi.fn().mockResolvedValue([{ id: "hall", name: "Reading room", state: "available" }]);
    const { host, submit, run, change } = eventVenueCard(args, read);
    await vi.waitFor(() => expect(submit()?.disabled).toBe(false));
    expect(get(".ui-venue-trigger").textContent).toContain("Reading room");
    expect(host.textContent).not.toContain(args.place);
    submit()?.click();
    await vi.waitFor(() => expect(host.querySelector(".dm-booked")?.textContent).toContain("Reading room"));
    expect(read).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "hall" }));
    expect(JSON.parse(run.mock.calls[0]?.[0].argsJson)).toMatchObject({ place: "Reading room", space: "hall" });
    expect(change.mock.calls.at(-1)?.[0]).toMatchObject({ phase: "confirmed", args: { place: "Reading room", space: "hall" } });
  },
);

test.each(["single", "duplicate", "id collision"])("a name alone never silently reserves a room — %s", async (kind) => {
  const items = [
    { id: "other", name: "Studio" },
    { id: "west", name: "Reading room", detail: "West" },
    ...(kind === "duplicate" ? [{ id: "east", name: "Reading room", detail: "East" }] : []),
    ...(kind === "id collision" ? [{ id: "Reading room", name: "Lab" }] : []),
  ];
  const { host, submit, run } = eventVenueCard({ place: "Reading room" }, async () => items);
  await vi.waitFor(() => expect(host.querySelector("[data-status=choose]")?.textContent).toBe("Choose Space"));
  expect(submit()?.disabled).toBe(true);
  get(".ui-venue-trigger").click();
  await vi.waitFor(() => expect(host.querySelector("[role=option]")?.textContent).toContain("West"));
  expect(host.querySelector("[aria-selected=true]")).toBeNull();
  expect(run).not.toHaveBeenCalled();
  get("[role=option]").click();
  await vi.waitFor(() => expect(submit()?.disabled).toBe(false));
  submit()?.click();
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(JSON.parse(run.mock.calls[0]?.[0].argsJson)).toMatchObject({ place: "Reading room", space: "west" });
});

test("a free-form address stays unbound; a space added after the preview needs a deliberate choice", async () => {
  let known = false;
  const { host, submit, run } = eventVenueCard({ place: "North entrance" }, async () =>
    known ? [{ id: "hall", name: "North entrance" }] : [],
  );
  await vi.waitFor(() => expect(submit()?.disabled).toBe(false));
  known = true;
  submit()?.click();
  await vi.waitFor(() => expect(host.querySelector("[data-status=choose]")).not.toBeNull());
  expect(submit()?.disabled).toBe(true);
  expect(run).not.toHaveBeenCalled();
});

test("event drafts survive interruptions only within their own account, Bot, task, card and revision", async () => {
  const run = vi.fn().mockResolvedValue({ ok: true, data: { executed: true, resultJson: "{}" } });
  const host = render(scheduledCard(run));
  const change = (options: Record<string, string> = {}) => flushSync(() => root?.render(scheduledCard(run, options)));
  const title = () => host.querySelector<HTMLInputElement>(".dm-action-name input");
  await vi.waitFor(() => expect(title()?.value).toBe("Open studio"));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(title(), "Reading group");
  title()?.dispatchEvent(new Event("input", { bubbles: true }));
  get('input[value="polis"]').click();
  await vi.waitFor(() => expect(title()?.value).toBe("Reading group"));
  for (const key of ["owner", "job", "id", "place"]) {
    change({ [key]: "other" });
    expect(title()?.value).toBe("Open studio");
    expect(host.querySelector<HTMLInputElement>('input[value="public"]')?.checked).toBe(true);
  }
  change();
  expect(title()?.value).toBe("Reading group");
  expect(host.querySelector<HTMLInputElement>('input[value="polis"]')?.checked).toBe(true);
  get(".dm-action-submit button:last-of-type").click();
  await vi.waitFor(() => expect(host.textContent).toContain("Resume"));
  change({ owner: "second" });
  change();
  expect(host.textContent).toContain("Resume");
  get(".dm-paused button").click();
  await vi.waitFor(() => expect(title()?.value).toBe("Reading group"));
  get("[data-generated-primary]").click();
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(JSON.parse(run.mock.calls[0]?.[0].argsJson)).toMatchObject({ title: "Reading group", scope: "polis" });
  change({ job: "another" });
  change();
  expect(host.querySelector("[data-generated-primary]")).toBeNull();
  change({ account: "city/other" });
  expect(title()?.value).toBe("Open studio");
  change();
  expect(title()?.value).toBe("Open studio");
});

test.each(["success", "unknown", "other city"])(
  "an interrupted submission stays with its original bot and account — %s",
  async (outcome) => {
    const device = start(demos, { me: "did:zu:writer", city: "did:zu:city", roles: ["coordinator"] });
    try {
      await device.settle();
      const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
      const owner = (botId: string) =>
        draftOwner({
          ...snap,
          scope: "self",
          activeBot: { ...snap.activeBot, id: botId, scope: "self" },
        });
      let finish!: (value: unknown) => void;
      const pending = new Promise((resolve) => {
        finish = resolve;
      });
      const run = vi.fn().mockReturnValue(pending);
      const card = (botId: string, city = snap.city) =>
        scheduledCard(run, { owner: owner(botId), account: JSON.stringify([city, snap.me, snap.canManageCity]) });
      const host = render(card("demos"));
      const primary = () => host.querySelector<HTMLButtonElement>("[data-generated-primary]");
      await vi.waitFor(() => expect(primary()?.disabled).toBe(false));
      primary()?.click();
      await vi.waitFor(() => expect(primary()?.disabled).toBe(true));
      flushSync(() => root?.render(card("editor")));
      expect(primary()?.disabled).toBe(false);
      flushSync(() => root?.render(card("demos")));
      expect(primary()?.disabled).toBe(true);
      primary()?.click();
      expect(run).toHaveBeenCalledOnce();
      flushSync(() => root?.render(outcome === "other city" ? card("demos", "did:zu:elsewhere") : card("editor")));
      finish(
        outcome === "unknown"
          ? { ok: false, error: { code: "outcome_unknown", retryable: false } }
          : { ok: true, data: { executed: true, resultJson: "{}" } },
      );
      await pending;
      expect(primary()?.disabled).toBe(false);
      expect(host.textContent).not.toMatch(/Created|Check the destination/);
      flushSync(() => root?.render(card("demos")));
      if (outcome === "other city") {
        expect(primary()?.disabled).toBe(false);
        expect(host.textContent).not.toContain("Created");
      } else {
        expect(primary()).toBeNull();
        expect(host.textContent).toContain(outcome === "success" ? "Created" : "Check the destination");
      }
    } finally {
      device.dispose();
    }
  },
);

test("the event's own calendar date governs all-day publishing and a timed event expires at the next minute", async () => {
  const now = Date.UTC(2060, 0, 1, 15, 0, 23);
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const run = vi.fn().mockResolvedValue({ ok: true, data: { executed: true, resultJson: "{}" } });
  const host = render(scheduledCard(run));
  const primary = () => host.querySelector<HTMLButtonElement>("[data-generated-primary]");
  await vi.waitFor(() => expect(primary()?.disabled).toBe(false));
  clock.mockReturnValue(now + 60_000);
  primary()?.click();
  await vi.waitFor(() => expect(primary()?.disabled).toBe(true));
  expect(run).not.toHaveBeenCalled();
  expect(host.querySelector("details[open] [role=alert]")?.textContent).toContain("start time can’t be in the past");
  flushSync(() => root?.render(scheduledCard(run, { allDay: true, tz: "Etc/GMT-12" })));
  expect(primary()?.disabled).toBe(false);
  expect(host.querySelector("summary")?.textContent).toContain("All day");
  primary()?.click();
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(JSON.parse(run.mock.calls[0]?.[0].argsJson)).toMatchObject({
    allDay: true,
    start: Date.UTC(2060, 0, 1, 12),
    end: Date.UTC(2060, 0, 2, 11, 59),
  });
});

test("editing an ongoing event permits unchanged history but rejects a new past start or end", () => {
  const now = Date.UTC(2060, 0, 2, 13);
  vi.spyOn(Date, "now").mockReturnValue(now);
  const existing = { start: now - 90 * 60_000, end: now + 60_000, tz: "UTC" };
  expect(actionTime({ end: now + 120_000 }, existing).past).toBeUndefined();
  expect(actionTime({ start: now - 60_000 }, existing).past).toBe("start");
  expect(actionTime({ end: now - 60_000 }, existing).past).toBe("end");
  expect(actionTime({ ...existing, allDay: true, tz: "Etc/GMT-12" }).past).toBe("start");
  expect(actionTime({ ...existing, allDay: true }).past).toBeUndefined();
});

test.each(["default", "restrict", "remove limit"])("event audience and signup limit with a title-only prompt — %s", async (mode) => {
  const action = {
    app: "events",
    command: "create",
    label: "Publish",
    args: { title: "Open studio", plan: 8, ...(mode === "remove limit" ? { cap: 10 } : {}) },
    fields: [{ key: "title", label: "Name" }],
  };
  const deliverable = {
    id: "visibility",
    title: "Create",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({ actions: [action] }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "plugin_actions") throw new Error("Missing proposal");
  const run = vi.fn().mockResolvedValue({ ok: true, data: { executed: true, resultJson: "{}" } });
  const host = render(
    <InlinePluginActionsCard
      job="talk"
      deliverable={deliverable}
      preview={preview}
      plugins={[
        {
          app: "events",
          title: "Events",
          summary: "",
          commands: {
            create: {
              doc: "",
              effect: "write",
              args: {
                type: "map",
                fields: {
                  title: { type: "string" },
                  plan: { type: "integer" },
                  cap: { type: "integer" },
                  scope: { type: "string", enum: ["public", "polis", "link"] },
                },
                req: ["title"],
                interaction: {
                  action: "publish",
                  fields: {
                    title: { control: "text" },
                    scope: { control: "slots", defaultChoice: "public" },
                    plan: { control: "stepper", purpose: "estimate", section: "registration" },
                    cap: { control: "stepper", purpose: "limit", section: "registration" },
                  },
                },
              },
            },
          },
        },
      ]}
      receipts={[]}
      cityClosed={false}
      busy={false}
      runAction={run}
      t={(s) => s}
    />,
  );
  await vi.waitFor(() => expect(host.textContent).toContain("Residents only"));
  expect(host.querySelector<HTMLInputElement>('input[value="public"]')?.checked).toBe(true);
  const toggle = () => get('.dm-limit [role="switch"]');
  const primary = () => host.querySelector<HTMLButtonElement>("[data-generated-primary]");
  if (mode === "restrict") {
    get('input[value="polis"]').click();
    await vi.waitFor(() => expect(host.querySelector<HTMLInputElement>('input[value="polis"]')?.checked).toBe(true));
    toggle().click();
    await vi.waitFor(() => expect(primary()?.disabled).toBe(true));
    expect(host.querySelector<HTMLInputElement>(".dm-limit input[type=number]")?.value).toBe("");
    get('.dm-limit button[aria-label$="+1"]').click();
    await vi.waitFor(() => expect(primary()?.disabled).toBe(false));
  } else {
    if (mode === "remove limit") {
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      toggle().click();
    }
    await vi.waitFor(() => expect(host.querySelector("[data-section=registration] summary")?.textContent).toContain("No signup limit"));
    expect(host.querySelector(".dm-limit input[type=number]")).toBeNull();
  }
  get("[data-generated-primary]").click();
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(JSON.parse(run.mock.calls[0]?.[0].argsJson)).toEqual({
    title: "Open studio",
    plan: 8,
    ...(mode === "restrict" ? { scope: "polis", cap: 1 } : { scope: "public" }),
  });
});

function eventCard(form: CardBridge["form"], command = "join", extra: Record<string, unknown> = {}) {
  const editing = command !== "join";
  const action = { app: "events", command, label: "Join", args: { event: "book", ...extra } };
  const deliverable = {
    id: "signup",
    title: "Join",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({ actions: [action] }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "plugin_actions") throw new Error("Missing proposal");
  const run = vi.fn().mockResolvedValue({ ok: true, data: { executed: true, resultJson: "{}" } });
  const change = vi.fn();
  const host = render(
    <InlinePluginActionsCard
      job="talk"
      deliverable={deliverable}
      preview={preview}
      cards={{
        form,
        change,
        upload: vi.fn(),
        telegram: vi.fn(),
      }}
      plugins={[
        {
          app: "events",
          title: "Events",
          summary: "",
          commands: {
            [command]: {
              doc: "",
              effect: "write",
              args: {
                type: "map",
                fields: {
                  event: { type: "string" },
                  ...(editing ? { scope: { type: "string", enum: ["public", "polis", "link"] }, approve: { type: "boolean" } } : {}),
                },
                req: ["event"],
                interaction: {
                  action: editing ? "save" : "signup",
                  ...(editing ? { waitForLookup: true, editFields: ["scope", "approve"] } : {}),
                  lookup: { field: "event", command: "show", argument: "event", name: "view.event.title" },
                  fields: editing
                    ? {
                        scope: { control: "slots" },
                        approve: { control: "boolean", section: "registration", label: "Require approval" },
                      }
                    : { event: { control: "text" } },
                },
              },
            },
          },
        },
      ]}
      receipts={[]}
      cityClosed={false}
      busy={false}
      runAction={run}
      t={(s, values) => s.replace("{n}", String(values?.n))}
    />,
  );
  const button = (name: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === name);
  return { host, run, change, button };
}

const book = { name: "Book club", detail: "Gallery" };

test("a reloaded creation receipt opens the saved event with its current title, never the initial proposal", async () => {
  const deliverable = {
    id: "publish",
    title: "Create",
    summary: "",
    kind: "plugin_actions" as const,
    createdAt: 1,
    blobs: [],
    body: JSON.stringify({ actions: [{ app: "events", command: "create", id: "post", args: { title: "Initial proposal" } }] }),
  };
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "plugin_actions") throw new Error("Missing proposal");
  const runAction = vi.fn(),
    go = vi.fn();
  const form = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ ...book, eventSlug: "reading" });
  const host = render(
    <InlinePluginActionsCard
      job="talk"
      preview={preview}
      deliverable={deliverable}
      plugins={[]}
      cityClosed={false}
      busy={false}
      go={go}
      runAction={runAction}
      cards={{ form, change: vi.fn(), telegram: vi.fn(), upload: vi.fn() }}
      receipts={[
        {
          key: "receipt",
          cid: "local:receipt",
          by: "owner",
          at: 1,
          job: "talk",
          bot: "demos",
          role: "general",
          scope: "self",
          kind: "plugin_actions",
          target: "plugin_command",
          title: "events.create",
          targetKeys: ["events.create", "post", "reading"],
          pending: false,
          deliverableId: "publish",
        },
      ]}
      t={(s) => s}
    />,
  );
  await vi.waitFor(() => expect(host.textContent).toContain("Retry"));
  expect(host.textContent).not.toContain("Initial proposal");
  get("button").click();
  await vi.waitFor(() => expect(host.querySelector("h3")?.textContent).toBe(book.name));
  expect(form).toHaveBeenLastCalledWith("talk", "events", "create", "reading");
  expect(host.textContent).toContain("View Event");
  get("button").click();
  expect(go).toHaveBeenCalledWith("/events/reading");
  expect(runAction).not.toHaveBeenCalled();
});

test("a signup card shows existing registration before allowing a duplicate submission", async () => {
  const { host, run } = eventCard(async () => ({ ...book, signup: { state: "going", approval: false } }));
  await vi.waitFor(() => expect(host.textContent).toContain("Already registered"));
  expect(host.querySelector("[data-generated-primary]")).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

test("an event edit starts with the actual rules, sends only changes and never submits an empty patch", async () => {
  const { host, run, button } = eventCard(async () => ({ ...book, eventSettings: { scope: "link", approve: true } }), "update");
  await vi.waitFor(() => expect(host.textContent).toContain("Gallery"));
  expect(host.querySelector<HTMLInputElement>('input[value="link"]')?.checked).toBe(true);
  expect(host.querySelector('[aria-label="Require approval"]')?.getAttribute("aria-checked")).toBe("true");
  expect(button("Submit")?.disabled).toBe(true);
  get('input[value="public"]').click();
  await vi.waitFor(() => expect(button("Submit")?.disabled).toBe(false));
  button("Submit")?.click();
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(JSON.parse(run.mock.calls[0]?.[0].argsJson)).toEqual({ event: "book", scope: "public" });
});

test("old event edits cannot claim to enable live interaction via update", async () => {
  const { host, run } = eventCard(async () => book, "update", { live: true });
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
  expect(host.querySelector("[data-generated-primary]")).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

test("signup availability and approval are rechecked before confirming, including after a cancellation", async () => {
  let signup: SignupPreview = { state: "open", approval: false, remaining: 1 };
  const { host, run, button, change } = eventCard(async () => ({ ...book, signup }));
  await vi.waitFor(() => expect(host.textContent).toContain("1 spots left"));
  signup = { ...signup, state: "full", remaining: 0 };
  button("Confirm Signup")?.click();
  await vi.waitFor(() => expect(host.textContent).toContain("Event full"));
  expect(button("Confirm Signup")).toBeUndefined();
  expect(run).not.toHaveBeenCalled();
  button("Cancel")?.click();
  await vi.waitFor(() => expect(button("Resume")).toBeDefined());
  expect(change).toHaveBeenCalledWith(expect.objectContaining({ phase: "cancelled" }));
  button("Resume")?.click();
  await vi.waitFor(() => expect(button("Refresh")).toBeDefined());
  signup = { ...signup, state: "open", remaining: 3 };
  button("Refresh")?.click();
  await vi.waitFor(() => expect(host.textContent).toContain("3 spots left"));
  signup = { ...signup, remaining: 2 };
  button("Confirm Signup")?.click();
  await vi.waitFor(() => expect(host.textContent).toContain("2 spots left"));
  expect(run).not.toHaveBeenCalled();
  signup = { ...signup, approval: true };
  button("Confirm Signup")?.click();
  await vi.waitFor(() => expect(button("Request to Join")).toBeDefined());
  expect(run).not.toHaveBeenCalled();
  button("Request to Join")?.click();
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
});

test("signup conflicts replace stale availability and never invite a blind retry", async () => {
  const open = { ...book, signup: { state: "open" as const, approval: false, remaining: 1 } };
  const form = vi
    .fn()
    .mockResolvedValueOnce(open)
    .mockResolvedValueOnce(open)
    .mockResolvedValue({ ...book, signup: { state: "full", approval: false, remaining: 0 } });
  const { host, run, button } = eventCard(form);
  run.mockResolvedValueOnce({ ok: false, error: { code: "conflict", messageKey: "List full", retryable: false } });
  await vi.waitFor(() => expect(host.textContent).toContain("1 spots left"));
  button("Confirm Signup")?.click();
  await vi.waitFor(() => expect(host.textContent).toContain("Event full"));
  expect(host.textContent).not.toContain("1 spots left");
  expect(button("Try Again")).toBeUndefined();
  expect(button("Refresh")).toBeDefined();
  expect(run).toHaveBeenCalledOnce();
});

test("signup rejects unchanged server failures until explicitly refreshed, and failed checks never write", async () => {
  const open = { ...book, signup: { state: "open" as const, approval: false, remaining: 1 } };
  const form = vi.fn().mockResolvedValue(open);
  const { host, run, button } = eventCard(form);
  run.mockResolvedValueOnce({ ok: false, error: { code: "conflict", messageKey: "List full", retryable: false } });
  await vi.waitFor(() => expect(host.textContent).toContain("1 spots left"));
  button("Confirm Signup")?.click();
  await vi.waitFor(() => expect(button("Refresh")).toBeDefined());
  expect(button("Try Again")).toBeUndefined();
  expect(button("Confirm Signup")).toBeUndefined();
  expect(host.textContent).not.toContain("1 spots left");
  button("Refresh")?.click();
  await vi.waitFor(() => expect(host.textContent).toContain("1 spots left"));
  form.mockRejectedValueOnce(new Error("offline"));
  button("Confirm Signup")?.click();
  await vi.waitFor(() => expect(button("Retry")).toBeDefined());
  expect(run).toHaveBeenCalledOnce();
  button("Retry")?.click();
  await vi.waitFor(() => expect(host.textContent).toContain("1 spots left"));
  expect(run).toHaveBeenCalledOnce();
});

async function loadRealPlugins(...names: string[]) {
  const loaded = await Promise.all(names.map((name) => loadAppSchema(name, true)));
  return loaded.flatMap((entry) =>
    entry ? [{ app: entry.app, title: entry.title, summary: entry.summary, commands: entry.commands }] : [],
  );
}

function fmt(template: string, values?: Readonly<Record<string, unknown>>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values?.[key] ?? ""));
}

function setDomInput(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, next: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, next);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

test("real events.create, update, saveRules, and join schemas drive sections, labels, clearPlan, cap requirement, and partial receipt route", async () => {
  const plugins = await loadRealPlugins("events");
  const startMs = Date.UTC(2060, 4, 10, 14, 0);
  const createDeliv = {
    id: "char-ev-create",
    title: "Create Event",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({
      actions: [
        {
          id: "ev-c1",
          app: "events",
          command: "create",
          label: "Publish",
          args: { title: "Civic Assembly", place: "Courtyard", start: startMs, tz: "UTC", plan: 12 },
        },
      ],
    }),
    createdAt: 1,
    blobs: [],
  };
  const createPreview = previewDeliverable(createDeliv);
  if (createPreview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");
  const runCreate = vi.fn().mockResolvedValue({
    ok: true,
    data: { executed: true, resultJson: JSON.stringify({ id: "ev-1", code: "ev1", slug: "civic-assembly-ev1", unfinished: ["cover"] }) },
  });
  const go = vi.fn();
  const host = render(
    <InlinePluginActionsCard
      job="char-ev"
      deliverable={createDeliv}
      preview={createPreview}
      plugins={plugins}
      receipts={[]}
      cityClosed={false}
      busy={false}
      go={go}
      cards={{
        venues: async () => [],
        form: vi.fn(),
        change: vi.fn(),
        upload: vi.fn(),
        telegram: vi.fn(),
      }}
      runAction={runCreate}
      t={fmt}
    />,
  );
  const btn = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
  await vi.waitFor(() => expect(btn("Publish Event")).toBeDefined());
  expect(host.querySelector("[data-section=details] summary")?.textContent).toContain("Event Details");
  expect(host.querySelector("[data-section=details] summary")?.textContent).toContain("Description, agenda, hosts");
  expect(host.querySelector("[data-section=registration] summary")?.textContent).toContain("Sign-up rules");
  expect(host.querySelector("[data-section=registration] summary")?.textContent).toContain("12 planned · No signup limit · Instant signup");
  expect(host.querySelector("[data-section=features] summary")?.textContent).toContain("Check-in and interaction");
  expect(host.querySelector("[data-section=features] summary")?.textContent).toContain("Off");
  expect(host.textContent).toContain("Expected Attendance");
  expect(host.textContent).toContain("Visibility");

  const linkInput = [...host.querySelectorAll<HTMLInputElement>("[data-section=details] input[type=text]")][0];
  if (!linkInput) throw new Error("Missing Meeting link input");
  setDomInput(linkInput, "https://meet.example.org/civic");
  host.querySelector<HTMLElement>('[aria-label="Require approval"]')?.click();
  host.querySelector<HTMLElement>('[aria-label="Live interaction"]')?.click();
  host.querySelector<HTMLInputElement>('input[value="self"]')?.click();
  await vi.waitFor(() => expect(host.querySelector("[data-section=details] summary")?.textContent).toContain("Meeting link"));
  expect(host.querySelector("[data-section=registration] summary")?.textContent).toContain("Approval required");
  expect(host.querySelector("[data-section=features] summary")?.textContent).toContain("Self check-in · Live interaction");
  await vi.waitFor(() => expect(btn("Publish Event")?.disabled).toBe(false));

  btn("Publish Event")?.click();
  await vi.waitFor(() => expect(runCreate).toHaveBeenCalledOnce());
  expect(JSON.parse(runCreate.mock.calls[0]?.[0].argsJson)).toMatchObject({
    title: "Civic Assembly",
    place: "Courtyard",
    plan: 12,
    link: "https://meet.example.org/civic",
    approve: true,
    live: true,
    checkin: "self",
    scope: "public",
  });
  await vi.waitFor(() => expect(host.textContent).toContain("Event created. Some settings still need attention."));
  btn("View Event")?.click();
  expect(go).toHaveBeenCalledWith("/events/civic-assembly-ev1");

  const updateDeliv = {
    id: "char-ev-update",
    title: "Update Event",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({
      actions: [{ id: "ev-u1", app: "events", command: "update", label: "Edit", args: { event: "ev1" } }],
    }),
    createdAt: 2,
    blobs: [],
  };
  const updatePreview = previewDeliverable(updateDeliv);
  if (updatePreview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");
  const runUpdate = vi.fn().mockResolvedValue({ ok: true, data: { executed: true, resultJson: "{}" } });
  flushSync(() =>
    root?.render(
      <InlinePluginActionsCard
        job="char-ev"
        deliverable={updateDeliv}
        preview={updatePreview}
        plugins={plugins}
        cards={{
          form: async () => ({
            name: "Civic Assembly",
            detail: "Courtyard",
            eventSettings: { scope: "polis", approve: false, plan: 15, cap: 30, checkin: "host" },
          }),
          change: vi.fn(),
          upload: vi.fn(),
          telegram: vi.fn(),
        }}
        receipts={[]}
        cityClosed={false}
        busy={false}
        runAction={runUpdate}
        t={fmt}
      />,
    ),
  );
  await vi.waitFor(() => expect(host.textContent).toContain("Courtyard"));
  expect(btn("Submit")?.disabled).toBe(true);
  const steppers = [...host.querySelectorAll<HTMLInputElement>('input[type="number"]')];
  const planInput = steppers.find((el) => el.value === "15");
  const capInput = steppers.find((el) => el.value === "30");
  if (!planInput || !capInput) throw new Error("Missing plan or cap stepper");
  setDomInput(capInput, "");
  setDomInput(planInput, "");
  await vi.waitFor(() => expect(btn("Submit")?.disabled).toBe(true));
  setDomInput(capInput, "25");
  await vi.waitFor(() => expect(btn("Submit")?.disabled).toBe(false));
  btn("Submit")?.click();
  await vi.waitFor(() => expect(runUpdate).toHaveBeenCalledOnce());
  expect(JSON.parse(runUpdate.mock.calls[0]?.[0].argsJson)).toEqual({
    event: "ev1",
    cap: 25,
    clearPlan: true,
  });

  const joinDeliv = {
    id: "char-ev-join",
    title: "Join Event",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({
      actions: [{ id: "ev-j1", app: "events", command: "join", label: "Join", args: { event: "ev1" } }],
    }),
    createdAt: 3,
    blobs: [],
  };
  const joinPreview = previewDeliverable(joinDeliv);
  if (joinPreview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");
  const runJoin = vi.fn().mockResolvedValue({
    ok: true,
    data: { executed: true, resultJson: JSON.stringify({ id: "ev-1", joined: true, status: "pending" }) },
  });
  flushSync(() =>
    root?.render(
      <InlinePluginActionsCard
        job="char-ev"
        deliverable={joinDeliv}
        preview={joinPreview}
        plugins={plugins}
        cards={{
          form: async () => ({
            name: "Civic Assembly",
            detail: "Courtyard",
            eventSlug: "civic-assembly-ev1",
            signup: { state: "open", approval: true, scope: "polis", remaining: 4 },
          }),
          change: vi.fn(),
          upload: vi.fn(),
          telegram: vi.fn(),
        }}
        receipts={[]}
        cityClosed={false}
        busy={false}
        go={go}
        runAction={runJoin}
        t={fmt}
      />,
    ),
  );
  await vi.waitFor(() => expect(btn("Request to Join")?.disabled).toBe(false));
  expect(host.textContent).toContain("Residents only · Approval required · 4 spots left");
  btn("Request to Join")?.click();
  await vi.waitFor(() => expect(runJoin).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(host.textContent).toContain("Awaiting Approval"));
});

test("real spaces.book schema renders slot choices, People label, Confirm Booking, and Booking Declined warning", async () => {
  const plugins = await loadRealPlugins("spaces");
  const startMs = Date.UTC(2060, 5, 1, 9, 0);
  const hour = 3_600_000;
  const deliv = {
    id: "char-space-book",
    title: "Book Studio",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({
      actions: [
        {
          id: "sp-b1",
          app: "spaces",
          command: "book",
          label: "Choose slot",
          args: { space: "studio", title: "Design Critique", attendees: 6 },
          choices: [
            { id: "slot-1", label: "Morning", args: { start: startMs, end: startMs + hour } },
            { id: "slot-2", label: "Afternoon", args: { start: startMs + 3 * hour, end: startMs + 4 * hour } },
          ],
        },
      ],
    }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliv);
  if (preview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");
  const runBook = vi.fn().mockResolvedValue({
    ok: true,
    data: { executed: true, resultJson: JSON.stringify({ standing: "no" }) },
  });
  const host = render(
    <InlinePluginActionsCard
      job="char-space"
      deliverable={deliv}
      preview={preview}
      plugins={plugins}
      cards={{
        form: async () => ({ name: "Main Studio", detail: "Floor 2", id: "studio" }),
        venues: async () => [{ id: "studio", name: "Main Studio", detail: "Floor 2", capacity: 12, state: "available" }],
        change: vi.fn(),
        upload: vi.fn(),
        telegram: vi.fn(),
      }}
      receipts={[]}
      cityClosed={false}
      busy={false}
      runAction={runBook}
      t={fmt}
    />,
  );
  await vi.waitFor(() => expect(host.querySelector("[data-status=available]")).not.toBeNull());
  expect(host.querySelector("[data-field=slots] input[value=slot-2]")).not.toBeNull();
  expect(host.textContent).toContain("People");
  const confirm = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Confirm Booking");
  await vi.waitFor(() => expect(confirm()?.disabled).toBe(false));
  host.querySelector<HTMLInputElement>("[data-field=slots] input[value=slot-2]")?.click();
  await vi.waitFor(() => expect(confirm()?.disabled).toBe(false));
  confirm()?.click();
  await vi.waitFor(() => expect(runBook).toHaveBeenCalledOnce());
  expect(JSON.parse(runBook.mock.calls[0]?.[0].argsJson)).toEqual({
    space: "studio",
    title: "Design Critique",
    attendees: 6,
    start: startMs + 3 * hour,
    end: startMs + 4 * hour,
  });
  await vi.waitFor(() => expect(host.textContent).toContain("Booking Declined"));
});

test("real secret commands across box-env, embassy, and echo build exact secret payloads and labels", async () => {
  const plugins = await loadRealPlugins("embassy", "echo");
  const cases = [
    {
      id: "sec-box",
      action: { id: "s1", app: "box-env", command: "set", label: "Save Key", args: {} },
      badgeText: "Environment Secret",
      inputLabel: "Secret (ANTHROPIC_API_KEY)",
      expected: { name: "ANTHROPIC_API_KEY", value: "sk-test-123" },
    },
    {
      id: "sec-embassy-key",
      action: { id: "s2", app: "embassy", command: "setKey", label: "Set Key", args: { kind: "openrouter" } },
      badgeText: "Embassy",
      inputLabel: "API Key",
      expected: { kind: "openrouter", value: "sk-test-123" },
    },
    {
      id: "sec-farcaster",
      action: { id: "s3", app: "embassy", command: "setAppKeys", label: "Farcaster", args: { platform: "farcaster" } },
      badgeText: "Embassy",
      inputLabel: "API Key",
      expected: { platform: "farcaster", values: { apiKey: "sk-test-123" } },
    },
    {
      id: "sec-app-custom-field",
      action: { id: "s4", app: "embassy", command: "setAppKeys", label: "X Secret", args: { platform: "x", field: "clientSecret" } },
      badgeText: "Embassy",
      inputLabel: "API Key",
      expected: { platform: "x", values: { clientSecret: "sk-test-123" } },
    },
    {
      id: "sec-provider-creds",
      action: { id: "s5", app: "embassy", command: "setProviderCredentials", label: "Soniox", args: { provider: "soniox" } },
      badgeText: "Embassy",
      inputLabel: "API Key",
      expected: { provider: "soniox", values: { key: "sk-test-123" } },
    },
    {
      id: "sec-echo",
      action: { id: "s6", app: "echo", command: "setProviderKey", label: "Bocha", args: { provider: "bocha" } },
      badgeText: "Echo",
      inputLabel: "API Key",
      expected: { provider: "bocha", key: "sk-test-123" },
    },
  ] as const;

  const host = render(<div />);
  for (const item of cases) {
    const deliv = {
      id: item.id,
      title: item.action.label,
      summary: "",
      kind: "plugin_actions" as const,
      body: JSON.stringify({ actions: [item.action] }),
      createdAt: 1,
      blobs: [],
    };
    const preview = previewDeliverable(deliv);
    if (preview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");
    const run = vi.fn().mockResolvedValue({ ok: true, data: { executed: true, resultJson: "{}" } });
    flushSync(() =>
      root?.render(
        <InlinePluginActionsCard
          job="char-sec"
          deliverable={deliv}
          preview={preview}
          plugins={plugins}
          receipts={[]}
          cityClosed={false}
          busy={false}
          runAction={run}
          t={fmt}
        />,
      ),
    );
    if (item.action.app === "box-env") {
      const nameField = await vi.waitFor(() => {
        const el = host.querySelector<HTMLInputElement>('.dm-schema-field input[type="text"]');
        if (!el) throw new Error("Expected secret name input");
        return el;
      });
      expect(host.querySelector<HTMLButtonElement>("button[data-generated-primary]")?.disabled).toBe(true);
      setDomInput(nameField, "ANTHROPIC_API_KEY");
    }
    const pw = await vi.waitFor(() => {
      const el = host.querySelector<HTMLInputElement>('[data-card="secret_input"] input[type="password"]');
      if (!el) throw new Error("Expected password input");
      return el;
    });
    expect(host.querySelector(".dm-action-target")?.textContent).toContain(item.badgeText);
    expect(pw.getAttribute("aria-label")).toContain(item.inputLabel);
    pw.value = "sk-test-123";
    pw.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(JSON.parse(run.mock.calls[0]?.[0].argsJson)).toEqual(item.expected);
  }
});

test("real garden.setCard, import, and publish schemas drive read-only result cards, strip pure read show actions, and collapse to compact receipts", async () => {
  const plugins = await loadRealPlugins("garden");
  const standaloneDeliv = {
    id: "char-garden-card",
    title: "Update Bio",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({
      actions: [
        {
          id: "g-c1",
          app: "garden",
          command: "setCard",
          label: "Update Card",
          args: {
            bio: "Civic researcher",
            links: [{ label: "Notes", url: "https://www.zuzalu.city/notes" }],
          },
        },
      ],
    }),
    createdAt: 1,
    blobs: [],
  };
  const standalonePreview = previewDeliverable(standaloneDeliv);
  if (standalonePreview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");
  const runStandalone = vi.fn().mockResolvedValue({ ok: true, data: { executed: true, resultJson: "{}" } });
  const host = render(
    <InlinePluginActionsCard
      job="char-garden"
      deliverable={standaloneDeliv}
      preview={standalonePreview}
      plugins={plugins}
      receipts={[]}
      cityClosed={false}
      busy={false}
      runAction={runStandalone}
      t={fmt}
    />,
  );
  await vi.waitFor(() => expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Save")).toBe(true));
  expect(host.querySelector(".dm-garden-site-row")).toBeNull();
  expect(host.querySelectorAll("input, textarea, select")).toHaveLength(0);
  expect(host.textContent).toContain("Civic researcher");
  expect(host.textContent).toContain("Notes");
  expect(host.textContent).not.toContain("Add Link");
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Save")?.click();
  await vi.waitFor(() => expect(runStandalone).toHaveBeenCalledOnce());
  expect(JSON.parse(runStandalone.mock.calls[0]?.[0].argsJson)).toEqual({
    bio: "Civic researcher",
    links: [{ label: "Notes", url: "https://www.zuzalu.city/notes" }],
  });

  const bundleDeliv = {
    id: "char-garden-md",
    title: "Deploy @ada",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({
      actions: [
        {
          id: "g-i1",
          app: "garden",
          command: "import",
          label: "Import Page",
          args: {
            seat: "@ada",
            format: "markdown",
            title: "Ada Notes",
            markdown: "# Welcome",
            publish: false,
            expectedRev: 3,
            expectedOwner: "did:zu:ada",
          },
        },
        { id: "g-p1", app: "garden", command: "publish", label: "Publish", args: { mode: "garden" } },
        { id: "g-s1", app: "garden", command: "show", label: "Show", args: {} },
        { id: "g-c2", app: "garden", command: "setCard", label: "Update Card", args: { seat: "@ada", name: "Ada" } },
      ],
    }),
    createdAt: 2,
    blobs: [],
  };
  const bundlePreview = previewDeliverable(bundleDeliv);
  if (bundlePreview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");
  const runBundle = vi.fn().mockResolvedValue({ ok: true, data: { executed: true, resultJson: JSON.stringify({ handle: "ada" }) } });
  const openCanvas = vi.fn();
  const go = vi.fn();
  flushSync(() =>
    root?.render(
      <InlinePluginActionsCard
        job="char-garden"
        deliverable={bundleDeliv}
        preview={bundlePreview}
        plugins={plugins}
        receipts={[]}
        cityClosed={false}
        busy={false}
        go={go}
        onOpenCanvas={openCanvas}
        runAction={runBundle}
        t={fmt}
      />,
    ),
  );
  await vi.waitFor(() => expect(host.textContent).toContain("@ada Personal Page"));
  expect(host.textContent).toContain("Markdown page");
  expect(host.querySelectorAll("input, textarea, select")).toHaveLength(0);
  expect(host.textContent).not.toMatch(/expectedRev|expectedOwner|# Welcome|Show|studio|Add Link/);
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Preview")?.click();
  expect(openCanvas).toHaveBeenCalledOnce();
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Deploy")?.click();
  await vi.waitFor(() => expect(runBundle).toHaveBeenCalledTimes(3));
  expect(runBundle.mock.calls.map((c) => `${c[0].app}.${c[0].command}`)).toEqual(["garden.import", "garden.publish", "garden.setCard"]);
  await vi.waitFor(() => expect(host.querySelector(".dm-receipt-compact")).not.toBeNull());
  const openPageBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Open Page");
  expect(openPageBtn).toBeDefined();
  openPageBtn?.click();
  expect(go).toHaveBeenCalledWith("/@ada");
});

test("real archive.publishArticle renders Editorial Result Preview with resolved figure strip, zero plumbing, and compact reloaded receipts", async () => {
  const plugins = await loadRealPlugins("archive");
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const createUrlSpy = vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    const next = `blob:editorial-${createdUrls.length + 1}`;
    createdUrls.push(next);
    return next;
  });
  const revokeUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revokedUrls.push(String(url));
  });
  const readFile = vi
    .fn()
    .mockResolvedValueOnce({ bytes: new Uint8Array([137, 80, 78, 71]), type: "image/png" })
    .mockResolvedValueOnce(undefined);

  const deliv = {
    id: "editorial-arc-1",
    title: "Save to Archive",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({
      actions: [
        {
          id: "arc-p1",
          app: "archive",
          command: "publishArticle",
          label: "Save to Archive",
          args: {
            work: "article-chiangmai-notes",
            lang: "zh-Hans",
            title: "清迈漫步笔记",
            subtitle: "城邦与日常协作的记录",
            markdown:
              "# 清迈漫步笔记\n### 城邦与日常协作的记录\n\n这是**加粗**的 `代码` 正文段落。\n\n![DSC07109](cid:bafkreifig111111111111)\n\n第二段记录现场见闻。",
            figures: [
              { photo: "DSC07109.JPG", cid: "bafkreifig111111111111", title: "DSC07109", type: "image/png", w: 1600, h: 1200 },
              { photo: "DSC07110.JPG", cid: "bafkreifig222222222222", title: "DSC07110", type: "image/jpeg", w: 1600, h: 1200 },
            ],
            cover: { cid: "bafkreifig111111111111", type: "image/png", w: 1600, h: 1200 },
          },
        },
      ],
    }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliv);
  if (preview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");
  const go = vi.fn();
  const runAction = vi.fn().mockResolvedValue({
    ok: true,
    data: { executed: true, resultJson: JSON.stringify({ href: "/archive/b/ab12cd?article=zh-Hans", code: "ab12cd" }) },
  });

  const host = render(
    <InlinePluginActionsCard
      job="job-ed"
      deliverable={deliv}
      preview={preview}
      plugins={plugins}
      cards={{
        form: vi.fn(),
        change: vi.fn(),
        upload: vi.fn(),
        telegram: vi.fn(),
        readFile,
      }}
      receipts={[]}
      cityClosed={false}
      busy={false}
      go={go}
      runAction={runAction}
      t={fmt}
    />,
  );

  await vi.waitFor(() => expect(host.querySelector('[data-preview="editorial"]')).not.toBeNull());
  await vi.waitFor(() => expect(host.querySelectorAll("img.dm-editorial-thumb")).toHaveLength(1));
  expect(host.querySelectorAll(".dm-editorial-thumb-placeholder")).toHaveLength(1);
  expect(host.textContent).toContain("简体中文");
  expect(host.textContent).toContain("清迈漫步笔记");
  expect(host.textContent).toContain("城邦与日常协作的记录");
  expect(host.textContent).toContain("这是加粗的 代码 正文段落。");
  expect(host.textContent).toContain("2 images");
  expect(host.querySelectorAll("input, textarea, select")).toHaveLength(0);
  expect(host.textContent).not.toMatch(/###|\*\*|`|Work|bafkrei|DSC07109|\bCid\b|\b1600\b|\b1200\b/);
  expect(readFile).toHaveBeenCalledWith("job-ed", "archive", "bafkreifig111111111111", "image/png");

  [...host.querySelectorAll("button")].find((b) => b.textContent === "Save to Archive")?.click();
  await vi.waitFor(() => expect(host.querySelector(".dm-receipt-compact")).not.toBeNull());
  expect(createUrlSpy).toHaveBeenCalled();
  await vi.waitFor(() => expect(revokedUrls).toEqual(createdUrls));
  const openArticleBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Open Article");
  expect(openArticleBtn).toBeDefined();
  openArticleBtn?.click();
  expect(go).toHaveBeenCalledWith("/archive/b/ab12cd?article=zh-Hans");

  flushSync(() =>
    root?.render(
      <InlinePluginActionsCard
        job="job-ed-reload"
        deliverable={deliv}
        preview={preview}
        plugins={plugins}
        receipts={[
          {
            key: "rec-ed",
            cid: "local:rec-ed",
            by: "owner",
            at: 2,
            job: "job-ed-reload",
            bot: "demos",
            role: "general",
            scope: "self",
            kind: "plugin_actions",
            target: "plugin_command",
            title: "archive.publishArticle",
            targetKeys: ["archive.publishArticle", "arc-p1", "/archive/b/ab12cd?article=zh-Hans"],
            pending: false,
            deliverableId: deliv.id,
          },
        ]}
        cityClosed={false}
        busy={false}
        go={go}
        runAction={vi.fn()}
        t={fmt}
      />,
    ),
  );
  await vi.waitFor(() => expect(host.querySelector(".dm-receipt-compact")).not.toBeNull());
  expect(host.querySelector('[data-preview="editorial"]')).toBeNull();
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Open Article")?.click();
  expect(go).toHaveBeenLastCalledWith("/archive/b/ab12cd?article=zh-Hans");
  revokeUrlSpy.mockRestore();
});

test("reloaded multi-action garden bundles collapse into compact single-row receipts with working Open Page links", async () => {
  const plugins = await loadRealPlugins("garden");
  const deliv = {
    id: "garden-reload-multi",
    title: "Deploy @logan",
    summary: "",
    kind: "plugin_actions" as const,
    body: JSON.stringify({
      actions: [
        { id: "gi-1", app: "garden", command: "import", label: "Import Page", args: { seat: "@logan", format: "static" } },
        { id: "gc-1", app: "garden", command: "setCard", label: "Update Card", args: { seat: "@logan", name: "Logan" } },
      ],
    }),
    createdAt: 1,
    blobs: [],
  };
  const preview = previewDeliverable(deliv);
  if (preview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");
  const go = vi.fn();
  const host = render(
    <InlinePluginActionsCard
      job="job-garden-reload"
      deliverable={deliv}
      preview={preview}
      plugins={plugins}
      receipts={[
        {
          key: "rec-g1",
          cid: "local:rec-g1",
          by: "owner",
          at: 1,
          job: "job-garden-reload",
          bot: "demos",
          role: "general",
          scope: "self",
          kind: "plugin_actions",
          target: "plugin_command",
          title: "garden.import",
          targetKeys: ["garden.import", "gi-1", "/@logan"],
          pending: false,
          deliverableId: deliv.id,
        },
        {
          key: "rec-g2",
          cid: "local:rec-g2",
          by: "owner",
          at: 2,
          job: "job-garden-reload",
          bot: "demos",
          role: "general",
          scope: "self",
          kind: "plugin_actions",
          target: "plugin_command",
          title: "garden.setCard",
          targetKeys: ["garden.setCard", "gc-1"],
          pending: false,
          deliverableId: deliv.id,
        },
      ]}
      cityClosed={false}
      busy={false}
      go={go}
      runAction={vi.fn()}
      t={fmt}
    />,
  );
  await vi.waitFor(() => expect(host.querySelector(".dm-receipt-compact")).not.toBeNull());
  expect(host.querySelectorAll("input, fieldset")).toHaveLength(0);
  const openBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Open Page");
  expect(openBtn).toBeDefined();
  openBtn?.click();
  expect(go).toHaveBeenCalledWith("/@logan");
});

test("interaction contract holds across archive, garden, bulletin, post, events, spaces, embassy, and echo write commands", async () => {
  const plugins = await loadRealPlugins("archive", "garden", "bulletin", "post", "events", "spaces", "embassy", "echo");
  const byApp = new Map(plugins.map((p) => [p.app, p]));
  const expected: readonly [string, string, string | undefined][] = [
    ["archive", "publishArticle", "editorial"],
    ["archive", "saveArticle", "editorial"],
    ["archive", "composeArticle", "editorial"],
    ["archive", "saveRecap", "editorial"],
    ["archive", "createReplay", "summary"],
    ["archive", "addItem", "summary"],
    ["archive", "edit", "summary"],
    ["archive", "newChannel", "summary"],
    ["archive", "remove", "summary"],
    ["garden", "publishArticle", "editorial"],
    ["garden", "unpublishArticle", "summary"],
    ["garden", "republishArticle", "summary"],
    ["garden", "setPage", "editorial"],
    ["garden", "unpublish", "summary"],
    ["garden", "takeName", "summary"],
    ["garden", "setCard", undefined],
    ["garden", "import", undefined],
    ["garden", "publish", undefined],
    ["bulletin", "post", "editorial"],
    ["bulletin", "takeDown", "summary"],
    ["post", "create", "editorial"],
    ["post", "update", "editorial"],
    ["post", "publish", "summary"],
    ["post", "schedule", "summary"],
    ["post", "takeDown", "summary"],
    ["events", "create", undefined],
    ["spaces", "book", undefined],
    ["embassy", "setKey", undefined],
    ["echo", "setProviderKey", undefined],
  ];
  for (const [app, command, previewKind] of expected) {
    const cmd = byApp.get(app)?.commands[command];
    expect(cmd, `${app}.${command} missing`).toBeDefined();
    expect(cmd?.effect, `${app}.${command} effect`).toBe("write");
    const decl = readInteraction(cmd?.args);
    expect(decl, `${app}.${command} readInteraction`).toBeDefined();
    if (previewKind !== undefined) {
      expect(decl?.previewKind, `${app}.${command} previewKind`).toBe(previewKind);
    }
  }
});
