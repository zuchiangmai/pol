import { guarded, SandboxError } from "@pol/boot/sandbox";
import { cell } from "@pol/contract/source";
import { type View, v } from "@pol/contract/view";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ViewError, ViewService } from "../src/index.ts";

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
  expect(root.views.slots()).toEqual(["home.apps"]);
  expect(root.views.draw("home.apps", { name: "Ana" })).toEqual([{ plugin: "hello", view: v("p", {}, "hi Ana") }]);
  await app.dispose();
  expect(root.views.draw("home.apps")).toEqual([]);
  expect(root.views.slots()).toEqual([]);
  expect(changes).toBe(2);
});

test("a slot neither opened nor granted cannot be filled, and retired views.show / kernel methods are blocked on appSurface", async () => {
  const errors: unknown[] = [];
  await root.plugin(
    guarded(
      {
        inject: ["views"],
        apply(ctx: Context) {
          for (const act of [
            () => ctx.views.register("home.secret", () => "x"),
            () => ctx.views.fill("events.poap", v("p", {}, "nope")),
            () => ctx.views.open("home.secret"),
            () => ctx.views.draw("home.apps"),
            () => (ctx.views as unknown as { show(n: string, m: object): void }).show("nosy", { sources: {} }),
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
  expect(errors[0]).toBeInstanceOf(ViewError);
  expect(errors[1]).toBeInstanceOf(ViewError);
  expect(errors[2]).toBeInstanceOf(SandboxError);
  expect(errors[3]).toBeInstanceOf(SandboxError);
  expect(errors[4]).toBeInstanceOf(SandboxError);
});

test("a granted companion slot accepts reactive fill without views.open and updates listeners cleanly", async () => {
  const viewCell = cell<View>(v("span", {}, "v1"));
  const granted = root.intercept("slots", ["events.poap"]);
  const app = granted.plugin(
    guarded(
      {
        inject: ["views"],
        apply: (ctx: Context) => void ctx.views.fill("events.poap", viewCell),
      },
      "poap-worker",
    ),
  );
  await app;
  expect(root.views.slots()).toEqual(["events.poap"]);
  expect(root.views.draw("events.poap")).toEqual([{ plugin: "poap-worker", view: v("span", {}, "v1") }]);

  viewCell.set(v("span", {}, "v2"));
  expect(root.views.draw("events.poap")).toEqual([{ plugin: "poap-worker", view: v("span", {}, "v2") }]);

  await app.dispose();
  expect(root.views.slots()).toEqual([]);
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
