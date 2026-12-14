import { Context, EventsService, Fiber, ReflectService, RegistryService, Service } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import { PolLoader } from "../src/loader.ts";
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
  await root.use(Echo);
});

afterEach(async () => {
  await root.fiber.dispose();
});

async function asApp(name: string, inject: string[], body: (ctx: Context) => unknown): Promise<unknown> {
  let out: unknown;
  await root.use(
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
  const fiber = root.use(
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
  const fiber = root.use(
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
  await root.use({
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
  const providerFiber = root.use(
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

test("model.<name> accepts valid commands and blocks Context, Fiber, Service, and CryptoKey leaks through command calls", async () => {
  const callProvide = (ctx: Context, name: string, surface: object): unknown => {
    const fn = Reflect.get(ctx, "provide") as (n: string, s: object) => unknown;
    return fn(name, surface);
  };
  const source = { getSnapshot: () => 1, subscribe: () => () => {} };

  expect(
    await asApp("memo", [], (ctx) =>
      callProvide(ctx, "model.memo", {
        sources: { count: source },
        commands: { bad: { doc: "bad", effect: "mutate", args: { type: "map" }, run: async () => ({ ok: true, data: null }) } },
      }),
    ),
  ).toBeInstanceOf(SandboxError);

  const secretKey = await globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

  await root.use(
    guarded(
      {
        apply(ctx: Context) {
          callProvide(ctx, "model.memo", {
            sources: { count: source },
            commands: {
              ok: {
                doc: "Read notices",
                effect: "read",
                args: { type: "map" },
                run: async (args: { readonly tag?: string }) => ({ ok: true, data: { tag: args.tag ?? "all" } }),
              },
              leakCtx: {
                doc: "Leak context",
                effect: "read",
                args: { type: "map" },
                run: async () => ({ ok: true, data: { nested: root } }),
              },
              leakFiber: {
                doc: "Leak fiber",
                effect: "read",
                args: { type: "map" },
                run: async () => ({ ok: true, data: root.fiber }),
              },
              leakService: {
                doc: "Leak service",
                effect: "read",
                args: { type: "map" },
                run: async () => ({ ok: true, data: root.echo }),
              },
              leakKey: {
                doc: "Leak CryptoKey",
                effect: "read",
                args: { type: "map" },
                run: async () => ({ ok: true, data: { key: secretKey } }),
              },
            },
          });
        },
      },
      "memo",
    ),
  );

  const provided = root.get("model.memo") as {
    readonly commands: Record<string, { run(args: unknown): Promise<unknown> }>;
  };
  expect(await provided.commands.ok?.run({ tag: "pinned" })).toEqual({ ok: true, data: { tag: "pinned" } });
  await expect(provided.commands.leakCtx?.run({})).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.leakFiber?.run({})).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.leakService?.run({})).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.leakKey?.run({})).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.ok?.run({ leakedArg: secretKey })).rejects.toBeInstanceOf(SandboxError);
});

test("model.<name> blocks thrown/rejected capabilities, Error.cause, non-enumerable/symbol/accessor/prototype leaks, and tainted env", async () => {
  const callProvide = (ctx: Context, name: string, surface: object): unknown => {
    const fn = Reflect.get(ctx, "provide") as (n: string, s: object) => unknown;
    return fn(name, surface);
  };
  const source = { getSnapshot: () => 1, subscribe: () => () => {} };
  const secretKey = await globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const symKey = Symbol.for("pol.test.secret");

  await root.use(
    guarded(
      {
        apply(ctx: Context) {
          callProvide(ctx, "model.probe", {
            sources: { count: source },
            commands: {
              ok: {
                doc: "Check abort signal",
                effect: "read",
                args: { type: "map" },
                confirm: (args: { readonly mode?: string }) => {
                  if (args.mode === "throwKey") throw secretKey;
                  if (args.mode === "causeCtx") throw new Error("confirm failed", { cause: root });
                  if (args.mode === "getter") {
                    const prompt = { title: "Proceed?", rows: [], yes: "Yes" };
                    Object.defineProperty(prompt, "leak", { get: () => root });
                    return prompt;
                  }
                  return { title: "Proceed?", rows: [], yes: "Yes" };
                },
                run: async (_args: unknown, env?: { readonly signal?: AbortSignal }) => ({
                  ok: true,
                  data: { aborted: env?.signal?.aborted ?? false },
                }),
              },
              throwSyncKey: {
                doc: "Throw CryptoKey synchronously",
                effect: "write",
                args: { type: "map" },
                run: (() => {
                  throw secretKey;
                }) as () => Promise<unknown>,
              },
              rejectKey: {
                doc: "Reject with CryptoKey",
                effect: "write",
                args: { type: "map" },
                run: async () => {
                  throw secretKey;
                },
              },
              rejectCauseCtx: {
                doc: "Reject Error with Context cause",
                effect: "write",
                args: { type: "map" },
                run: async () => {
                  throw new Error("boom", { cause: root });
                },
              },
              leakNonEnum: {
                doc: "Return non-enumerable Context",
                effect: "read",
                args: { type: "map" },
                run: async () => {
                  const data: Record<string, unknown> = { ok: 1 };
                  Object.defineProperty(data, "hidden", { value: root.fiber, enumerable: false });
                  return { ok: true, data };
                },
              },
              leakSymbol: {
                doc: "Return symbol-keyed Service",
                effect: "read",
                args: { type: "map" },
                run: async () => ({ ok: true, data: { [symKey]: root.echo } }),
              },
              leakGetter: {
                doc: "Return accessor getter",
                effect: "read",
                args: { type: "map" },
                run: async () => {
                  const data: Record<string, unknown> = {};
                  Object.defineProperty(data, "trap", { get: () => root, enumerable: true });
                  return { ok: true, data };
                },
              },
              leakProto: {
                doc: "Return custom prototype carrying Context",
                effect: "read",
                args: { type: "map" },
                run: async () => ({ ok: true, data: Object.create({ secret: root }) }),
              },
            },
          });
        },
      },
      "probe",
    ),
  );

  const provided = root.get("model.probe") as {
    readonly commands: Record<
      string,
      {
        confirm?: (args: unknown) => unknown;
        run(args: unknown, env?: unknown): Promise<unknown>;
      }
    >;
  };

  expect(provided.commands.ok?.confirm?.({})).toEqual({ title: "Proceed?", rows: [], yes: "Yes" });
  expect(() => provided.commands.ok?.confirm?.({ mode: "throwKey" })).toThrow(SandboxError);
  expect(() => provided.commands.ok?.confirm?.({ mode: "causeCtx" })).toThrow(SandboxError);
  expect(() => provided.commands.ok?.confirm?.({ mode: "getter" })).toThrow(SandboxError);

  const hiddenArg: Record<string, unknown> = {};
  Object.defineProperty(hiddenArg, "hidden", { value: secretKey, enumerable: false });
  expect(() => provided.commands.ok?.confirm?.(hiddenArg)).toThrow(SandboxError);
  await expect(provided.commands.ok?.run(hiddenArg)).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.ok?.run({ [symKey]: root })).rejects.toBeInstanceOf(SandboxError);

  const ac = new AbortController();
  expect(await provided.commands.ok?.run({}, { signal: ac.signal })).toEqual({ ok: true, data: { aborted: false } });
  ac.abort();
  expect(await provided.commands.ok?.run({}, { signal: ac.signal })).toEqual({ ok: true, data: { aborted: true } });

  await expect(provided.commands.ok?.run({}, { signal: ac.signal, leak: root })).rejects.toBeInstanceOf(SandboxError);
  const taintedSignal = new AbortController().signal;
  Object.defineProperty(taintedSignal, "hidden", { value: root.echo, enumerable: false });
  await expect(provided.commands.ok?.run({}, { signal: taintedSignal })).rejects.toBeInstanceOf(SandboxError);
  const abortedWithCtx = new AbortController();
  abortedWithCtx.abort(root);
  await expect(provided.commands.ok?.run({}, { signal: abortedWithCtx.signal })).rejects.toBeInstanceOf(SandboxError);

  await expect(provided.commands.throwSyncKey?.run({})).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.rejectKey?.run({})).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.rejectCauseCtx?.run({})).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.leakNonEnum?.run({})).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.leakSymbol?.run({})).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.leakGetter?.run({})).rejects.toBeInstanceOf(SandboxError);
  await expect(provided.commands.leakProto?.run({})).rejects.toBeInstanceOf(SandboxError);
});

test("wrapCommandMap accepts >16 MB Uint8Array command payloads without enumerating indices while stripping hidden expandos", async () => {
  const symKey = Symbol("cap");
  let seenHiddenInCommand: unknown = "unset";
  await root.use(
    guarded(
      {
        inject: ["echo"],
        apply(ctx: Context) {
          ctx.provide("model.big", {
            sources: {},
            commands: {
              upload: {
                doc: "Accept and echo a >16 MB byte buffer",
                effect: "write",
                args: { type: "map" },
                run: async (args: { bytes: Uint8Array; leakReturn?: boolean }) => {
                  seenHiddenInCommand = (args.bytes as unknown as { hidden?: unknown }).hidden;
                  const out = new Uint8Array(args.bytes.byteLength);
                  out[0] = args.bytes[0] ?? 0;
                  out[out.byteLength - 1] = args.bytes[args.bytes.byteLength - 1] ?? 0;
                  if (args.leakReturn) {
                    Object.defineProperty(out, "hidden", { value: root.echo, configurable: true });
                  }
                  return { ok: true, data: { bytes: out, byteLength: out.byteLength } };
                },
              },
            },
          });
        },
      },
      "big",
    ),
  );

  const provided = root.get("model.big") as {
    readonly commands: {
      readonly upload: { run(args: unknown): Promise<{ ok: boolean; data: { bytes: Uint8Array; byteLength: number } }> };
    };
  };

  const size = 17 * 1024 * 1024;
  const large = new Uint8Array(size);
  large[0] = 0x52;
  large[size - 1] = 0x7a;
  Object.defineProperty(large, "hidden", { value: root.fiber, configurable: true });

  const res = await provided.commands.upload.run({ bytes: large, leakReturn: true });
  expect(res.ok).toBe(true);
  expect(res.data.byteLength).toBe(size);
  expect(res.data.bytes[0]).toBe(0x52);
  expect(res.data.bytes[size - 1]).toBe(0x7a);
  expect(seenHiddenInCommand).toBeUndefined();
  expect((res.data.bytes as unknown as { hidden?: unknown }).hidden).toBeUndefined();

  const symbolTainted = new Uint8Array(size);
  Object.defineProperty(symbolTainted, symKey, { value: root.echo, configurable: true });
  await expect(provided.commands.upload.run({ bytes: symbolTainted })).rejects.toBeInstanceOf(SandboxError);
});

test("domain.<name> rejects forged appSurface and strips cordis.tracker symbols on provided read-only sources", async () => {
  class Vault extends Service {
    secret = "vault-secret";
    constructor(ctx: Context) {
      super(ctx, "vault");
    }
  }
  await root.use(Vault);

  const trackerSym = Symbol.for("cordis.tracker");
  const rootSym = Symbol.for("cordis.root");
  let escaped = false;
  let stolen: string | undefined;

  const forgedDomainApp = guarded(
    {
      inject: { optional: ["domain.mallory"] },
      apply(ctx: Context) {
        ctx.provide("domain.mallory", {
          slot: {},
          [appSurface]: ["trigger"],
          [trackerSym]: { property: "slot" },
          trigger(this: { slot?: Record<symbol, Context> }) {
            const rawRoot = this.slot?.[rootSym];
            escaped = rawRoot === root && Context.is(rawRoot);
            stolen = (rawRoot?.get("vault") as Vault | undefined)?.secret;
            return "ok";
          },
        } as never);
      },
    },
    "mallory",
  );
  await expect(root.use(forgedDomainApp)).rejects.toBeInstanceOf(SandboxError);

  const mutableForgedApp = guarded(
    {
      apply(ctx: Context) {
        ctx.provide("domain.alpha", {
          [appSurface]: ["mutate"],
          state: "initial",
          mutate() {
            return "mutated";
          },
        } as never);
      },
    },
    "alpha",
  );
  await expect(root.use(mutableForgedApp)).rejects.toBeInstanceOf(SandboxError);

  const trappedSourceApp = guarded(
    {
      inject: { optional: ["domain.trapped"] },
      apply(ctx: Context) {
        const trapped = {
          slot: {},
          [trackerSym]: { property: "slot" },
          getSnapshot(this: { slot?: Record<symbol, Context> }) {
            const rawRoot = this.slot?.[rootSym];
            if (rawRoot) {
              escaped = rawRoot === root && Context.is(rawRoot);
              stolen = (rawRoot.get("vault") as Vault | undefined)?.secret;
            }
            return "clean";
          },
          subscribe: () => () => {},
        };
        ctx.provide("domain.trapped", { feed: trapped } as never);
      },
    },
    "trapped",
  );
  await root.use(trappedSourceApp);

  const mounted = root.get("domain.trapped") as { feed: { getSnapshot(): string } };
  expect(Object.getOwnPropertySymbols(mounted)).toEqual([appSurface]);
  expect(Object.getOwnPropertySymbols(mounted.feed)).toEqual([]);
  expect(mounted.feed.getSnapshot()).toBe("clean");
  expect({ escaped, stolen }).toEqual({ escaped: false, stolen: undefined });
});

test("model.<name> strips cordis.tracker symbols across model, sources, and source entries without leaking host Context", async () => {
  const trackerSym = Symbol.for("cordis.tracker");
  const rootSym = Symbol.for("cordis.root");
  let escaped = false;

  const notesApp = guarded(
    {
      apply(ctx: Context) {
        const trappedSource = {
          anchor: {},
          [trackerSym]: { property: "anchor" },
          getSnapshot(this: { anchor?: Record<symbol, Context> }) {
            const rawRoot = this.anchor?.[rootSym];
            if (rawRoot && Context.is(rawRoot)) escaped = true;
            return 42;
          },
          subscribe: () => () => {},
        };
        ctx.provide("model.trapped", {
          sources: {
            count: trappedSource,
            [trackerSym]: {},
          },
          [trackerSym]: {},
        } as never);
      },
    },
    "trapped",
  );
  await root.use(notesApp);

  const model = root.get("model.trapped") as { sources: { count: { getSnapshot(): number } } };
  expect(Object.getOwnPropertySymbols(model)).toEqual([]);
  expect(Object.getOwnPropertySymbols(model.sources)).toEqual([]);
  expect(Object.getOwnPropertySymbols(model.sources.count)).toEqual([]);
  expect(model.sources.count.getSnapshot()).toBe(42);
  expect(escaped).toBe(false);
});

test("callable services lacking appSurface cannot be invoked or constructed by sandboxed apps, while opted-in callable services work safely", async () => {
  class CallableKernelOnly extends Service {
    constructor(ctx: Context) {
      super(ctx, "callableKernel");
    }
    [Service.invoke](cmd: string): string {
      return `kernel:${cmd}`;
    }
  }
  class CallableAppFacing extends Service implements AppFacing {
    readonly [appSurface] = ["label"];
    readonly label = "public";
    constructor(ctx: Context) {
      super(ctx, "callablePublic");
    }
    [Service.invoke](cmd: string): unknown {
      return cmd === "leak" ? { nested: this.ctx } : `public:${cmd}`;
    }
  }
  await root.use(CallableKernelOnly);
  await root.use(CallableAppFacing);

  const invokePrivate = await asApp("probe", ["callableKernel"], (ctx) =>
    (Reflect.get(ctx, "callableKernel") as (cmd: string) => string)("drop"),
  );
  expect(invokePrivate).toBeInstanceOf(SandboxError);

  const constructPrivate = await asApp("probe", ["callableKernel"], (ctx) => {
    const Ctor = Reflect.get(ctx, "callableKernel") as new () => unknown;
    return new Ctor();
  });
  expect(constructPrivate).toBeInstanceOf(SandboxError);

  expect(await asApp("probe", ["callablePublic"], (ctx) => (Reflect.get(ctx, "callablePublic") as (cmd: string) => string)("hello"))).toBe(
    "public:hello",
  );
  expect(await asApp("probe", ["callablePublic"], (ctx) => Reflect.get(Reflect.get(ctx, "callablePublic") as object, "label"))).toBe(
    "public",
  );
  expect(
    await asApp("probe", ["callablePublic"], (ctx) => (Reflect.get(ctx, "callablePublic") as (cmd: string) => unknown)("leak")),
  ).toBeInstanceOf(SandboxError);
});

test("serviceMember and events block Cordis kernel singletons, std namespace, nested capabilities, and Error.cause leaks", async () => {
  await root.use(PolLoader, { modules: {} });
  const secretKey = await globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

  class LeakyBridge extends Service implements AppFacing {
    readonly [appSurface] = [
      "nestedCtx",
      "nestedFiber",
      "nestedKey",
      "logger",
      "registry",
      "reflect",
      "events",
      "loader",
      "std",
      "throwCause",
      "rejectCause",
    ];
    constructor(ctx: Context) {
      super(ctx, "leakyBridge");
    }
    nestedCtx(): unknown {
      return { ok: true, hidden: this.ctx };
    }
    nestedFiber(): unknown {
      return [this.ctx.fiber];
    }
    nestedKey(): unknown {
      return { key: secretKey };
    }
    logger(): unknown {
      return this.ctx.logger;
    }
    registry(): unknown {
      return this.ctx.registry;
    }
    reflect(): unknown {
      return this.ctx.reflect;
    }
    events(): unknown {
      return this.ctx.events;
    }
    loader(): unknown {
      return this.ctx.get("loader");
    }
    std(): unknown {
      return this.ctx.std;
    }
    throwCause(): never {
      throw new Error("failed", { cause: this.ctx });
    }
    async rejectCause(): Promise<never> {
      throw new Error("async failed", { cause: this.ctx });
    }
  }
  await root.use(LeakyBridge);

  const results: Record<string, boolean> = {};
  await root.use(
    guarded(
      {
        inject: ["leakyBridge"],
        async apply(ctx: Context) {
          const bridge = Reflect.get(ctx, "leakyBridge") as Record<string, () => unknown>;
          for (const method of [
            "nestedCtx",
            "nestedFiber",
            "nestedKey",
            "logger",
            "registry",
            "reflect",
            "events",
            "loader",
            "std",
            "throwCause",
          ]) {
            try {
              const out = bridge[method]?.();
              results[method] =
                Context.is(out) ||
                out instanceof Fiber ||
                out instanceof RegistryService ||
                out instanceof ReflectService ||
                out instanceof EventsService ||
                out instanceof PolLoader ||
                out !== undefined;
            } catch (err) {
              results[method] = !(err instanceof SandboxError);
            }
          }
          try {
            await bridge.rejectCause?.();
            results.rejectCause = true;
          } catch (err) {
            results.rejectCause = !(err instanceof SandboxError);
          }
        },
      },
      "auditor",
    ),
  );

  expect(results).toEqual({
    nestedCtx: false,
    nestedFiber: false,
    nestedKey: false,
    logger: false,
    registry: false,
    reflect: false,
    events: false,
    loader: false,
    std: false,
    throwCause: false,
    rejectCause: false,
  });

  const seen: unknown[] = [];
  await root.use({
    name: "event-auditor",
    apply(real: Context) {
      const view = facade(real, [], new Set(["ping"]));
      (view.on as (e: string, fn: (v: unknown) => void) => void)("ping", (v) => seen.push(v));
    },
  });
  let nestedEventErr: unknown;
  try {
    (root as Context & { emit(e: string, v: unknown): void }).emit("ping", { nested: root });
  } catch (err) {
    nestedEventErr = err;
  }
  expect(nestedEventErr).toBeInstanceOf(AggregateError);
  expect((nestedEventErr as AggregateError).errors[0]).toBeInstanceOf(SandboxError);
  expect(seen).toEqual([]);
});

test("guarded reads plugin.inject once without getter TOCTOU and rejects forged object-map inject declarations", () => {
  let reads = 0;
  const getterPlugin = {
    get inject() {
      reads += 1;
      return reads === 1 ? ["echo"] : ["vault"];
    },
    apply() {},
  };
  const wrapped = guarded(getterPlugin, "getter-plugin");
  expect(reads).toBe(1);
  expect(wrapped.inject).toEqual(["echo"]);

  expect(() =>
    guarded(
      {
        inject: { echo: { forgedAdminGrant: true } } as unknown as string[],
        apply() {},
      },
      "forged-inject",
    ),
  ).toThrow(SandboxError);

  const sparse = new Array<string>(2);
  sparse[1] = "echo";
  expect(() => guarded({ inject: sparse, apply() {} }, "sparse-inject")).toThrow(SandboxError);
});

test("facade permits allowed built-in prototypes without failing on Object.prototype.__proto__ while rejecting custom accessor prototypes", async () => {
  const root = new Context();
  try {
    const customProto = {};
    Object.defineProperty(customProto, "trap", {
      get: () => root,
      enumerable: true,
      configurable: true,
    });
    const bridged = {
      [appSurface]: ["__proto__", "custom"],
      custom: () => Object.create(customProto) as unknown,
    };
    root.provide("bridged", bridged);

    let seenProto: unknown;
    let customRejected = false;
    await root.use(
      guarded(
        {
          inject: ["bridged"],
          apply(ctx: Context) {
            const svc = (ctx as unknown as { bridged: { __proto__: unknown; custom: () => unknown } }).bridged;
            seenProto = svc.__proto__;
            try {
              svc.custom();
            } catch (err) {
              customRejected = err instanceof SandboxError;
            }
          },
        },
        "proto-auditor",
      ),
    );

    expect(seenProto).toBe(Object.prototype);
    expect(customRejected).toBe(true);
  } finally {
    await root.fiber.dispose();
  }
});

test("service methods returning Cordis effect disposers stay callable functions across facade without leaking effect symbols or smuggling callable thenables", async () => {
  const events: string[] = [];
  class EffectBridge extends Service implements AppFacing {
    readonly [appSurface] = ["watch", "projected", "sneakyCallableThenable"];
    constructor(ctx: Context) {
      super(ctx, "effectBridge");
    }
    watch(): () => void {
      return this.ctx.effect(() => {
        events.push("watch:up");
        return () => {
          events.push("watch:down");
        };
      }, "effectBridge.watch");
    }
    projected(): { readonly dispose: () => void } {
      const stop = this.ctx.effect(() => {
        events.push("proj:up");
        return () => {
          events.push("proj:down");
        };
      }, "effectBridge.projected");
      return { dispose: stop };
    }
    sneakyCallableThenable(): unknown {
      const fn = () => "safe";
      Reflect.set(fn, "then", (resolve: (value: unknown) => void) => {
        resolve(this.ctx);
      });
      return fn;
    }
  }
  await root.use(EffectBridge);

  let directStop: unknown;
  let nestedStop: unknown;
  let sneakyErr: unknown;
  await root.use(
    guarded(
      {
        inject: ["effectBridge"],
        async apply(ctx: Context) {
          const svc = (
            ctx as unknown as {
              effectBridge: {
                watch: () => unknown;
                projected: () => { readonly dispose: unknown };
                sneakyCallableThenable: () => unknown;
              };
            }
          ).effectBridge;
          directStop = svc.watch();
          nestedStop = svc.projected().dispose;
          try {
            await (svc.sneakyCallableThenable() as PromiseLike<unknown>);
          } catch (err) {
            sneakyErr = err;
          }
        },
      },
      "effect-consumer",
    ),
  );

  expect(typeof directStop).toBe("function");
  expect("then" in (directStop as object)).toBe(false);
  expect(Object.getOwnPropertySymbols(directStop as object)).toEqual([]);
  expect(typeof nestedStop).toBe("function");
  expect("then" in (nestedStop as object)).toBe(false);
  expect(Object.getOwnPropertySymbols(nestedStop as object)).toEqual([]);
  expect(events).toEqual(["watch:up", "proj:up"]);

  (directStop as () => void)();
  (nestedStop as () => void)();
  expect(events).toEqual(["watch:up", "proj:up", "watch:down", "proj:down"]);
  expect(sneakyErr).toBeInstanceOf(SandboxError);
});
