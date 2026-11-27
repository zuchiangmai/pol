// @vitest-environment happy-dom
//
// The upgrade's page as the device's page runs it (zumind 整理/2026-11-20-前端质量标准.md,
// rule 22): the page profile through the loader, the upgrade row as the device
// bundle has it, its table of steps asked for as the shell asks, and the React
// row's guide provided as model.upgrade and drawn by this package's interface
// plugin (the bundle's row upgrade-ui), in `main` at /upgrade and
// /upgrade/key, which that plugin registers with the layout, under the frame
// the renderer mounts as the page does. With no way to the city at all
// (zumind 0143) the page opens, shows the identity V0.2 left, and makes
// nothing; an old recovery key is read on its own page; and when the row is
// unloaded its page is gone.

import { createServer, type Server, type Socket } from "node:net";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { RESERVED_NAMES } from "@pol/device";
import { MISSING_PAGE } from "@pol/ui-layout";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { Held } from "../../src/continuity.ts";
import { GUIDE, type UpgradeService } from "../../src/device.ts";
import type { OldEntry } from "../../src/old.ts";
import { parseOldKey } from "../../src/oldKey.ts";
import { keyStringOf } from "../key-text.ts";

// The person here reads the source words (Simplified Chinese).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

/** The link's deadline in these tests: a question to the city that is not answered is given up after it. */
const DEADLINE_MS = 300;

afterEach(async () => {
  // What was still being asked of the city has given up by now; a request tried again while the page goes down
  // would find the exit open (the row that closes it unloads with the rest).
  await new Promise<void>((resolve) => setTimeout(resolve, DEADLINE_MS + 100));
  await page?.dispose();
  page = undefined;
  document.body.replaceChildren();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => (silent ? silent.close(() => resolve()) : resolve()));
  silent = undefined;
});

/** A host that takes the connection and never answers. */
function silentHost(): Promise<string> {
  return new Promise((resolve, reject) => {
    silent = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1", () => {
      const address = silent?.address();
      if (typeof address === "object" && address !== null) resolve(`http://127.0.0.1:${address.port}`);
      else reject(new Error("no port"));
    });
  });
}

/** The way out to the city's host goes nowhere, as in a browser with no network. */
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

const CITY = "did:zu:city";
const SEED = new Uint8Array(32).fill(4);
const ADA: OldEntry = { id: "a".repeat(64), v: 2, name: "Ada", created: 1, sign: { privateKey: { type: "seed", seed: SEED } } };

async function start(): Promise<App> {
  const nowhere = await silentHost();
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "insert", row: { id: "offline", name: "test-offline" } },
      // The link gives up soon, so a question to a city that does not answer is over within the test.
      {
        op: "config",
        id: "link",
        config: { origin: nowhere, deadlineMs: DEADLINE_MS, downAfterMs: 300, retryBaseMs: 50, retryMaxMs: 200 },
      },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: nowhere, dev: true } },
      { op: "config", id: "places", config: { directory: nowhere, dev: true } },
      // The rows whose code this test does not carry: the page stands without them. The shell's identity side
      // (ui-identity, and the desktop and 日志 that wait for it) asks the upgrade row for its steps as it starts;
      // here the test asks instead (steps below), with a side of its own.
      ...[
        "app-services",
        "app-log",
        "app-hall",
        "app-workshop",
        "app-push",
        "app-passport",
        "garden",
        "ui-identity",
        "ui-desk",
        "ui-notes",
      ].map((id) => ({ op: "disabled", id, disabled: true }) as const),
    ],
  };
  page = await boot(profiles.page, [layer], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/upgrade/device": () => import("../../src/device.ts"),
    },
  });
  return page;
}

/** The renderer mounted on a box in the body, as the page mounts it on <main id="app">. */
function mounted(ctx: Context): HTMLElement {
  const box = document.createElement("main");
  document.body.append(box);
  ctx.effect(() => ctx.uiRenderer.mount(box), "test.mount");
  return box;
}

/** Where the page is now. */
const pathOf = (ctx: Context): string => ctx.layout.panelInfo.getSnapshot().path;

/** Asks the row for its steps as the shell does (packages/client/ui-identity wire.ts), with an identity side that keeps keys in memory. */
function steps(ctx: Context, olds: readonly OldEntry[]): { kept: Held[]; submitted: string[] } {
  const kept: Held[] = [];
  const submitted: string[] = [];
  (ctx.get("upgrade") as UpgradeService).model({
    city: CITY,
    submit: async (did) => void submitted.push(did),
    isCurrentKey: async () => true,
    keep: async (held) => void kept.push(held),
    olds: async () => olds,
    readOld: async () => [],
  });
  return { kept, submitted };
}

const text = (el: Element | null | undefined): string => el?.textContent ?? "";

test("the upgrade row provides its guide, its interface plugin draws it offline, nothing is made; unloading the row takes the page away", async () => {
  const { ctx, loader } = await start();
  const ui = ctx.get("ui");
  const box = mounted(ctx);
  // Until the shell asks for the steps there is nothing to show at /upgrade.
  expect(ui?.has(GUIDE)).toBe(false);
  ctx.layout.go("/upgrade");
  await vi.waitFor(() => expect(box.querySelector(".pol-page")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector(".upg-name")).toBeNull();

  const side = steps(ctx, [ADA]);
  // Provided by a plugin of the row's own; its interface plugin comes up with it, under the name the shell asks for.
  expect(ctx.get("model.upgrade")).toBeDefined();
  await vi.waitFor(() => expect(ui?.has(GUIDE)).toBe(true));

  await vi.waitFor(() => expect(text(box.querySelector(".upg-name"))).toBe("Ada"), { timeout: 5000 });
  expect(text(box.querySelector(".v2bar h1"))).toBe("升级你的身份");
  expect(box.querySelector(".v2page.upg > .city-line")).not.toBeNull();
  expect(text(box.querySelector(".upg-sub"))).toBe("旧版");
  // The city cannot be asked: the card has no rows of what it knows, and the page is there all the same.
  expect(box.querySelectorAll(".upg-card .upg-row")).toHaveLength(0);
  expect(box.querySelector("img.upg-emb")).not.toBeNull();

  // 升级到新版 with no way to the city: no did:zu is made, no key is kept, and the page says why.
  (box.querySelector("button.btn.primary") as HTMLElement).click();
  await vi.waitFor(
    () => expect(text(box.querySelector(".upg-status"))).toContain("无法连接到本城，还不能确定这个身份是否已在别的设备上升级过。"),
    {
      timeout: 5000,
    },
  );
  expect(side.kept).toEqual([]);
  expect(side.submitted).toEqual([]);
  expect(box.querySelector("li.upg-row")).toBeNull();
  // The way back is the desktop.
  (box.querySelector(".v2bar .sq") as HTMLElement).click();
  expect(pathOf(ctx)).toBe("/");

  // Unloading the row: its guide goes, its interface plugin with it, and the shell is told there is no page.
  ctx.layout.go("/upgrade");
  await vi.waitFor(() => expect(box.querySelector(".upg-name")).not.toBeNull(), { timeout: 5000 });
  await loader.update("upgrade", { disabled: true });
  await vi.waitFor(() => expect(box.querySelector(".upg-name")).toBeNull());
  expect(ui?.has(GUIDE)).toBe(false);
  expect(ctx.slots.entriesOfSlot("main").some((entry) => entry.options.key === GUIDE)).toBe(false);
  expect(ctx.get("model.upgrade")).toBeUndefined();
});

test("an old recovery key is read at /upgrade/key and leads to its identity's card; the key is not kept in the page", async () => {
  const { ctx } = await start();
  steps(ctx, []);
  const key = keyStringOf(SEED);
  const read = parseOldKey(key);
  const id = "old" in read ? read.old.id : "";

  const box = mounted(ctx);
  ctx.layout.go("/upgrade/key");
  await vi.waitFor(() => expect(text(box.querySelector("h2"))).toBe("输入旧版的恢复密钥"), { timeout: 5000 });
  expect(text(box.querySelector(".v2bar h1"))).toBe("登录");
  const field = box.querySelector("input") as HTMLInputElement;
  const submit = (): void => void box.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

  // One character wrong.
  field.value = `${key.slice(0, -1)}${key.endsWith("2") ? "3" : "2"}`;
  submit();
  await vi.waitFor(() => expect(text(box.querySelector("[role=alert]"))).toBe("恢复密钥有一位字符不正确，请核对"));
  expect(pathOf(ctx)).toBe("/upgrade/key");

  field.value = key;
  submit();
  // The guide asks the shell for /upgrade, where the identity the key gave is on its card.
  await vi.waitFor(() => expect(pathOf(ctx)).toBe("/upgrade"));
  expect(field.value).toBe("");
  await vi.waitFor(() => expect(box.querySelector("section[data-old]")?.getAttribute("data-old")).toBe(id));
  expect(text(box.querySelector(".upg-name"))).toBe(`${id.slice(0, 8)}…`);
  expect(box.innerHTML).not.toContain(key.slice(13));
  // Back from a typed key's card is the key page.
  expect(box.querySelector(".v2bar .sq")?.getAttribute("aria-label")).toBe("返回");
});

test("its two addresses are the row's: /upgrade and /upgrade/key while its guide is up, nothing else under them, and none once the row unloads", async () => {
  const { ctx, loader } = await start();
  const layout = ctx.layout;
  const missing = { key: MISSING_PAGE, sub: "" };
  /** The entries of `main` that may draw an address, best first. */
  const drawers = (address: string) => {
    layout.go(address);
    return layout.entriesAt(layout.panelInfo.getSnapshot());
  };
  const titled = (address: string) => {
    layout.go(address);
    return layout.titleOf(layout.panelInfo.getSnapshot());
  };
  const registered = (): boolean => layout.pages().some((p) => p.key === GUIDE);
  // Until the shell asks for the steps there is no guide, and its addresses lead nowhere.
  expect(registered()).toBe(false);
  expect(drawers("/upgrade")).toEqual([missing]);

  steps(ctx, [ADA]);
  await vi.waitFor(() => expect(registered()).toBe(true));
  // The view under the row's name, at "" or "key"; with no such view in main the last one says nothing answers.
  expect(drawers("/upgrade")).toEqual([{ key: GUIDE, sub: "" }, missing]);
  expect(drawers("/upgrade/")).toEqual([{ key: GUIDE, sub: "" }, missing]);
  expect(drawers("/upgrade/key")).toEqual([{ key: GUIDE, sub: "key" }, missing]);
  // Exact addresses: one under them that is not one of the two is not the upgrade's.
  expect(drawers("/upgrade/else")).toEqual([missing]);
  expect(titled("/upgrade")).toBe("升级你的身份");
  expect(titled("/upgrade/key")).toBe("登录");
  // No app can be published under the name.
  expect(RESERVED_NAMES.has("upgrade")).toBe(true);
  expect(layout.reserved("upgrade")).toBe(true);

  // The addresses go with the row.
  await loader.update("upgrade", { disabled: true });
  await vi.waitFor(() => expect(registered()).toBe(false));
  expect(drawers("/upgrade")).toEqual([missing]);
  expect(drawers("/upgrade/key")).toEqual([missing]);
});
