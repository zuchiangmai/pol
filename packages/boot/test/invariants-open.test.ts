import { Context } from "cordis";
import { describe, expect, it } from "vitest";
import { field, fields } from "../src/config.ts";
import { ConfigError, compose, PolLoader, parseLayer } from "../src/index.ts";
import { facade, SandboxError } from "../src/sandbox/index.ts";

describe("invariants that do not hold yet: each test passes while its counterexample stands and fails once it is fixed", () => {
  it.fails("a layer whose group holds null as a row is refused with ConfigError, as every other malformed row is", () => {
    const layer = parseLayer(
      { source: "s", patches: [{ op: "insert", row: { id: "g", name: "group", group: true, config: [null] } }] },
      "w",
    );
    expect(() => compose([layer])).toThrow(ConfigError);
  });

  it.fails("a patch to one row of a group inserted whole is listed in that row's sources only, not in its sibling's", () => {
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

  it.fails("a tree with a module table refuses a package named constructor, which the table does not hold, with ConfigError", async () => {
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

  it.fails("a config field named constructor that is left out takes its fallback", () => {
    const schema = fields<{ constructor: string }>({ constructor: field.string("kept") } as never);
    expect(schema({})).toEqual({ constructor: "kept" });
  });

  it.fails("a service that is a function reaches an app wrapped, so a Context it returns is refused", async () => {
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
