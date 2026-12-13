// @vitest-environment happy-dom

import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/profiles";
import { MISSING_PAGE } from "@pol/ui-layout";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let page: App | undefined;

afterEach(async () => {
  await page?.dispose();
  page = undefined;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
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

const inMain = (app: App): (string | undefined)[] =>
  app.ctx
    .get("slots")
    ?.entriesOfSlot("main")
    .map((e) => e.options.key) ?? [];

const inPlace = (app: App): (string | undefined)[] =>
  app.ctx
    .get("slots")
    ?.entriesOfSlot("hall.section")
    .map((e) => e.options.id) ?? [];

async function mountHall() {
  const fetched = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
  vi.stubGlobal("fetch", fetched);
  page = await boot(profiles.page, [layer], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/app-hall": () => import("../src/index.ts"),
      "@pol/app-services": () => import("@pol/app-services"),
    },
  });
  const app = page;
  const box = Object.assign(document.createElement("main"), { id: "app" });
  document.body.append(box);
  app.ctx.inject(["uiRenderer"], (c: Context) => {
    c.effect(() => c.uiRenderer.mount(box), "test.mount");
  });
  await vi.waitFor(() => expect(inMain(app)).toContain("app-hall"), { timeout: 5000 });
  await vi.waitFor(() => expect(inPlace(app)).toContain("services"), { timeout: 5000 });
  return { app, box, fetched };
}

test("a guest's profile route, navigation and heading follow the mounted Settings sections and controls", async () => {
  history.replaceState(null, "", "/me");
  const { app, box, fetched } = await mountHall();
  const title = () => app.ctx.layout.titleOf(app.ctx.layout.panelInfo.getSnapshot());
  const heading = () => box.querySelector(".hl-head h2")?.textContent;
  const links = () => box.querySelectorAll('.hl-nav a[href="/settings/hall/me"]');
  const disable = (id: string, disabled = true) => app.loader.update(id, { disabled });
  await vi.waitFor(() => expect(box.querySelector(".hl-sec.on .meta")?.textContent).toBeTruthy());
  expect(title()).toBe("身份");
  expect(links()).toHaveLength(1);
  expect(heading()).toBe("身份");
  const before = app.ctx.layout.panelInfo.getSnapshot();
  const restore = app.ctx.slots.register({ name: "hall.section", id: "me", priority: -1, order: 0, label: "Profile" }, ({ place }) =>
    place === "nav" ? <a href="/me">Profile</a> : <p>Temporary profile</p>,
  );
  await vi.waitFor(() => expect(heading()).toBe("Profile"));
  expect(box.querySelector(".hl-sec.on")?.textContent).toBe("Temporary profile");
  expect(links()).toHaveLength(0);
  await vi.waitFor(() => expect(document.title).toMatch(/^Profile/));
  restore();
  await vi.waitFor(() => expect(document.title).toMatch(/^身份/));
  expect(app.ctx.layout.panelInfo.getSnapshot()).toBe(before);
  expect(links()).toHaveLength(1);
  await disable("ui-identity");
  await vi.waitFor(() => expect(links()).toHaveLength(0));
  expect(title()).toBe("设置");
  expect(heading()).toBe("城");
  expect(box.querySelector(".hl")?.getAttribute("data-at")).toBe("");
  expect(box.querySelector(".hl-sec.on")?.textContent).toBeTruthy();
  expect(box.querySelector(".hl-sec:not(.on)")).toBeNull();

  for (const id of ["hall-cities", "hall-lang", "hall-data", "hall-apps"]) await disable(id);
  await vi.waitFor(() => expect(heading()).toBe("服务"));
  await vi.waitFor(() => expect(box.querySelector(".hl-sec.on")?.textContent).toBeTruthy());
  expect(box.querySelectorAll('.hl-nav a[href="/settings/vault"]')).toHaveLength(1);
  await disable("app-services-ui");
  await vi.waitFor(() => expect(heading()).toBeUndefined());
  expect(box.querySelector('.hl-sec, .hl-nav a[href="/settings/hall/services"]')).toBeNull();
  expect(box.querySelectorAll('.hl-nav a[href="/settings/vault"]')).toHaveLength(1);
  expect(box.querySelectorAll(".hl-dev")).toHaveLength(1);
  await disable("hall-developer");
  await disable("app-vault-ui");
  await vi.waitFor(() => expect(box.querySelector(".hl-nav a, .hl-dev, .hl-main")).toBeNull());

  await disable("ui-identity", false);
  await vi.waitFor(() => expect(box.querySelector(".hl-sec.on .meta")?.textContent).toBeTruthy());
  expect(links()).toHaveLength(1);
  expect(heading()).toBe("身份");
  expect(title()).toBe("身份");
  expect(box.querySelector(".hl")?.getAttribute("data-at")).toBe("me");
  expect(fetched).not.toHaveBeenCalled();
}, 30_000);

test("with no network 设置 opens and counts what is here, 服务 in its place; unloaded it is gone, and back once when loaded again", async () => {
  history.replaceState(null, "", "/settings/hall/data");
  const { app, box, fetched } = await mountHall();
  await vi.waitFor(() => expect(box.querySelector(".pol-page .hl .hl-head h2")?.textContent).toBe("数据"), { timeout: 10_000 });
  await vi.waitFor(() => expect(box.querySelector('.hl-rows a[href="/settings/log"]')?.textContent).toMatch(/^\d+ 条 ›$/), {
    timeout: 10_000,
  });
  expect(box.querySelector('.hl-group a[href="/settings/hall/services"]')).not.toBeNull();
  const model = app.ctx.get("model.hall");
  expect(model?.sources.hall.getSnapshot().settled).toBe(true);
  expect(fetched).not.toHaveBeenCalled();

  expect(inPlace(app)).toEqual(expect.arrayContaining(["cities", "lang", "data", "apps"]));
  await app.loader.update("hall-data", { disabled: true });
  await vi.waitFor(() => expect(inPlace(app)).not.toContain("data"));
  await vi.waitFor(() => expect(box.querySelector(".hl-head h2")?.textContent).toBe("身份"));
  expect(box.querySelector('a[href="/settings/hall/data"]')).toBeNull();
  expect(box.querySelector('.hl-rows a[href="/settings/log"]')).toBeNull();
  await app.loader.update("hall-data", { disabled: false });
  await vi.waitFor(() => expect(box.querySelector(".hl-head h2")?.textContent).toBe("数据"));
  expect(box.querySelectorAll('a[href="/settings/hall/data"]')).toHaveLength(1);
  expect(inPlace(app).filter((id) => id === "data")).toHaveLength(1);
  expect(fetched).not.toHaveBeenCalled();

  await app.loader.update("app-hall", { disabled: true });
  await vi.waitFor(() => expect(inMain(app)).not.toContain("app-hall"));
  expect(app.ctx.get("model.hall")).toBeUndefined();
  await vi.waitFor(() => expect(box.querySelector(".hl")).toBeNull());
  expect(app.loader.store["app-hall-ui"]).toBeDefined();
  expect(inPlace(app)).toEqual([]);

  await app.loader.update("app-hall", { disabled: false });
  await vi.waitFor(() => expect(inMain(app)).toContain("app-hall"), { timeout: 5000 });
  expect(inMain(app).filter((key) => key === "app-hall")).toHaveLength(1);
  await vi.waitFor(() => expect(inPlace(app)).toContain("services"), { timeout: 5000 });
}, 30_000);

test("设置's addresses are its own: /settings, its sections, 身份 at /me, and nothing under /settings/ another page answers; they go with the row", async () => {
  history.replaceState(null, "", "/");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
  page = await boot(profiles.page, [layer], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/app-hall": () => import("../src/index.ts"),
      "@pol/app-services": () => import("@pol/app-services"),
    },
  });
  const layout = page.ctx.layout;
  const missing = { key: MISSING_PAGE, sub: "" };
  const at = (address: string) => {
    layout.go(address);
    const info = layout.panelInfo.getSnapshot();
    return { drawn: layout.entriesAt(info), title: layout.titleOf(info) };
  };
  await vi.waitFor(() => expect(layout.pages().some((p) => p.key === "app-hall")).toBe(true), { timeout: 5000 });
  expect(at("/settings")).toEqual({ drawn: [{ key: "app-hall", sub: "" }, missing], title: "设置" });
  expect(at("/settings/")).toEqual({ drawn: [{ key: "app-hall", sub: "" }, missing], title: "设置" });
  expect(at("/me")).toEqual({ drawn: [{ key: "app-hall", sub: "me" }, missing], title: "身份" });
  expect(at("/settings/hall/lang/zh-Hant")).toEqual({ drawn: [{ key: "app-hall", sub: "lang/zh-Hant" }, missing], title: "设置" });
  expect(at("/settings/hall/a%20b")).toEqual({ drawn: [{ key: "app-hall", sub: "a b" }, missing], title: "设置" });
  expect(at("/settings/nothing-here")).toEqual({ drawn: [{ key: "app-hall", sub: "" }, missing], title: "设置" });
  expect([...layout.names()]).toEqual(expect.arrayContaining(["settings", "me"]));

  await page.loader.update("app-hall", { disabled: true });
  await vi.waitFor(() => expect(layout.pages().some((p) => p.key === "app-hall")).toBe(false));
  expect(at("/settings").drawn).toEqual([missing]);
  expect(at("/me").drawn).toEqual([missing]);
}, 30_000);

test("Hall commands use the live language, theme gate and storage permission on this page", async () => {
  const activation = { isActive: false };
  let kept = false;
  const persist = vi.fn(async () => {
    kept = true;
    return true;
  });
  vi.stubGlobal("navigator", {
    ...navigator,
    userAgent: navigator.userAgent,
    language: "en",
    userActivation: activation,
    storage: { persist, persisted: async () => kept },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
  page = await boot(profiles.page, [layer], {
    modules: {
      ...deviceModules,
      ...pageModules,
      "test-offline": async () => OFFLINE,
      "@pol/app-hall": () => import("../src/index.ts"),
    },
  });
  const app = page;
  await vi.waitFor(() => expect(inMain(app)).toContain("app-hall"), { timeout: 5000 });
  const cmds = app.ctx["model.hall"].commands;
  const withdraw = app.ctx.theme.offer({ id: "pol.test", title: () => "Test", order: 30 });
  try {
    expect(await cmds.preferences.run({})).toMatchObject({
      ok: true,
      data: { target: "browser", languageUse: "interface", developerMode: false, storage: "requestable" },
    });
    expect(await cmds.setLanguage.run({ language: "fr" })).toMatchObject({ ok: true, data: { language: "fr" } });
    expect(document.documentElement.lang).toBe("fr");
    expect(await cmds.setLanguage.run({ language: "auto" })).toMatchObject({ ok: true, data: { language: "auto" } });
    expect(document.documentElement.lang).toBe("en");
    expect(await cmds.setTheme.run({ theme: "pol.test" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(inPlace(app)).not.toContain("theme");
    expect(await cmds.setDeveloperMode.run({ on: true })).toMatchObject({ ok: true, data: { developerMode: true } });
    await vi.waitFor(() => expect(inPlace(app).filter((id) => id === "theme")).toHaveLength(1));
    await app.loader.update("hall-theme", { disabled: true });
    await vi.waitFor(() => expect(inPlace(app)).not.toContain("theme"));
    await app.loader.update("hall-theme", { disabled: false });
    await vi.waitFor(() => expect(inPlace(app).filter((id) => id === "theme")).toHaveLength(1));
    const choices = await cmds.preferences.run({});
    if (!choices.ok) throw new Error(choices.error.messageKey);
    const first = await cmds.preferences.run({ limit: choices.data.themes.length });
    if (!first.ok) throw new Error(first.error.messageKey);
    expect(first.data).toMatchObject({ themes: choices.data.themes, languages: [], nextCursor: expect.any(String) });
    const rest = await cmds.preferences.run({ cursor: first.data.nextCursor ?? "" });
    expect(rest).toMatchObject({ ok: true, data: { themes: [], languages: choices.data.languages } });
    expect(await cmds.setTheme.run({ theme: "pol.test" })).toMatchObject({ ok: true, data: { theme: "pol.test" } });
    expect(app.ctx.theme.chosen()).toBe("pol.test");
    expect(await cmds.setTheme.run({ theme: "default" })).toMatchObject({ ok: true, data: { developerMode: true } });
    expect(app.ctx.theme.chosen()).not.toBe("pol.test");
    expect(localStorage.getItem("pol.theme")).toBeNull();
    expect(await cmds.setTheme.run({ theme: "pol.test" })).toMatchObject({ ok: true });
    expect(await cmds.setDeveloperMode.run({ on: false })).toMatchObject({ ok: true, data: { developerMode: false } });
    expect(app.ctx.theme.chosen()).not.toBe("pol.test");
    await vi.waitFor(() => expect(inPlace(app)).not.toContain("theme"));
    expect(await cmds.keepStorage.run({})).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(persist).not.toHaveBeenCalled();
    activation.isActive = true;
    expect(await cmds.keepStorage.run({})).toMatchObject({ ok: true, data: { persisted: true } });
    expect(await cmds.preferences.run({})).toMatchObject({ ok: true, data: { storage: "persistent" } });
    expect(persist).toHaveBeenCalledTimes(1);
  } finally {
    withdraw();
  }
}, 30_000);
