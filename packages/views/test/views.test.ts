// Slots: the shell opens them, apps fill them through the facade, and a
// registration ends with the app.

import type { AppsService } from "@pol/apps";
import { boot, type Profile } from "@pol/boot";
import { guarded, SandboxError } from "@pol/boot/sandbox";
import { appId, type Listing } from "@pol/contract/market";
import { v } from "@pol/contract/view";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ViewService } from "../src/index.ts";

const MODULES = {
  "@pol/views": async () => ViewService,
  "@pol/apps": async () => (await import("@pol/apps")).AppsService,
};

let root: Context;

beforeEach(async () => {
  root = new Context();
  await root.plugin(ViewService);
  root.views.open("home.apps");
});

afterEach(async () => {
  await root.fiber.dispose();
});

test("an app fills an open slot; the shell draws it; the registration ends with the app", async () => {
  let changes = 0;
  root.views.watch(() => changes++);
  const app = root.plugin(
    guarded(
      {
        inject: ["views"],
        apply: (ctx: Context) => void ctx.views.register("home.apps", (props) => v("p", {}, `hi ${String(props.name)}`)),
      },
      "hello",
    ),
  );
  await app;
  expect(root.views.draw("home.apps", { name: "Ana" })).toEqual([{ plugin: "hello", view: v("p", {}, "hi Ana") }]);
  await app.dispose();
  expect(root.views.draw("home.apps")).toEqual([]);
  expect(changes).toBe(2);
});

test("a slot no one opened cannot be filled, and an app can neither open nor draw slots", async () => {
  const errors: unknown[] = [];
  await root.plugin(
    guarded(
      {
        inject: ["views"],
        apply(ctx: Context) {
          for (const act of [
            () => ctx.views.register("home.secret", () => "x"),
            () => ctx.views.open("home.secret"),
            () => ctx.views.draw("home.apps"),
          ]) {
            try {
              act();
            } catch (err) {
              errors.push(err);
            }
          }
        },
      },
      "nosy",
    ),
  );
  expect(errors.map((e) => (e as Error).name)).toEqual(["ViewError", "SandboxError", "SandboxError"]);
  expect(errors[1]).toBeInstanceOf(SandboxError);
});

test("a component that throws draws what it threw", async () => {
  await root.plugin(
    guarded(
      {
        inject: ["views"],
        apply: (ctx: Context) =>
          void ctx.views.register("home.apps", () => {
            throw new Error("no data");
          }),
      },
      "broken",
    ),
  );
  expect(root.views.draw("home.apps")).toEqual([{ plugin: "broken", view: "broken: no data" }]);
});

test("an app hands a view what it reads and does; the kernel sees it; it ends with the app", async () => {
  let changes = 0;
  root.views.watch(() => changes++);
  const api = { notices: () => ["one"] };
  const app = root.plugin(
    guarded(
      {
        inject: ["views"],
        apply: (ctx: Context) => void ctx.views.show("bulletin", api),
      },
      "bulletin",
    ),
  );
  await app;
  expect(root.views.shown()).toEqual([{ plugin: "bulletin", view: "bulletin", api }]);
  await app.dispose();
  expect(root.views.shown()).toEqual([]);
  expect(changes).toBe(2);
});

test("an app shows each of its views once, and cannot see what others showed", async () => {
  const errors: unknown[] = [];
  await root.plugin(
    guarded(
      {
        inject: ["views"],
        apply(ctx: Context) {
          ctx.views.show("a", {});
          ctx.views.show("b", {});
          for (const act of [() => ctx.views.show("a", {}), () => ctx.views.shown()]) {
            try {
              act();
            } catch (err) {
              errors.push(err);
            }
          }
        },
      },
      "twice",
    ),
  );
  expect(errors.map((e) => (e as Error).name)).toEqual(["ViewError", "SandboxError"]);
  expect(root.views.shown().map((s) => s.view)).toEqual(["a", "b"]);
});

test("what an app shows is provided as the service model.<name> on its own fiber: a plugin injecting it comes and goes with the app", async () => {
  const model = { sources: {} };
  const app = root.plugin(guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("bulletin", model) }, "bulletin"));
  await app;
  expect(root.get("model.bulletin")).toBe(model);
  let seen: unknown;
  let gone = false;
  root.plugin({
    inject: ["model.bulletin"],
    apply(ctx: Context) {
      seen = ctx.get("model.bulletin");
      ctx.effect(() => () => {
        gone = true;
      });
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(seen).toBe(model);
  await app.dispose();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(root.get("model.bulletin")).toBeUndefined();
  expect(gone).toBe(true);
});

test("an app's older package hands its old api: shown for a view not rewritten yet, not provided as model.<name>; its interface plugin waits for the new model", async () => {
  // The old api (a view's api, V0.2's shape) has no sources; the new model has sources and actions (app-kit isModel).
  const api = { notices: () => ["one"] };
  let up = 0;
  root.plugin({ inject: ["model.bulletin"], apply: () => void up++ });
  const old = root.plugin(guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("bulletin", api) }, "bulletin"));
  await old;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(root.views.shown()).toEqual([{ plugin: "bulletin", view: "bulletin", api }]);
  expect(root.get("model.bulletin")).toBeUndefined();
  expect(up).toBe(0);
  // The app's newer package: its model is provided, and the interface plugin comes up.
  await old.dispose();
  const model = { sources: {}, post: async () => true };
  await root.plugin(guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("bulletin", model) }, "bulletin"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(root.get("model.bulletin")).toBe(model);
  expect(up).toBe(1);
});

// Through the loader and the roster, as the device runs apps: the door judges by the row the caller is.
const SOMEONE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const doorProfile: Profile = {
  name: "test-door",
  kind: "device",
  layers: [
    {
      source: "test",
      patches: [
        { op: "insert", row: { id: "views", name: "@pol/views" } },
        { op: "insert", row: { id: "apps", name: "@pol/apps" } },
      ],
    },
  ],
};

function showing(publisher: string): Listing {
  return {
    id: appId(publisher, "board"),
    cid: `cid-${publisher}`,
    publisher,
    name: "board",
    title: "告示板",
    summary: "",
    version: "0.1.0",
    notes: "",
    code: `(require) => ({ name: "board", inject: ["views"], apply(ctx) { ctx.views.show("board", { sources: {} }); } })`,
    grants: {},
    services: [],
    category: "工具",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: true,
    at: 0,
  };
}

test("an installed app pol published hands its model; one another publisher put in the workshop is refused where it shows", async () => {
  const running = await boot(doorProfile, [], { modules: MODULES });
  try {
    const apps = running.ctx.get("apps") as AppsService;

    await apps.install(showing(SOMEONE), CITY, {});
    expect(apps.installed(appId(SOMEONE, "board"))?.error).toContain(`published by ${SOMEONE}: only pol's own apps hand a model`);
    expect(running.ctx.get("model.board")).toBeUndefined();
    await apps.uninstall(appId(SOMEONE, "board"));

    await apps.install(showing("pol"), CITY, {});
    expect(apps.installed(appId("pol", "board"))?.error).toBeUndefined();
    expect(running.ctx.get("model.board")).toEqual({ sources: {} });
    await apps.uninstall(appId("pol", "board"));
    await running.loader.await();
    expect(running.ctx.get("model.board")).toBeUndefined();
  } finally {
    await running.dispose();
  }
});

test("an app pol published that the roster starts as it comes up hands its model too", async () => {
  // A device that had the app installed before: the roster reads it from this device's storage and starts it during
  // its own start, before the roster's service is up.
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  vi.stubGlobal("localStorage", storage);
  try {
    const first = await boot(doorProfile, [], { modules: MODULES });
    await (first.ctx.get("apps") as AppsService).install(showing("pol"), CITY, {});
    await first.dispose();

    const again = await boot(doorProfile, [], { modules: MODULES });
    try {
      await again.loader.await();
      expect((again.ctx.get("apps") as AppsService).installed(appId("pol", "board"))?.error).toBeUndefined();
      expect(again.ctx.get("model.board")).toEqual({ sources: {} });
    } finally {
      await again.dispose();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
