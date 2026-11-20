// Slots: the shell opens them, apps fill them through the facade, and a
// registration ends with the app.

import { boot, type Profile } from "@pol/boot";
import { guarded, SandboxError } from "@pol/boot/sandbox";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AppsService } from "../src/apps.ts";
import { appId, deviceModules, type Listing, ViewService, v } from "../src/index.ts";

let root: Context;

beforeEach(async () => {
  root = new Context();
  await root.plugin(ViewService);
  root.views.open("settings.pages");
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
        apply: (ctx: Context) => void ctx.views.register("settings.pages", (props) => v("p", {}, `hi ${String(props.name)}`)),
      },
      "hello",
    ),
  );
  await app;
  expect(root.views.draw("settings.pages", { name: "Ana" })).toEqual([{ plugin: "hello", view: v("p", {}, "hi Ana") }]);
  await app.dispose();
  expect(root.views.draw("settings.pages")).toEqual([]);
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
            () => ctx.views.draw("settings.pages"),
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
          void ctx.views.register("settings.pages", () => {
            throw new Error("no data");
          }),
      },
      "broken",
    ),
  );
  expect(root.views.draw("settings.pages")).toEqual([{ plugin: "broken", view: "broken: no data" }]);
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
        { op: "insert", row: { id: "views", name: "@pol/device/views" } },
        { op: "insert", row: { id: "apps", name: "@pol/device/apps" } },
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
  const running = await boot(doorProfile, [], { modules: deviceModules });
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
