// The ctx an app plugin sees: verbs and declared services only, and of a
// service only what it offers apps. Checked through real Cordis fibers.

import { Context, Service } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import { type AppFacing, appSurface, guarded, SandboxError } from "../src/sandbox/index.ts";

class Echo extends Service implements AppFacing {
  readonly [appSurface] = ["say"];
  constructor(ctx: Context) {
    super(ctx, "echo");
  }
  say(text: string): string {
    return `${this.ctx.fiber.name}: ${text}`;
  }
  reset(): void {}
  leak(): Context {
    return this.ctx;
  }
}

declare module "cordis" {
  interface Context {
    echo: Echo;
  }
}

let root: Context;

beforeEach(async () => {
  root = new Context();
  await root.plugin(Echo);
});

afterEach(async () => {
  await root.fiber.dispose();
});

/** Runs `body` as an app plugin named `name` and returns what it returned, or the error it threw. */
async function asApp(name: string, inject: string[], body: (ctx: Context) => unknown): Promise<unknown> {
  let out: unknown;
  await root.plugin(
    guarded(
      {
        inject,
        apply(ctx: Context) {
          try {
            out = body(ctx);
          } catch (err) {
            out = err;
          }
        },
      },
      name,
    ),
  );
  return out;
}

test("an app calls what a service offers it, and the service knows which app called", async () => {
  expect(await asApp("minutes", ["echo"], (ctx) => ctx.echo.say("hi"))).toBe("minutes: hi");
});

test("an app reaches no service it did not inject, and no framework member", async () => {
  for (const reach of [
    (ctx: Context) => ctx.echo,
    (ctx: Context) => ctx.registry,
    (ctx: Context) => Reflect.get(ctx, "root"),
    (ctx: Context) => ctx.plugin,
  ]) {
    const out = await asApp("minutes", [], reach);
    expect(out).toBeInstanceOf(SandboxError);
  }
});

test("of a service, an app reaches only its app surface, and never gets a Context back", async () => {
  expect(await asApp("minutes", ["echo"], (ctx) => ctx.echo.reset())).toBeInstanceOf(SandboxError);
  expect(await asApp("minutes", ["echo"], (ctx) => ctx.echo.leak())).toBeInstanceOf(SandboxError);
  expect(await asApp("minutes", ["echo"], (ctx) => Object.assign(ctx, { echo: null }))).toBeInstanceOf(SandboxError);
});

test("an app's effects end when it unloads", async () => {
  const log: string[] = [];
  const fiber = root.plugin(
    guarded(
      {
        apply(ctx: Context) {
          ctx.effect(() => () => log.push("down"));
        },
      },
      "minutes",
    ),
  );
  await fiber;
  await fiber.dispose();
  expect(log).toEqual(["down"]);
});

test("a service cannot be an app plugin", () => {
  expect(() => guarded(Echo, "echo")).toThrow(/is a service/);
});
