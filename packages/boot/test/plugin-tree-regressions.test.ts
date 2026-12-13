import { Context } from "cordis";
import { describe, expect, it } from "vitest";
import { field, fields } from "../src/config.ts";
import { ConfigError, compose, PolLoader, parseLayer } from "../src/index.ts";
import { appSurface, facade, guarded, SandboxError } from "../src/sandbox/index.ts";

describe("plugin tree and service regressions", () => {
  it("Harness shortcuts use Cordis reflection, belong to their provider and stay off the app facade", async () => {
    const root = new Context();
    const mount = (value: number) =>
      root.use((ctx) => {
        ctx.provide("meter", { value });
        ctx.mixin("meter", { value: "meterReading" });
        ctx.accessor("doubleReading", { get: () => value * 2 });
      });
    try {
      for (const value of [3, 5]) {
        const provider = mount(value);
        await provider;
        expect(Reflect.get(root, "meterReading")).toBe(value);
        expect(Reflect.get(root, "doubleReading")).toBe(value * 2);
        const view = facade(provider.ctx);
        for (const key of ["mixin", "accessor", "doubleReading", "meterReading"]) {
          expect(key in view).toBe(false);
          expect(() => Reflect.get(view, key)).toThrow(SandboxError);
        }
        await provider.dispose();
        expect("meterReading" in root).toBe(false);
        expect("doubleReading" in root).toBe(false);
      }
    } finally {
      await root.fiber.dispose();
    }
  });

  it("required app services stay bound until the dependent finishes teardown while optional services follow their provider", async () => {
    const root = new Context();
    const provider = root.use((ctx) => {
      ctx.provide("meter", { [appSurface]: ["value"], value: 12 });
      ctx.provide("optionalMeter", { [appSurface]: ["value"], value: 34 });
    });
    await provider;
    const seen: unknown[] = [];
    const app = root.use(
      guarded(
        {
          inject: { required: ["meter"], optional: ["optionalMeter"] },
          apply(ctx: Context) {
            const sample = () => {
              const view = ctx as unknown as { meter?: { value: number }; optionalMeter?: { value: number } };
              seen.push([view.meter?.value, view.optionalMeter?.value]);
            };
            sample();
            ctx.effect(() => sample);
          },
        },
        "meter-reader",
      ),
    );
    try {
      await app;
      await provider.dispose();
      expect(seen).toEqual([
        [12, 34],
        [12, undefined],
      ]);
    } finally {
      await root.fiber.dispose();
    }
  });

  it("a layer whose group holds null as a row is refused with ConfigError, as every other malformed row is", () => {
    const layer = parseLayer(
      { source: "s", patches: [{ op: "insert", row: { id: "g", name: "group", group: true, config: [null] } }] },
      "w",
    );
    expect(() => compose([layer])).toThrow(ConfigError);
  });

  it("a patch to one row of a group inserted whole is listed only in that row's sources", () => {
    const { sources } = compose([
      {
        source: "L1",
        patches: [
          {
            op: "insert",
            row: {
              id: "g",
              name: "group",
              group: true,
              config: [
                { id: "a", name: "mod-a" },
                { id: "b", name: "mod-b" },
              ],
            },
          },
        ],
      },
      { source: "L2", patches: [{ op: "config", id: "a", config: 1 }] },
    ]);
    expect(sources.get("b")).toEqual(["L1"]);
  });

  it("a tree with a module table refuses a package named constructor, which the table does not hold, with ConfigError", async () => {
    const root = new Context();
    await root.use(PolLoader, { modules: {} });
    const loader = root.get("loader") as PolLoader;
    try {
      expect(loader.has("constructor")).toBe(false);
      await expect(loader.import("constructor")).rejects.toThrow(ConfigError);
    } finally {
      await root.fiber.dispose();
    }
  });

  it("a config field named constructor that is left out takes its fallback", () => {
    const schema = fields<{ constructor: string }>({ constructor: field.string("kept") } as never);
    expect(schema({})).toEqual({ constructor: "kept" });
  });

  it("a service that is a function reaches an app wrapped, so a Context it returns is refused", async () => {
    const root = new Context();
    root.provide("callable", () => root);
    let view: Context | undefined;
    await root.plugin({
      name: "app",
      inject: ["callable"],
      apply(ctx: Context) {
        view = facade(ctx);
      },
    });
    try {
      const callable = (view as unknown as { callable: () => unknown }).callable;
      expect(() => callable()).toThrow(SandboxError);
    } finally {
      await root.fiber.dispose();
    }
  });
});
