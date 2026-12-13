import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Group } from "@cordisjs/group";
import { evaluate, interpolate, isJsExpr, isRawValue, Spec, validateSpecConfig } from "@cordisjs/spec";
import { Context, Service } from "cordis";
import { expect, test } from "vitest";
import { boot, type ModuleTable, type Profile, REQUIRED } from "../src/index.ts";

test("Spec rejects expression wrappers as isolation maps even when configuration is data", () => {
  for (const isolate of [{ __jsExpr: "value" }, { __rawValue: { data: true } }]) {
    expect(validateSpecConfig({ name: "sample", isolate }).map((issue) => issue.path)).toEqual([["isolate"]]);
  }
  expect(validateSpecConfig({ name: "sample", isolate: { data: true, store: "local" } })).toEqual([]);
});

test("spec expression helpers never execute code while preserving RawValue for nested groups", () => {
  expect(isJsExpr({ __jsExpr: "globalThis.__pwned = true" })).toBe(false);
  expect(isJsExpr(null)).toBe(false);
  expect(() => evaluate({}, "1 + 1")).toThrow(/does not evaluate expressions/);

  const nestedChild = [{ id: "child", name: "mod-child", config: { expr: { __jsExpr: "1 + 1" } } }];
  expect(isRawValue({ __rawValue: nestedChild })).toBe(true);
  const out = interpolate(
    {},
    {
      plain: { __jsExpr: "throw new Error('ran')" },
      groupRows: { __rawValue: nestedChild },
    },
    [],
  ) as { plain: { __jsExpr: string }; groupRows: typeof nestedChild };

  expect(out.plain).toEqual({ __jsExpr: "throw new Error('ran')" });
  expect(out.groupRows).toBe(nestedChild);
});

test("compiled vendor kernel and spec/group bundles contain zero static node:* imports", () => {
  const repoRoot = join(import.meta.dirname, "../../..");
  for (const pkg of ["cordis", "cordis-spec", "cordis-group"]) {
    const libDir = join(repoRoot, "vendor", pkg, "lib");
    const jsFiles = readdirSync(libDir).filter((name) => name.endsWith(".js"));
    expect(jsFiles.length).toBeGreaterThan(0);
    for (const file of jsFiles) {
      const code = readFileSync(join(libDir, file), "utf8");
      expect(code, `${pkg}/lib/${file}`).not.toMatch(/from\s+['"]node:/);
      expect(code, `${pkg}/lib/${file}`).not.toMatch(/require\(\s*['"]node:/);
    }
  }
});

test("two browser-mode PolLoader trees resolve isolated ModuleTables without Node builtins", async () => {
  const proc = globalThis.process as { getBuiltinModule?: unknown };
  const saved = proc.getBuiltinModule;
  proc.getBuiltinModule = undefined;
  try {
    const seenA: string[] = [];
    const seenB: string[] = [];
    const makeProfile = (tag: string): Profile => ({
      name: `browser-${tag}`,
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            ...REQUIRED.device.map((id) => ({ op: "insert" as const, row: { id, name: `mod-${id}` } })),
            {
              op: "insert",
              row: {
                id: "isolated-group",
                name: "group",
                group: true,
                config: [{ id: "leaf", name: "mod-leaf" }],
              },
            },
          ],
        },
      ],
    });
    const makeModules = (sink: string[], label: string): ModuleTable => ({
      ...Object.fromEntries(REQUIRED.device.map((id) => [`mod-${id}`, async () => ({ name: id, apply() {} })])),
      "mod-leaf": async () => ({
        name: "leaf",
        apply() {
          sink.push(label);
        },
      }),
    });

    const [treeA, treeB] = await Promise.all([
      boot(makeProfile("a"), [], { modules: makeModules(seenA, "tree-a") }),
      boot(makeProfile("b"), [], { modules: makeModules(seenB, "tree-b") }),
    ]);
    try {
      expect(seenA).toEqual(["tree-a"]);
      expect(seenB).toEqual(["tree-b"]);
      expect(treeA.loader.store.leaf?.innerFiber).toBeDefined();
      expect(treeB.loader.store.leaf?.innerFiber).toBeDefined();
      expect(treeA.ctx[Spec.hostKey] === treeA.loader).toBe(true);
      expect(treeB.ctx[Spec.hostKey] === treeB.loader).toBe(true);
      expect(Group.key).toBe(Symbol.for("cordis.group"));
    } finally {
      await Promise.all([treeA.dispose(), treeB.dispose()]);
    }
  } finally {
    proc.getBuiltinModule = saved;
  }
});

test("Thenable Fiber<T> resolves to service instance on await while keeping fiber handle", async () => {
  class CounterService extends Service {
    count = 42;
    constructor(ctx: Context) {
      super(ctx, "counterTest");
    }
  }
  const ctx = new Context();
  try {
    const fiber = ctx.use(CounterService);
    const instance = await fiber;
    expect(instance).toBeInstanceOf(CounterService);
    expect(instance?.count).toBe(42);
    expect(fiber.uid).not.toBeNull();
    await fiber.dispose();
    expect(fiber.uid).toBeNull();
  } finally {
    await ctx.fiber.dispose();
  }
});
