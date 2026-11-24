// @vitest-environment happy-dom
//
// 设置 as the device's page runs it: the page profile through the loader with
// the page's module table, the device's row app-hall and its interface row
// app-hall-ui (pol-page), and 服务 in its place. With no network at all the
// page opens at /settings/hall/data and counts what this device holds, asking
// nothing of the network; 服务 is in hall.section. Unloaded, the model goes, the
// interface row waits for it without failing, and 设置 is out of `main`;
// loaded again, it is back once.

import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { MISSING_PAGE } from "@pol/ui-layout";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let page: App | undefined;

afterEach(async () => {
  await page?.dispose();
  page = undefined;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** The way out to the city's host goes nowhere, as in a browser with no network. */
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

const NOWHERE = "http://127.0.0.1:9";

const layer: Layer = {
  source: "test",
  patches: [
    { op: "config", id: "log", config: { level: 0 } },
    { op: "insert", row: { id: "offline", name: "test-offline" } },
    { op: "config", id: "link", config: { origin: NOWHERE } },
    { op: "config", id: "host", config: { origin: NOWHERE } },
    { op: "config", id: "store", config: { directory: NOWHERE, dev: true } },
    { op: "config", id: "places", config: { directory: NOWHERE, dev: true } },
    // The rows whose code this test does not carry: the page stands without them.
    ...["app-log", "app-workshop", "app-push", "app-passport", "garden", "upgrade"].map(
      (id) => ({ op: "disabled", id, disabled: true }) as const,
    ),
  ],
};

/** The keys of what is in `main`. */
const inMain = (app: App): (string | undefined)[] =>
  app.ctx
    .get("slots")
    ?.entriesOfSlot("main")
    .map((e) => e.options.key) ?? [];

/** The ids of what is in 设置's place. */
const inPlace = (app: App): (string | undefined)[] =>
  app.ctx
    .get("slots")
    ?.entriesOfSlot("hall.section")
    .map((e) => e.options.id) ?? [];

test("with no network 设置 opens and counts what is here, 服务 in its place; unloaded it is gone, and back once when loaded again", async () => {
  history.replaceState(null, "", "/settings/hall/data");
  const fetched = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
  vi.stubGlobal("fetch", fetched);
  page = await boot(profiles.page, [layer], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/app-hall": () => import("../src/index.ts"),
      "@pol/app-services": () => import("@pol/app-services"),
    },
  });
  const app = page;
  const box = Object.assign(document.createElement("main"), { id: "app" });
  document.body.append(box);
  app.ctx.inject(["uiRenderer"], (c: Context) => {
    c.effect(() => c.uiRenderer.mount(box), "test.mount");
  });
  await vi.waitFor(() => expect(inMain(app)).toContain("app-hall"), { timeout: 5000 });
  await vi.waitFor(() => expect(inPlace(app)).toContain("services"), { timeout: 5000 });
  // /settings/hall/data is 设置's 数据, drawn by the plugin's page in the shell's page.
  await vi.waitFor(() => expect(box.querySelector(".pol-page .hl .hl-head h2")?.textContent).toBe("数据"), { timeout: 10_000 });
  await vi.waitFor(() => expect(box.querySelector('.hl-rows a[href="/settings/log"]')?.textContent).toMatch(/^\d+ 条 ›$/), {
    timeout: 10_000,
  });
  // 服务's row stands in the side list.
  expect(box.querySelector('.hl-group a[href="/settings/hall/services"]')).not.toBeNull();
  const model = app.ctx.get("model.hall");
  expect(model?.sources.hall.getSnapshot().settled).toBe(true);
  expect(fetched).not.toHaveBeenCalled();

  await app.loader.update("app-hall", { disabled: true });
  await vi.waitFor(() => expect(inMain(app)).not.toContain("app-hall"));
  expect(app.ctx.get("model.hall")).toBeUndefined();
  await vi.waitFor(() => expect(box.querySelector(".hl")).toBeNull());
  // The interface row is still in the tree, waiting for the model; 服务 waits for its place.
  expect(app.loader.store["app-hall-ui"]).toBeDefined();
  expect(inPlace(app)).toEqual([]);

  await app.loader.update("app-hall", { disabled: false });
  await vi.waitFor(() => expect(inMain(app)).toContain("app-hall"), { timeout: 5000 });
  expect(inMain(app).filter((key) => key === "app-hall")).toHaveLength(1);
  await vi.waitFor(() => expect(inPlace(app)).toContain("services"), { timeout: 5000 });
}, 30_000);

test("设置's addresses are its own: /settings, its sections, 身份 at /me, and nothing under /settings/ another page answers; they go with the row", async () => {
  history.replaceState(null, "", "/");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
  page = await boot(profiles.page, [layer], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/app-hall": () => import("../src/index.ts"),
      "@pol/app-services": () => import("@pol/app-services"),
    },
  });
  const layout = page.ctx.layout;
  const missing = { key: MISSING_PAGE, sub: "" };
  const at = (address: string) => {
    layout.go(address);
    const info = layout.panelInfo.getSnapshot();
    return { drawn: layout.entriesAt(info), title: layout.titleOf(info) };
  };
  await vi.waitFor(() => expect(layout.pages().some((p) => p.key === "app-hall")).toBe(true), { timeout: 5000 });
  expect(at("/settings")).toEqual({ drawn: [{ key: "app-hall", sub: "" }, missing], title: "设置" });
  expect(at("/settings/")).toEqual({ drawn: [{ key: "app-hall", sub: "" }, missing], title: "设置" });
  expect(at("/me")).toEqual({ drawn: [{ key: "app-hall", sub: "me" }, missing], title: "身份" });
  expect(at("/settings/hall/lang/zh-Hant")).toEqual({ drawn: [{ key: "app-hall", sub: "lang/zh-Hant" }, missing], title: "设置" });
  expect(at("/settings/hall/a%20b")).toEqual({ drawn: [{ key: "app-hall", sub: "a b" }, missing], title: "设置" });
  // Under /settings/ an address no page of its own answers is 设置 itself.
  expect(at("/settings/nothing-here")).toEqual({ drawn: [{ key: "app-hall", sub: "" }, missing], title: "设置" });
  expect([...layout.names()]).toEqual(expect.arrayContaining(["settings", "me"]));

  await page.loader.update("app-hall", { disabled: true });
  await vi.waitFor(() => expect(layout.pages().some((p) => p.key === "app-hall")).toBe(false));
  expect(at("/settings").drawn).toEqual([missing]);
  expect(at("/me").drawn).toEqual([missing]);
}, 30_000);
