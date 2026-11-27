// @vitest-environment happy-dom
//
// The row ui-city on dsh's registry, under the layout's frame: a page in
// `main` draws the city's bar, its line and the desktop's city button with
// `renderFactorySlot`, and needs nothing of the city's; the desktop's button opens
// the city's sheet over the page; a status that changes nothing writes
// nothing to the page, one that does shows; the root says how the way to the
// city stands (<html data-link>) for the mark on a record not sent yet; and when the
// row unloads, the sheet goes and the page draws the factories' fallback.

import { cell } from "@pol/app-kit";
import type { SyncStatus } from "@pol/device";
import * as locale from "@pol/locale";
import { type EntryProps, UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import * as layout from "@pol/ui-layout/client";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { UiCityService } from "../src/index.ts";
import { DROP } from "../src/steady.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context;
/** What the kernel's registration was told: a press that needs the identity registered again. */
let asked: string[] = [];
afterEach(async () => {
  asked = [];
  await root.fiber.dispose();
  document.body.replaceChildren();
  delete document.documentElement.dataset.link;
});

/** A page that draws the city's three parts, and says so when one of them is not there. */
function Page({ renderFactorySlot }: EntryProps<"main", object>): ReactNode {
  return (
    <div className="test-page">
      {renderFactorySlot("city.bar", { title: "便条", picture: { art: "tholos" } }, { fallback: <i className="no-bar" /> })}
      {renderFactorySlot("city.line", {}, { fallback: <i className="no-line" /> })}
      {renderFactorySlot("city.button", {}, { fallback: <i className="no-button" /> })}
    </div>
  );
}

/** Draws the root into `box`, for as long as the fiber it returns stays. */
const mount = (box: HTMLElement): ReturnType<Context["plugin"]> =>
  root.plugin((ctx: Context) => void ctx.effect(() => root.uiRenderer.mount(box), "test.mount"));

/** The root with the renderer, the words, the layout's frame, the React layer and a made-up sync; the city's row as a fiber of its own. */
async function start(page: (props: EntryProps<"main", object>) => ReactNode = Page): Promise<{
  box: HTMLElement;
  emit(status: SyncStatus): void;
  city: ReturnType<Context["plugin"]>;
  /** What draws the root into the box: taken off, the page is gone until it is mounted again. */
  mounted: ReturnType<Context["plugin"]>;
}> {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  let status: SyncStatus = data.UP;
  root.provide("sync");
  root.set("sync", { status: () => status });
  root.provide("registration");
  root.set("registration", { need: () => void asked.push("need") });
  await root.plugin(layout, { prefix: "" });
  const city = root.plugin(UiCityService, {
    city: data.HERE.did,
    own: data.HERE.did,
    host: "",
    label: data.HERE.name,
    about: "",
    other: false,
    index: "",
  });
  await city;
  // The standard kit's useMe, useApps and useLink (the React layer's).
  await root.plugin(UiService);
  root.slots.inject("main", () => root.slots.register({ name: "main", key: "test.page" }, page));
  root.layout.page({ key: "test.page", exact: ["/test"], title: () => undefined });
  const box = document.createElement("div");
  document.body.append(box);
  const mounted = mount(box);
  await mounted;
  root.layout.go("/test");
  await vi.waitFor(() => expect(box.querySelector(".test-page .v2bar")).not.toBeNull(), { timeout: 5000 });
  return {
    box,
    emit(next) {
      status = next;
      root.emit("sync/status");
    },
    city,
    mounted,
  };
}

test("a page draws the city's bar, line and button; the bar has no city's mark, and the desktop's button opens the city's sheet", async () => {
  const { box } = await start();
  expect(box.querySelector(".v2bar h1")?.textContent).toBe("便条");
  // Only the desktop switches cities: the bar says nothing of the city while all is well, and has nothing to press.
  expect(box.querySelector(".v2bar .sigil")).toBeNull();
  expect(box.querySelector(".v2bar .city-bar-word")?.childElementCount).toBe(0);
  // With nothing to say, the line is the road's hairline: there, saying nothing.
  expect(box.querySelector(".test-page .city-line")?.hasAttribute("data-flow")).toBe(false);
  expect(box.querySelector(".test-page .city-line")?.textContent).toBe("");
  expect(box.querySelector(".test-page .city-btn .city-name")?.textContent).toBe(data.HERE.name);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  (box.querySelector(".city-btn") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet.city-sheet .ui-sheet-title")?.textContent).toBe("城"));
  expect(document.querySelector(".city-pick.on")?.textContent).toBe(`${data.HERE.name}✓`);
  (document.querySelector(".city-sheet-ok") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")).toBeNull());
});

test("the same status again writes nothing to the page; one that changes shows, on the parts and on the page's root", async () => {
  const { box, emit } = await start();
  const changes: MutationRecord[] = [];
  const watch = new MutationObserver((records) => changes.push(...records));
  watch.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  for (let i = 0; i < 5; i++) emit({ ...data.UP });
  await new Promise((resolve) => setTimeout(resolve, 20));
  watch.disconnect();
  expect(changes).toEqual([]);

  emit({ ...data.UP, held: "unregistered", pending: 1 });
  await vi.waitFor(() => expect(box.querySelector(".city-bar-word .city-word")?.className).toBe("city-word bad"));
  expect(document.documentElement.dataset.held).toBe("unregistered");
  emit(data.UP);
  await vi.waitFor(() => expect(box.querySelector(".city-bar-word .city-word")).toBeNull());
  expect(document.documentElement.dataset.link).toBe("up");
  expect(document.documentElement.dataset.held).toBeUndefined();

  // A way gone is said once it has held a moment (steady.ts), on the parts and on the page's root.
  emit(data.DOWN);
  expect(document.documentElement.dataset.link).toBe("retrying");
  await vi.waitFor(() => expect(box.querySelector(".city-bar-word .city-word")?.textContent).toBe("离线"), { timeout: DROP + 1000 });
  // 离线 is said, not pressed.
  expect(box.querySelector(".city-bar-word button")).toBeNull();
  expect(document.documentElement.dataset.link).toBe("down");
  expect(box.querySelector(".test-page > .city-line")?.getAttribute("data-flow")).toBe("off");
  expect(box.querySelector(".city-line-bar")?.className).toBe("city-line-bar off");
  expect(box.querySelector(".city-btn .city-word")?.textContent).toBe("离线");
});

test("when the city's row unloads, its sheet goes and the page draws what it draws without it", async () => {
  const { box, city, mounted } = await start();
  (box.querySelector(".city-btn") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet.city-sheet")).not.toBeNull());
  expect(root.slots.entriesOfSlot("shell.overlay").some((entry) => entry.options.id === "city-sheet")).toBe(true);
  // The root is drawn in dsh's session scope, which is the city's row's: the page is taken off while the row goes, and
  // drawn again with a scope that binds no city, as a page with no such row would have.
  await mounted.dispose();
  await city.dispose();
  const none = { key: undefined, hooks: {}, keyedHooks: {}, props: { cityId: undefined } };
  const unbound = { getSnapshot: () => none, subscribe: () => () => {} };
  root.slots.installScope("session", { current: unbound, bindingSource: () => unbound } as never);
  root.slots.provideRoot({ hooks: { city: cell({ did: "", name: "", loaded: true, resident: false, roles: [] }) } });
  await mount(box);
  await vi.waitFor(() => expect(box.querySelector(".test-page .v2bar")).toBeNull());
  expect([".no-bar", ".no-line", ".no-button"].map((s) => box.querySelector(s) !== null)).toEqual([true, true, true]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(root.slots.entriesOfSlot("shell.overlay").some((entry) => entry.options.id === "city-sheet")).toBe(false);
});

test("while only the person can register their identity again, a press on 身份未注册 asks them; the rest of the desktop's button opens the sheet, whose note and 申请加入 ask too", async () => {
  const { box, emit } = await start();
  emit(data.UNREGISTERED);
  const word = (): HTMLElement => box.querySelector(".city-bar-word button.city-word") as HTMLElement;
  await vi.waitFor(() => expect(word().textContent).toBe("身份未注册"));
  word().click();
  expect(asked).toEqual(["need"]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  (box.querySelector(".city-btn .city-word") as HTMLElement).click();
  expect(asked).toEqual(["need", "need"]);
  (box.querySelector(".city-btn .city-name") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet.city-sheet")).not.toBeNull());
  const note = document.querySelector("button.city-sheet-note.held") as HTMLElement;
  expect(note.textContent).toBe("身份未注册 · 2 项未发送");
  note.click();
  expect(asked).toEqual(["need", "need", "need"]);
  // The sheet makes way for the one that asks for the key.
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")).toBeNull());
});

/** A page that gives the bar what it does most, in both forms of the bar: with the app switcher, and with the way back. */
function WithActions({ renderFactorySlot }: EntryProps<"main", object>): ReactNode {
  const actions = <button type="button">添加素材</button>;
  return (
    <div className="test-page">
      <div className="switcher">{renderFactorySlot("city.bar", { title: "档案馆", picture: { art: "tholos" }, actions })}</div>
      <div className="stepped">{renderFactorySlot("city.bar", { title: "档案馆", picture: { art: "tholos" }, goBack: true, actions })}</div>
    </div>
  );
}

test("what a page does most is at the bar's right, just before the city's word, in either form of the bar", async () => {
  const { box } = await start(WithActions);
  for (const form of [".switcher", ".stepped"]) {
    const bar = box.querySelector(`${form} .v2bar`) as HTMLElement;
    const kids = [...bar.children];
    expect(kids.at(-1)?.className, form).toBe("city-bar-word");
    expect(kids.at(-2)?.className, form).toBe("v2bar-acts");
    expect(bar.querySelector(".v2bar-acts button")?.textContent, form).toBe("添加素材");
  }
  // A page that gives none has no place for them.
  await root.fiber.dispose();
  document.body.replaceChildren();
  const plain = await start();
  expect(plain.box.querySelector(".v2bar-acts")).toBeNull();
});

test("the bar's app switcher pill opens a portaled popover to return to desktop or switch apps", async () => {
  const { box } = await start();
  const pill = box.querySelector(".v2bar .city-switch") as HTMLButtonElement;
  expect(pill).not.toBeNull();
  expect(document.querySelector(".city-switch-pop")).toBeNull();
  pill.click();
  await vi.waitFor(() => expect(document.querySelector(".city-switch-pop")).not.toBeNull());
  // Portaled into .ui-portals outside the header container so overflow:hidden and backdrop-filter never clip or trap it.
  expect(box.querySelector(".city-switch-pop")).toBeNull();
  expect(document.querySelector(".ui-portals .city-switch-pop")).not.toBeNull();
  const homeBtn = document.querySelector(".city-switch-home") as HTMLButtonElement;
  expect(homeBtn.textContent).toContain(data.HERE.name);
  const apps = [...document.querySelectorAll(".city-switch-app")].map((el) => el.textContent);
  expect(apps).toContain("护照");
  expect(apps).not.toContain("数据舱");
  expect(apps).toContain("设置");
  homeBtn.click();
  await vi.waitFor(() => expect(root.layout.panelInfo.getSnapshot().path).toBe("/"));
  expect(document.querySelector(".city-switch-pop")).toBeNull();
});

test("city-sheet waits for UiService before mounting in shell.overlay so out-of-order boot never crashes SlotErrorBoundary", async () => {
  const errors: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...args) => {
    errors.push(args.map(String).join(" "));
  });
  try {
    root = new Context();
    await root.plugin(ViewService);
    await root.plugin(renderer);
    await root.plugin(locale);
    root.provide("sync");
    root.set("sync", { status: () => data.DOWN });
    await root.plugin(layout, { prefix: "" });
    await root.plugin(UiCityService, {
      city: data.HERE.did,
      own: data.HERE.did,
      host: "",
      label: data.HERE.name,
      about: "",
      other: false,
      index: "",
    });
    root.slots.inject("main", () => root.slots.register({ name: "main", key: "test.page" }, Page));
    root.layout.page({ key: "test.page", exact: ["/test"], title: () => undefined });
    const box = document.createElement("div");
    document.body.append(box);
    const mounted = mount(box);
    await mounted;
    root.layout.go("/test");
    await vi.waitFor(() => expect(box.querySelector(".test-page .city-btn")).not.toBeNull(), { timeout: 5000 });
    expect(errors.filter((line) => line.includes("useLink") || line.includes("SlotErrorBoundary"))).toEqual([]);

    await root.plugin(UiService);
    (box.querySelector(".city-btn") as HTMLElement).click();
    await vi.waitFor(() => expect(document.querySelector(".ui-sheet.city-sheet .ui-sheet-title")?.textContent).toBe("城"));
    expect(errors.filter((line) => line.includes("useLink") || line.includes("SlotErrorBoundary"))).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});
