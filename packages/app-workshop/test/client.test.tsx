// @vitest-environment happy-dom
//
// 工坊's interface plugin on dsh's registry (client/index.ts): it comes up
// once the workshop provides its model, registers /workshop with the layout
// and the page in `main`, puts 本城的应用 into embassy.apps, reads the
// listings when the page is opened, goes back to the address of the app the
// person came for once that app is installed, and stops, all of it with it,
// when the workshop's row unloads.

import { cell } from "@pol/app-kit";
import { appId } from "@pol/contract/market";
import * as locale from "@pol/locale";
import { type Framed, framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { LayoutService } from "@pol/ui-layout";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { Cities, Device, Market, WorkshopModel } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context;
let frame: Framed;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const MARKET: Market = {
  city: data.CITY,
  read: true,
  loading: false,
  error: undefined,
  unreachable: false,
  listings: [data.NOTES],
  defaults: new Set(),
  desk: new Set(),
  takenDown: new Set(),
  down: [],
  optional: new Map(),
  standing: { resident: true, roles: new Set() },
  coordinator: false,
  names: new Map(),
};

function stand() {
  const device = cell<Device>({ apps: [], shipped: [], services: new Set() });
  const opened: number[] = [];
  const model: WorkshopModel = {
    sources: {
      cities: cell<Cities>({ home: data.CITY, label: data.LABEL, shown: data.CITY, known: [data.CITY] }),
      market: cell(MARKET),
      device,
    },
    open: async () => void opened.push(Date.now()),
    openForLink: async () => ({ status: "missing" }),
    visit: async () => {},
    install: async () => {},
    uninstall: async () => {},
    setEnabled: async () => {},
    update: async () => {},
    setDefault: async () => {},
    setDesk: async () => {},
    setDown: async () => {},
  };
  // The workshop's row, standing in: it provides the model, and nothing else.
  const row = { name: "app-workshop", apply: (ctx: Context) => void ctx.provide("model.workshop", model) };
  return { model, device, opened, row };
}

async function start() {
  history.replaceState(null, "", "/");
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  frame = await framed(root);
  await root.plugin(UiService);
  // The plugin is there before the workshop: it waits for the model.
  await root.plugin(client);
  return root;
}

/** 大使馆 as its interface plugin registers its page in main (market/embassy client/index.ts): the place embassy.apps declared there. */
const embassy = {
  name: "embassy",
  inject: ["slots"],
  apply(ctx: Context) {
    const loose = ctx.slots as unknown as {
      inject(slot: string, callback: () => () => void): () => void;
      register(options: object, component: () => null): () => void;
    };
    loose.inject("main", () =>
      loose.register(
        { name: "main", key: "embassy", children: { "embassy.apps": { kind: "list", scope: "root" } }, inject: () => ({}) },
        () => null,
      ),
    );
  },
};

/** What is registered in embassy.apps, a place dsh's SlotMap does not name while 大使馆 is not rewritten. */
const apps = (ctx: Context): readonly { readonly options: { readonly id?: string } }[] =>
  (ctx.slots as unknown as { entriesOfSlot(slot: string): readonly { readonly options: { readonly id?: string } }[] }).entriesOfSlot(
    "embassy.apps",
  );

/** The pages the workshop registered with the layout (the shell's own are there too). */
const ours = (ctx: Context) => ctx.layout.pages().filter((p) => p.key === "workshop");

test("the plugin comes up with the model, takes /workshop, draws the page in main and 本城的应用 in embassy.apps, and goes with the workshop", async () => {
  const ctx = await start();
  expect(ctx.ui.has("workshop")).toBe(false);
  expect(ours(ctx)).toEqual([]);
  const { row, opened } = stand();
  const fiber = ctx.plugin(row);
  await fiber;
  await vi.waitFor(() => expect(ctx.ui.has("workshop")).toBe(true));
  expect(ours(ctx).map((p) => [p.key, p.exact, p.prefixes])).toEqual([["workshop", ["/workshop"], ["/workshop/"]]]);
  expect(ours(ctx)[0]?.title("/workshop")).toBe("工坊");
  // 本城的应用 goes into embassy.apps once 大使馆 is there to leave the place.
  expect(apps(ctx)).toEqual([]);
  await ctx.plugin(embassy);
  await vi.waitFor(() => expect(apps(ctx).map((e) => e.options.id)).toEqual(["workshop"]));

  // Opened, the page reads the listings, and draws them.
  ctx.layout.go("/workshop");
  expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe("workshop");
  expect(opened).toHaveLength(1);
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".ws-list .ws-row b")?.textContent).toBe("笔记"), { timeout: 5000 });
  // Another page of the workshop is another move: read again (the model says whether that is needed).
  ctx.layout.go("/workshop/installed");
  expect(opened).toHaveLength(2);
  ctx.layout.go("/settings");
  expect(opened).toHaveLength(2);

  await fiber.dispose();
  await vi.waitFor(() => expect(ctx.ui.has("workshop")).toBe(false));
  expect(ctx.slots.entriesOfSlot("main").some((e) => e.options.key === "workshop")).toBe(false);
  expect(apps(ctx)).toEqual([]);
  expect(ours(ctx)).toEqual([]);
  expect(box.querySelector(".app")).toBeNull();
});

test("the way back steps back in history to the list the page was opened from, and goes to the list from a link", async () => {
  const ctx = await start();
  const { row } = stand();
  await ctx.plugin(row);
  await vi.waitFor(() => expect(ctx.ui.has("workshop")).toBe(true));
  const back = vi.spyOn(LayoutService.prototype, "back");
  ctx.layout.go("/workshop/installed");
  ctx.layout.go(`/workshop/app/${data.NOTES.id}`);
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".crumb")).not.toBeNull(), { timeout: 5000 });
  (box.querySelector(".crumb") as HTMLElement).click();
  expect(back).toHaveBeenCalledTimes(1);

  // Opened straight from another page of the shell: the way back is to the list.
  ctx.layout.go("/settings");
  ctx.layout.go(`/workshop/app/${data.NOTES.id}`);
  await vi.waitFor(() => expect(box.querySelector(".crumb")).not.toBeNull());
  (box.querySelector(".crumb") as HTMLElement).click();
  expect(back).toHaveBeenCalledTimes(1);
  expect(location.pathname).toBe("/workshop");
});

test("opened for one of V0.2's apps that is not here, the workshop goes back there once it is installed", async () => {
  const ctx = await start();
  const { row, device } = stand();
  await ctx.plugin(row);
  await vi.waitFor(() => expect(ctx.ui.has("workshop")).toBe(true));
  const back = vi.spyOn(LayoutService.prototype, "back");
  ctx.layout.go("/clock");
  ctx.layout.go(`/workshop/app/${appId("pol", "clock")}`);
  // Something else installed: nothing.
  device.set({ ...device.getSnapshot(), apps: [{ ...(data.APPS[0] as Device["apps"][number]), name: "aide" }] });
  expect(back).not.toHaveBeenCalled();
  device.set({ ...device.getSnapshot(), apps: [{ ...(data.APPS[0] as Device["apps"][number]), name: "clock" }] });
  expect(back).toHaveBeenCalledTimes(1);
  // By its name, as the workshop's own links name an app that comes with pol: the same.
  device.set({ ...device.getSnapshot(), apps: [] });
  ctx.layout.go("/clock");
  ctx.layout.go("/workshop/clock");
  device.set({ ...device.getSnapshot(), apps: [{ ...(data.APPS[0] as Device["apps"][number]), name: "clock" }] });
  expect(back).toHaveBeenCalledTimes(2);
});

test("the list, or another app's page, opened from an app's address waits for no app: it never jumps back there by itself", async () => {
  const ctx = await start();
  const { row, device } = stand();
  await ctx.plugin(row);
  await vi.waitFor(() => expect(ctx.ui.has("workshop")).toBe(true));
  const back = vi.spyOn(LayoutService.prototype, "back");
  const clock = { ...(data.APPS[0] as Device["apps"][number]), name: "clock" };
  // The desktop's 添加应用 (or an app's link that fell to the workshop while the roster was read) opens the list.
  ctx.layout.go("/clock");
  ctx.layout.go("/workshop");
  device.set({ ...device.getSnapshot(), apps: [clock] });
  expect(back).not.toHaveBeenCalled();
  expect(location.pathname).toBe("/workshop");
  // Another app's page: the same.
  device.set({ ...device.getSnapshot(), apps: [] });
  ctx.layout.go("/clock");
  ctx.layout.go(`/workshop/app/${data.NOTES.id}`);
  device.set({ ...device.getSnapshot(), apps: [clock] });
  expect(back).not.toHaveBeenCalled();
});

test("opening an uninstalled deep link resolves it in place via workshop.opening without losing the subpath, and unregisters on unload", async () => {
  const ctx = await start();
  ctx.provide("apps", { list: () => [] });
  const { row, model } = stand();
  const radio = { ...data.NOTES, id: "ffffffffffffffffffffffffff", name: "radio", title: "电台" };
  (model.sources.market as ReturnType<typeof cell<Market>>).set({ ...MARKET, listings: [data.NOTES, radio] });
  const calls: { readonly id?: string; readonly name?: string }[] = [];
  const installed: string[] = [];
  model.openForLink = async (target) => {
    calls.push(target);
    if (target.name === "health" || target.name === "spaces") return { status: "installed" };
    if (target.id === radio.id) return { status: "confirm", listing: radio };
    return { status: "confirm", listing: data.NOTES };
  };
  model.install = async (id) => {
    installed.push(id);
  };
  const fiber = ctx.plugin(row);
  await fiber;
  await vi.waitFor(() => expect(ctx.slots.entriesOfSlot("main").some((e) => e.options.key === "workshop.opening")).toBe(true));

  ctx.layout.go("/health/s/seca-mbca-01");
  expect(location.pathname).toBe("/health/s/seca-mbca-01");
  expect(calls).toEqual([{ name: "health" }]);

  ctx.layout.go("/spaces/mine");
  expect(location.pathname).toBe("/spaces/mine");
  expect(calls).toEqual([{ name: "health" }, { name: "spaces" }]);

  ctx.layout.go("/radio/live");
  expect(location.pathname).toBe("/radio/live");
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".hero h3")?.textContent).toBe("电台"));

  ctx.layout.go(`/app/${data.NOTES.id}/note/42?x=1#top`);
  expect(`${location.pathname}${location.search}${location.hash}`).toBe(`/app/${data.NOTES.id}/note/42?x=1#top`);
  await vi.waitFor(() => expect(box.querySelector(".hero h3")?.textContent).toBe("笔记"));
  (box.querySelector(".hero .acts button") as HTMLButtonElement).click();
  expect(installed).toEqual([data.NOTES.id]);

  await fiber.dispose();
  await vi.waitFor(() => expect(ctx.slots.entriesOfSlot("main").some((e) => e.options.key === "workshop.opening")).toBe(false));
  expect(ctx.layout.lead("/radio/live")).toEqual({ kind: "none" });
});
