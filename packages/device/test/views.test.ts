// Slots: the shell opens them, apps fill them through the facade, and a
// registration ends with the app.

import { guarded, SandboxError } from "@pol/boot/sandbox";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ViewService, v } from "../src/index.ts";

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
