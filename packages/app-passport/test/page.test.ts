// @vitest-environment happy-dom

import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/profiles";
import { bodyCid } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let page: App | undefined;

afterEach(async () => {
  await page?.dispose();
  page = undefined;
  vi.unstubAllGlobals();
});

const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

const NOWHERE = "http://127.0.0.1:9";
const CITY = "did:zu:cccccccccccccccccccccccc";

const layer: Layer = {
  source: "test",
  patches: [
    { op: "config", id: "log", config: { level: 0 } },
    { op: "insert", row: { id: "offline", name: "test-offline" } },
    { op: "config", id: "link", config: { origin: NOWHERE } },
    { op: "config", id: "host", config: { origin: NOWHERE } },
    { op: "config", id: "store", config: { directory: NOWHERE, dev: true } },
    { op: "config", id: "places", config: { directory: NOWHERE, dev: true } },
    { op: "config", id: "app-passport", config: { city: CITY, label: "本城" } },
    ...["app-log", "app-workshop", "app-push", "app-services", "app-hall", "garden", "upgrade"].map(
      (id) => ({ op: "disabled", id, disabled: true }) as const,
    ),
  ],
};

const inMain = (app: App): (string | undefined)[] =>
  app.ctx
    .get("slots")
    ?.entriesOfSlot("main")
    .map((e) => e.options.key) ?? [];

test("with no network the booklet is in main and an invitation is taken; unloaded it is gone, and back once when loaded again", async () => {
  const fetched = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
  vi.stubGlobal("fetch", fetched);
  page = await boot(profiles.page, [layer], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/app-passport": () => import("../src/index.ts"),
    },
  });
  const app = page;
  await vi.waitFor(() => expect(inMain(app)).toContain("app-passport"), { timeout: 5000 });
  const model = app.ctx.get("model.passport");
  const code = `${bodyCid({ hash: new Uint8Array(32) })}.${"cd".repeat(32)}`;
  expect(await app.ctx.get("passport")?.joinWith(`/join/${encodeURIComponent(CITY)}#${code}`)).toEqual({ city: CITY, state: "guest" });
  await vi.waitFor(() => expect(model?.sources.booklet.getSnapshot().pages.map((p) => [p.city, p.kind])).toEqual([[CITY, "held"]]));
  expect(model?.sources.booklet.getSnapshot().holder.did).toBeUndefined();
  expect(model?.sources.wanted.getSnapshot()).toMatchObject({ city: CITY });
  expect(fetched).not.toHaveBeenCalled();

  await app.loader.update("app-passport", { disabled: true });
  await vi.waitFor(() => expect(inMain(app)).not.toContain("app-passport"));
  expect(app.ctx.get("model.passport")).toBeUndefined();
  expect(app.loader.store["app-passport-ui"]).toBeDefined();

  await app.loader.update("app-passport", { disabled: false });
  await vi.waitFor(() => expect(inMain(app)).toContain("app-passport"), { timeout: 5000 });
  expect(inMain(app).filter((key) => key === "app-passport")).toHaveLength(1);
}, 30_000);
