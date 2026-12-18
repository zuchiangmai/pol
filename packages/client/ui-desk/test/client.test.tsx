// @vitest-environment happy-dom

import type { AppStatus } from "@pol/apps";
import * as locale from "@pol/locale";
import { type Framed, framed, viewport } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { MISSING_PAGE } from "@pol/ui-layout";
import * as theme from "@pol/ui-theme";
import { ViewService } from "@pol/views";
import { Context, type Fiber } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as desk from "../src/client/index.ts";
import { THEMES } from "../src/client/themes.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const status = (name: string, title: string, icon: string): AppStatus =>
  ({ id: `id-${name}`, name, title, publisher: "pol", byDefault: true, icon, color: "rose", enabled: true, error: undefined }) as AppStatus;

let root: Context;
let frame: Framed;
let row: Fiber;
let opened: string[];
let apps: AppStatus[];
let coordinator: boolean;

beforeEach(async () => {
  viewport("phone");
  apps = [status("events", "活动", "p-theatre"), status("archive", "档案馆", "p-shelves")];
  coordinator = false;
  opened = [];
  root = new Context();
  await root.use(ViewService, { open: ["home.apps"] });
  await root.use(renderer);
  await root.use(locale);
  await root.use(theme);
  root.provide("apps");
  root.set("apps", {
    list: () => apps,
    installed: (id: string) => apps.find((a) => a.id === id),
    arrangement: () => undefined,
    activate: async (id: string) => void opened.push(id),
  });
  root.provide("keys");
  root.set("keys", { did: () => "did:zu:ada-0000000001" });
  root.provide("city");
  root.set("city", { now: () => ({ did: "did:zu:city", loaded: true, resident: true, roles: coordinator ? ["coordinator"] : [] }) });
  frame = await framed(root, { city: "did:zu:city", label: "测试城" });
  row = root.use(desk);
  await row;
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
  localStorage.removeItem("pol.theme");
  localStorage.removeItem("pol.dev-mode");
});

test("Agent opens Demos for coordinators, activates its companion apps and withdraws when the role is lost", async () => {
  const provider = root.use({
    inject: ["slots"],
    apply(ctx: Context) {
      ctx.slots.inject("desk.agent", () =>
        ctx.slots.register({ name: "desk.agent", key: "demos", locale: "pol-shell", inject: () => ({}) }, ({ home }) => (
          <output data-home={home}>Demos</output>
        )),
      );
    },
  });
  await provider;
  apps.push(status("demos", "Demos", "p-theatre"));
  root.emit("apps/changed");
  root.layout.go("/");
  root.theme.setDeveloperMode(true);
  expect(root.theme.choose(THEMES.agent)).toBe(true);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });
  expect(opened).toEqual([]);
  coordinator = true;
  root.emit("city/changed");
  const output = () => frame.box.querySelector("output[data-home=true]")?.textContent;
  await vi.waitFor(() => expect(output()).toBe("Demos"));
  expect(new Set(opened)).toEqual(new Set(["id-events", "id-archive", "id-demos"]));
  root.layout.go("/?apps=1");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull());
  root.layout.go("/");
  await vi.waitFor(() => expect(output()).toBe("Demos"));
  coordinator = false;
  root.emit("city/changed");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull());
  expect(output()).toBeUndefined();
});

test("Classic leaves the header clear and keeps the global search shortcut", async () => {
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic .top .me-slot")).not.toBeNull());
  expect(frame.box.querySelector("#desk-classic .top .city-search")).toBeNull();
  expect(frame.box.querySelector("#desk-classic .top kbd")).toBeNull();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(document.querySelector(".city-cmd-input")).not.toBeNull());
});

test("Classic can receive a late identity control without remounting the desk", async () => {
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic .me-slot")).not.toBeNull());
  const home = frame.box.querySelector("#desk-classic");
  const slot = () => home?.querySelector(".me-slot");
  expect(slot()?.querySelector(".city-search")).toBeNull();
  const provider = root.use({
    inject: ["slots"],
    apply(ctx: Context) {
      const word = (text: string) => text;
      ctx.slots.registerFactory(
        {
          name: "identity.button",
          scope: "root",
          locale: "pol-shell",
          inject: () => ({ kernel: word, hall: word, login: vi.fn(), signup: vi.fn(), openMe: vi.fn() }),
        },
        () => <button type="button">Accounts</button>,
      );
    },
  });
  await provider;
  await vi.waitFor(() => expect(slot()?.textContent).toContain("Accounts"));
  await provider.dispose();
  await vi.waitFor(() => expect(slot()?.textContent).not.toContain("Accounts"));
  expect(slot()?.querySelector(".city-search")).toBeNull();
  expect(frame.box.querySelector("#desk-classic")).toBe(home);
});

test("the live desk adds and removes page shortcuts as their owners change", async () => {
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull());
  const labels = () => [...frame.box.querySelectorAll(".grid .tile span")].map((el) => el.textContent);
  expect(labels()).toEqual(["活动", "档案馆"]);
  const addon = root.use({
    inject: ["layout"],
    apply(ctx: Context) {
      ctx.layout.page({
        key: "test.extra",
        exact: ["/extra"],
        title: () => "Extra",
        navigation: { order: 10, desk: "tile", picture: { app: { icon: "p-shelves", color: "blue" } } },
      });
    },
  });
  await addon;
  await vi.waitFor(() => expect(labels()).toEqual(["Extra", "活动", "档案馆"]));
  await addon.dispose();
  await vi.waitFor(() => expect(labels()).toEqual(["活动", "档案馆"]));
});

test("by default, the desk offers only the classic home; with now enabled it offers 此刻 too", async () => {
  expect(
    root
      .get("theme")
      ?.themes()
      .map((one) => one.id),
  ).toEqual([THEMES.classic]);
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });
  expect(root.slots.entriesOfSlot("main").filter((entry) => entry.options.key === "shell.home")).toHaveLength(1);
  expect(root.get("theme")?.choose(THEMES.now)).toBe(false);

  await row.dispose();
  row = root.use(desk, { now: true });
  await row;
  expect(
    root
      .get("theme")
      ?.themes()
      .map((one) => one.id),
  ).toEqual([THEMES.classic, THEMES.now]);
  expect(root.get("theme")?.choose(THEMES.now)).toBe(true);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-now")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector("#desk-classic")).toBeNull();
});

test("the Now plugin can be removed and remounted without restarting the desk or Classic", async () => {
  const now = await import("../src/client/now-home.ts");
  const service = root.theme;
  const deskModel = root["model.desk"];
  root.layout.go("/");
  service.setDeveloperMode(true);
  expect(service.choose(THEMES.now)).toBe(true);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-now")).not.toBeNull(), { timeout: 5000 });
  const [own] = root.registry.get(now)?.fibers ?? [];
  if (!own) throw new Error("The Now home is missing its plugin.");
  await own.dispose();
  expect(service.chosen()).toBe(THEMES.classic);
  expect(root["model.desk"]).toBe(deskModel);
  expect(service.choose(THEMES.now)).toBe(false);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull());
  await root.use(now);
  expect(service.themes().map((entry) => entry.id)).toEqual([THEMES.classic, THEMES.now, THEMES.agent]);
  expect(service.choose(THEMES.now)).toBe(true);
  await vi.waitFor(() => expect(frame.box.querySelectorAll("#desk-now")).toHaveLength(1));
  expect(root.slots.entriesOfSlot("main").filter((entry) => entry.options.key === "shell.home")).toHaveLength(1);
});

test("the desk hands other themes its model: the apps' looks, and a press that opens an app as the desk's own tiles do", async () => {
  const model = root.get("model.desk");
  expect(Object.keys(model?.hooks.looks.getSnapshot() ?? {})).toEqual(["id-events", "id-archive"]);
  expect(model?.hooks.canLogin.getSnapshot()).toBe(false);
  model?.openApp("id-events");
  expect(opened).toEqual(["id-events"]);
  expect(root.layout.panelInfo.getSnapshot().path).toBe("/events");
});

test("when the row goes its themes, its home at / and its model go with it", async () => {
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });
  await row.dispose();
  expect(root.get("theme")?.themes()).toEqual([]);
  expect(root.get("model.desk")).toBeUndefined();
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).toBeNull());
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "shell.home")).toBe(false);
  expect(root.layout.entriesAt(root.layout.panelInfo.getSnapshot())).toEqual([{ key: MISSING_PAGE, sub: "" }]);
});

test("turning developer mode on unlocks 此刻 while keeping classic active until chosen, and turning it off withdraws 此刻", async () => {
  const svc = root.get("theme");
  expect(svc?.themes().map((one) => one.id)).toEqual([THEMES.classic]);
  root.layout.go("/");
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });

  svc?.setDeveloperMode(true);
  expect(svc?.themes().map((one) => one.id)).toEqual([THEMES.classic, THEMES.now, THEMES.agent]);
  for (const theme of svc?.themes() ?? []) {
    for (const [screen, width, height] of [
      ["phone", 30, 52],
      ["computer", 64, 40],
    ] as const) {
      for (const [x, y, bw, bh] of theme.sketch?.[screen] ?? []) {
        expect(x).toBeGreaterThanOrEqual(2);
        expect(y).toBeGreaterThanOrEqual(2);
        expect(x + bw).toBeLessThanOrEqual(width - 2);
        expect(y + bh).toBeLessThanOrEqual(height - 2);
      }
    }
  }
  expect(svc?.chosen()).toBe(THEMES.classic);

  expect(svc?.choose(THEMES.now)).toBe(true);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-now")).not.toBeNull(), { timeout: 5000 });

  svc?.setDeveloperMode(false);
  expect(svc?.themes().map((one) => one.id)).toEqual([THEMES.classic]);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic")).not.toBeNull(), { timeout: 5000 });
});

test("Agent is opt-in and keeps the app grid usable when Demos isn't available", async () => {
  root.layout.go("/");
  expect(root.theme.choose("pol.agent")).toBe(false);
  root.theme.setDeveloperMode(true);
  expect(root.theme.chosen()).toBe(THEMES.classic);
  expect(root.theme.choose("pol.agent")).toBe(true);
  await vi.waitFor(() => expect(frame.box.querySelector("#desk-classic .grid .tile")).not.toBeNull());
  expect(root.layout.panelInfo.getSnapshot().path).toBe("/");
  expect(opened).toEqual([]);
  frame.box.querySelector<HTMLButtonElement>("#desk-classic .grid .tile")?.click();
  expect(root.layout.panelInfo.getSnapshot().path).toBe("/events");
  root.theme.setDeveloperMode(false);
  expect(root.theme.chosen()).toBe(THEMES.classic);
  expect(root.theme.choose("pol.agent")).toBe(false);
});
