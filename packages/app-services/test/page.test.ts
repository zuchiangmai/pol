// @vitest-environment happy-dom
//
// 「服务」 as the device's page runs it: the page profile through the loader
// with the page's module table, the device's row app-services and its
// interface row app-services-ui (pol-page), and 设置 (app-hall), whose frame
// declares the place hall.section. With no network at all the section is in
// the place and the table can be changed; unloaded, the model goes, the
// interface row waits for it without failing, and the section is out of the
// place; loaded again, it is back.
//
// What is checked here is the registry, not the page's HTML: the frame is
// drawn by the React layer's root, which is being moved to ui-layout (P1b);
// the section's HTML is client.test.tsx's and screens.test.tsx's.

import { type App, boot, type Layer } from "@pol/boot";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { deviceModules } from "@pol/bundle-device/modules";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let page: App | undefined;

afterEach(async () => {
  await page?.dispose();
  page = undefined;
  vi.unstubAllGlobals();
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

/** The registry as this test reads the place 设置 declares (its type is 设置's, not in dsh's SlotMap yet). */
interface Place {
  entriesOfSlot(name: "hall.section"): readonly { readonly options: { readonly id?: string } }[];
}

const inPlace = (app: App): (string | undefined)[] =>
  (app.ctx.get("slots") as unknown as Place | undefined)?.entriesOfSlot("hall.section").map((e) => e.options.id) ?? [];

test("with no network the section is in 设置's place and the table can be changed; unloaded it is gone, and back when loaded again", async () => {
  const fetched = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
  vi.stubGlobal("fetch", fetched);
  page = await boot(profiles.page, [layer], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/app-services": () => import("../src/index.ts"),
      "@pol/app-hall": () => import("@pol/app-hall"),
    },
  });
  const app = page;
  await vi.waitFor(() => expect(inPlace(app)).toContain("services"), { timeout: 5000 });
  const model = app.ctx.get("model.services");
  expect(await model?.importEnv("OLLAMA_MODEL=llama3.2")).toBe(1);
  expect(model?.sources.services.getSnapshot().loose.map((k) => k.name)).toEqual(["OLLAMA_MODEL"]);
  expect(fetched).not.toHaveBeenCalled();

  await app.loader.update("app-services", { disabled: true });
  await vi.waitFor(() => expect(inPlace(app)).not.toContain("services"));
  expect(app.ctx.get("model.services")).toBeUndefined();
  // The interface row is still in the tree, waiting for the model.
  expect(app.loader.store["app-services-ui"]).toBeDefined();

  await app.loader.update("app-services", { disabled: false });
  await vi.waitFor(() => expect(inPlace(app)).toContain("services"), { timeout: 5000 });
  expect(inPlace(app).filter((id) => id === "services")).toHaveLength(1);
}, 30_000);
