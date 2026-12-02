// @vitest-environment happy-dom

import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { HealthModel } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const ORIGINAL_UA = navigator.userAgent;
let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
  Object.defineProperty(navigator, "userAgent", { value: ORIGINAL_UA, configurable: true });
  vi.unstubAllGlobals();
});

test("the plugin comes up with the app's model, draws 健康 in main once wired, and goes with the app", async () => {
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
  const health = root.plugin(client);
  await health;
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "health")).toBe(true);
  expect(root.layout.addressOf("/health")).toBe("/health");

  const kept = new Map<string, string>();
  const model: HealthModel = {
    sources: {},
    secret: async () => new Uint8Array(32).fill(5),
    scratch: {
      get: async (k) => kept.get(k),
      set: async (k, json) => void (json === undefined ? kept.delete(k) : kept.set(k, json)),
    },
  };
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("health", model) }, "health"));
  await app;
  await vi.waitFor(() => expect(root.ui.has("health")).toBe(true));
  const { box } = frame;
  frame.open("health");
  await vi.waitFor(() => expect(box.querySelector(".ui-root.v02 .health")).not.toBeNull(), { timeout: 10_000 });
  await vi.waitFor(() => expect(box.textContent).toContain("本机数据库"), { timeout: 10_000 });

  await app.dispose();
  expect(root.get("model.health")).toBeUndefined();

  await health.dispose();
  await vi.waitFor(() => expect(box.querySelector(".health")).toBeNull());
  expect(root.ui.has("health")).toBe(false);
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "health")).toBe(false);
}, 15_000);

test("mounts in standalone mode without model.health or apps and registers /health", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ items: [], more: false }), { status: 200 })),
  );
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  const pageSpy = vi.spyOn(root.layout, "page");

  const health = root.plugin(client);
  await health;

  expect(root.get("model.health")).toBeUndefined();
  expect(root.get("apps")).toBeUndefined();
  expect(pageSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      key: "health",
      exact: ["/health"],
      prefixes: ["/health/"],
      wide: true,
    }),
  );
  const registered = pageSpy.mock.calls[0]?.[0];
  expect(registered?.title("/health")).toBe("PhysiMind");
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "health")).toBe(true);

  root.layout.go("/health");
  await vi.waitFor(() => expect(frame.box.querySelector(".ui-root.v02 .health")).not.toBeNull(), { timeout: 10_000 });

  await health.dispose();
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "health")).toBe(false);
});

test("does not pre-wire or open storage when landing on /health inside an in-app browser", async () => {
  const openSpy = vi.fn(() => {
    throw new Error("indexedDB must not open in an in-app WebView");
  });
  vi.stubGlobal("indexedDB", { open: openSpy });
  Object.defineProperty(navigator, "userAgent", {
    value:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40",
    configurable: true,
  });
  history.replaceState(null, "", "/health");
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);

  const health = root.plugin(client);
  await health;
  root.layout.go("/health");
  await vi.waitFor(() => expect(frame.box.querySelector(".ui-root.v02")).not.toBeNull(), { timeout: 10_000 });
  await new Promise<void>((resolve) => setTimeout(resolve, 60));

  expect(openSpy).not.toHaveBeenCalled();
  expect(frame.box.querySelector(".h-shell")).toBeNull();
  expect(frame.box.querySelector(".h-gate")).not.toBeNull();
  expect(frame.box.textContent).toContain("请在浏览器中打开");

  await health.dispose();
});

test("omits the city.switcher factory in standalone mode even when ui-city registers it", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ items: [], more: false }), { status: 200 })),
  );
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);

  const health = root.plugin(client);
  await health;
  root.layout.go("/health");
  await vi.waitFor(() => expect(frame.box.querySelector(".ui-root.v02 .h-shell")).not.toBeNull(), { timeout: 10_000 });

  expect(frame.box.querySelector(".city-switch")).toBeNull();
  expect(frame.box.querySelector("[data-home]")).not.toBeNull();

  await health.dispose();
}, 15_000);

test("does not pre-wire or open storage when /health loads inside an iframe and renders a new-tab link", async () => {
  const openSpy = vi.fn(() => {
    throw new Error("indexedDB must not open inside an iframe");
  });
  vi.stubGlobal("indexedDB", { open: openSpy });
  vi.spyOn(window, "top", "get").mockReturnValue({} as Window);
  history.replaceState(null, "", "/health/more");
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);

  const health = root.plugin(client);
  await health;
  root.layout.go("/health/more");
  await vi.waitFor(() => expect(frame.box.querySelector(".h-gate")).not.toBeNull(), { timeout: 10_000 });
  await new Promise<void>((resolve) => setTimeout(resolve, 60));

  expect(openSpy).not.toHaveBeenCalled();
  expect(frame.box.querySelector(".h-shell")).toBeNull();
  const openLink = frame.box.querySelector<HTMLAnchorElement>(".h-gate-open");
  expect(openLink?.getAttribute("target")).toBe("_blank");
  expect(openLink?.getAttribute("rel")).toBe("noopener noreferrer");
  expect(openLink?.href).toContain("/health/more");

  await health.dispose();
});
