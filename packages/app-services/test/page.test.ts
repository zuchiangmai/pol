// @vitest-environment happy-dom

import { unwrapOutcome } from "@pol/app-kit";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { identityOf } from "@pol/device";
import { profiles } from "@pol/profiles";
import { randomSecretKey } from "@pol/zu";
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

const layer: Layer = {
  source: "test",
  patches: [
    { op: "config", id: "log", config: { level: 0 } },
    { op: "insert", row: { id: "offline", name: "test-offline" } },
    { op: "config", id: "link", config: { origin: NOWHERE } },
    { op: "config", id: "host", config: { origin: NOWHERE } },
    { op: "config", id: "store", config: { directory: NOWHERE, dev: true } },
    { op: "config", id: "places", config: { directory: NOWHERE, dev: true } },
    ...["app-log", "app-workshop", "app-push", "app-passport", "garden", "upgrade"].map(
      (id) => ({ op: "disabled", id, disabled: true }) as const,
    ),
  ],
};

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
  if (!model) throw new Error("missing model.services");
  app.ctx.on("registration/ask", async () => "there" as const);
  app.ctx.get("keys")?.load(identityOf("did:zu:owner", randomSecretKey()));
  expect((await unwrapOutcome(model.commands.importEnv.run({ text: "OLLAMA_MODEL=llama3.2" }))).imported).toBe(1);
  expect(model.sources.services.getSnapshot().loose.map((k) => k.name)).toEqual(["OLLAMA_MODEL"]);
  expect(fetched).not.toHaveBeenCalled();

  await app.loader.update("app-services", { disabled: true });
  await vi.waitFor(() => expect(inPlace(app)).not.toContain("services"));
  expect(app.ctx.get("model.services")).toBeUndefined();
  expect(app.loader.store["app-services-ui"]).toBeDefined();

  await app.loader.update("app-services", { disabled: false });
  await vi.waitFor(() => expect(inPlace(app)).toContain("services"), { timeout: 5000 });
  expect(inPlace(app).filter((id) => id === "services")).toHaveLength(1);
}, 30_000);
