// @vitest-environment happy-dom
//
// The React layer as the device runs it: dsh's registry and renderer on
// pol's Cordis, under the layout's frame (packages/client/ui-layout). An
// app's page registered in `main` (as an app rewritten after dsh registers
// its own) is drawn there; a new language hands a page in `main` a new `t` and
// leaves it mounted. Every component gets the standard kit, each
// hook following only what it reads. A model's tile goes on the app's tile,
// and all of it goes when the app unloads.

import { cell, type Source, type Tile } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { type Framed, framed } from "@pol/page-testing";
import { ViewService } from "@pol/views";
import { Context, Service } from "cordis";
import { type ReactNode, useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { keepFresh } from "../src/fresh.ts";
import { type MainProps, UiService } from "../src/index.ts";
import * as renderer from "../src/renderer.ts";
import { filesOf, namesOf } from "../src/standard.ts";

// The words are V0.2's language packs, picked by the person's languages (locale/i18n.js). These tests read the
// source words, so the person here writes Simplified Chinese; set before the modules that read it are loaded.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context;
let frame: Framed;

beforeEach(async () => {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  frame = await framed(root);
  await root.plugin(UiService);
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};

/** What an app hands the view above (a view not rewritten yet). */

/** An app that hands the page `model` under `name` (through the door, as an app in its compartment does). */
const app = (name: string, model: object) =>
  root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show(name, model) }, name));

interface BoardFace {
  readonly hooks: { readonly board: Source<readonly string[]> };
}

/** An interface plugin as an app's ./client is: it injects the app's model and registers its page in `main`. */
function client(name: string, Page: (props: MainProps<BoardFace, "os">) => ReactNode) {
  return {
    name: `${name}-ui`,
    inject: ["slots", `model.${name}`],
    apply(ctx: Context) {
      const model = ctx.get(`model.${name}` as "model.bulletin") as unknown as { sources: { board: Source<readonly string[]> } };
      ctx.slots.inject("main", () =>
        ctx.slots.register({ name: "main", key: name, locale: "os", inject: (): BoardFace => ({ hooks: model.sources }) }, Page),
      );
    },
  };
}

/** What a component with no face of its own is given: the standard kit, and `t`. */
type KitProps = MainProps<object, "os">;

/** What the components below were drawn with, and how often: each test starts it afresh. */
const seen = { mounted: 0, given: [] as unknown[], drawn: { apps: 0, name: 0 } };
beforeEach(() => {
  seen.mounted = 0;
  seen.given = [];
  seen.drawn = { apps: 0, name: 0 };
});

function BoardPage({ useBoard, sub }: MainProps<BoardFace, "os">): ReactNode {
  return (
    <p id="board" data-sub={sub}>
      {useBoard((b) => b.join(" "))}
    </p>
  );
}

function WordsPage({ t }: MainProps<BoardFace, "os">): ReactNode {
  useEffect(() => void seen.mounted++, []);
  seen.given.push(t);
  return <p id="main">{t("协调者")}</p>;
}

function Apps({ useApps }: KitProps): ReactNode {
  seen.drawn.apps++;
  return <p id="apps">{useApps((apps) => apps.map((a) => a.title).join(","))}</p>;
}

function Who({ useMe, useCity, useLink, useName, go, toast }: KitProps): ReactNode {
  seen.drawn.name++;
  return (
    <>
      <p id="who">
        {useMe((m) => m.did)} {useCity((c) => c.name)} {useCity((c) => c.roles.join(" "))} {useLink((l) => l)} {useName("did:zu:ada")}{" "}
        {useName("did:zu:abcdefghijkl")}
      </p>
      <button type="button" id="go" onClick={() => go("/events/abc")} />
      <button type="button" id="say" onClick={() => toast("好了")} />
    </>
  );
}

test("an app's page in main is drawn when the shell shows the app, and goes, with its registration, when the app unloads", async () => {
  const board = cell<readonly string[]>(["周五停水"]);
  const running = app("board", { sources: { board } });
  await running;
  // The address is the app's before its page is registered: the frame draws it once it comes.
  const { box } = frame;
  frame.open("board", "notes/1");
  await root.plugin(client("board", BoardPage));
  await settle();
  expect(root.ui.has("board")).toBe(true);
  await vi.waitFor(() => expect(box.querySelector("#board")?.textContent).toBe("周五停水"));
  expect(box.querySelector("#board")?.getAttribute("data-sub")).toBe("notes/1");
  board.set(["周五停水", "明天集市"]);
  await vi.waitFor(() => expect(box.querySelector("#board")?.textContent).toBe("周五停水 明天集市"));

  await running.dispose();
  await settle();
  expect(root.ui.has("board")).toBe(false);
  expect(box.querySelector("#board")).toBeNull();
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "board")).toBe(false);
});

test("a page in main keeps its place across a new language and gets a new t", async () => {
  await app("board", { sources: { board: cell([]) } });
  await root.plugin(client("board", WordsPage));
  await settle();
  const { box } = frame;
  frame.open("board");
  await vi.waitFor(() => expect(box.querySelector("#main")).not.toBeNull());
  const shown = box.querySelector("#main");
  globalThis.dispatchEvent(new Event("pol:l10n"));
  await settle();
  expect(seen.mounted).toBe(1);
  expect(box.querySelector("#main")).toBe(shown);
  expect(new Set(seen.given).size).toBeGreaterThan(1);
});

/** Kernel services as the standard kit reads them, with what a test changes. */
class Kernel extends Service {
  me: string | undefined = "did:zu:me";
  roles: string[] = [];
  state: "up" | "down" = "up";
  named = new Map<string, string>([["did:zu:ada", "阿达"]]);
  installed = [{ id: "a1", name: "board", title: "告示板", publisher: "pol", enabled: true }];
  constructor(ctx: Context) {
    super(ctx, "kernel");
    ctx.provide("keys", { did: () => this.me });
    ctx.provide("city", {
      now: () => ({ did: "did:zu:city", label: "测试城", me: this.me, resident: true, roles: this.roles, loaded: true }),
    });
    ctx.provide("apps", { list: () => this.installed });
    ctx.provide("link", {
      get state() {
        return kernel.state;
      },
    });
    ctx.provide("names", { of: (did: string) => this.named.get(did) });
    const kernel = this;
  }
}

test("every component gets the standard kit, and each hook follows only what it reads", async () => {
  // The kernel's services first, as on the device: the layer reads them as it starts.
  const kernel = new Context();
  const k = new Kernel(kernel);
  await kernel.plugin(ViewService);
  await kernel.plugin(renderer);
  await kernel.plugin(locale);
  const page = await framed(kernel, { city: "did:zu:city", label: "测试城" });
  await kernel.plugin(UiService);
  try {
    const drawn = seen.drawn;
    await kernel.plugin(
      guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("board", { sources: { board: cell([]) } }) }, "board"),
    );
    await kernel.plugin({
      name: "kit-ui",
      inject: ["slots", "model.board"],
      apply(ctx: Context) {
        ctx.slots.inject("main", () =>
          ctx.slots.register({ name: "main", key: "board", locale: "os" }, (p: KitProps) => (
            <>
              <Apps {...p} />
              <Who {...p} />
            </>
          )),
        );
      },
    });
    const { box } = page;
    page.open("board");
    await vi.waitFor(() => expect(box.querySelector("#who")?.textContent).toBe("did:zu:me 测试城  up 阿达 …ghijkl"));
    expect(box.querySelector("#apps")?.textContent).toBe("告示板");

    // A name changes: what reads it is drawn again; what reads the apps is not.
    const apps = drawn.apps;
    k.named.set("did:zu:ada", "阿达达");
    kernel.emit("names/changed", "did:zu:ada");
    await vi.waitFor(() => expect(box.querySelector("#who")?.textContent).toContain("阿达达"));
    // The way to the host, the person's offices in the city: each said by its own event.
    k.state = "down";
    kernel.emit("link/state", "down", "up", "");
    k.roles = ["coordinator"];
    kernel.emit("city/changed");
    await vi.waitFor(() => expect(box.querySelector("#who")?.textContent).toBe("did:zu:me 测试城 coordinator down 阿达达 …ghijkl"));
    expect(drawn.apps).toBe(apps);
    // A record that arrives, with nothing these read: nothing is drawn again.
    const both = { ...drawn };
    kernel.emit("store/batch", []);
    kernel.emit("apps/changed");
    await settle();
    expect(drawn).toEqual(both);

    // Moving is the layout's; the line at the foot of the page is its overlay's.
    (box.querySelector("#go") as HTMLElement).click();
    expect(kernel.layout.panelInfo.getSnapshot().path).toBe("/events/abc");
    (box.querySelector("#say") as HTMLElement).click();
    await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).toBe("好了"));
  } finally {
    await kernel.fiber.dispose();
  }
});

test("a model's tile goes on its app's tile while the app hands it, and comes off with the app", async () => {
  const tile = cell<Tile>({ waiting: 2, label: "2 场待审核" });
  const running = app("board", { sources: {}, tile });
  await running;
  let told = 0;
  root.ui.tile("board").subscribe(() => told++);
  expect(root.ui.tile("board").getSnapshot()).toEqual({ waiting: 2, label: "2 场待审核", unread: false });
  tile.set({ unread: true });
  expect(root.ui.tile("board").getSnapshot()).toEqual({ waiting: 0, label: "", unread: true });
  expect(told).toBeGreaterThan(0);
  await running.dispose();
  expect(root.ui.tile("board").getSnapshot()).toBeUndefined();
});

test("an app whose view did not come with pol and that registers no page has nothing in main", async () => {
  await app("other", {});
  await settle();
  expect(root.ui.has("other")).toBe(false);
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "other")).toBe(false);
});

test("keepFresh defers controllerchange auto-reloads during onboarding routes and .ui-sheet overlays", () => {
  const swTarget = new EventTarget();
  let controller: object | null = { id: "v1" };
  const sw = Object.assign(swTarget, {
    get controller() {
      return controller;
    },
    getRegistration: async () => undefined,
  }) as ServiceWorkerContainer;
  const reload = vi.fn();
  let clock = 1_000;
  history.replaceState(null, "", "/new/key");
  try {
    keepFresh({
      sw,
      doc: document,
      reload,
      now: () => clock,
      timers: { setInterval: () => 0 },
    });
    controller = { id: "v2" };
    swTarget.dispatchEvent(new Event("controllerchange"));
    expect(reload).not.toHaveBeenCalled();

    // Moving off onboarding while a .ui-sheet overlay is open still holds off the reload.
    history.replaceState(null, "", "/");
    const sheet = document.createElement("div");
    sheet.className = "ui-sheet";
    document.body.append(sheet);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(reload).not.toHaveBeenCalled();

    // Once the sheet closes and the page goes calm, the pending release reloads once.
    sheet.remove();
    clock += 20_000;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(reload).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    history.replaceState(null, "", "/");
  }
});

test("keepFresh skips redundant reload on controllerchange when isCurrent confirms the running build matches live", async () => {
  const swTarget = new EventTarget();
  let controller: object | null = { id: "v1" };
  const sw = Object.assign(swTarget, {
    get controller() {
      return controller;
    },
    getRegistration: async () => undefined,
  }) as ServiceWorkerContainer;
  const reload = vi.fn();
  let clock = 1_000;
  let matchesLive = true;

  keepFresh({
    sw,
    doc: document,
    reload,
    now: () => clock,
    timers: { setInterval: () => 0 },
    isCurrent: async () => matchesLive,
  });

  controller = { id: "v2" };
  swTarget.dispatchEvent(new Event("controllerchange"));
  await settle();
  expect(reload).not.toHaveBeenCalled();

  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  try {
    document.dispatchEvent(new Event("visibilitychange"));
    expect(reload).not.toHaveBeenCalled();

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    clock += 2_000;
    document.dispatchEvent(new Event("visibilitychange"));

    matchesLive = false;
    controller = { id: "v3" };
    swTarget.dispatchEvent(new Event("controllerchange"));
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  }
});

test("filesOf retries unresolved file CIDs once link/state comes up without wedging before files registers", async () => {
  const ctx = new Context();
  try {
    const file = filesOf(ctx);
    const src = file("bafkreitestcid", "image/jpeg");
    let updates = 0;
    const off = src.subscribe(() => updates++);
    // Before `files` service exists, subscribing does not wedge `asking`.
    expect(src.getSnapshot()).toBeUndefined();

    let online = false;
    let released = 0;
    ctx.provide("link", {
      origin: "https://polis.exe.xyz",
      get state(): "up" | "down" {
        return online ? "up" : "down";
      },
    });
    ctx.provide("files", {
      show: async (cid: string, type: string) => {
        if (!online) return undefined;
        return {
          url: `blob:${cid}:${type}`,
          release: () => {
            released += 1;
          },
        };
      },
    });

    // Another city's link coming up is ignored; while our link is still down, show() returns undefined.
    ctx.emit("files/changed", "bafkreitestcid");
    await settle();
    expect(src.getSnapshot()).toBeUndefined();

    ctx.emit("link/state", "up", "down", "https://other.city");
    await settle();
    expect(src.getSnapshot()).toBeUndefined();

    // Once our city's link comes up, filesOf automatically retries and resolves the blob URL.
    online = true;
    ctx.emit("link/state", "up", "down", "https://polis.exe.xyz");
    await vi.waitFor(() => expect(src.getSnapshot()).toBe("blob:bafkreitestcid:image/jpeg"));
    expect(updates).toBe(1);

    off();
    expect(released).toBe(1);
  } finally {
    await ctx.fiber.dispose();
  }
});

test("namesOf updates mounted subscribers, evicts unmounted DIDs, and bounds uncommitted renders", async () => {
  const kernel = new Context();
  const k = new Kernel(kernel);
  const queried: string[] = [];
  kernel.provide("names-spy", {});
  const origNames = kernel.get("names") as { of(did: string): string | undefined };
  const origOf = origNames.of.bind(origNames);
  origNames.of = (did: string) => {
    queried.push(did);
    return origOf(did);
  };
  await kernel.plugin(ViewService);
  await kernel.plugin(renderer);
  await kernel.plugin(locale);
  const page = await framed(kernel, { city: "did:zu:city", label: "测试城" });
  await kernel.plugin(UiService);
  try {
    k.named.set("did:zu:ephemeral", "旧友");
    const running = await kernel.plugin(
      guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("board", { sources: { board: cell([]) } }) }, "board"),
    );
    await kernel.plugin({
      name: "ephemeral-ui",
      inject: ["slots", "model.board"],
      apply(c: Context) {
        c.slots.inject("main", () =>
          c.slots.register({ name: "main", key: "board", locale: "os" }, ({ useName }: KitProps) => (
            <p id="ephemeral">{useName("did:zu:ephemeral")}</p>
          )),
        );
      },
    });
    page.open("board");
    await vi.waitFor(() => expect(page.box.querySelector("#ephemeral")?.textContent).toBe("旧友"));

    k.named.set("did:zu:ephemeral", "新友");
    kernel.emit("names/changed", "did:zu:ephemeral");
    await vi.waitFor(() => expect(page.box.querySelector("#ephemeral")?.textContent).toBe("新友"));

    await running.dispose();
    await settle();
    expect(page.box.querySelector("#ephemeral")).toBeNull();

    queried.length = 0;
    k.named.set("did:zu:ephemeral", "再改");
    kernel.emit("names/changed", "did:zu:ephemeral");
    expect(queried).toEqual([]);
  } finally {
    await kernel.fiber.dispose();
  }

  const ctx = new Context();
  try {
    const table = new Map<string, string>([["did:zu:mounted", "初名"]]);
    const directQueried: string[] = [];
    ctx.provide("names", {
      of: (did: string) => {
        directQueried.push(did);
        return table.get(did);
      },
    });
    const name = namesOf(ctx);
    const mountedSrc = name("did:zu:mounted");
    expect(name("did:zu:mounted")).toBe(mountedSrc);

    table.set("did:zu:mounted", "交割前改名");
    let wakes = 0;
    const stopMounted = mountedSrc.subscribe(() => {
      wakes += 1;
    });
    expect(mountedSrc.getSnapshot()).toBe("交割前改名");
    expect(wakes).toBe(1);

    const idleZero = name("did:zu:idle-0");
    for (let i = 1; i <= 80; i++) name(`did:zu:idle-${i}`);
    const idleLatest = name("did:zu:idle-80");
    expect(name("did:zu:idle-80")).toBe(idleLatest);
    expect(name("did:zu:idle-0")).not.toBe(idleZero);
    expect(name("did:zu:mounted")).toBe(mountedSrc);

    stopMounted();
    directQueried.length = 0;
    ctx.emit("names/changed", "did:zu:mounted");
    expect(directQueried).toEqual([]);
  } finally {
    await ctx.fiber.dispose();
  }
});
