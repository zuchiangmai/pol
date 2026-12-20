// @vitest-environment happy-dom

import { bindCommands } from "@pol/ui/helpers";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { Board, type BoardProps } from "../src/client/page.tsx";
import { boardCommands } from "../src/commands.ts";
import { board, city, me } from "./data.ts";

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
});

async function draw(sub = "", readOnly = false) {
  const el = document.createElement("div");
  document.body.append(el);
  const go = vi.fn();
  const execute = vi.fn(async () => ({ ok: true as const, data: { board } }));
  const commands = bindCommands(boardCommands({ execute }), "board");
  const t = ((s: string) => s) as BoardProps["t"];
  root = createRoot(el);
  await act(async () =>
    root?.render(<Board commands={commands} t={t} go={go} sub={sub} state={{ scope: `${city}/${me}`, board }} readOnly={readOnly} />),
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
test("a closed city shows costs and replay links but no decision or permission controls", async () => {
  const { el, click } = await draw("?task=job", true);
  expect(el.querySelector("textarea")).toBeNull();
  expect(el.querySelector('a[href="/archive/replay"]')).not.toBeNull();
  await click("Costs");
  expect(el.textContent).toContain("180 tokens");
  await click("Agents");
  expect(el.querySelector("fieldset")).toBeNull();
});
