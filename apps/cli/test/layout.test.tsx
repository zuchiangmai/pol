// @vitest-environment happy-dom
//
// The page's addresses as the page starts them (ARCHITECTURE.md "Page layer"):
// the page profile through the loader, with the page's module table, and
// ctx.layout from the ui-layout row, with the shell's own pages registered by
// their rows (shell.home, shell.notes, 出品's push and 工坊's workshop). Moving to
// a page and back, with where it was scrolled to; old addresses turned into
// pol's; another city's prefix; a page's addresses registered and gone with
// its plugin, and the names they take reserved; the root's usePanelInfo and
// go; the ui-theme row's sprites; and a start with no network (zumind 0143).

import { createServer, type Server, type Socket } from "node:net";
import { type App, BootError, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import type { EntryProps } from "@pol/ui";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { profiles } from "../src/profiles.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

beforeEach(() => {
  history.replaceState(null, "", "/");
});

afterEach(async () => {
  await page?.dispose();
  page = undefined;
  document.body.replaceChildren();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => (silent ? silent.close(() => resolve()) : resolve()));
  silent = undefined;
});

/** A host that takes the connection and never answers, as a stuck relay does. */
function silentHost(): Promise<string> {
  return new Promise((resolve, reject) => {
    silent = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1", () => {
      const address = silent?.address();
      if (typeof address === "object" && address !== null) resolve(`http://127.0.0.1:${address.port}`);
      else reject(new Error("no port"));
    });
  });
}

/** The way out to the city's host goes nowhere: every request through ctx.link fails as a browser with no network fails it. */
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

/** The page's own layer, with its host and directory at `nowhere`, the exit closed, and the shown city's prefix. */
function layer(nowhere: string, prefix = ""): Layer {
  return {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "insert", row: { id: "offline", name: "test-offline" } },
      { op: "config", id: "link", config: { origin: nowhere } },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: nowhere, dev: true } },
      { op: "config", id: "places", config: { directory: nowhere, dev: true } },
      { op: "config", id: "ui-layout", config: { prefix } },
    ],
  };
}

// 出品's row, whose page (/push) these tests move to, and 工坊's: their interface rows are the page bundle's.
const MODULES = {
  ...deviceModules,
  ...pageModules,
  "test-offline": async () => OFFLINE,
  "@pol/app-push": () => import("@pol/app-push"),
  "@pol/app-workshop": () => import("@pol/app-workshop"),
};

/** Starts the page profile at `address` with nothing answering on the network. */
async function start(address = "/", prefix = ""): Promise<App> {
  history.replaceState(null, "", address);
  page = await boot(profiles.page, [layer(await silentHost(), prefix)], { modules: MODULES });
  return page;
}

/** A plugin that registers pages as the shell's rows do: their addresses go with it. */
function pages(...specs: { key: string; exact?: string[]; prefixes?: string[] }[]) {
  return {
    name: "test.pages",
    inject: ["layout"],
    apply(ctx: Context) {
      for (const spec of specs) ctx.layout.page({ ...spec, title: () => spec.key });
    },
  };
}

const where = (ctx: Context): PanelInfo => ctx.layout.panelInfo.getSnapshot();
const popped = (): Promise<void> => new Promise((resolve) => addEventListener("popstate", () => resolve(), { once: true }));

test("going to a page adds a history entry, and going back returns to where the page was left, scrolled as it was", async () => {
  const { ctx } = await start("/notes");
  expect(where(ctx)).toMatchObject({ activePanelId: "shell.notes", path: "/notes", move: 0, moved: false, from: undefined });
  const told: PanelInfo[] = [];
  ctx.layout.panelInfo.subscribe(() => told.push(where(ctx)));

  window.scrollTo(0, 240);
  ctx.layout.go("/push");
  expect(location.pathname).toBe("/push");
  expect(where(ctx)).toMatchObject({ activePanelId: "push", move: 1, moved: true, y: 0, from: "/notes" });
  // The entry left keeps where it came from and where it was scrolled to.
  expect(told).toHaveLength(1);

  const back = popped();
  ctx.layout.back();
  await back;
  expect(location.pathname).toBe("/notes");
  expect(where(ctx)).toMatchObject({ activePanelId: "shell.notes", move: 2, moved: true, y: 240 });
  // Between two changes the source hands out the same object.
  expect(where(ctx)).toBe(where(ctx));
  expect(told).toHaveLength(2);
});

test("the bar's way back from a page opened straight from a link goes to the desktop", async () => {
  const { ctx } = await start("/push");
  ctx.layout.back();
  expect(location.pathname).toBe("/");
  expect(where(ctx)).toMatchObject({ activePanelId: "shell.home", from: "/push", moved: true });
});

test("a same-origin link moves without loading the page; another city's, a new window's and the host's are the browser's", async () => {
  const { ctx } = await start("/");
  const link = (href: string, target = ""): HTMLAnchorElement => {
    const a = Object.assign(document.createElement("a"), { href, target });
    document.body.append(a);
    return a;
  };
  // Whether the layout took the click; then the test's own DOM is kept from loading anything.
  const clicked = (a: HTMLAnchorElement): boolean => {
    let taken = false;
    const after = (event: Event): void => {
      taken = event.defaultPrevented;
      event.preventDefault();
    };
    document.addEventListener("click", after, { once: true });
    a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    return taken;
  };

  // 工坊's page is registered by its interface plugin, once its row's model is up.
  await vi.waitFor(() => expect(ctx.layout.pages().some((p) => p.key === "workshop")).toBe(true), { timeout: 5000 });
  expect(clicked(link("/workshop/app/abc?x=1#k"))).toBe(true);
  expect(`${location.pathname}${location.search}${location.hash}`).toBe("/workshop/app/abc?x=1#k");
  expect(where(ctx)).toMatchObject({ activePanelId: "workshop", rest: "app/abc", hash: "#k", move: 1 });
  expect(clicked(link("/did:zu:abcdefghijklmnopqrstuvwx/plaza"))).toBe(false);
  expect(clicked(link("/workshop", "_blank"))).toBe(false);
  expect(clicked(link("/.well-known/pol-city"))).toBe(false);
  expect(where(ctx).move).toBe(1);
});

test("old addresses become pol's: #/ addresses, V0.2's pages, a computer's login link", async () => {
  {
    const { ctx } = await start("/#/push");
    expect(location.pathname).toBe("/push");
    expect(location.hash).toBe("");
    expect(where(ctx)).toMatchObject({ activePanelId: "push", path: "/push" });
    await page?.dispose();
  }
  {
    const { ctx } = await start("/kiln/events?x=1");
    expect(`${location.pathname}${location.search}`).toBe("/workshop/events?x=1");
    expect(where(ctx)).toMatchObject({ path: "/workshop/events", search: "?x=1" });
    ctx.layout.go("/log");
    expect(location.pathname).toBe("/settings/log");
    ctx.layout.go("/link#s.abc");
    expect(`${location.pathname}${location.hash}`).toBe("/give#s.abc");
    // One of V0.2's apps that is not on this device: no page answers, and why is said.
    ctx.layout.go("/tape/take");
    expect(where(ctx)).toMatchObject({ activePanelId: null, missing: { kind: "app", name: "tape", title: "录制" } });
    // An app pol no longer has (zumind 0167): nothing answers at its old address.
    ctx.layout.go("/sleep/share");
    expect(where(ctx)).toMatchObject({ activePanelId: null, missing: { kind: "none" } });
    ctx.layout.go("/square");
    expect(where(ctx).missing).toEqual({ kind: "gone" });
    ctx.layout.go("/nothing-here");
    expect(where(ctx).missing).toEqual({ kind: "none" });
  }
});

test("another city's pages carry its prefix; the pages read their paths without it", async () => {
  const { ctx } = await start("/zuchiangmai.com/push?x=1", "/zuchiangmai.com");
  expect(where(ctx)).toMatchObject({ activePanelId: "push", path: "/push", search: "?x=1" });
  ctx.layout.go("/notes");
  expect(location.pathname).toBe("/zuchiangmai.com/notes");
  expect(where(ctx)).toMatchObject({ activePanelId: "shell.notes", path: "/notes", from: "/push?x=1" });
  // V0.2's addresses become pol's under the prefix too.
  ctx.layout.go("/kiln");
  expect(location.pathname).toBe("/zuchiangmai.com/workshop");
});

test("an address that names a city the page does not show loses the name as the page opens", async () => {
  const { ctx } = await start("/did:zu:abcdefghijklmnopqrstuvwx/push#top");
  expect(`${location.pathname}${location.hash}`).toBe("/push#top");
  expect(where(ctx)).toMatchObject({ activePanelId: "push", hash: "#top" });
});

test("a page's addresses go with the plugin that registered them: the address then leads nowhere", async () => {
  const { ctx } = await start("/zz-test/inside");
  expect(where(ctx)).toMatchObject({ activePanelId: null, missing: { kind: "none" } });
  const plugin = ctx.plugin(pages({ key: "zz", exact: ["/zz-test"], prefixes: ["/zz-test/"] }));
  await plugin;
  expect(where(ctx)).toMatchObject({ activePanelId: "zz", rest: "inside", missing: null });
  expect(ctx.layout.pages().map((p) => p.key)).toContain("zz");

  await plugin.dispose();
  expect(where(ctx)).toMatchObject({ activePanelId: null, missing: { kind: "none" } });
  expect(ctx.layout.pages().map((p) => p.key)).not.toContain("zz");
});

test("the longest prefix answers an address, whichever page registered first", async () => {
  const { ctx } = await start("/zz-test/log/one");
  await ctx.plugin(pages({ key: "outer", prefixes: ["/zz-test/"] }));
  expect(where(ctx)).toMatchObject({ activePanelId: "outer", rest: "log/one" });
  const inner = ctx.plugin(pages({ key: "inner", prefixes: ["/zz-test/log/"] }));
  await inner;
  expect(where(ctx)).toMatchObject({ activePanelId: "inner", rest: "one" });
  ctx.layout.go("/zz-test/else");
  expect(where(ctx)).toMatchObject({ activePanelId: "outer", rest: "else" });
  await inner.dispose();
  ctx.layout.go("/zz-test/log/two");
  expect(where(ctx)).toMatchObject({ activePanelId: "outer", rest: "log/two" });
});

test("the names a page's addresses take are reserved: an app of that name is at its ID", async () => {
  const { ctx } = await start("/");
  const app = { id: "aaaaaaaaaaaaaaaaaaaaaaaaaa", name: "zz-test", publisher: "did:zu:someone", byDefault: false };
  expect(ctx.layout.reserved("zz-test")).toBe(false);
  expect(ctx.layout.appBase(app)).toBe("/zz-test");
  await ctx.plugin(pages({ key: "zz", exact: ["/zz-test"] }));
  expect([...ctx.layout.names()]).toContain("zz-test");
  expect(ctx.layout.reserved("zz-test")).toBe(true);
  expect(ctx.layout.appBase(app)).toBe(`/app/${app.id}`);
  // The kernel's list is reserved whatever is registered.
  expect(ctx.layout.reserved("market")).toBe(true);
});

test("an address two pages claim is refused, and so is a key registered twice", async () => {
  const { ctx } = await start("/");
  await ctx.plugin(pages({ key: "a", exact: ["/a"] }));
  const twice = await ctx.plugin(pages({ key: "b", exact: ["/a"] })).then(
    () => undefined,
    (err: unknown) => err,
  );
  expect((twice as Error | undefined)?.message).toBe("b: /a is a's already");
  const again = await ctx.plugin(pages({ key: "shell.home", exact: ["/zz-home"] })).then(
    () => undefined,
    (err: unknown) => err,
  );
  expect((again as Error | undefined)?.message).toBe("a page shell.home is registered already");
  expect(ctx.layout.pages().map((p) => p.key)).toContain("a");
  expect(ctx.layout.pages().map((p) => p.key)).not.toContain("b");
});

test("the root has usePanelInfo and go: a component reads where the page is and moves it", async () => {
  const { ctx } = await start("/zz-a");
  await ctx.plugin(pages({ key: "zz-a", exact: ["/zz-a"] }, { key: "zz-b", exact: ["/zz-b"] }));
  function Where({ usePanelInfo, go }: EntryProps<"shell.overlay", object>): ReactNode {
    const path = usePanelInfo((info) => info.path);
    return (
      <button id="where" type="button" onClick={() => go("/zz-b")}>
        {path}
      </button>
    );
  }
  await ctx.plugin({
    name: "where",
    inject: ["slots"],
    apply(c: Context) {
      c.slots.inject("shell.overlay", () => c.slots.register({ name: "shell.overlay", id: "where" }, Where));
    },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const unmount = ctx.get("uiRenderer")?.mount(container);
  await vi.waitFor(() => expect(container.querySelector("#where")?.textContent).toBe("/zz-a"));
  (container.querySelector("#where") as HTMLButtonElement).click();
  expect(location.pathname).toBe("/zz-b");
  await vi.waitFor(() => expect(container.querySelector("#where")?.textContent).toBe("/zz-b"));
  unmount?.();
});

test("the ui-theme row puts the icons and the pictures in the page, and says whether it is light or dark", async () => {
  const { ctx } = await start("/");
  expect(document.querySelector("symbol#i-left")).not.toBeNull();
  expect(document.querySelector("symbol#p-heroes")).not.toBeNull();
  expect(ctx.get("theme")?.getTheme().active.colorScheme).toMatch(/^(light|dark)$/);
});

test("with no network at all, the page starts with its layout and theme rows up", async () => {
  const started = Date.now();
  const { ctx, loader } = await start("/kiln");
  expect(Date.now() - started).toBeLessThan(3_000);
  for (const id of ["ui-layout", "ui-theme"]) expect([...loader.entries()].find((e) => e.options.id === id)?.innerFiber, id).toBeDefined();
  expect(location.pathname).toBe("/workshop");
  expect(ctx.get("layout")?.panelInfo.getSnapshot().path).toBe("/workshop");
});

test("when the layout's row does not come up, the page does not start", async () => {
  const broken = {
    ...MODULES,
    "@pol/ui-layout/client": async () => {
      throw new Error("the layout's code did not load");
    },
  };
  const failed = await boot(profiles.page, [layer(await silentHost())], { modules: broken }).then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(failed).toBeInstanceOf(BootError);
  expect((failed as BootError).failures.find((f) => f.id === "ui-layout")).toMatchObject({ required: true });
});
