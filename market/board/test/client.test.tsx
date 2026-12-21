// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { bindCommands } from "@pol/ui/helpers";
import { act, useMemo, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { Board, type BoardProps } from "../src/client/page.tsx";
import { boardCommands } from "../src/commands.ts";
import * as app from "../src/index.ts";
import type { boardModel } from "../src/model.ts";
import { board, city, me, task } from "./data.ts";

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
});

async function draw(sub = "", readOnly = false, snapshot = board) {
  const el = document.createElement("div");
  document.body.append(el);
  const go = vi.fn();
  const execute = vi.fn(async () => ({ ok: true as const, data: { board: snapshot } }));
  const commands = bindCommands(boardCommands({ execute }), "board");
  const t = ((s: string) => s) as BoardProps["t"];
  root = createRoot(el);
  await act(async () =>
    root?.render(
      <Board commands={commands} t={t} go={go} sub={sub} state={{ scope: `${city}/${me}`, board: snapshot }} readOnly={readOnly} />,
    ),
  );
  async function click(label: string, selector = "button") {
    const button = Array.from(el.querySelectorAll<HTMLElement>(selector)).find((b) => b.textContent === label);
    if (!button) throw new Error(`Missing ${label}`);
    await act(async () => button.click());
  }
  return { el, click, execute, go };
}
test("work group opens on the right task and approval requires an explicit second click", async () => {
  const { el, click, execute, go } = await draw("?task=job");
  expect(el.textContent).toContain("I found two versions.");
  await click("Open Chat", "a");
  expect(go).toHaveBeenCalledWith("/demos?room=room");
  await click("Approve", "summary");
  expect(execute).toHaveBeenCalledTimes(1);
  await click("Approve");
  expect(execute).toHaveBeenLastCalledWith({ action: "approve", id: "job", revision: 4, text: "", confirmed: true }, undefined);
});
test("a tested edit keeps the live version visible, separate and pausable", async () => {
  const { el, click, execute } = await draw();
  await click("Rules");
  expect(el.textContent).toContain("Report only · $5");
  await click("Pause");
  expect(execute).toHaveBeenLastCalledWith({ action: "pause", id: "rule", revision: 5 }, undefined);
  await click("Enable", "summary");
  expect(el.textContent).toContain("$10.00");
  expect(execute).toHaveBeenCalledTimes(2);
  await click("Enable");
  expect(execute).toHaveBeenLastCalledWith({ action: "enable", id: "rule", revision: 5, confirmed: true }, undefined);
});
test("the assigning editor can be paused but cannot be selected for slides", async () => {
  const { el, click, execute } = await draw();
  await click("Agents");
  const card = Array.from(el.querySelectorAll("article")).find((a) => a.textContent?.includes("Assigning editor"));
  expect(card).toBeDefined();
  expect(card?.textContent).not.toContain("Open tasks");
  await click("Pause");
  expect(execute).toHaveBeenLastCalledWith({ action: "pauseAgent", id: "assigning-editor", revision: 1 }, undefined);
  await click("Rules");
  await click("New Rule");
  expect(el.querySelectorAll('option[value="materials"]')).toHaveLength(2);
  expect(el.querySelector('option[value="assigning-editor"]')).toBeNull();
});

test("each open task counts only for its current agent and editorial progress excludes idle and finished events", async () => {
  const { el, click } = await draw("", false, {
    ...board,
    tasks: [task, { ...task, id: "past", status: "completed" }],
    editorial: [
      ...board.editorial,
      ...["writing", "queued", "waiting", "published", "paused", "stopped", "failed", "revoked"].map((assignment) => ({
        event: assignment,
        title: assignment,
        owner: me,
        href: "",
        replay: "waiting",
        assignment,
        updatedAt: 100000,
        canOpen: false,
      })),
    ],
  });
  await click("Agents");
  const agent = (name: string) => Array.from(el.querySelectorAll("article")).find((a) => a.querySelector("h3")?.textContent === name);
  expect(agent("materials")?.textContent).toContain("0 Open tasks");
  expect(agent("pairing")?.textContent).toContain("1 Open tasks");
  const editor = agent("Assigning editor");
  expect(editor?.textContent).toContain("In progress · 1");
  expect(editor?.textContent).toContain("Queued · 1");
  expect(editor?.textContent).toContain("Waiting for materials · 2");
  expect(editor?.textContent).toContain("Review needed · 1");
  const replay = agent("Replay agent");
  expect(replay?.textContent).toContain("Processing · 1");
  expect(replay?.textContent).toContain("Check quality · 1");
  expect(replay?.querySelector("fieldset")).toBeNull();
  await act(async () => replay?.querySelector("button")?.click());
  expect(el.textContent).toContain("Neighborhood Assembly");
});

test("same-minute events show their own specialist work and never claim an ambiguous replay", async () => {
  const event = board.editorial[0];
  if (!event) throw new Error("Missing event");
  const { el, click } = await draw("", false, {
    ...board,
    editorial: ["one", "two", "shared", "shared"].map((key, i) => ({ ...event, event: String(i), href: "/archive/b/" + key })),
    tasks: [
      { ...task, href: "/archive/b/one" },
      { ...task, id: "past", status: "completed", href: "/archive/b/two" },
      { ...task, id: "other", status: "terminated", href: "/archive/b/shared" },
    ],
  });
  await click("Editorial");
  const cards = Array.from(el.querySelectorAll("article"));
  expect(cards[0]?.textContent).toContain("pairing");
  expect(cards[0]?.textContent).toContain("Review needed");
  expect(cards[1]?.textContent).toContain("Completed");
  for (const card of cards.slice(2)) expect(card.textContent).not.toContain("pairing");
  await act(async () => cards[0]?.querySelector("button")?.click());
  expect(el.textContent).toContain("Check page 4");
});

test("the city board shows replay and assignment status per event and only links the host to private work", async () => {
  const { el, click, execute, go } = await draw();
  await click("Editorial");
  const cards = Array.from(el.querySelectorAll("article"));
  expect(cards).toHaveLength(4);
  const assembly = cards.find((item) => item.textContent?.includes("Neighborhood Assembly"));
  expect(assembly?.textContent).toContain("Ready");
  expect(assembly?.textContent).toContain("Draft ready for review");
  expect(assembly?.textContent).toContain("You");
  expect(assembly?.querySelector('a[href="/archive/e/assembly"]')).not.toBeNull();
  expect(el.querySelectorAll('a[href^="/demos?work=1"]')).toHaveLength(1);
  const reading = cards.find((item) => item.textContent?.includes("Reading Group"));
  expect(reading?.textContent).toContain("Check quality");
  expect(reading?.textContent).toContain("Check recording");
  expect(reading?.querySelector("a")).toBeNull();
  expect(el.textContent).toContain("Slides needed");
  expect(el.textContent).toContain("Processing");
  expect(el.textContent).toContain("Unassigned");
  expect(el.querySelector("article button, article textarea")).toBeNull();
  await click("Open Archive", "a");
  expect(go).toHaveBeenLastCalledWith("/archive/e/assembly");
  await click("Open Assistant", "a");
  expect(go).toHaveBeenLastCalledWith("/demos?work=1&eventRef=did%3Azu%3Aowner~assembly");
  expect(execute).toHaveBeenCalledTimes(1);
});

test("the editor links to event progress without showing another host’s assistant or non-Archive links", async () => {
  const { el, click } = await draw("", false, {
    ...board,
    editorial: board.editorial.map((entry) => ({ ...entry, href: "/post", canOpen: entry.owner !== me })),
  });
  await click("Agents");
  await click("View Events");
  expect(el.textContent).toContain("Neighborhood Assembly");
  expect(el.querySelector("article a")).toBeNull();
});

test("a closed city shows costs and replay links but no decision or permission controls", async () => {
  const { el, click } = await draw("?task=job", true);
  expect(el.querySelector("textarea")).toBeNull();
  expect(el.querySelector('a[href="/archive/replay"]')).not.toBeNull();
  await click("Costs");
  expect(el.textContent).toContain("180 tokens");
  await click("Agents");
  expect(el.querySelector("fieldset")).toBeNull();
  await click("View Events");
  expect(el.querySelector('a[href="/archive/e/assembly"]')).not.toBeNull();
  expect(el.querySelector('a[href^="/demos?work=1"]')).toBeNull();
});

function ConnectedBoard({ model }: { model: ReturnType<typeof boardModel> }) {
  const commands = useMemo(() => bindCommands(model.commands, "board"), [model]);
  const { subscribe, getSnapshot } = model.sources.state;
  const state = useSyncExternalStore(subscribe, getSnapshot);
  const t = ((s: string) => s) as BoardProps["t"];
  return <Board commands={commands} t={t} go={vi.fn()} sub="" state={state} readOnly={false} />;
}

async function waitingBoard(fakeTime = false) {
  const device = start(app, { me, city, roles: ["coordinator"] });
  onTestFinished(() => device.dispose());
  await device.settle();
  if (fakeTime) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
  }
  const model = device.model<ReturnType<typeof boardModel>>("board");
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () => root?.render(<ConnectedBoard model={model} />));
  return { el, device };
}

test("a slow workflow connection opens the board on arrival and discards late reads from the previous connection", async () => {
  const { el, device } = await waitingBoard();
  expect(el.textContent).not.toContain("offline");
  expect(el.querySelector('[aria-busy="true"]')).toBeTruthy();
  expect(el.textContent).toContain("Editorial");
  expect(el.textContent).not.toContain("Try Again");
  let fail = () => {};
  const slow = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        fail = () => reject(new Error("lost"));
      }),
  );
  await act(async () => device.serve("workflow", slow));
  expect(slow).toHaveBeenCalledTimes(1);
  await act(async () => device.serve("workflow", undefined));
  expect(el.textContent).not.toContain("offline");
  await act(async () => device.serve("workflow", async () => ({ board }) as never));
  expect(el.textContent).toContain("Session recording");
  await act(async () => fail());
  expect(el.querySelector('[role="alert"]')).toBeNull();
  expect(el.textContent).toContain("Session recording");
  await act(async () => device.serve("workflow", undefined));
  expect(el.textContent).not.toContain("Session recording");
});

test("a missing workflow offers retry after the discovery window and recovers without an old warning", async () => {
  const { el, device } = await waitingBoard(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(24_999);
  });
  expect(el.textContent).not.toContain("Try Again");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  const retry = el.querySelector<HTMLButtonElement>(".cb-empty button");
  expect(retry?.textContent).toBe("Try Again");
  await act(async () => retry?.click());
  expect(el.querySelector('[aria-busy="true"]')).toBeTruthy();
  await act(async () => device.serve("workflow", async () => ({ board }) as never));
  expect(el.textContent).toContain("Session recording");
  expect(el.textContent).not.toContain("Try Again");
});
