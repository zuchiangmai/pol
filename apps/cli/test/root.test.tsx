// @vitest-environment happy-dom
//
// The page's one React tree, as the page starts it (apps/web main.ts): the
// page profile through the loader, with no network at all (zumind 0143), and
// the renderer mounted on <main id="app">. The layout's frame occupies the
// root: the desktop is drawn (a visitor's, with nothing over it, when nobody
// is here: a write they start asks them for an identity), and the loading
// page is told; a move to another
// page puts its name in the tab, says it to screen readers and moves focus to
// it, and going back scrolls the page to where it was left; a new language
// draws the page again without taking the tree down; the desktop keeps its
// nodes when the apps change, and a record it does not read draws nothing
// again; a view that came with
// pol (设置) and an interface plugin's page (工坊) are drawn in `main`; and when the city's
// row, which the frame's session scope is, does not come up, the page does
// not start. An app installed and removed: samples.test.tsx.

import { createServer, type Server, type Socket } from "node:net";
import { type App, BootError, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { applyLanguages, domain } from "@pol/locale/words";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { profiles } from "../src/profiles.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

beforeEach(() => {
  history.replaceState(null, "", "/");
  window.scrollTo(0, 0);
  document.title = "";
  delete document.documentElement.dataset.polReady;
});

afterEach(async () => {
  await page?.dispose();
  page = undefined;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => (silent ? silent.close(() => resolve()) : resolve()));
  silent = undefined;
});

/** A host that takes the connection and never answers, as a stuck relay does. */
function silentHost(): Promise<string> {
  return new Promise((resolve, reject) => {
    silent = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1", () => {
      const address = silent?.address();
      if (typeof address === "object" && address !== null) resolve(`http://127.0.0.1:${address.port}`);
      else reject(new Error("no port"));
    });
  });
}

/** The way out to the city's host goes nowhere: every request through ctx.link fails as a browser with no network fails it. */
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

function layer(nowhere: string): Layer {
  return {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "insert", row: { id: "offline", name: "test-offline" } },
      { op: "config", id: "link", config: { origin: nowhere } },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: nowhere, dev: true } },
      { op: "config", id: "places", config: { directory: nowhere, dev: true } },
      // The workshop shows this page's city, as main.ts configures it; its catalogue is not asked for in these tests.
      {
        op: "config",
        id: "app-workshop",
        config: { city: "did:zu:q4cm5j2xk7hvn3oaz6t2wplb", label: "测试城", catalog: `${nowhere}/market/index.json`, followAfterMs: 0 },
      },
    ],
  };
}

/** The page's module table, as apps/web main.ts has it: the shell's own core plugins too. */
const MODULES = {
  ...deviceModules,
  ...pageModules,
  "@pol/app-hall": () => import("@pol/app-hall"),
  "@pol/app-workshop": () => import("@pol/app-workshop"),
  "test-offline": async () => OFFLINE,
};

/** The page started at `address` with no network at all, and the renderer mounted on <main id="app">, as main.ts does. */
async function open(address = "/"): Promise<{ ctx: Context; app: HTMLElement }> {
  history.replaceState(null, "", address);
  // What does not go through ctx.link fails as the browser's fetch would with no network.
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  const app = Object.assign(document.createElement("main"), { id: "app" });
  document.body.append(app);
  const { ctx } = page;
  ctx.inject(["uiRenderer"], (c: Context) => {
    c.effect(() => c.uiRenderer.mount(app), "page.mount");
  });
  return { ctx, app };
}

const tShell = domain("pol-shell");

test("the page is one tree: the frame on the root, the desktop in main, the line at its foot over it, and the loading page told", async () => {
  const { app } = await open("/");
  await vi.waitFor(() => expect(app.querySelector(".pol-page #desk .tile.add")).not.toBeNull(), { timeout: 5000 });
  // Nobody on this device: a visitor's desktop, with nothing over it (asked for an identity only when it is needed).
  expect(app.querySelector(".welcome")).toBeNull();
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(app.querySelector("#route-announcer")).not.toBeNull();
  expect(app.querySelector("#toast")).not.toBeNull();
  // Everything in the page is in the one container: nothing is drawn beside it but the widgets' own boxes.
  expect(app.querySelectorAll(".pol-page")).toHaveLength(1);
  await vi.waitFor(() => expect(document.documentElement.dataset.polReady).toBe("1"));
  // The page is opened, not moved to: focus is not taken, nothing is said.
  expect(document.activeElement).not.toBe(app.querySelector(".pol-page"));
  expect(app.querySelector("#route-announcer")?.textContent).toBe("");
});

test("a move names the page in the tab, says it, moves focus to it; going back scrolls to where the page was left", async () => {
  const { ctx, app } = await open("/");
  await vi.waitFor(() => expect(app.querySelector("#desk")).not.toBeNull(), { timeout: 5000 });
  window.scrollTo(0, 240);

  ctx.layout.go("/nothing-here");
  await vi.waitFor(() => expect(app.querySelector(".pol-page .v2page")).not.toBeNull());
  expect(app.querySelector("#desk")).toBeNull();
  const title = tShell("找不到这一页");
  await vi.waitFor(() => expect(document.title).toContain(title));
  expect(window.scrollY).toBe(0);
  expect(document.activeElement).toBe(app.querySelector(".pol-page"));
  await vi.waitFor(() => expect(app.querySelector("#route-announcer")?.textContent).toBe(document.title));

  const back = new Promise<void>((resolve) => addEventListener("popstate", () => resolve(), { once: true }));
  history.back();
  await back;
  await vi.waitFor(() => expect(app.querySelector("#desk")).not.toBeNull());
  // Scrolled once the desktop is there, not before.
  await vi.waitFor(() => expect(window.scrollY).toBe(240));
  expect(document.title).not.toContain(title);
});

test("a head the host filled names the city: the tab holds that name from the first page on, the next page's beside it", async () => {
  // The host's head (@pol/city-head, zumind 0173): og:site_name is the city's card's name, and the title is it.
  const meta = Object.assign(document.createElement("meta"), { content: "测试城邦" });
  meta.setAttribute("property", "og:site_name");
  document.head.append(meta);
  document.title = "测试城邦";
  const seen: string[] = [document.title];
  const watch = new MutationObserver(() => {
    if (seen[seen.length - 1] !== document.title) seen.push(document.title);
  });
  watch.observe(document.head, { subtree: true, childList: true, characterData: true });
  try {
    // No network: the city's name is not known here, only the one the head came with.
    const { ctx, app } = await open("/");
    await vi.waitFor(() => expect(app.querySelector("#desk")).not.toBeNull(), { timeout: 5000 });
    await vi.waitFor(() => expect(document.documentElement.dataset.polReady).toBe("1"));
    expect(seen).toEqual(["测试城邦"]);
    ctx.layout.go("/nothing-here");
    await vi.waitFor(() => expect(document.title).toBe(`${tShell("找不到这一页")} · 测试城邦`));
  } finally {
    watch.disconnect();
    meta.remove();
  }
});

test("a head with the city's tagline: the home page holds the name and tagline from the first page on, and again after a move back", async () => {
  // The host's head (zumind 0180): the tagline in pol:tagline on every page, after the name in the home page's title.
  const metas = [
    ["property", "og:site_name", "测试城邦"],
    ["name", "pol:tagline", "一座做东西的城"],
  ].map(([attr, key, content]) => {
    const el = Object.assign(document.createElement("meta"), { content: content ?? "" });
    el.setAttribute(attr ?? "", key ?? "");
    document.head.append(el);
    return el;
  });
  const home = "测试城邦 · 一座做东西的城";
  document.title = home;
  const seen: string[] = [document.title];
  const watch = new MutationObserver(() => {
    if (seen[seen.length - 1] !== document.title) seen.push(document.title);
  });
  watch.observe(document.head, { subtree: true, childList: true, characterData: true });
  try {
    const { ctx, app } = await open("/");
    await vi.waitFor(() => expect(app.querySelector("#desk")).not.toBeNull(), { timeout: 5000 });
    await vi.waitFor(() => expect(document.documentElement.dataset.polReady).toBe("1"));
    expect(seen).toEqual([home]);
    ctx.layout.go("/nothing-here");
    await vi.waitFor(() => expect(document.title).toBe(`${tShell("找不到这一页")} · 测试城邦`));
    ctx.layout.go("/");
    await vi.waitFor(() => expect(document.title).toBe(home));
  } finally {
    watch.disconnect();
    for (const el of metas) el.remove();
  }
});

test("a new language draws the page in new words and keeps the tree; the desktop keeps its nodes when the apps change", async () => {
  const { ctx, app } = await open("/");
  const passport = (): string | null | undefined => app.querySelector("#desk .tile.p-passport span")?.textContent;
  await vi.waitFor(() => expect(passport()).toBe("护照"), { timeout: 5000 });
  const frame = app.querySelector(".pol-page");
  const announcer = app.querySelector("#route-announcer");
  const desk = app.querySelector("#desk");
  try {
    await applyLanguages(["en"]);
    const english = domain("passport")("护照");
    expect(english).not.toBe("护照");
    await vi.waitFor(() => expect(passport()).toBe(english));
    expect(app.querySelector(".pol-page")).toBe(frame);
    expect(app.querySelector("#route-announcer")).toBe(announcer);
    expect(app.querySelector("#desk")).toBe(desk);
  } finally {
    await applyLanguages(["zh-Hans"]);
  }
  await vi.waitFor(() => expect(passport()).toBe("护照"));

  // The apps changed: the desktop reads them again where it is, its nodes and the frame and the overlay with it.
  const grid = app.querySelector("#desk .grid");
  const toast = app.querySelector("#toast");
  ctx.emit("apps/changed");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(app.querySelector("#desk .grid")).toBe(grid);
  expect(app.querySelector(".pol-page")).toBe(frame);
  expect(app.querySelector("#toast")).toBe(toast);
  // A record arriving that the desktop does not read draws nothing again.
  ctx.emit("store/batch", []);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(app.querySelector("#desk")).toBe(desk);
});

test("nobody here: a write the person starts asks them for an identity over the page, and is refused once they answer; one the page makes alone asks no one", async () => {
  const { ctx, app } = await open("/");
  await vi.waitFor(() => expect(app.querySelector("#desk")).not.toBeNull(), { timeout: 5000 });
  const note = (): Promise<unknown> => ctx.store.write({ type: "pol/note", key: "k", body: { text: "你好" } }).catch((err: unknown) => err);
  const sheet = (): Element | null => document.querySelector(".ui-sheet");
  const press = (selector: string): void => {
    const target = sheet()?.querySelector(selector);
    if (!(target instanceof HTMLElement)) throw new Error(`nothing to press at ${selector}`);
    target.click();
  };

  // Not after a tap of the person's: refused at once, nothing over the page.
  expect(await note()).toMatchObject({ name: "RecordError", word: "auth" });
  expect(sheet()).toBeNull();

  // Right after one: asked, with the ways in; the write waits until they answer.
  app.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  const waiting = note();
  await vi.waitFor(() => expect(sheet()?.querySelector(".ui-sheet-title")?.textContent).toBe("欢迎来到本城"));
  const ways = [...(sheet()?.querySelectorAll(".ui-sheet-actions button") ?? [])].map((b) => b.textContent);
  expect(ways).toEqual(["登录", "注册"]);
  press(".ui-sheet-close");
  expect(await waiting).toMatchObject({ name: "RecordError", word: "auth" });
  await vi.waitFor(() => expect(sheet()).toBeNull());

  // 新建身份 leads to its page.
  app.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  const again = note();
  await vi.waitFor(() => expect(sheet()?.querySelector('[data-variant="primary"]')).toBeTruthy());
  press('[data-variant="primary"]');
  expect(await again).toMatchObject({ word: "auth" });
  await vi.waitFor(() => expect(location.pathname).toBe("/new"));
  await vi.waitFor(() => expect(sheet()).toBeNull());
});

test("设置 is the view app-hall shows, in V0.2's box in main; 工坊 is the page its own interface plugin registers there", async () => {
  const { ctx, app } = await open("/settings");
  await vi.waitFor(() => expect(app.querySelector(".pol-page[data-wide] > * .ui-root")).not.toBeNull(), { timeout: 10_000 });
  await vi.waitFor(() => expect(app.querySelector(".ui-root")?.textContent).not.toBe(""), { timeout: 10_000 });

  ctx.layout.go("/workshop");
  // The city's bar over the workshop (the way back, the workshop's picture, the city's word), the city's line under
  // it; the workshop says its name under them.
  await vi.waitFor(() => expect(app.querySelector(".pol-page .app .apptitle")?.textContent).toBe(domain("kiln")("工坊")), {
    timeout: 10_000,
  });
  expect(app.querySelector(".pol-page .ws-page > .v2bar .city-bar-word")).not.toBeNull();
  expect(app.querySelector(".pol-page .ws-page > .city-line")).not.toBeNull();
  expect(app.querySelector(".pol-page .app .apptitle [data-home]")).toBeNull();
  expect(app.querySelector(".ui-root")).toBeNull();
});

test("when the city's row does not come up, the page does not start: the frame's session scope is the city", async () => {
  const broken = {
    ...MODULES,
    "@pol/ui-city": async () => {
      throw new Error("the city's code did not load");
    },
  };
  const failed = await boot(profiles.page, [layer(await silentHost())], { modules: broken }).then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(failed).toBeInstanceOf(BootError);
  expect((failed as BootError).failures.find((f) => f.id === "ui-city")).toMatchObject({ required: true });
});
