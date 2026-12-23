// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { appId } from "@pol/contract/market";
import type { SyncStatus } from "@pol/device";
import * as locale from "@pol/locale";
import { applyLanguages, domain } from "@pol/locale/words";
import type { EntryProps } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import * as layout from "@pol/ui-layout/client";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { isAppleShortcutPlatform, matchesCommandShortcut, shortcutHint } from "../src/client/command.tsx";
import { UiCityService } from "../src/index.ts";
import { SETTLE } from "../src/state.ts";
import { clockOf } from "../src/status.ts";
import { DROP } from "../src/steady.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context;
let asked: string[] = [];
afterEach(async () => {
  asked = [];
  await root.fiber.dispose();
  document.body.replaceChildren();
  delete document.documentElement.dataset.link;
});

function Page({ renderFactorySlot }: EntryProps<"main", object>): ReactNode {
  return (
    <div className="test-page">
      {renderFactorySlot("city.bar", { title: "便条", picture: { art: "tholos" } }, { fallback: <i className="no-bar" /> })}
      {renderFactorySlot("city.line", {}, { fallback: <i className="no-line" /> })}
      {renderFactorySlot("city.button", {}, { fallback: <i className="no-button" /> })}
    </div>
  );
}

function StatusPage({ renderFactorySlot }: EntryProps<"main", object>): ReactNode {
  return (
    <div className="test-page">
      {renderFactorySlot("city.bar", { title: "便条", picture: { art: "tholos" } })}
      {renderFactorySlot("city.line", {})}
      <div className="standalone-status">{renderFactorySlot("city.status", {})}</div>
    </div>
  );
}

const mount = (box: HTMLElement): ReturnType<Context["use"]> =>
  root.use((ctx: Context) => void ctx.effect(() => root.uiRenderer.mount(box), "test.mount"));

async function start(page: (props: EntryProps<"main", object>) => ReactNode = Page): Promise<{
  box: HTMLElement;
  emit(status: SyncStatus): void;
  city: ReturnType<Context["use"]>;
  mounted: ReturnType<Context["use"]>;
}> {
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  let status: SyncStatus = data.UP;
  root.provide("sync");
  root.set("sync", { status: () => status });
  root.provide("registration");
  root.set("registration", { need: () => void asked.push("need") });
  await root.use(layout, { prefix: "" });
  const city = root.use(UiCityService, {
    city: data.HERE.did,
    own: data.HERE.did,
    host: "",
    label: data.HERE.name,
    about: "",
    other: false,
    index: "",
  });
  await city;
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
  expect(box.querySelector(".v2bar .sigil")).toBeNull();
  expect(box.querySelector(".v2bar .city-bar-word")?.childElementCount).toBe(0);
  expect(box.querySelector(".test-page .city-line")?.getAttribute("aria-hidden")).toBe("true");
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
  await vi.waitFor(() => expect(box.querySelector(".city-bar-word .city-status-pill")?.className).toBe("city-status-pill bad"));
  expect(box.querySelector(".city-bar-word .city-status-count")?.textContent).toBe("1");
  expect(document.documentElement.dataset.held).toBe("unregistered");
  emit(data.UP);
  await vi.waitFor(() => expect(box.querySelector(".city-bar-word .city-status-pill")).toBeNull());
  expect(document.documentElement.dataset.link).toBe("up");
  expect(document.documentElement.dataset.held).toBeUndefined();

  const offlineWhen = clockOf(data.SYNCED, Date.now());
  emit(data.DOWN);
  expect(document.documentElement.dataset.link).toBe("retrying");
  await vi.waitFor(
    () => expect(box.querySelector(".city-bar-word .city-status-pill.off .city-status-label")?.textContent).toBe(`离线 · ${offlineWhen}`),
    { timeout: DROP + 1000 },
  );
  expect(document.documentElement.dataset.link).toBe("down");
  expect(box.querySelector(".test-page > .city-line")?.textContent).toBe("");
  expect(box.querySelector(".test-page > .city-line")?.hasAttribute("data-flow")).toBe(false);
  expect(box.querySelector(".city-line-bar")).toBeNull();
  expect(box.querySelector(".city-btn .city-word")?.textContent).toBe("离线");
});

test("the status capsule shows offline details in a popover and standalone city.status slot", async () => {
  const { box, emit } = await start(StatusPage);

  const when = clockOf(data.SYNCED, Date.now());
  emit({ ...data.DOWN, pending: 2, cut: [{ to: data.HERE.did, type: "ev/*" }] });
  await vi.waitFor(() => expect(box.querySelector(".v2bar .city-status-pill.off .city-status-count")?.textContent).toBe("2"), {
    timeout: DROP + 1000,
  });
  expect(box.querySelector(".standalone-status .city-status-pill.off .city-status-label")?.textContent).toBe(`离线 · ${when}`);

  (box.querySelector(".v2bar .city-status-pill.off") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(document.querySelector(".city-status-pop")).not.toBeNull());
  const pop = document.querySelector(".city-status-pop") as HTMLElement;
  expect(pop.querySelector(".city-status-pop-title")?.textContent).toBe(`离线 · 更新于 ${when}`);
  expect(pop.querySelector(".city-status-pop-note")?.textContent).toBe("本地可正常读写，联网后自动同步");
  expect(pop.querySelector(".city-status-pop-foot")?.textContent).toBe("2 项未发送");
  expect(pop.querySelectorAll(".city-status-dots i")).toHaveLength(2);
  expect(pop.querySelector(".city-status-pop-cut")?.textContent).toBe("只显示最近的记录");
});

test("the status capsule shows syncing progress ring, popover track, and done checkmark", async () => {
  const { box, emit } = await start();

  emit(data.FIRST);
  await vi.waitFor(() => expect(box.querySelector(".v2bar .city-status-pill.both")).not.toBeNull(), { timeout: 2000 });
  const syncPill = box.querySelector(".v2bar .city-status-pill.both") as HTMLButtonElement;
  expect(syncPill.querySelector(".city-status-label")?.textContent).toBe("同步中 43%");
  expect(syncPill.querySelector(".city-status-pct")?.textContent).toBe("43");
  const bar = syncPill.querySelector('[role="progressbar"]');
  expect(bar?.getAttribute("aria-valuenow")).toBe("43");
  expect(box.querySelector(".test-page > .city-line")?.textContent).toBe("");

  syncPill.click();
  await vi.waitFor(() => expect(document.querySelector(".city-status-pop .city-status-pop-track")).not.toBeNull());
  expect(document.querySelector(".city-status-pop-title")?.textContent).toBe("同步中 · 43%");
  expect(document.querySelector<HTMLElement>(".city-status-pop-fill")?.style.width).toBe("43%");

  emit(data.UP);
  await vi.waitFor(() => expect(box.querySelector(".v2bar .city-status-pill.done .city-status-label")?.textContent).toBe("已同步"), {
    timeout: SETTLE + 1000,
  });
  await vi.waitFor(() => expect(box.querySelector(".v2bar .city-status-pill")).toBeNull(), { timeout: 2500 });
}, 10_000);

test("when the city's row unloads, its sheet goes and the page draws what it draws without it", async () => {
  const { box, city, mounted } = await start();
  (box.querySelector(".city-btn") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet.city-sheet")).not.toBeNull());
  expect(root.slots.entriesOfSlot("shell.overlay").some((entry) => entry.options.id === "city-sheet")).toBe(true);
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
  const word = (): HTMLElement => box.querySelector(".city-bar-word button.city-status-pill.bad") as HTMLElement;
  await vi.waitFor(() => expect(word()?.querySelector(".city-status-label")?.textContent).toBe("身份未注册"));
  expect(word().querySelector(".city-status-count")?.textContent).toBe("2");
  word().click();
  expect(asked).toEqual(["need"]);
  expect(document.querySelector(".city-status-pop")).toBeNull();
  expect(document.querySelector(".ui-sheet")).toBeNull();
  (box.querySelector(".city-btn .city-word") as HTMLElement).click();
  expect(asked).toEqual(["need", "need"]);
  (box.querySelector(".city-btn .city-name") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet.city-sheet")).not.toBeNull());
  const note = document.querySelector("button.city-sheet-note.held") as HTMLElement;
  expect(note.textContent).toBe("身份未注册 · 2 项未发送");
  note.click();
  expect(asked).toEqual(["need", "need", "need"]);
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")).toBeNull());
});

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
  await root.fiber.dispose();
  document.body.replaceChildren();
  const plain = await start();
  expect(plain.box.querySelector(".v2bar-acts")).toBeNull();
});

test("the open switcher and command palette follow page plugins through mount, unload and remount", async () => {
  const { box } = await start();
  const pane = (ctx: Context) => {
    ctx.layout.page({
      key: "test.late",
      exact: ["/later"],
      title: () => "Late Page",
      navigation: { order: 2, switcher: true, picture: { app: { icon: "i-gear", color: "blue" } } },
    });
    ctx.layout.page({
      key: "test.early",
      exact: ["/early"],
      title: () => "Early Page",
      navigation: { order: 1, picture: { art: "stoa" } },
    });
  };
  const labels = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent);
  box.querySelector<HTMLButtonElement>(".city-switch")?.click();
  await vi.waitFor(() => expect(document.querySelector(".city-switch-pop")).not.toBeNull());
  expect(labels(".city-switch-app")).toEqual([]);
  const plugin = root.use({ inject: ["layout"], apply: pane });
  await plugin;
  await vi.waitFor(() => expect(labels(".city-switch-app")).toEqual(["Late Page"]));
  await plugin.dispose();
  await vi.waitFor(() => expect(labels(".city-switch-app")).toEqual([]));
  document.querySelector<HTMLButtonElement>(".city-switch-cmd")?.click();
  await vi.waitFor(() => expect(labels(".city-cmd-item-title")).toHaveLength(1));
  const next = root.use({ inject: ["layout"], apply: pane });
  await next;
  await vi.waitFor(() => expect(labels(".city-cmd-item-title").slice(1)).toEqual(["Early Page", "Late Page"]));
  await next.dispose();
  await vi.waitFor(() => expect(labels(".city-cmd-item-title")).toHaveLength(1));
});

function mountPages() {
  root.layout.page({
    key: "page.settings",
    exact: ["/settings"],
    title: () => domain("kiln")("Settings"),
    navigation: { order: 30, switcher: true, picture: { app: { icon: "i-gear", color: "blue" } } },
  });
  root.layout.page({
    key: "page.passport",
    exact: ["/passport"],
    title: () => domain("passport")("Passport"),
    navigation: { order: 20, switcher: true, picture: { app: { icon: "p-passport", color: "blue" } } },
  });
  root.layout.page({
    key: "page.vault",
    exact: ["/settings/vault"],
    title: () => "数据舱",
    navigation: { order: 40, picture: { art: "pithos" } },
  });
}

test("the bar's app switcher pill opens a portaled popover to return to desktop or switch apps", async () => {
  const { box } = await start();
  mountPages();
  const pill = box.querySelector(".v2bar .city-switch") as HTMLButtonElement;
  expect(pill).not.toBeNull();
  expect(document.querySelector(".city-switch-pop")).toBeNull();
  pill.click();
  await vi.waitFor(() => expect(document.querySelector(".city-switch-pop")).not.toBeNull());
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
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    root.provide("sync");
    root.set("sync", { status: () => data.DOWN });
    await root.use(layout, { prefix: "" });
    await root.use(UiCityService, {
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
    (box.querySelector(".city-btn") as HTMLElement).click();
    await vi.waitFor(() => expect(document.querySelector(".ui-sheet.city-sheet .ui-sheet-title")?.textContent).toBe("城"));
    expect(errors.filter((line) => line.includes("useLink") || line.includes("SlotErrorBoundary"))).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

test("app switcher translates pol-published app titles into English and updates reactively on locale/change", async () => {
  try {
    const { box } = await start();
    root.provide("apps");
    root.set("apps", {
      list: () => [
        { id: "pol:events", name: "events", publisher: "pol", title: "活动", icon: "a-sheet", color: "blue", enabled: true },
        { id: "pol:archive", name: "archive", publisher: "pol", title: "档案馆", icon: "a-sheet", color: "blue", enabled: true },
        { id: "res:custom", name: "custom", publisher: "did:zu:alice", title: "清迈厨房", icon: "a-sheet", color: "blue", enabled: true },
      ],
    });
    root.emit("apps/changed");

    mountPages();
    const pill = box.querySelector(".city-switch") as HTMLButtonElement;
    pill.click();
    await vi.waitFor(() => expect(document.querySelector(".city-switch-pop")).not.toBeNull());
    expect([...document.querySelectorAll(".city-switch-app")].map((el) => el.textContent)).toEqual([
      "活动",
      "档案馆",
      "清迈厨房",
      "护照",
      "设置",
    ]);

    await applyLanguages(["en"]);
    await vi.waitFor(() =>
      expect([...document.querySelectorAll(".city-switch-app")].map((el) => el.textContent)).toEqual([
        "Events",
        "Archive",
        "清迈厨房",
        "Passport",
        "Settings",
      ]),
    );
  } finally {
    await applyLanguages(["zh-Hans"]);
  }
});

test("echo with desk: false stays hidden from app switcher while remaining searchable and navigable in Command+K, unlike embedded helper apps", async () => {
  const { box } = await start();
  root.provide("apps");
  root.set("apps", {
    list: () => [
      { id: "pol:events", name: "events", publisher: "pol", title: "活动", icon: "a-sheet", color: "blue", enabled: true },
      { id: "pol:echo", name: "echo", publisher: "pol", title: "回声", icon: "p-echo", color: "ink", enabled: true, desk: false },
      { id: "pol:card", name: "card", publisher: "pol", title: "名片", icon: "a-sheet", color: "blue", enabled: true, desk: false },
    ],
  });
  root.emit("apps/changed");

  const pill = box.querySelector(".city-switch") as HTMLButtonElement;
  pill.click();
  await vi.waitFor(() => expect(document.querySelector(".city-switch-pop")).not.toBeNull());
  const switcherLabels = [...document.querySelectorAll(".city-switch-app")].map((el) => el.textContent);
  expect(switcherLabels).toContain("活动");
  expect(switcherLabels).not.toContain("回声");
  expect(switcherLabels).not.toContain("名片");

  document.querySelector<HTMLButtonElement>(".city-switch-cmd")?.click();
  await vi.waitFor(() => expect(document.querySelector(".city-cmd-sheet")).not.toBeNull());
  const cmdTitles = [...document.querySelectorAll(".city-cmd-item-title")].map((el) => el.textContent);
  expect(cmdTitles).toContain("回声");
  expect(cmdTitles).not.toContain("名片");

  const echoBtn = [...document.querySelectorAll<HTMLButtonElement>(".city-cmd-item")].find(
    (el) => el.querySelector(".city-cmd-item-title")?.textContent === "回声",
  );
  echoBtn?.click();
  await vi.waitFor(() => expect(root.layout.panelInfo.getSnapshot().path).toBe("/echo"));
});

let steppedBack = 0;

function SubPage({ renderFactorySlot }: EntryProps<"main", object>): ReactNode {
  return (
    <div className="test-page">
      {renderFactorySlot("city.bar", {
        title: "清迈影像志",
        picture: { app: { icon: "p-shelves", color: "clay" } },
        goBack: () => {
          steppedBack += 1;
        },
      })}
    </div>
  );
}

test("split capsule provides 1-click home on root pages and step-back plus compact app switcher on sub-pages", async () => {
  steppedBack = 0;

  const { box } = await start();
  const homeChamber = box.querySelector(".city-capsule [data-city-home]") as HTMLButtonElement;
  expect(homeChamber).not.toBeNull();
  expect(homeChamber.getAttribute("aria-label")).toBe("返回桌面");
  homeChamber.click();
  await vi.waitFor(() => expect(root.layout.panelInfo.getSnapshot().path).toBe("/"));

  await root.fiber.dispose();
  document.body.replaceChildren();
  const sub = await start(SubPage);
  const backChamber = sub.box.querySelector(".city-capsule.sub [data-city-back]") as HTMLButtonElement;
  const switcherChamber = sub.box.querySelector(".city-capsule.sub .city-switch.compact") as HTMLButtonElement;
  expect(backChamber).not.toBeNull();
  expect(switcherChamber).not.toBeNull();
  expect(sub.box.querySelector(".v2bar-title")?.textContent).toBe("清迈影像志");
  backChamber.click();
  expect(steppedBack).toBe(1);
  switcherChamber.click();
  await vi.waitFor(() => expect(document.querySelector(".city-switch-pop")).not.toBeNull());
});

function SplitSubPage({ renderFactorySlot }: EntryProps<"main", object>): ReactNode {
  return (
    <div className="test-page">
      {renderFactorySlot("city.bar", {
        title: "工坊",
        subTitle: "活动",
        picture: { art: "stoa", ground: "kiln" },
        goBack: "/workshop",
        splitAt: 960,
      })}
    </div>
  );
}

test("parent address goBack steps up without loops and splitAt keeps root capsule on wide split-panes", async () => {
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true, writable: true });
  window.dispatchEvent(new Event("resize"));
  await start(SplitSubPage);
  root.layout.page({ key: "test.workshop", exact: ["/workshop"], title: () => "工坊" });
  root.slots.inject("main", () => root.slots.register({ name: "main", key: "test.workshop" }, Page));

  expect(document.querySelector(".city-capsule [data-city-home]")).not.toBeNull();
  expect(document.querySelector(".city-capsule.sub")).toBeNull();
  expect(document.querySelector(".city-switch-title")?.textContent).toBe("工坊");

  root.layout.go("/workshop");
  root.layout.go("/test");
  await vi.waitFor(() => expect(document.querySelector(".city-capsule.sub [data-city-back]")).not.toBeNull());

  Object.defineProperty(window, "innerWidth", { value: 375, configurable: true, writable: true });
  window.dispatchEvent(new Event("resize"));
  await vi.waitFor(() => expect(document.querySelector(".city-capsule.sub [data-city-back]")).not.toBeNull());
  expect(document.querySelector(".v2bar-title")?.textContent).toBe("活动");

  history.replaceState({}, "", "/test");
  (document.querySelector(".city-capsule.sub [data-city-back]") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(root.layout.panelInfo.getSnapshot().path).toBe("/workshop"));
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true, writable: true });
});

test("cross-platform Cmd+K / Ctrl+K shortcut opens the command palette, filters destinations, and navigates by keyboard", async () => {
  expect(isAppleShortcutPlatform("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe(true);
  expect(isAppleShortcutPlatform("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(false);
  expect(isAppleShortcutPlatform("Linux x86_64", "Mozilla/5.0 (X11; Linux x86_64)")).toBe(false);
  expect(shortcutHint(true)).toBe("⌘K");
  expect(shortcutHint(false)).toBe("Ctrl+K");

  const input = document.createElement("input");
  expect(matchesCommandShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, target: input }, true)).toBe(
    true,
  );
  expect(matchesCommandShortcut({ key: "k", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, target: input }, true)).toBe(
    false,
  );
  expect(matchesCommandShortcut({ key: "k", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, target: input }, false)).toBe(
    true,
  );
  expect(matchesCommandShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: true }, true)).toBe(
    false,
  );
  expect(
    matchesCommandShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: true }, true),
  ).toBe(false);

  await start();
  const addIntercept = (ev: KeyboardEvent) => {
    if (ev.key === "k" && ev.metaKey) ev.preventDefault();
  };
  window.addEventListener("keydown", addIntercept, true);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  expect(document.querySelector(".city-cmd-sheet")).toBeNull();
  window.removeEventListener("keydown", addIntercept, true);
  root.provide("apps");
  root.set("apps", {
    list: () => [
      {
        id: "pol:events",
        name: "events",
        publisher: "pol",
        byDefault: true,
        title: "活动",
        icon: "p-theatre",
        color: "rose",
        enabled: true,
      },
    ],
  });
  root.emit("apps/changed");

  expect(document.querySelector(".city-cmd-sheet")).toBeNull();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(document.querySelector(".city-cmd-sheet")).not.toBeNull());

  const cmdInput = document.querySelector(".city-cmd-input") as HTMLInputElement;
  expect(cmdInput).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(cmdInput, "events");
  cmdInput.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll(".city-cmd-item").length).toBe(1));
  expect(document.querySelector(".city-cmd-item-title")?.textContent).toBe("活动");

  cmdInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(root.layout.panelInfo.getSnapshot().path).toBe("/events"));
  expect(document.querySelector(".city-cmd-sheet")).toBeNull();
});

test("pointerdown on a city switcher item calls apps.activateByName before click navigation", async () => {
  const { box } = await start();
  const warmed: string[] = [];
  const activated: string[] = [];
  root.provide("apps");
  root.set("apps", {
    list: () => [
      {
        id: "pol:events",
        name: "events",
        publisher: "pol",
        byDefault: true,
        title: "活动",
        icon: "p-theatre",
        color: "rose",
        enabled: true,
      },
    ],
    warmByName: (name: string) => void warmed.push(name),
    activateByName: async (name: string) => void activated.push(name),
  });
  root.emit("apps/changed");

  (box.querySelector(".v2bar .city-switch") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(document.querySelector(".city-switch-pop")).not.toBeNull());
  const eventsBtn = [...document.querySelectorAll<HTMLButtonElement>(".city-switch-app")].find(
    (el) => el.textContent === "活动",
  ) as HTMLButtonElement;
  expect(eventsBtn).toBeDefined();
  eventsBtn.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  expect(warmed).toEqual(["events"]);
  expect(activated).toEqual([]);
  eventsBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  expect(activated).toEqual(["events"]);
});

test("a late archive mounts, fills an open query and preserves the selected result when earlier items arrive", async () => {
  await start();
  root.provide("apps");
  root.set("apps", {
    list: () => [
      {
        id: appId("pol", "archive"),
        name: "archive",
        publisher: "pol",
        byDefault: true,
        title: "Archive",
        icon: "p-shelves",
        color: "clay",
        enabled: true,
      },
    ],
  });
  root.emit("apps/changed");
  const archive = cell({ syncing: true, loadingTranscripts: false, blocks: [] as string[] });
  const invoke = vi.fn(async () => ({ ok: true, data: { items: archive.getSnapshot().blocks.map((code) => ({ title: code, code })) } }));
  root.provide("commandBus");
  root.set("commandBus", { invoke });
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(document.querySelector(".city-cmd-input")).not.toBeNull());
  const input = document.querySelector<HTMLInputElement>(".city-cmd-input");
  if (!input) throw new Error("Search input missing");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "needle");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  root.provide("model.archive");
  root.set("model.archive", { sources: { archive } });
  await vi.waitFor(() => expect(document.querySelector(".city-cmd-empty")?.textContent).toBe("同步中"));
  archive.set({ ...archive.getSnapshot(), blocks: ["needle1", "needle2"] });
  const selected = () => document.querySelector(".city-cmd-item.active .city-cmd-item-title")?.textContent;
  await vi.waitFor(() => expect(selected()).toBe("needle1"));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(selected()).toBe("needle2"));
  archive.set({ syncing: false, loadingTranscripts: true, blocks: ["needle0", "needle1", "needle2"] });
  await vi.waitFor(() => expect(document.querySelectorAll(".city-cmd-item")).toHaveLength(3));
  expect(selected()).toBe("needle2");
  const calls = invoke.mock.calls.length;
  archive.set({ ...archive.getSnapshot(), loadingTranscripts: false });
  await vi.waitFor(() => expect(document.querySelector(".city-cmd-list")?.getAttribute("aria-busy")).toBe("false"));
  expect(invoke).toHaveBeenCalledTimes(calls);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(root.layout.panelInfo.getSnapshot().path).toBe("/archive/b/needle2"));
});
