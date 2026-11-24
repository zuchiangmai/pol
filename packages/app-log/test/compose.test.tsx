// @vitest-environment happy-dom
//
// 日志 as the device's page runs it: the page profile through the loader with
// the page's module table, the device's row app-log and its interface row
// app-log-ui (pol-page). With no network at all the page opens at
// /settings/log under the layout's frame, mounted as the page mounts it, and
// a file of records pasted into it is read and listed. Unloaded, the model
// goes, the interface row waits for it without failing, and the page is out
// of `main`; loaded again, it is back once, with what this device holds.

import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { MISSING_PAGE } from "@pol/ui-layout";
import { bodyCid, randomSecretKey, secretKeySigner, signRecord } from "@pol/zu";
import type { Context } from "cordis";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { writeArchive } from "../src/archive.ts";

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
const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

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
    ...["app-workshop", "app-push", "app-services", "app-hall", "app-passport", "garden", "upgrade"].map(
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

/** The renderer mounted on a box in the body, as the page mounts it on <main id="app">. */
function mounted(ctx: Context): HTMLElement {
  const box = document.createElement("main");
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return box;
}

const press = async (el: Element | null | undefined): Promise<void> => {
  await act(async () => (el as HTMLElement).click());
};

test("with no network 日志 opens and reads a file pasted into it; unloaded it is gone, and back once when loaded again", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
  page = await boot(profiles.page, [layer], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/app-log": () => import("../src/index.ts"),
    },
  });
  const app = page;
  const signer = secretKeySigner(randomSecretKey());
  // The directory cannot be reached: whose keys are whose is said here.
  app.ctx.on("store/is-key", async (by, pub) => by === ME && pub === signer.pub);
  await vi.waitFor(() => expect(inMain(app)).toContain("app-log"), { timeout: 5000 });
  const box = mounted(app.ctx);
  app.ctx.layout.go("/settings/log");
  await vi.waitFor(() => expect(box.querySelector(".lg-bar h1")?.textContent).toBe("签名记录"), { timeout: 5000 });
  await vi.waitFor(() => expect(box.querySelector(".lg-none")?.textContent).toBe("暂无记录"));

  // A file with one of the person's records, as another device of theirs wrote it.
  const body = { text: "你好" };
  const header = await signRecord(
    { by: ME, to: CITY, type: "note/text", key: "a", at: Date.UTC(2026, 10, 18), body: bodyCid(body) },
    signer,
  );
  const file = writeArchive([{ header, body }], ME, new Date());
  await press(box.querySelector(".lg-more"));
  await press(document.querySelector('.ui-sheet [data-m="paste"]'));
  const area = document.querySelector(".ui-sheet textarea") as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, file);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(document.querySelector(".ui-sheet [data-yes]"));
  await vi.waitFor(() => expect(box.querySelectorAll(".lg-row")).toHaveLength(1), { timeout: 5000 });
  expect(box.querySelector(".lg-sum")?.textContent).toBe("1 条");

  // 日志's addresses are its own, under 设置's (which this page does not carry): /settings/log and a record under it.
  const layout = app.ctx.layout;
  const missing = { key: MISSING_PAGE, sub: "" };
  const at = (address: string) => {
    layout.go(address);
    const info = layout.panelInfo.getSnapshot();
    return { drawn: layout.entriesAt(info), title: layout.titleOf(info) };
  };
  expect(at("/settings/log")).toEqual({ drawn: [{ key: "app-log", sub: "" }, missing], title: "设置" });
  expect(at("/settings/log/a%20b")).toEqual({ drawn: [{ key: "app-log", sub: "a b" }, missing], title: "设置" });
  expect(at("/settings/logbook").drawn).toEqual([missing]);
  layout.go("/settings/log");

  await app.loader.update("app-log", { disabled: true });
  await vi.waitFor(() => expect(inMain(app)).not.toContain("app-log"));
  await vi.waitFor(() => expect(box.querySelector(".lg")).toBeNull());
  // Its addresses go with it.
  expect(at("/settings/log").drawn).toEqual([missing]);
  layout.go("/settings/log");
  expect(app.ctx.get("model.log")).toBeUndefined();
  // The interface row is still in the tree, waiting for the model.
  expect(app.loader.store["app-log-ui"]).toBeDefined();

  await app.loader.update("app-log", { disabled: false });
  await vi.waitFor(() => expect(inMain(app)).toContain("app-log"), { timeout: 5000 });
  expect(inMain(app).filter((key) => key === "app-log")).toHaveLength(1);
  await vi.waitFor(() => expect(box.querySelectorAll(".lg-row")).toHaveLength(1), { timeout: 5000 });
}, 30_000);
