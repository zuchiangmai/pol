import { interpolate } from "@cordisjs/spec";
import { Context, createVolatile, deepEqual, type Fiber, FiberState, isVolatile, updateVolatile, type Volatile } from "cordis";
import { afterEach, describe, expect, test } from "vitest";
import { field, fields } from "../src/config.ts";
import { grantOf } from "../src/grant.ts";
import { type App, boot, type ModuleTable, type Patch, PolLoader, type Profile, REQUIRED } from "../src/index.ts";

const bootedApps: App[] = [];
const roots: Context[] = [];

function createRoot(): Context {
  const ctx = new Context();
  roots.push(ctx);
  return ctx;
}

async function bootTestApp(extraModules: ModuleTable, extraPatches: readonly Patch[]): Promise<App> {
  const profile: Profile = {
    name: "cordis-audit-spec",
    kind: "device",
    layers: [
      {
        source: "base",
        patches: [...REQUIRED.device.map((id) => ({ op: "insert" as const, row: { id, name: `mod-${id}` } })), ...extraPatches],
      },
    ],
  };
  const modules: ModuleTable = {
    ...Object.fromEntries(REQUIRED.device.map((id) => [`mod-${id}`, async () => ({ name: id, apply() {} })])),
    ...extraModules,
  };
  const app = await boot(profile, [], { modules });
  bootedApps.push(app);
  return app;
}

afterEach(async () => {
  while (bootedApps.length > 0) {
    await bootedApps.pop()?.dispose();
  }
  while (roots.length > 0) {
    await roots.pop()?.fiber.dispose();
  }
});

describe("Cordis Spec, volatile protocol, and interpolate regressions", () => {
  test("preserves target.rawConfig when volatile validation fails so subsequent dependency reload stays ACTIVE", async () => {
    const DemoSchema = fields<{ title: Volatile<string>; count: Volatile<number>; fixed: string }>({
      title: field.volatile(field.string("clean")),
      count: field.volatile(field.integer(0, 100, 10)),
      fixed: field.string("stable"),
    });

    const ctx = createRoot();
    let depProvider = ctx.use((owner) => {
      owner.provide("hotDep", { gen: 1 });
    });
    await depProvider;

    const modules: ModuleTable = {
      "mod-vol": async () => ({
        name: "vol",
        inject: ["hotDep"],
        Config: DemoSchema,
        apply() {},
      }),
    };
    await ctx.use(PolLoader, { modules });
    const initialRaw = { title: "clean", count: 10, fixed: "stable" };
    await ctx.loader.create({ id: "vol", name: "mod-vol", config: initialRaw });

    const innerBefore = ctx.loader.resolve("vol").innerFiber as Fiber;
    expect(innerBefore.state).toBe(FiberState.ACTIVE);
    expect(innerBefore.rawConfig).toEqual(initialRaw);

    await ctx.loader.update("vol", {
      config: { title: "POISONED", count: -999, fixed: "stable" },
    });
    expect(innerBefore.rawConfig).toEqual(initialRaw);

    await depProvider.dispose();
    depProvider = ctx.use((owner) => {
      owner.provide("hotDep", { gen: 2 });
    });
    await depProvider;

    await ctx.loader.resolve("vol").settle();
    expect(ctx.loader.resolve("vol").innerFiber?.state).toBe(FiberState.ACTIVE);
    expect(ctx.loader.resolve("vol").innerFiber?.rawConfig).toEqual(initialRaw);
  });

  test("applies a retried identical configuration after a transient internal/update rejection", async () => {
    let rejectFirstAttempt = true;
    const ctx = createRoot();
    const modules: ModuleTable = {
      "mod-flaky": async () => ({
        name: "flaky",
        apply(owner: Context) {
          owner.on("internal/update", () => {
            if (rejectFirstAttempt) {
              rejectFirstAttempt = false;
              throw new Error("transient lock contention");
            }
          });
        },
      }),
    };
    await ctx.use(PolLoader, { modules });
    await ctx.loader.create({ id: "flaky", name: "mod-flaky", config: { port: 8080 } });

    const entry = ctx.loader.resolve("flaky");
    expect(entry.innerFiber?.effectiveConfig).toEqual({ port: 8080 });

    await ctx.loader.update("flaky", { config: { port: 9090 } });
    await expect(entry.settle()).rejects.toThrow("transient lock contention");
    expect(entry.innerFiber?.effectiveConfig).toEqual({ port: 8080 });

    await ctx.loader.update("flaky", { config: { port: 9090 } });
    await entry.settle();
    expect(entry.innerFiber?.effectiveConfig).toEqual({ port: 9090 });
  });

  test("rejects spoofed volatile symbols in isVolatile, deepEqual, and updateVolatile, and commits multi-volatile updates atomically", async () => {
    const writeSym = Symbol.for("cosmokit.volatile.write");
    const spoofA = { [writeSym]: 1, role: "guest", allowAdmin: false };
    const spoofB = { [writeSym]: 1, role: "superadmin", allowAdmin: true };
    const spoofWithFn = { [writeSym]: () => {}, get: () => "forged" };

    expect(isVolatile(spoofA)).toBe(false);
    expect(isVolatile(spoofWithFn)).toBe(false);
    expect(deepEqual(spoofA, spoofB, true)).toBe(false);
    expect(deepEqual(spoofWithFn, createVolatile("real"), true)).toBe(false);
    expect(() => updateVolatile(createVolatile("real"), spoofWithFn as unknown as Volatile<string>)).toThrow(TypeError);
    expect(() => updateVolatile(spoofWithFn as unknown as Volatile<string>, createVolatile("real"))).toThrow(TypeError);

    let failSecondRead = false;
    type PairCfg = { first: Volatile<string>; second: Volatile<string> };
    const mountedConfigs: PairCfg[] = [];
    const volatileEvents: string[][][] = [];

    const CustomVolatileSchema = {
      [Symbol.for("pol.config.meta")]: {
        kind: "object",
        hasVolatile: true,
        fields: {
          first: { kind: "volatile", hasVolatile: true },
          second: { kind: "volatile", hasVolatile: true },
        },
        defaultValue: {},
      },
      "~standard": {
        version: 1 as const,
        vendor: "custom",
        validate(raw: unknown) {
          const obj = (raw ?? {}) as { first?: string; second?: string };
          if (!failSecondRead) {
            return {
              value: {
                first: createVolatile(obj.first ?? "init-1"),
                second: createVolatile(obj.second ?? "init-2"),
              },
            };
          }
          let reads = 0;
          const validSecond = createVolatile(obj.second ?? "init-2");
          const candidate: Record<string, unknown> = {
            first: createVolatile(obj.first ?? "init-1"),
          };
          Object.defineProperty(candidate, "second", {
            enumerable: true,
            get() {
              reads += 1;
              if (reads === 1) return validSecond;
              throw new TypeError("corrupt second volatile read");
            },
          });
          return { value: candidate };
        },
      },
    };

    const app = await bootTestApp(
      {
        "mod-pair": async () => ({
          name: "pair",
          Config: CustomVolatileSchema,
          apply(owner: Context, cfg: PairCfg) {
            mountedConfigs.push(cfg);
            owner.on("loader/volatile-update", (paths) => volatileEvents.push(paths));
          },
        }),
      },
      [{ op: "insert", row: { id: "pair", name: "mod-pair", config: { first: "clean-1", second: "clean-2" } } }],
    );

    const liveCfg = mountedConfigs[0];
    expect(liveCfg?.first.get()).toBe("clean-1");
    expect(liveCfg?.second.get()).toBe("clean-2");

    failSecondRead = true;
    await expect(app.loader.update("pair", { config: { first: "LEAKED_PARTIAL_MUTATION", second: "broken-2" } })).rejects.toThrow(
      TypeError,
    );

    expect(liveCfg?.first.get()).toBe("clean-1");
    expect(liveCfg?.second.get()).toBe("clean-2");
    expect(volatileEvents).toEqual([]);
    expect(app.loader.resolve("pair").innerFiber?.rawConfig).toEqual({ first: "clean-1", second: "clean-2" });
  });

  test("distinguishes explicit null or undefined keys from absent keys in strict deepEqual, inject, and intercept", async () => {
    expect(deepEqual({ key: undefined }, {}, true)).toBe(false);
    expect(deepEqual({}, { key: undefined }, true)).toBe(false);
    expect(deepEqual({ key: null }, {}, true)).toBe(false);
    expect(deepEqual({ key: undefined }, { key: undefined }, true)).toBe(true);

    const ctx = createRoot();
    let seenGrant: unknown = "uninitialized";
    const modules: ModuleTable = {
      "mod-target": async () => ({
        name: "target",
        apply(owner: Context) {
          seenGrant = grantOf(owner, "keys");
        },
      }),
    };

    ctx[Context.intercept].keys = { types: ["secret.record"] };
    await ctx.use(PolLoader, { modules });

    await ctx.loader.create({
      id: "target",
      name: "mod-target",
      inject: {},
      intercept: {},
    });
    const entry = ctx.loader.resolve("target");
    expect(entry.innerFiber?.state).toBe(FiberState.ACTIVE);
    expect(seenGrant).toEqual({ types: ["secret.record"] });

    await ctx.loader.update("target", { intercept: { keys: null } });
    await ctx.loader.update("target", { config: { forceRemount: 1 } });
    expect(seenGrant).toBeNull();

    await ctx.loader.update("target", { inject: { missingSvc: null } });
    expect(entry.innerFiber?.state).not.toBe(FiberState.ACTIVE);
  });

  test("preserves non-plain built-ins and terminates without stack overflow on cyclic objects in interpolate()", () => {
    const bytes = new Uint8Array([0xde, 0xad]);
    const date = new Date("2026-01-01T00:00:00Z");
    const url = new URL("https://example.com/path");
    const pattern = /^zuzalu$/i;

    const result = interpolate({}, { bytes, date, url, pattern }) as {
      bytes: unknown;
      date: unknown;
      url: unknown;
      pattern: unknown;
    };
    expect(result.bytes).toBe(bytes);
    expect(result.bytes).toBeInstanceOf(Uint8Array);
    expect(result.date).toBe(date);
    expect(result.date).toBeInstanceOf(Date);
    expect(result.url).toBe(url);
    expect(result.url).toBeInstanceOf(URL);
    expect(result.pattern).toBe(pattern);
    expect(result.pattern).toBeInstanceOf(RegExp);

    const cyclicObj: Record<string, unknown> = { a: 1 };
    cyclicObj.self = cyclicObj;
    const interpolatedObj = interpolate({}, cyclicObj) as Record<string, unknown>;
    expect(interpolatedObj.a).toBe(1);
    expect(interpolatedObj.self).toBe(interpolatedObj);

    const cyclicArr: unknown[] = [1];
    cyclicArr.push(cyclicArr);
    const interpolatedArr = interpolate({}, cyclicArr) as unknown[];
    expect(interpolatedArr[0]).toBe(1);
    expect(interpolatedArr[1]).toBe(interpolatedArr);
  });
});
