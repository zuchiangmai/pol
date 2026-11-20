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
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { deviceModules } from "@pol/device";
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
