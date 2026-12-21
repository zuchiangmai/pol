// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { appId } from "@pol/contract/market";
import * as locale from "@pol/locale";
import { type Framed, framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { LayoutService } from "@pol/ui-layout";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { workshopCommands } from "../src/index.ts";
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

function stand(hooks: { onInstall?: (id: string) => Promise<void> } = {}) {
  const cities = cell<Cities>({ home: data.CITY, label: data.LABEL, shown: data.CITY, known: [data.CITY] });
  const market = cell(MARKET);
  const device = cell<Device>({ apps: [], shipped: [], services: new Set() });
  const opened: number[] = [];
  const model: WorkshopModel = {
    sources: { cities, market, device },
    commands: workshopCommands({
      cities: () => cities.getSnapshot(),
      market: () => market.getSnapshot(),
      device: () => device.getSnapshot(),
      open: () => model.open(),
      visit: async () => {},
      install: async (id) => {
        await hooks.onInstall?.(id);
        return undefined;
      },
      uninstall: async () => undefined,
      setEnabled: async () => undefined,
      update: async () => undefined,
      setDefault: async () => {},
      setDesk: async () => {},
      setDown: async () => {},
    }),
    open: async () => void opened.push(Date.now()),
    openForLink: async () => ({ status: "missing" }),
  };
  const row = { name: "app-workshop", apply: (ctx: Context) => void ctx.provide("model.workshop", model) };
  return { model, device, opened, row };
}

async function start() {
  history.replaceState(null, "", "/");
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  frame = await framed(root);
  await root.use(client);
  return root;
}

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

const apps = (ctx: Context): readonly { readonly options: { readonly id?: string } }[] =>
  (ctx.slots as unknown as { entriesOfSlot(slot: string): readonly { readonly options: { readonly id?: string } }[] }).entriesOfSlot(
    "embassy.apps",
  );

const ours = (ctx: Context) => ctx.layout.pages().filter((p) => p.key === "workshop");

test("the plugin comes up with the model, takes /workshop, draws the page in main and 本城的应用 in embassy.apps, and goes with the workshop", async () => {
  const ctx = await start();
  expect(hasMainEntry(ctx, "workshop")).toBe(false);
  expect(ours(ctx)).toEqual([]);
  const { row, opened } = stand();
  const fiber = ctx.use(row);
  await fiber;
  await vi.waitFor(() => expect(hasMainEntry(ctx, "workshop")).toBe(true));
  expect(ours(ctx).map((p) => [p.key, p.exact, p.prefixes])).toEqual([["workshop", ["/workshop"], ["/workshop/"]]]);
  expect(ours(ctx)[0]?.title("/workshop")).toBe("工坊");
  expect(apps(ctx)).toEqual([]);
  await ctx.use(embassy);
  await vi.waitFor(() => expect(apps(ctx).map((e) => e.options.id)).toEqual(["workshop"]));

  ctx.layout.go("/workshop");
  expect(ctx.layout.panelInfo.getSnapshot().activePanelId).toBe("workshop");
  expect(opened).toHaveLength(1);
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".ws-list .ws-row b")?.textContent).toBe("笔记"), { timeout: 5000 });
  ctx.layout.go("/workshop/installed");
  expect(opened).toHaveLength(2);
  ctx.layout.go("/settings");
  expect(opened).toHaveLength(2);

  await fiber.dispose();
  await vi.waitFor(() => expect(hasMainEntry(ctx, "workshop")).toBe(false));
  expect(ctx.slots.entriesOfSlot("main").some((e) => e.options.key === "workshop")).toBe(false);
  expect(apps(ctx)).toEqual([]);
  expect(ours(ctx)).toEqual([]);
  expect(box.querySelector(".app")).toBeNull();
});

test("the way back steps back in history to the caller the page was opened from, and goes to the parent list from a cold link", async () => {
  Object.defineProperty(window, "innerWidth", { value: 375, configurable: true, writable: true });
  window.dispatchEvent(new Event("resize"));
  try {
    const ctx = await start();
    const { row } = stand();
    await ctx.use(row);
    await vi.waitFor(() => expect(hasMainEntry(ctx, "workshop")).toBe(true));
    const back = vi.spyOn(history, "back");
    ctx.layout.go("/workshop/installed");
    ctx.layout.go(`/workshop/app/${data.NOTES.id}`);
    const { box } = frame;
    await vi.waitFor(() => expect(box.querySelector("[data-city-back]")).not.toBeNull(), { timeout: 5000 });
    (box.querySelector("[data-city-back]") as HTMLElement).click();
    expect(back).toHaveBeenCalledTimes(1);

    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true, writable: true });
    window.dispatchEvent(new Event("resize"));
    await vi.waitFor(() => expect(box.querySelector("[data-city-home]")).not.toBeNull());
    expect(box.querySelector("[data-city-back]")).toBeNull();

    ctx.layout.go("/settings");
    ctx.layout.go(`/workshop/app/${data.NOTES.id}`);
    await vi.waitFor(() => expect(box.querySelector("[data-city-back]")).not.toBeNull());
    (box.querySelector("[data-city-back]") as HTMLElement).click();
    expect(back).toHaveBeenCalledTimes(2);

    Object.defineProperty(window, "innerWidth", { value: 375, configurable: true, writable: true });
    window.dispatchEvent(new Event("resize"));
    history.replaceState(null, "", `/workshop/app/${data.NOTES.id}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.waitFor(() => expect(box.querySelector("[data-city-back]")).not.toBeNull());
    (box.querySelector("[data-city-back]") as HTMLElement).click();
    expect(back).toHaveBeenCalledTimes(2);
    expect(location.pathname).toBe("/workshop/installed");
  } finally {
    Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true, writable: true });
    window.dispatchEvent(new Event("resize"));
  }
});

test("opened for one of V0.2's apps that is not here, the workshop goes back there once it is installed", async () => {
  const ctx = await start();
  const { row, device } = stand();
  await ctx.use(row);
  await vi.waitFor(() => expect(hasMainEntry(ctx, "workshop")).toBe(true));
  const back = vi.spyOn(LayoutService.prototype, "back");
  ctx.layout.go("/clock");
  ctx.layout.go(`/workshop/app/${appId("pol", "clock")}`);
  device.set({ ...device.getSnapshot(), apps: [{ ...(data.APPS[0] as Device["apps"][number]), name: "aide" }] });
  expect(back).not.toHaveBeenCalled();
  device.set({ ...device.getSnapshot(), apps: [{ ...(data.APPS[0] as Device["apps"][number]), name: "clock" }] });
  expect(back).toHaveBeenCalledTimes(1);
  device.set({ ...device.getSnapshot(), apps: [] });
  ctx.layout.go("/clock");
  ctx.layout.go("/workshop/clock");
  device.set({ ...device.getSnapshot(), apps: [{ ...(data.APPS[0] as Device["apps"][number]), name: "clock" }] });
  expect(back).toHaveBeenCalledTimes(2);
});

test("sent from another page with ?from= for an app not here, the workshop returns there once it is installed, and only to a page of this site", async () => {
  const ctx = await start();
  const { row, device } = stand();
  await ctx.use(row);
  await vi.waitFor(() => expect(hasMainEntry(ctx, "workshop")).toBe(true));
  const back = vi.spyOn(LayoutService.prototype, "back");
  const poap = { ...(data.APPS[0] as Device["apps"][number]), name: "poap" };
  ctx.layout.go("/events/new");
  ctx.layout.go("/workshop/poap?from=%2Fevents%2Fnew");
  device.set({ ...device.getSnapshot(), apps: [poap] });
  expect(back).toHaveBeenCalledTimes(1);

  device.set({ ...device.getSnapshot(), apps: [] });
  ctx.layout.go("/settings");
  ctx.layout.go("/workshop/poap?from=%2Fevents%2Fa~b%2Fmanage%2Fsettings");
  device.set({ ...device.getSnapshot(), apps: [poap] });
  expect(back).toHaveBeenCalledTimes(1);
  expect(location.pathname).toBe("/events/a~b/manage/settings");

  device.set({ ...device.getSnapshot(), apps: [] });
  ctx.layout.go("/workshop/poap?from=https%3A%2F%2Fevil.example%2F");
  device.set({ ...device.getSnapshot(), apps: [poap] });
  expect(back).toHaveBeenCalledTimes(1);
  expect(location.pathname).toBe("/workshop/poap");
});

test("the list, or another app's page, opened from an app's address waits for no app: it never jumps back there by itself", async () => {
  const ctx = await start();
  const { row, device } = stand();
  await ctx.use(row);
  await vi.waitFor(() => expect(hasMainEntry(ctx, "workshop")).toBe(true));
  const back = vi.spyOn(LayoutService.prototype, "back");
  const clock = { ...(data.APPS[0] as Device["apps"][number]), name: "clock" };
  ctx.layout.go("/clock");
  ctx.layout.go("/workshop");
  device.set({ ...device.getSnapshot(), apps: [clock] });
  expect(back).not.toHaveBeenCalled();
  expect(location.pathname).toBe("/workshop");
  device.set({ ...device.getSnapshot(), apps: [] });
  ctx.layout.go("/clock");
  ctx.layout.go(`/workshop/app/${data.NOTES.id}`);
  device.set({ ...device.getSnapshot(), apps: [clock] });
  expect(back).not.toHaveBeenCalled();
});

test("opening an uninstalled deep link resolves it in place via workshop.opening without losing the subpath, and unregisters on unload", async () => {
  const ctx = await start();
  ctx.provide("apps", { list: () => [] });
  const installed: string[] = [];
  const { row, model } = stand({
    onInstall: async (id) => {
      installed.push(id);
    },
  });
  const radio = { ...data.NOTES, id: "ffffffffffffffffffffffffff", name: "radio", title: "电台" };
  (model.sources.market as ReturnType<typeof cell<Market>>).set({ ...MARKET, listings: [data.NOTES, radio] });
  const calls: { readonly id?: string; readonly name?: string }[] = [];
  model.openForLink = async (target) => {
    calls.push(target);
    if (target.name === "health" || target.name === "spaces") return { status: "installed" };
    if (target.id === radio.id) return { status: "confirm", listing: radio };
    return { status: "confirm", listing: data.NOTES };
  };
  const fiber = ctx.use(row);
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

test("the Workshop reports download success only after the file command resolves", async () => {
  const ctx = await start();
  const toast = vi.spyOn(LayoutService.prototype, "toast");
  const onInstall = vi.fn(async (_id: string) => {});
  const { row, device } = stand({ onInstall });
  const notes = data.APPS.find((entry) => entry.id === data.NOTES.id);
  if (!notes) throw new Error("Expected notes");
  device.set({ ...device.getSnapshot(), apps: [{ ...notes, downloadable: true }] });
  await ctx.use(row);
  await vi.waitFor(() => expect(hasMainEntry(ctx, "workshop")).toBe(true));
  ctx.layout.go(`/workshop/app/${notes.id}`);
  const button = () =>
    [...frame.box.querySelectorAll<HTMLButtonElement>(".ws-detail .hero button")].find((el) => el.textContent === "下载");
  await vi.waitFor(() => expect(button()).toBeDefined());
  button()?.click();
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith("下载完成"));
  expect(onInstall).toHaveBeenCalledWith(notes.id);
  toast.mockClear();
  onInstall.mockRejectedValueOnce(new Error("Offline"));
  await vi.waitFor(() => expect(button()?.disabled).toBe(false));
  button()?.click();
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(expect.any(String), true));
  expect(toast).not.toHaveBeenCalledWith("下载完成");
});
