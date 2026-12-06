import { Context, Service } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import { type AppFacing, appSurface, facade, guarded, SandboxError } from "../src/sandbox/index.ts";

class Echo extends Service implements AppFacing {
  readonly [appSurface] = ["say", "fiberOf", "later"];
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
  fiberOf(): unknown {
    return this.ctx.fiber;
  }
  async later(): Promise<Context> {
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

test("ctx.effect and its cleanup never leak raw Context via this or return value", async () => {
  const seen: unknown[] = [];
  const fiber = root.plugin(
    guarded(
      {
        apply(ctx: Context) {
          const stop = ctx.effect(function (this: unknown) {
            seen.push(this);
            return function (this: unknown, ...args: unknown[]) {
              seen.push(this, args.length);
            };
          });
          seen.push(typeof stop, Object.getPrototypeOf(stop) === Function.prototype);
        },
      },
      "minutes",
    ),
  );
  await fiber;
  await fiber.dispose();
  expect(seen).toEqual([undefined, "function", true, undefined, 0]);
});

test("ctx.on and ctx.once take only offered events, strip options, hide this, and reject Context/Service payloads", async () => {
  expect(
    await asApp("minutes", [], (ctx) => (ctx.on as (e: string, fn: () => void) => unknown)("internal/service", () => {})),
  ).toBeInstanceOf(SandboxError);
  expect(
    await asApp("minutes", [], (ctx) => (ctx.once as (e: string, fn: () => void) => unknown)("internal/runtime", () => {})),
  ).toBeInstanceOf(SandboxError);

  const seen: unknown[] = [];
  await root.plugin({
    name: "minutes",
    apply(real: Context) {
      const ctx = facade(real, [], new Set(["ping"]));
      (ctx.on as (e: string, fn: (...a: unknown[]) => void, opts?: unknown) => void)(
        "ping" as never,
        function (this: unknown, msg: unknown) {
          seen.push(this, msg);
        },
        { global: true },
      );
    },
  });
  (root as Context & { emit(e: string, v: unknown): void }).emit("ping", "ok");
  expect(seen).toEqual([undefined, "ok"]);
  const emitErr = (payload: unknown): unknown => {
    try {
      (root as Context & { emit(e: string, v: unknown): void }).emit("ping", payload);
      return undefined;
    } catch (err) {
      return err;
    }
  };
  const errCtx = emitErr(root);
  expect(errCtx).toBeInstanceOf(AggregateError);
  expect((errCtx as AggregateError).errors[0]).toBeInstanceOf(SandboxError);
  const errSvc = emitErr(root.echo);
  expect(errSvc).toBeInstanceOf(AggregateError);
  expect((errSvc as AggregateError).errors[0]).toBeInstanceOf(SandboxError);
  expect(seen).toEqual([undefined, "ok"]);
});

test("Proxy reflection traps on ctx and injected services never expose underlying instances or properties", async () => {
  const probe = await asApp("minutes", ["echo"], (ctx) => ({
    ctxProto: Reflect.getPrototypeOf(ctx),
    ctxKeys: Reflect.ownKeys(ctx),
    ctxDesc: Reflect.getOwnPropertyDescriptor(ctx, "echo"),
    svcProto: Reflect.getPrototypeOf(ctx.echo),
    svcKeys: Reflect.ownKeys(ctx.echo),
    svcCtxDesc: Reflect.getOwnPropertyDescriptor(ctx.echo, "ctx"),
    svcSayDesc: Reflect.getOwnPropertyDescriptor(ctx.echo, "say"),
  }));
  expect(probe).toEqual({
    ctxProto: null,
    ctxKeys: [],
    ctxDesc: undefined,
    svcProto: null,
    svcKeys: [],
    svcCtxDesc: undefined,
    svcSayDesc: undefined,
  });
  expect(await asApp("minutes", ["echo"], (ctx) => Reflect.deleteProperty(ctx, "echo"))).toBeInstanceOf(SandboxError);
  expect(await asApp("minutes", ["echo"], (ctx) => Reflect.deleteProperty(ctx.echo, "say"))).toBeInstanceOf(SandboxError);
  expect(await asApp("minutes", ["echo"], (ctx) => Object.defineProperty(ctx.echo, "x", { value: 1 }))).toBeInstanceOf(SandboxError);
});

test("an app may listen to no event of the device but those the app contract names", async () => {
  for (const name of ["internal/plugin", "internal/get", "store/batch", "data/changed", "registration/recovery-key", "ping"]) {
    const on = await asApp("minutes", [], (ctx) => (ctx.on as (e: string, fn: () => void) => unknown)(name, () => {}));
    expect(on, name).toBeInstanceOf(SandboxError);
    const once = await asApp("minutes", [], (ctx) => (ctx.once as (e: string, fn: () => void) => unknown)(name, () => {}));
    expect(once, name).toBeInstanceOf(SandboxError);
  }
});

test("a service hands an app no fiber, and no Context later either", async () => {
  expect(await asApp("minutes", ["echo"], (ctx) => ctx.echo.fiberOf())).toBeInstanceOf(SandboxError);
  const held = await asApp("minutes", ["echo"], (ctx) => ({ later: ctx.echo.later() }));
  await expect((held as { later: Promise<unknown> }).later).rejects.toBeInstanceOf(SandboxError);
});

test("ctx.provide allows read-only domain.<name> sources, blocks kernel namespaces and mutable cells, and revokes on dispose", async () => {
  const callProvide = (ctx: Context, name: string, surface: object): unknown => {
    const fn = Reflect.get(ctx, "provide") as (n: string, s: object) => unknown;
    return fn(name, surface);
  };

  expect(
    await asApp("events", [], (ctx) =>
      callProvide(ctx, "keys", {
        items: { getSnapshot: () => [], subscribe: () => () => {} },
      }),
    ),
  ).toBeInstanceOf(SandboxError);

  expect(
    await asApp("events", [], (ctx) =>
      callProvide(ctx, "domain.events", {
        mutable: { getSnapshot: () => 1, subscribe: () => () => {}, set: () => {} },
      }),
    ),
  ).toBeInstanceOf(SandboxError);

  const readOnly = { getSnapshot: () => ["townhall"], subscribe: () => () => {} };
  const providerFiber = root.plugin(
    guarded(
      {
        apply(ctx: Context) {
          callProvide(ctx, "domain.events", { upcoming: readOnly });
        },
      },
      "events",
    ),
  );
  await providerFiber;

  expect(await asApp("digest", [], (ctx) => Reflect.get(ctx, "domain.events"))).toBeInstanceOf(SandboxError);
  const consumed = await asApp("digest", ["domain.events"], (ctx) => {
    const dom = Reflect.get(ctx, "domain.events") as { upcoming: { getSnapshot(): readonly string[] } };
    return dom.upcoming.getSnapshot();
  });
  expect(consumed).toEqual(["townhall"]);

  await providerFiber.dispose();
  expect(root.get("domain.events")).toBeUndefined();
});
