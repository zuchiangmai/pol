// @vitest-environment happy-dom
//
// The device's page as it starts (ARCHITECTURE.md "组合包与 profile"): the
// page profile through the loader, with the page's module table. dsh's slot
// registry is the root's `slots`, and pol's door for apps is `views`; an
// app's view is drawn and goes with the app; an entry registered with a
// domain gets that domain's words, and new ones when the language changes;
// the row that puts dsh's renderer on the root is required; and the page
// starts with no network at all (zumind 0143).

import { createServer, type Server, type Socket } from "node:net";
import type { BoardNotice, BulletinBoard } from "@pol/app-kit/views/bulletin";
import { type App, BootError, boot, type Layer, REQUIRED } from "@pol/boot";
import { guarded } from "@pol/boot/sandbox";
import { pageModules } from "@pol/bundle-page/modules";
import { deviceModules, ViewError } from "@pol/device";
import type { Place } from "@pol/ui";
import { applyLanguages, domain } from "@pol/ui/words";
import type { Context } from "cordis";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { profiles } from "../src/profiles.ts";

// The person here reads the source words (Simplified Chinese) until a test picks another language.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let page: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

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

/** The page's own layer, with its host and directory at `nowhere` and the exit closed. */
function layer(nowhere: string): Layer {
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
    ],
  };
}

const MODULES = { ...deviceModules, ...pageModules, "test-offline": async () => OFFLINE };

/** Starts the page profile with nothing answering on the network. */
async function start(): Promise<App> {
  page = await boot(profiles.page, [layer(await silentHost())], { modules: MODULES });
  return page;
}

/** A board as 布告栏 hands it over, kept in memory. */
function board(): BulletinBoard {
  const notices: BoardNotice[] = [
    { id: "a~1", by: "did:zu:abcdefghijklmnop", at: Date.UTC(2026, 10, 18, 4), body: { text: "周五停水" }, pending: false },
  ];
  return {
    me: "did:zu:me",
    city: () => ({ id: "did:zu:city", name: "测试城" }),
    can: () => false,
    programs: () => [],
    load: () => {},
    count: () => 12,
    notices: () => notices,
    today: () => ({ from: Date.UTC(2026, 10, 18), to: Date.UTC(2026, 10, 19), events: [], joined: 1, posted: notices.length }),
    watch: () => () => {},
    post: async () => true,
    takeDown: async () => true,
  };
}

function place(): Place {
  return { path: "", go: () => {}, to: () => {}, home: () => {} };
}

test("the page profile starts its required rows: the root's slots are dsh's registry, and views is pol's door for apps", async () => {
  const { ctx, loader } = await start();
  for (const id of REQUIRED.page) {
    expect([...loader.entries()].find((entry) => entry.options.id === id)?.innerFiber, id).toBeDefined();
  }
  // dsh's registry, with the slots the React layer's root declared on it.
  const slots = ctx.get("slots");
  expect(slots?.spec("root")).toMatchObject({ kind: "single", scope: "root" });
  expect(slots?.spec("city.app")).toMatchObject({ kind: "keyed", scope: "root" });
  expect(slots?.spec("city.overlay")).toMatchObject({ kind: "list", scope: "root" });
  expect(typeof ctx.get("uiRenderer")?.mount).toBe("function");
  expect(typeof ctx.get("views")?.show).toBe("function");
});

test("an app's view is drawn on the page, and goes when the app unloads", async () => {
  const { ctx } = await start();
  const app = ctx.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("bulletin", board()) }, "bulletin"));
  await app;
  const ui = ctx.get("ui");
  expect(ui?.has("bulletin")).toBe(true);
  const box = ui?.surface("bulletin", place()) as HTMLElement;
  document.body.append(box);
  await vi.waitFor(() => expect(box.querySelector(".bb-note p")?.textContent).toBe("周五停水"), { timeout: 5000 });

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".bb")).toBeNull());
  expect(ui?.has("bulletin")).toBe(false);
});

test("an app cannot fill a slot no one opened; one the page opened takes it", async () => {
  const { ctx } = await start();
  const refused: unknown[] = [];
  await ctx.plugin(
    guarded(
      {
        inject: ["views"],
        apply(c: Context) {
          try {
            c.views.register("home.secret", () => "x");
          } catch (err) {
            refused.push(err);
          }
          c.views.register("app.page", () => "mine");
        },
      },
      "nosy",
    ),
  );
  expect(refused).toHaveLength(1);
  expect(refused[0]).toBeInstanceOf(ViewError);
  expect((refused[0] as Error).message).toBe("nosy fills home.secret, which no one opened");
  expect(ctx.get("views")?.drawOne("app.page", "nosy")).toBe("mine");
});

test("when the renderer's row does not come up, the page does not start", async () => {
  const broken = {
    ...MODULES,
    "@pol/ui/renderer": async () => {
      throw new Error("the renderer's code did not load");
    },
  };
  const failed = await boot(profiles.page, [layer(await silentHost())], { modules: broken }).then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(failed).toBeInstanceOf(BootError);
  const failures = (failed as BootError).failures;
  expect(failures.find((f) => f.id === "ui-renderer")).toMatchObject({ required: true });
  // The React layer waits for what the kernel would have given it.
  expect(failures.find((f) => f.id === "ui")).toMatchObject({ required: true, reason: "waiting for slots, uiRenderer" });
});

test("an entry registered with a domain gets its words, and new ones when the person picks another language", async () => {
  const { ctx } = await start();
  const changes: number[] = [];
  ctx.on("locale/change", (revision) => void changes.push(revision));
  const given: ((source: string) => string)[] = [];
  function Words({ t }: { t: (source: string) => string }): ReactNode {
    given.push(t);
    return <p id="words">{t("协调者")}</p>;
  }
  await ctx.plugin({
    name: "words",
    inject: ["slots"],
    apply(c: Context) {
      c.slots.inject("city.overlay", () => c.slots.register({ name: "city.overlay", id: "words", locale: "os" }, Words));
    },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const unmount = ctx.get("uiRenderer")?.mount(container);
  await vi.waitFor(() => expect(container.querySelector("#words")?.textContent).toBe("协调者"));
  const first = given.at(-1);

  await applyLanguages(["en"]);
  const english = domain("os")("协调者");
  expect(english).not.toBe("协调者");
  await vi.waitFor(() => expect(container.querySelector("#words")?.textContent).toBe(english));
  expect(given.at(-1)).not.toBe(first);
  // The locale row said so, and binds the same words for whoever asks it.
  expect(changes.length).toBeGreaterThan(0);
  expect(ctx.get("locale")?.getSnapshot().revision).toBe(changes.at(-1));
  expect(ctx.get("locale")?.bind("os")("协调者")).toBe(english);

  unmount?.();
  await applyLanguages(["zh-Hans"]);
});

test("with no network at all, the page starts from its profile, every required row up, and draws", async () => {
  const started = Date.now();
  const { ctx, loader } = await start();
  // Starting does not sit out a network timeout.
  expect(Date.now() - started).toBeLessThan(3_000);
  for (const id of REQUIRED.page) {
    expect([...loader.entries()].find((entry) => entry.options.id === id)?.innerFiber, id).toBeDefined();
  }
  const container = document.createElement("div");
  document.body.append(container);
  const unmount = ctx.get("uiRenderer")?.mount(container);
  // The root draws what lies over every page: the line at its foot.
  await vi.waitFor(() => expect(container.querySelector("#toast")).not.toBeNull());
  unmount?.();
});
