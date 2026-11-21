// @vitest-environment happy-dom
//
// 健康's interface plugin on dsh's registry (client/index.ts): it comes up once the app hands its model, registers
// the page under the app's name in `main`, makes the page's wiring in apply the first time the page is drawn (here
// the database cannot open: there is no worker in this test, and the page says so), and stops, its page with it,
// when the app unloads.

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import { ViewService } from "@pol/device";
import { UiService } from "@pol/ui";
import * as locale from "@pol/ui/locale";
import * as renderer from "@pol/ui/renderer";
import { applyLanguages } from "@pol/ui/words";
import { framed } from "@pol/ui-layout/testing";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { HealthModel } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

test("the plugin comes up with the app's model, draws 健康 in main once wired, and goes with the app", async () => {
  // Nothing leaves the test: the health backend answers an empty inbox.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ items: [], more: false }), { status: 200 })),
  );
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  // The plugin is there before the app: it waits for the model.
  await root.plugin(client);
  expect(root.ui.has("health")).toBe(false);

  const kept = new Map<string, string>();
  const model: HealthModel = {
    sources: {
      me: cell<string | undefined>("did:zu:test-person"),
      city: cell<{ id: string; name: string } | null>({ id: "did:zu:city", name: "测试城" }),
    },
    secret: async () => new Uint8Array(32).fill(5),
    scratch: {
      get: async (k) => kept.get(k),
      set: async (k, json) => void (json === undefined ? kept.delete(k) : kept.set(k, json)),
    },
    load: () => {},
  };
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("health", model) }, "health"));
  await app;
  await vi.waitFor(() => expect(root.ui.has("health")).toBe(true));
  const { box } = frame;
  frame.open("health");
  // Wired in apply, drawn in V0.2's box; with no worker the database cannot open, and the page says so.
  await vi.waitFor(() => expect(box.querySelector(".ui-root.v02 .health")).not.toBeNull(), { timeout: 10_000 });
  await vi.waitFor(() => expect(box.textContent).toContain("本机数据库"), { timeout: 10_000 });

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".health")).toBeNull());
  expect(root.ui.has("health")).toBe(false);
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "health")).toBe(false);
});
