// @vitest-environment happy-dom

import { createServer, type Server, type Socket } from "node:net";
import { type App, BootError, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { applyLanguages, domain } from "@pol/locale/words";
import { viewport } from "@pol/page-testing";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { profiles } from "../src/profiles.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

beforeEach(() => {
  viewport("phone");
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

function silentHost(): Promise<string> {
  return new Promise((resolve, reject) => {
    silent = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1", () => {
      const address = silent?.address();
      if (typeof address === "object" && address !== null) resolve(`http://127.0.0.1:${address.port}`);
      else reject(new Error("no port"));
    });
  });
}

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
      {
        op: "config",
        id: "app-workshop",
        config: { city: "did:zu:q4cm5j2xk7hvn3oaz6t2wplb", label: "测试城" },
      },
    ],
  };
}

const MODULES = {
  ...deviceModules,
  ...pageModules,
  "@pol/app-hall": () => import("@pol/app-hall"),
  "@pol/app-workshop": () => import("@pol/app-workshop"),
  "test-offline": async () => OFFLINE,
};

async function open(address = "/"): Promise<{ ctx: Context; app: HTMLElement }> {
  history.replaceState(null, "", address);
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
  await vi.waitFor(() => expect(app.querySelector(".pol-page #desk-classic .tile.add")).not.toBeNull(), { timeout: 5000 });
  expect(app.querySelector(".welcome")).toBeNull();
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(app.querySelector("#route-announcer")).not.toBeNull();
  expect(app.querySelector("#toast")).not.toBeNull();
  expect(app.querySelectorAll(".pol-page")).toHaveLength(1);
  await vi.waitFor(() => expect(document.documentElement.dataset.polReady).toBe("1"));
  expect(document.activeElement).not.toBe(app.querySelector(".pol-page"));
  expect(app.querySelector("#route-announcer")?.textContent).toBe("");
});

test("a move names the page in the tab, says it, moves focus to it; going back scrolls to where the page was left", async () => {
  const { ctx, app } = await open("/");
  await vi.waitFor(() => expect(app.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });
  window.scrollTo(0, 240);

  ctx.layout.go("/nothing-here");
  await vi.waitFor(() => expect(app.querySelector(".pol-page .v2page")).not.toBeNull());
  expect(app.querySelector("#desk-classic")).toBeNull();
  const title = tShell("找不到这一页");
  await vi.waitFor(() => expect(document.title).toContain(title));
  expect(window.scrollY).toBe(0);
  expect(document.activeElement).toBe(app.querySelector(".pol-page"));
  await vi.waitFor(() => expect(app.querySelector("#route-announcer")?.textContent).toBe(document.title));

  const back = new Promise<void>((resolve) => addEventListener("popstate", () => resolve(), { once: true }));
  history.back();
  await back;
  await vi.waitFor(() => expect(app.querySelector("#desk-classic")).not.toBeNull());
  await vi.waitFor(() => expect(window.scrollY).toBe(240));
  expect(document.title).not.toContain(title);
});

test("a head the host filled names the city: the tab holds that name from the first page on, the next page's beside it", async () => {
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
    const { ctx, app } = await open("/");
    await vi.waitFor(() => expect(app.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });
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
    await vi.waitFor(() => expect(app.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });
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
  const passport = (): string | null | undefined => app.querySelector("#desk-classic .tile.p-passport > span")?.textContent;
  await vi.waitFor(() => expect(passport()).toBe("护照"), { timeout: 5000 });
  const frame = app.querySelector(".pol-page");
  const announcer = app.querySelector("#route-announcer");
  const desk = app.querySelector("#desk-classic");
  try {
    await applyLanguages(["en"]);
    const english = domain("passport")("护照");
    expect(english).not.toBe("护照");
    await vi.waitFor(() => expect(passport()).toBe(english));
    expect(app.querySelector(".pol-page")).toBe(frame);
    expect(app.querySelector("#route-announcer")).toBe(announcer);
    expect(app.querySelector("#desk-classic")).toBe(desk);
  } finally {
    await applyLanguages(["zh-Hans"]);
  }
  await vi.waitFor(() => expect(passport()).toBe("护照"));

  const grid = app.querySelector("#desk-classic .grid");
  const toast = app.querySelector("#toast");
  ctx.emit("apps/changed");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(app.querySelector("#desk-classic .grid")).toBe(grid);
  expect(app.querySelector(".pol-page")).toBe(frame);
  expect(app.querySelector("#toast")).toBe(toast);
  ctx.emit("store/batch", []);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(app.querySelector("#desk-classic")).toBe(desk);
});

test("nobody here: a write the person starts asks them for an identity over the page, and is refused once they answer; one the page makes alone asks no one", async () => {
  const { ctx, app } = await open("/");
  await vi.waitFor(() => expect(app.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });
  const note = (): Promise<unknown> => ctx.store.write({ type: "pol/note", key: "k", body: { text: "你好" } }).catch((err: unknown) => err);
  const sheet = (): Element | null => document.querySelector(".ui-sheet");
  const press = (selector: string): void => {
    const target = sheet()?.querySelector(selector);
    if (!(target instanceof HTMLElement)) throw new Error(`nothing to press at ${selector}`);
    target.click();
  };

  expect(await note()).toMatchObject({ name: "RecordError", word: "auth" });
  expect(sheet()).toBeNull();

  app.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  const waiting = note();
  await vi.waitFor(() => expect(sheet()?.querySelector(".ui-sheet-title")?.textContent).toBe("欢迎来到本城"));
  const ways = [...(sheet()?.querySelectorAll(".ui-sheet-actions button") ?? [])].map((b) => b.textContent);
  expect(ways).toEqual(["登录", "注册"]);
  press(".ui-sheet-close");
  expect(await waiting).toMatchObject({ name: "RecordError", word: "auth" });
  await vi.waitFor(() => expect(sheet()).toBeNull());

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
