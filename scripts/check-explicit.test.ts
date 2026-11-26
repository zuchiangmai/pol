import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  check,
  countAsUnknown,
  type ExplicitExempt,
  exportedUnitNames,
  exportedValueNames,
  hasDomainWatch,
  mixesPluginExportShape,
  writesGlobalThis,
} from "./check-explicit.ts";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function fixture(files: Record<string, string>, exempt: ExplicitExempt[] = []): string {
  dir = mkdtempSync(join(tmpdir(), "pol-explicit-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "scripts/check-explicit-exempt.json"), JSON.stringify(exempt, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

describe("explicitness matchers", () => {
  test("counts as unknown outside line comments", () => {
    expect(countAsUnknown("const x = a as unknown as B;\n// as unknown comment\nconst y = c as unknown;")).toBe(2);
  });

  test("detects domain store.watch and store/* listeners", () => {
    expect(hasDomainWatch("ctx.store.watch({}, reload);")).toBe(true);
    expect(hasDomainWatch("store?.watch({ type: 'a/b' }, fn);")).toBe(true);
    expect(hasDomainWatch('ctx.on("store/batch", fn);')).toBe(true);
    expect(hasDomainWatch("ctx.projections.register(unit);")).toBe(false);
  });

  test("detects mixed default and named apply exports", () => {
    expect(mixesPluginExportShape("export default class S {}\nexport function apply() {}")).toBe(true);
    expect(mixesPluginExportShape("export const name = 'a';\nexport function apply() {}")).toBe(false);
    expect(mixesPluginExportShape("export default class S {}")).toBe(false);
  });

  test("detects globalThis writes but ignores reads", () => {
    expect(writesGlobalThis("globalThis.foo = 1;")).toBe(true);
    expect(writesGlobalThis("globalThis['bar'] = {};")).toBe(true);
    expect(writesGlobalThis("const d = globalThis.document; if (globalThis.x === 1) {}")).toBe(false);
  });

  test("extracts runtime value export names while ignoring export type", () => {
    const code = `
      export type { Foo } from "./model.ts";
      export { type Bar, types } from "./types.ts";
      export const { name, inject, grants, apply } = defineApp({});
      export function leakHelper() {}
    `;
    expect(exportedValueNames(code).sort()).toEqual(["apply", "grants", "inject", "leakHelper", "name", "types"]);
  });

  test("extracts exported Unit names", () => {
    const code = `
      export function demoUnit(city: string): Unit<Map<string, number>, number[]> { return null!; }
      export const fixedUnit: Unit<number, number> = null!;
    `;
    expect(exportedUnitNames(code)).toEqual(["demoUnit", "fixedUnit"]);
  });
});

describe("check ratchet and plugin gates", () => {
  test("rejects unlisted domain-watch, mixed export shape, and growing as-unknown", () => {
    const root = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/index.ts": `
          export default class Bad {}
          export function apply(ctx: any) {
            ctx.store.watch({}, () => {});
            return ctx as unknown as number;
          }
        `,
      },
      [],
    );
    const problems = check(root, []);
    expect(problems.some((p) => p.includes("plugin-export-shape"))).toBe(true);
    expect(problems.some((p) => p.includes("entry-exports"))).toBe(true);
    expect(problems.some((p) => p.includes("domain-watch"))).toBe(true);
    expect(problems.some((p) => p.includes("as-unknown"))).toBe(true);
  });

  test("enforces entry-exports whitelist on market/src/index.ts and src/client/index.ts", () => {
    const root = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/index.ts": `
          export const name = "demo";
          export const Records = {};
          export function apply() {}
        `,
        "market/demo/src/client/index.ts": `
          export const inject = ["slots"];
          export function internalHelper() {}
          export function apply() {}
        `,
      },
      [],
    );
    const problems = check(root, []);
    expect(problems.some((p) => p.includes("market/demo/src/index.ts: entry-exports") && p.includes("Records"))).toBe(true);
    expect(problems.some((p) => p.includes("market/demo/src/client/index.ts: entry-exports") && p.includes("internalHelper"))).toBe(true);
  });

  test("enforces unit-tested checkUnit coverage for exported and inline Units", () => {
    const rootUntested = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/units.ts": `export function demoUnit(): Unit<number, number> { return null!; }`,
        "market/demo/test/demo.test.ts": `test("no checkUnit here", () => {});`,
      },
      [],
    );
    expect(check(rootUntested, []).some((p) => p.includes('unit-tested: exported Unit "demoUnit"'))).toBe(true);

    const rootTested = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/units.ts": `export function demoUnit(): Unit<number, number> { return null!; }`,
        "market/demo/test/demo.test.ts": `import { demoUnit } from "../src/units.ts"; checkUnit(demoUnit(), []);`,
      },
      [],
    );
    expect(check(rootTested, []).filter((p) => p.includes("unit-tested"))).toEqual([]);
  });

  test("requires tightening when as-unknown count drops and rejects raising max above origin/main", () => {
    const before: ExplicitExempt[] = [{ file: "market/demo/src/index.ts", rule: "as-unknown", max: 2, why: "legacy" }];
    const rootLoose = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/index.ts": "export const apply = () => (1 as unknown);",
      },
      before,
    );
    expect(check(rootLoose, before).some((p) => p.includes("tighten max"))).toBe(true);

    const rootRaised = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/index.ts": "export const apply = () => [1 as unknown, 2 as unknown, 3 as unknown];",
      },
      [{ file: "market/demo/src/index.ts", rule: "as-unknown", max: 3, why: "legacy" }],
    );
    expect(check(rootRaised, before).some((p) => p.includes("ratchet only shrinks"))).toBe(true);
  });

  test("enforces standing doc size budgets", () => {
    const root = fixture(
      {
        "ARCHITECTURE.md": `${"x".repeat(17_000)}\n`,
        "docs/插件开发指南.md": `${"x".repeat(17_000)}\n`,
      },
      [],
    );
    const problems = check(root, []);
    expect(problems.some((p) => p.startsWith("ARCHITECTURE.md: doc-budget"))).toBe(true);
    expect(problems.some((p) => p.startsWith("docs/插件开发指南.md: doc-budget"))).toBe(true);
  });
});
