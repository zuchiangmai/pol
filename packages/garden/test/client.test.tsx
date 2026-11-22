// @vitest-environment happy-dom
//
// garden's interface plugin (client/index.ts) on dsh's registry: a
// resident's page at /@name is its own, address and all. With no app that
// reads residents' pages it says there is no garden to find, under the way
// back to the city; an app's reader in the place it leaves (garden.reader) is
// drawn instead, given the name and the page within the site; the page, its
// address and its place go with the plugin.

import * as locale from "@pol/ui/locale";
import * as renderer from "@pol/ui/renderer";
import { applyLanguages } from "@pol/ui/words";
import { MISSING_PAGE } from "@pol/ui-layout";
import { framed } from "@pol/ui-layout/testing";
import { Context } from "cordis";
import { act, createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context;
afterEach(async () => {
  vi.useRealTimers();
  await root.fiber.dispose();
  document.body.replaceChildren();
});

/** A reader as 花园's is: it says whose page and which page it was given. */
function Reader({ sub }: { readonly sub: string }): ReactNode {
  return createElement("p", { className: "test-reader" }, `读 ${sub}`);
}

test("/@name is the plugin's page: opening while a reader may still come, no garden to find with none, the reader with one, and nothing once the plugin goes", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root, { city: "did:zu:city", label: "清迈" });
  const plugin = root.plugin(client);
  await plugin;
  const layout = root.layout;
  const missing = { key: MISSING_PAGE, sub: "" };
  const { box } = frame;

  // The page's own wait for a reader runs on a clock this test moves.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  layout.go("/@Ada");
  expect(layout.entriesAt(layout.panelInfo.getSnapshot())).toEqual([{ key: "garden.person", sub: "Ada" }, missing]);
  expect(layout.titleOf(layout.panelInfo.getSnapshot())).toBe("@Ada");
  // The device has not said which apps it has: a reader may still come, so the page only says it is opening, and
  // nothing of the city's is around it.
  await vi.waitFor(() => expect(box.querySelector(".person-opening")?.textContent).toBe("正在打开"));
  expect(box.querySelector("a.back")).toBeNull();
  // None came in time: there is no garden to find, for the name as it is written lower-case.
  act(() => void vi.advanceTimersByTime(15_000));
  vi.useRealTimers();
  await vi.waitFor(() => expect(box.querySelector(".kit")?.textContent).toContain("未找到花园"));
  expect(box.querySelector(".kit")?.textContent).toContain("@ada");

  // An app's reader in the place the page leaves: it draws the page, given the name and the page within the site.
  const reader = root.plugin({
    name: "test.reader",
    inject: ["slots"],
    apply: (ctx: Context) => {
      ctx.slots.inject("garden.reader", () => ctx.slots.register({ name: "garden.reader", id: "test" }, Reader));
    },
  });
  await reader;
  await vi.waitFor(() => expect(box.querySelector(".ui-root.v02 .test-reader")?.textContent).toBe("读 Ada"));
  expect(box.querySelector(".kit")).toBeNull();
  layout.go("/@Ada/%E7%95%AA%E8%8C%84");
  await vi.waitFor(() => expect(box.querySelector(".test-reader")?.textContent).toBe("读 Ada/番茄"));

  // The reader goes: the line again.
  await reader.dispose();
  await vi.waitFor(() => expect(box.querySelector(".kit")?.textContent).toContain("未找到花园"));

  // The plugin goes: its page, its address and its place with it.
  await plugin.dispose();
  expect(layout.entriesAt(layout.panelInfo.getSnapshot())).toEqual([missing]);
  expect(layout.pages().some((p) => p.key === "garden.person")).toBe(false);
});
