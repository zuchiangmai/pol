// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { standardKit } from "@pol/ui/testing";
import { Profiler, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { projectChat } from "../src/chat.ts";
import { actionName, ReviewValue } from "../src/client/action-review.tsx";
import { HomeComposer } from "../src/client/composer.tsx";
import { HomeChatStage, InlinePluginActionsCard } from "../src/client/home-chat.tsx";
import { Markdown } from "../src/client/markdown.tsx";
import { Message, UserText } from "../src/client/message-actions.tsx";
import { tableCsv, tableHtml, tableText } from "../src/client/message-export.ts";
import { demosUiStore, draftFor } from "../src/client/store.ts";
import * as demos from "../src/index.ts";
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
      draft = draft ? `${draft} chunk-${step}` : `chunk-${step}`;
      renderStage({ ...baseTask, draftText: draft, updatedAt: 200_000 + step * 50 });
    }

    const finalNodes = [...box.querySelectorAll<HTMLElement>("[data-chat-message]")];
    expect(finalNodes).toHaveLength(101);
    for (let i = 0; i < 100; i++) {
      expect(finalNodes[i]).toBe(initialNodes[i]);
    }
    expect(finalNodes[100]?.textContent).toContain("chunk-20");
    expect(box.querySelector(".dm-thinking-row")).toBeNull();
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

test("event publishing keeps the audience visible when a proposal only mentions the title", async () => {
  const action = {
    app: "events",
    command: "create",
    label: "Publish",
    args: { title: "Open studio" },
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
                fields: { title: { type: "string" }, scope: { type: "string", enum: ["public", "polis", "link"] } },
                req: ["title"],
                interaction: { action: "publish", fields: { title: { control: "text" }, scope: { control: "slots" } } },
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
  get('input[value="polis"]').click();
  await vi.waitFor(() => expect(host.querySelector<HTMLInputElement>('input[value="polis"]')?.checked).toBe(true));
  get("[data-generated-primary]").click();
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(JSON.parse(run.mock.calls[0]?.[0].argsJson)).toEqual({ title: "Open studio", scope: "polis" });
});
