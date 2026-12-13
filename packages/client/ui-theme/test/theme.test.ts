// @vitest-environment happy-dom

import { PolLoader } from "@pol/boot";
import type { LiveFields } from "@pol/boot/config";
import { isVolatile } from "@pol/boot/config";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { ThemeSnapshot } from "../src/index.ts";
import * as theme from "../src/index.ts";

function systemScheme(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: dark,
    addEventListener: (_: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => void listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", () => query);
  return {
    turn(to: boolean): void {
      query.matches = to;
      for (const listener of listeners) listener();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-theme");
  document.body.replaceChildren();
});

async function start(): Promise<{ root: Context; changes: ThemeSnapshot[] }> {
  const root = new Context();
  const changes: ThemeSnapshot[] = [];
  root.on("theme/change", (snapshot) => void changes.push(snapshot));
  await root.use(theme);
  return { root, changes };
}

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("the page follows the system's scheme, and says so when it turns", async () => {
  const system = systemScheme(false);
  const { root, changes } = await start();
  const first = root.get("theme")?.getTheme();
  expect(first).toMatchObject({ preference: "system", active: { id: "light", colorScheme: "light" } });
  expect(root.get("theme")?.getTheme()).toBe(first);

  system.turn(true);
  expect(root.get("theme")?.getTheme()).toMatchObject({ preference: "system", active: { id: "dark" } });
  expect(changes).toHaveLength(1);
  expect(changes[0]).toBe(root.get("theme")?.getTheme());
  await root.fiber.dispose();
});

test("<html data-theme> wins over the system, and leaving it off goes back to the system", async () => {
  systemScheme(true);
  const { root, changes } = await start();
  expect(root.get("theme")?.getTheme().active.id).toBe("dark");

  document.documentElement.setAttribute("data-theme", "light");
  await settled();
  expect(root.get("theme")?.getTheme()).toMatchObject({ preference: "light", active: { id: "light" } });

  document.documentElement.setAttribute("data-theme", "something else");
  await settled();
  expect(root.get("theme")?.getTheme()).toMatchObject({ preference: "system", active: { id: "dark" } });
  expect(changes.map((c) => c.active.id)).toEqual(["light", "dark"]);
  expect(changes.map((c) => c.revision)).toEqual([1, 2]);
  await root.fiber.dispose();
});

test("the icons and the pictures are in the page while the row is loaded, and the pictures' colours with them", async () => {
  systemScheme(false);
  document.body.append(Object.assign(document.createElement("main"), { id: "app" }));
  const { root } = await start();
  const [pictures, icons] = [...document.body.children];
  expect(pictures?.querySelector("symbol#p-heroes")).not.toBeNull();
  expect(icons?.querySelector("symbol#i-left")).not.toBeNull();
  expect(document.body.lastElementChild?.id).toBe("app");
  expect(pictures?.namespaceURI).toBe("http://www.w3.org/2000/svg");
  expect([...document.head.querySelectorAll("style")].some((s) => s.textContent?.includes(".p-heroes{--c:"))).toBe(true);

  await root.fiber.dispose();
  expect(document.querySelector("symbol#p-heroes")).toBeNull();
  expect(document.querySelector("symbol#i-left")).toBeNull();
  expect([...document.head.querySelectorAll("style")].some((s) => s.textContent?.includes(".p-heroes{--c:"))).toBe(false);
  expect(document.body.children).toHaveLength(1);
});

const offered = (id: string, order: number) => ({ id, order, title: () => id });

test("the first theme offered by order is in use until one is picked, and a pick is kept on this device", async () => {
  systemScheme(false);
  localStorage.removeItem(theme.PICKED);
  const { root } = await start();
  const service = root.get("theme");
  const chosen: string[] = [];
  root.on("theme/chosen", (id) => void chosen.push(id));
  expect(service?.chosen()).toBe("");

  const takeBack = service?.offer(offered("late", 10));
  service?.offer(offered("early", 0));
  expect(service?.themes().map((one) => one.id)).toEqual(["early", "late"]);
  expect(service?.chosen()).toBe("early");
  expect(() => service?.offer(offered("late", 3))).toThrow(/offered already/);

  expect(service?.choose("nowhere")).toBe(false);
  expect(service?.choose("late")).toBe(true);
  expect(service?.chosen()).toBe("late");
  expect(localStorage.getItem(theme.PICKED)).toBe("late");

  takeBack?.();
  expect(service?.chosen()).toBe("early");
  expect(chosen).toEqual(["late", "early", "late", "early"]);
  await root.fiber.dispose();
  localStorage.removeItem(theme.PICKED);
});

test("a theme picked earlier on this device is in use as soon as it is offered", async () => {
  systemScheme(false);
  localStorage.setItem(theme.PICKED, "late");
  const { root } = await start();
  const service = root.get("theme");
  service?.offer(offered("early", 0));
  expect(service?.chosen()).toBe("early");
  service?.offer(offered("late", 10));
  expect(service?.chosen()).toBe("late");
  await root.fiber.dispose();
  localStorage.removeItem(theme.PICKED);
});

function starting(): { root: Context; start: () => void } {
  const root = new Context();
  let start = (): void => {};
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  root.provide("loader");
  root.set("loader", { await: () => started });
  return { root, start };
}

async function watched(config: LiveFields<theme.ThemeConfig>) {
  const { root, start } = starting();
  const row = root.use(theme, config);
  await row;
  const service = root.get("theme");
  const chosen: string[] = [];
  root.on("theme/chosen", (id) => void chosen.push(id));
  return { root, row, start, service, chosen };
}

test("while the page's rows start, the default is in use before its row offers it, so a theme offered sooner is not drawn meanwhile", async () => {
  systemScheme(false);
  localStorage.removeItem(theme.PICKED);
  const { root, start, service, chosen } = await watched({ default: "cards" });
  expect(service?.chosen()).toBe("cards");
  service?.offer(offered("classic", 10));
  expect(service?.chosen()).toBe("cards");
  service?.offer(offered("cards", 0));
  start();
  await settled();
  expect(service?.chosen()).toBe("cards");
  expect(chosen).toEqual([]);
  await root.fiber.dispose();
});

test("a theme picked on this device is in use from the start, before its row offers it", async () => {
  systemScheme(false);
  localStorage.setItem(theme.PICKED, "now");
  const { root, start, service, chosen } = await watched({ default: "cards" });
  expect(service?.chosen()).toBe("now");
  service?.offer(offered("cards", 0));
  service?.offer(offered("now", 20));
  start();
  await settled();
  expect(service?.chosen()).toBe("now");
  expect(chosen).toEqual([]);
  await root.fiber.dispose();
  localStorage.removeItem(theme.PICKED);
});

test("once the rows have started, a pick no row offered gives way to the default, and a default none offered to the first offered", async () => {
  systemScheme(false);
  localStorage.setItem(theme.PICKED, "gone");
  const picked = await watched({ default: "cards" });
  picked.service?.offer(offered("classic", 10));
  picked.service?.offer(offered("cards", 0));
  expect(picked.service?.chosen()).toBe("gone");
  picked.start();
  await settled();
  expect(picked.chosen).toEqual(["cards"]);
  await picked.root.fiber.dispose();

  localStorage.removeItem(theme.PICKED);
  const missing = await watched({ default: "elsewhere" });
  missing.service?.offer(offered("now", 20));
  missing.service?.offer(offered("classic", 10));
  missing.start();
  await settled();
  expect(missing.chosen).toEqual(["classic"]);
  await missing.root.fiber.dispose();
});

test("with no default the first offered is in use as before, and a row that goes before the rows have started says nothing after", async () => {
  systemScheme(false);
  localStorage.removeItem(theme.PICKED);
  const { root, row, start, service, chosen } = await watched({ default: "" });
  service?.offer(offered("classic", 10));
  expect(service?.chosen()).toBe("classic");
  await row.dispose();
  start();
  await settled();
  expect(chosen).toEqual(["classic"]);
  await root.fiber.dispose();
});

test("updating default via PolLoader switches the unpicked theme in place without remounting ui-theme", async () => {
  systemScheme(false);
  localStorage.removeItem(theme.PICKED);
  expect(isVolatile(theme.Config({}).default)).toBe(true);
  const root = new Context();
  await root.use(PolLoader, { modules: { "@pol/ui-theme": async () => theme } });
  await root.loader.create({ id: "theme", name: "@pol/ui-theme", config: { default: "classic" } });
  await root.loader.await();
  try {
    const firstService = root.get("theme");
    firstService?.offer(offered("classic", 10));
    firstService?.offer(offered("now", 20));
    await settled();
    expect(firstService?.chosen()).toBe("classic");
    const chosen: string[] = [];
    root.on("theme/chosen", (id) => void chosen.push(id));
    await root.loader.update("theme", { config: { default: "now" } });
    expect(Object.is(root.get("theme"), firstService)).toBe(true);
    expect(firstService?.themes().map((t) => t.id)).toEqual(["classic", "now"]);
    expect(firstService?.chosen()).toBe("now");
    expect(chosen).toEqual(["now"]);
    expect(firstService?.choose("classic")).toBe(true);
    expect(localStorage.getItem(theme.PICKED)).toBe("classic");
    firstService?.resetChoice();
    expect(firstService?.chosen()).toBe("now");
    expect(localStorage.getItem(theme.PICKED)).toBeNull();
    expect(chosen).toEqual(["now", "classic", "now"]);
  } finally {
    await root.fiber.dispose();
  }
});

test("developer mode defaults to off, persists when turned on, and clears custom theme picks when turned off", async () => {
  systemScheme(false);
  localStorage.removeItem(theme.DEVELOPER_MODE);
  localStorage.removeItem(theme.PICKED);
  const root = new Context();
  await root.use(theme, { default: "classic" });
  try {
    const svc = root.get("theme");
    expect(svc?.developerMode()).toBe(false);
    svc?.offer(offered("classic", 10));
    svc?.offer(offered("now", 20));
    expect(svc?.chosen()).toBe("classic");

    const changes: boolean[] = [];
    root.on("theme/dev-mode", (on) => void changes.push(on));
    svc?.setDeveloperMode(true);
    expect(svc?.developerMode()).toBe(true);
    expect(localStorage.getItem(theme.DEVELOPER_MODE)).toBe("1");
    expect(changes).toEqual([true]);
    expect(svc?.choose("now")).toBe(true);
    expect(svc?.chosen()).toBe("now");

    svc?.setDeveloperMode(false);
    expect(svc?.developerMode()).toBe(false);
    expect(localStorage.getItem(theme.DEVELOPER_MODE)).toBeNull();
    expect(localStorage.getItem(theme.PICKED)).toBeNull();
    expect(svc?.chosen()).toBe("classic");
    expect(changes).toEqual([true, false]);
  } finally {
    localStorage.removeItem(theme.DEVELOPER_MODE);
    localStorage.removeItem(theme.PICKED);
    await root.fiber.dispose();
  }
});
