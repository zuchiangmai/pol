// @vitest-environment happy-dom
//
// 健康服务台's interface plugin on dsh's registry (client/index.ts): it comes up once the app hands its model,
// registers the desk's page under its name in `main`, asks the health backend (a stand-in here) whether this
// person is staff, says so on the page, and stops, its page with it, when the app unloads.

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
import type { HealthDeskModel } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const ME = "a".repeat(64);
let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

test("the plugin comes up with the app's model, draws the desk in main, says who is not staff, and goes with the app", async () => {
  // The health backend: this account is not staff.
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return new Response(JSON.stringify({ err: "auth" }), { status: 403 });
    }),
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
  expect(root.ui.has("health-desk")).toBe(false);

  const model: HealthDeskModel = {
    sources: { account: cell<string | null>(ME), notes: cell({}), recent: cell([]) },
    sign: async () => ({ jws: "h.p.s" }),
    setNote: async () => {},
    addRecent: async () => {},
    dropRecent: async () => {},
  };
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("health-desk", model) }, "health-desk"));
  await app;
  await vi.waitFor(() => expect(root.ui.has("health-desk")).toBe(true));
  const { box } = frame;
  frame.open("health-desk");
  await vi.waitFor(() => expect(box.textContent).toContain("你还不是服务人员"), { timeout: 5000 });
  expect(box.textContent).toContain(ME);
  expect(asked).toContain("POST /h/1/desk");

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".dk")).toBeNull());
  expect(root.ui.has("health-desk")).toBe(false);
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "health-desk")).toBe(false);
});
