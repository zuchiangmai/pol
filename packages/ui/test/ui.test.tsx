// @vitest-environment happy-dom

import { cell, type Source, type Tile } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { type Framed, framed } from "@pol/page-testing";
import { ViewService } from "@pol/views";
import { Context, Service } from "cordis";
import { type ReactNode, useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createStaleChunkRecovery, keepFresh } from "../src/fresh.ts";
import { type MainProps, tilesOf } from "../src/index.ts";
import * as renderer from "../src/renderer.ts";
import { avatarsOf, filesOf, namesOf, standardSources } from "../src/standard.ts";
import { hasMainEntry } from "../src/testing.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context;
let frame: Framed;

beforeEach(async () => {
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  frame = await framed(root);
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};

const app = (name: string, model: object) => root.use(guarded({ apply: (c: Context) => void c.provide(`model.${name}`, model) }, name));

interface BoardFace {
  readonly hooks: { readonly board: Source<readonly string[]> };
}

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

type KitProps = MainProps<object, "os">;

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
  const { box } = frame;
  frame.open("board", "notes/1");
  await root.use(client("board", BoardPage));
  await settle();
  expect(hasMainEntry(root, "board")).toBe(true);
  await vi.waitFor(() => expect(box.querySelector("#board")?.textContent).toBe("周五停水"));
  expect(box.querySelector("#board")?.getAttribute("data-sub")).toBe("notes/1");
  board.set(["周五停水", "明天集市"]);
  await vi.waitFor(() => expect(box.querySelector("#board")?.textContent).toBe("周五停水 明天集市"));

  await running.dispose();
  await settle();
  expect(hasMainEntry(root, "board")).toBe(false);
  expect(box.querySelector("#board")).toBeNull();
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "board")).toBe(false);
});

test("a page in main keeps its place across a new language and gets a new t", async () => {
  await app("board", { sources: { board: cell([]) } });
  await root.use(client("board", WordsPage));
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
  const kernel = new Context();
  const k = new Kernel(kernel);
  await kernel.use(ViewService);
  await kernel.use(renderer);
  await kernel.use(locale);
  const page = await framed(kernel, { city: "did:zu:city", label: "测试城" });
  try {
    const drawn = seen.drawn;
    await kernel.use(guarded({ apply: (c: Context) => void c.provide("model.board", { sources: { board: cell([]) } }) }, "board"));
    await kernel.use({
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

    const apps = drawn.apps;
    k.named.set("did:zu:ada", "阿达达");
    kernel.emit("names/changed", "did:zu:ada");
    await vi.waitFor(() => expect(box.querySelector("#who")?.textContent).toContain("阿达达"));
    k.state = "down";
    kernel.emit("link/state", "down", "up", "");
    k.roles = ["coordinator"];
    kernel.emit("city/changed");
    await vi.waitFor(() => expect(box.querySelector("#who")?.textContent).toBe("did:zu:me 测试城 coordinator down 阿达达 …ghijkl"));
    expect(drawn.apps).toBe(apps);
    const both = { ...drawn };
    kernel.emit("store/batch", []);
    kernel.emit("apps/changed");
    await settle();
    expect(drawn).toEqual(both);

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
  const tileFor = tilesOf(root);
  const running = app("board", { sources: {}, tile });
  await running;
  let told = 0;
  tileFor("board").subscribe(() => told++);
  expect(tileFor("board").getSnapshot()).toEqual({ waiting: 2, label: "2 场待审核", unread: false });
  tile.set({ unread: true });
  expect(tileFor("board").getSnapshot()).toEqual({ waiting: 0, label: "", unread: true });
  expect(told).toBeGreaterThan(0);
  await running.dispose();
  expect(tileFor("board").getSnapshot()).toBeUndefined();
});

test("an app whose view did not come with pol and that registers no page has nothing in main", async () => {
  await app("other", { sources: {} });
  await settle();
  expect(hasMainEntry(root, "other")).toBe(false);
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

    history.replaceState(null, "", "/");
    const sheet = document.createElement("div");
    sheet.className = "ui-sheet";
    document.body.append(sheet);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(reload).not.toHaveBeenCalled();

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
    expect(src.getSnapshot()).toBeUndefined();

    let online = false;
    let released = 0;
    ctx.provide("link", {
      origin: "https://polis.exe.xyz",
      get state(): "up" | "down" {
        return online ? "up" : "down";
      },
    });
    let showCalls = 0;
    ctx.provide("files", {
      show: async (cid: string, type: string) => {
        showCalls += 1;
        if (!online) return undefined;
        return {
          url: `blob:${cid}:${type}`,
          release: () => {
            released += 1;
          },
        };
      },
    });

    ctx.emit("files/changed", "bafkreitestcid");
    await settle();
    expect(src.getSnapshot()).toBeUndefined();

    ctx.emit("link/state", "up", "down", "https://other.city");
    await settle();
    expect(src.getSnapshot()).toBeUndefined();

    online = true;
    ctx.emit("link/state", "up", "down", "https://polis.exe.xyz");
    await vi.waitFor(() => expect(src.getSnapshot()).toBe("blob:bafkreitestcid:image/jpeg"));
    expect(updates).toBe(1);
    const callsBeforeUnsub = showCalls;

    off();
    expect(released).toBe(0);
    const reused = file("bafkreitestcid", "image/jpeg");
    expect(reused.getSnapshot()).toBe("blob:bafkreitestcid:image/jpeg");
    const offAgain = reused.subscribe(() => {});
    expect(showCalls).toBe(callsBeforeUnsub);
    offAgain();
  } finally {
    await ctx.fiber.dispose();
  }
});

test("filesOf keeps the address a newer listener holds when an older source of the same file stops", async () => {
  const ctx = new Context();
  try {
    let made = 0;
    const revoked: string[] = [];
    ctx.provide("files", {
      show: async (cid: string) => {
        made += 1;
        const url = `blob:${cid}:${made}`;
        return { url, release: () => revoked.push(url) };
      },
    });
    const file = filesOf(ctx, 0);
    const old = file("bafkreitestcid", "image/png");
    const offOld = old.subscribe(() => undefined);
    await vi.waitFor(() => expect(old.getSnapshot()).toBe("blob:bafkreitestcid:1"));
    offOld();
    const kept = file("bafkreitestcid", "image/png");
    expect(kept).not.toBe(old);
    const offKept = kept.subscribe(() => undefined);
    await vi.waitFor(() => expect(kept.getSnapshot()).toBe("blob:bafkreitestcid:2"));
    const offStale = old.subscribe(() => undefined);
    offStale();
    expect(file("bafkreitestcid", "image/png")).toBe(kept);
    expect(kept.getSnapshot()).toBe("blob:bafkreitestcid:2");
    expect(revoked).not.toContain("blob:bafkreitestcid:2");
    offKept();
  } finally {
    await ctx.fiber.dispose();
  }
});

test("filesOf releases idle object URLs after the grace window expires", async () => {
  vi.useFakeTimers();
  const ctx = new Context();
  try {
    let released = 0;
    ctx.provide("files", {
      show: async (cid: string, type: string) => ({
        url: `blob:${cid}:${type}`,
        release: () => {
          released += 1;
        },
      }),
    });
    const file = filesOf(ctx, 1_000);
    const src = file("bafkreigrace", "image/png");
    const off = src.subscribe(() => {});
    await Promise.resolve();
    await Promise.resolve();
    expect(src.getSnapshot()).toBe("blob:bafkreigrace:image/png");

    off();
    expect(released).toBe(0);
    vi.advanceTimersByTime(999);
    expect(released).toBe(0);
    vi.advanceTimersByTime(1);
    expect(released).toBe(1);
    expect(src.getSnapshot()).toBeUndefined();
  } finally {
    await ctx.fiber.dispose();
    vi.useRealTimers();
  }
});

test("filesOf aborts an in-flight show signal when the last listener unsubscribes and starts a fresh show on re-subscribe", async () => {
  const ctx = new Context();
  try {
    const calls: {
      readonly signal?: AbortSignal | undefined;
      readonly resolve: (value: { readonly url: string; release(): void } | undefined) => void;
    }[] = [];
    const released: string[] = [];
    ctx.provide("files", {
      show: (_cid: string, _type: string, options?: { readonly signal?: AbortSignal }) =>
        new Promise<{ readonly url: string; release(): void } | undefined>((resolve) => {
          calls.push({ signal: options?.signal, resolve });
        }),
    });

    const file = filesOf(ctx);
    const first = file("bafkreiinflight", "image/webp");
    const offFirst = first.subscribe(() => undefined);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal?.aborted).toBe(false);

    offFirst();
    expect(calls[0]?.signal?.aborted).toBe(true);

    calls[0]?.resolve({ url: "blob:bafkreiinflight:1", release: () => released.push("1") });
    await Promise.resolve();
    await Promise.resolve();
    expect(released).toEqual(["1"]);
    expect(first.getSnapshot()).toBeUndefined();

    const second = file("bafkreiinflight", "image/webp");
    const offSecond = second.subscribe(() => undefined);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.signal?.aborted).toBe(false);

    calls[1]?.resolve({ url: "blob:bafkreiinflight:2", release: () => released.push("2") });
    await vi.waitFor(() => expect(second.getSnapshot()).toBe("blob:bafkreiinflight:2"));
    offSecond();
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
  await kernel.use(ViewService);
  await kernel.use(renderer);
  await kernel.use(locale);
  const page = await framed(kernel, { city: "did:zu:city", label: "测试城" });
  try {
    k.named.set("did:zu:ephemeral", "旧友");
    const running = kernel.use(
      guarded({ apply: (c: Context) => void c.provide("model.board", { sources: { board: cell([]) } }) }, "board"),
    );
    await running;
    await kernel.use({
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

test("avatarsOf tracks card avatars on names/changed, keeps equal snapshots stable, and evicts unmounted listeners", async () => {
  const ctx = new Context();
  try {
    const avatars = new Map<string, { readonly style: string; readonly seed: string }>([
      ["did:zu:ada", { style: "notionists", seed: "Ada1" }],
    ]);
    ctx.provide("names", {
      of: () => undefined,
      avatar: (did: string) => avatars.get(did),
    });
    const avatar = avatarsOf(ctx);
    const src = avatar("did:zu:ada");
    let wakes = 0;
    const stop = src.subscribe(() => {
      wakes += 1;
    });
    const first = src.getSnapshot();
    expect(first).toEqual({ style: "notionists", seed: "Ada1" });

    avatars.set("did:zu:ada", { style: "notionists", seed: "Ada1" });
    ctx.emit("names/changed", "did:zu:ada");
    expect(src.getSnapshot()).toBe(first);
    expect(wakes).toBe(0);

    avatars.set("did:zu:ada", { style: "notionists", seed: "Ada2" });
    ctx.emit("names/changed", "did:zu:ada");
    expect(src.getSnapshot()).toEqual({ style: "notionists", seed: "Ada2" });
    expect(wakes).toBe(1);

    stop();
  } finally {
    await ctx.fiber.dispose();
  }
});

test("keepFresh reloads on foreground check and pol:stale message when isCurrent detects a new live release without controllerchange", async () => {
  const swTarget = new EventTarget();
  const update = vi.fn(async () => undefined);
  const postMessage = vi.fn();
  const sw = Object.assign(swTarget, {
    controller: { id: "v1", postMessage },
    getRegistration: async () => ({ update }),
  }) as unknown as ServiceWorkerContainer;
  const reload = vi.fn();
  let clock = 10_000;
  let checkFn: (() => void) | undefined;
  let isCurrentImpl: () => Promise<boolean> = async () => {
    throw new TypeError("offline");
  };

  try {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    keepFresh({
      sw,
      doc: document,
      reload,
      now: () => clock,
      timers: {
        setInterval: (fn) => {
          checkFn = fn;
          return 1;
        },
      },
      isCurrent: () => isCurrentImpl(),
    });

    clock += 65_000;
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(reload).not.toHaveBeenCalled();

    isCurrentImpl = async () => false;
    clock += 65_000;
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(update).toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith({ type: "pol:refresh" });
    expect(reload).toHaveBeenCalledTimes(1);

    isCurrentImpl = async () => true;
    clock += 65_000;
    checkFn?.();
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);

    isCurrentImpl = async () => false;
    clock += 20_000;
    swTarget.dispatchEvent(new MessageEvent("message", { data: { type: "pol:stale" } }));
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(reload).toHaveBeenCalledTimes(2);
  } finally {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  }
});

test("createStaleChunkRecovery refreshes shell and reloads once when a deferred chunk 404s across a new release, while rethrowing offline or same-release errors", async () => {
  const store = new Map<string, string>();
  const session = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => {
      store.set(key, val);
    },
  };
  const win = new EventTarget();
  const reload = vi.fn();
  const refreshShell = vi.fn(async () => undefined);
  const beforeReload = vi.fn();
  let isCurrentImpl: () => Promise<boolean> = async () => {
    throw new TypeError("offline");
  };

  const recovery = createStaleChunkRecovery({
    buildId: "sha-old",
    isCurrent: () => isCurrentImpl(),
    reload,
    refreshShell,
    session,
    win,
    beforeReload,
  });

  const wrapped = recovery.wrap({
    "@pol-market/echo/client": async () => {
      throw new TypeError("Failed to fetch dynamically imported module: https://polis.exe.xyz/assets/routes/client-DifaG1hM.js");
    },
    "@pol-market/echo": async () => {
      throw new TypeError("Importing a module script failed.");
    },
  });

  await expect(wrapped["@pol-market/echo/client"]()).rejects.toThrow("Failed to fetch dynamically imported module");
  expect(reload).not.toHaveBeenCalled();

  isCurrentImpl = async () => true;
  await expect(wrapped["@pol-market/echo/client"]()).rejects.toThrow("Failed to fetch dynamically imported module");
  expect(reload).not.toHaveBeenCalled();

  isCurrentImpl = async () => false;
  let clientSettled = false;
  void wrapped["@pol-market/echo/client"]().finally(() => {
    clientSettled = true;
  });
  void wrapped["@pol-market/echo"]();
  await settle();

  expect(refreshShell).toHaveBeenCalledTimes(1);
  expect(beforeReload).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(store.get("pol.stale-chunk")).toBe("sha-old");
  expect(clientSettled).toBe(false);

  const secondWindow = createStaleChunkRecovery({
    buildId: "sha-old",
    isCurrent: async () => false,
    reload,
    refreshShell,
    session,
  });
  const secondWrapped = secondWindow.wrap({
    "@pol-market/echo/client": async () => {
      throw new TypeError("Failed to fetch dynamically imported module");
    },
  });
  await expect(secondWrapped["@pol-market/echo/client"]()).rejects.toThrow("Failed to fetch dynamically imported module");
  expect(reload).toHaveBeenCalledTimes(1);

  const preloadTarget = new EventTarget();
  const preloadReload = vi.fn();
  createStaleChunkRecovery({
    buildId: "sha-preload",
    isCurrent: async () => false,
    reload: preloadReload,
    session,
    win: preloadTarget,
  });
  const preloadEvent = Object.assign(new Event("vite:preloadError", { cancelable: true }), {
    payload: new Error("Unable to preload CSS for /assets/routes/client-old.css"),
  });
  preloadTarget.dispatchEvent(preloadEvent);
  await settle();
  expect(preloadReload).toHaveBeenCalledTimes(1);
  expect(preloadEvent.defaultPrevented).toBe(true);
});

test("standardSources and useApps propagate icon and color from installed apps", async () => {
  const kernel = new Context();
  const k = new Kernel(kernel);
  k.installed = [
    {
      id: "a1",
      name: "events",
      title: "Events",
      publisher: "pol",
      icon: "p-theatre",
      color: "rose",
      enabled: true,
    } as (typeof k.installed)[number],
  ];
  await kernel.use(ViewService);
  await kernel.use(renderer);
  await kernel.use(locale);
  const page = await framed(kernel, { city: "did:zu:city", label: "测试城" });
  try {
    const sources = standardSources(kernel);
    expect(sources.apps.getSnapshot()[0]).toMatchObject({
      id: "a1",
      name: "events",
      icon: "p-theatre",
      color: "rose",
      enabled: true,
    });
    await kernel.use(guarded({ apply: (c: Context) => void c.provide("model.board", { sources: { board: cell([]) } }) }, "board"));
    await kernel.use({
      name: "apps-look-ui",
      inject: ["slots", "model.board"],
      apply(ctx: Context) {
        ctx.slots.inject("main", () =>
          ctx.slots.register({ name: "main", key: "board", locale: "os" }, ({ useApps }: KitProps) => (
            <p id="app-look">{useApps((apps) => apps.map((entry) => `${entry.name}:${entry.icon}:${entry.color}`).join(","))}</p>
          )),
        );
      },
    });
    page.open("board");
    await vi.waitFor(() => expect(page.box.querySelector("#app-look")?.textContent).toBe("events:p-theatre:rose"));
  } finally {
    await kernel.fiber.dispose();
  }
});

test("keepFresh runs an initial non-blocking boot check so an untouched default tab auto-reloads into a new release while deferring if touched", async () => {
  const swTarget = new EventTarget();
  const update = vi.fn(async () => undefined);
  const postMessage = vi.fn();
  const sw = Object.assign(swTarget, {
    controller: { id: "v1", postMessage },
    getRegistration: async () => ({ update }),
  }) as unknown as ServiceWorkerContainer;
  const reload = vi.fn();
  const clock = 5_000;

  try {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    history.replaceState(null, "", "/");
    keepFresh({
      sw,
      doc: document,
      reload,
      now: () => clock,
      timers: { setInterval: () => 1 },
      isCurrent: async () => false,
    });

    await settle();
    expect(update).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ type: "pol:refresh" });
    expect(reload).toHaveBeenCalledTimes(1);

    let resolveLive: ((current: boolean) => void) | undefined;
    const touchedReload = vi.fn();
    keepFresh({
      sw,
      doc: document,
      reload: touchedReload,
      now: () => clock,
      timers: { setInterval: () => 1 },
      isCurrent: () =>
        new Promise<boolean>((resolve) => {
          resolveLive = resolve;
        }),
    });

    document.dispatchEvent(new Event("pointerdown"));
    resolveLive?.(false);
    await settle();
    expect(touchedReload).not.toHaveBeenCalled();

    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(touchedReload).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    history.replaceState(null, "", "/");
  }
});
