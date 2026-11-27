import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { collectImportedBindings, lineColOf, parseModule, patternBoundNames } from "./ast.ts";
import { fixForProblem, importsOf } from "./check-deps.ts";
import { instantiatesContext } from "./check-entrypoints.ts";
import {
  countAsUnknown,
  countUnsafeCasts,
  exportedValueNames,
  hasDomainWatch,
  isUnitCheckedInTests,
  writesGlobalThis,
} from "./check-explicit.ts";
import { check as checkUi } from "./check-ui.ts";

describe("AST educator gates: evasion resistance and Fix instructions", () => {
  test("tracks aliased imports, line/col offsets, and nested destructuring patterns", () => {
    const src = `import { useEffect as fx, type OnlyType } from "react";\nexport const { a: [b, ...rest], c = 1 } = obj;`;
    const ast = parseModule(src, "demo.tsx");
    const bindings = collectImportedBindings(ast);
    expect(bindings.get("fx")).toEqual({ source: "react", imported: "useEffect", typeOnly: false });
    expect(bindings.get("OnlyType")).toEqual({ source: "react", imported: "OnlyType", typeOnly: true });
    expect(lineColOf(src, src.indexOf("export"))).toEqual({ line: 2, col: 1 });
    const exportDecl = (ast.body as { declaration?: { declarations?: { id: unknown }[] } }[])[1]?.declaration;
    expect(patternBoundNames(exportDecl?.declarations?.[0]?.id)).toEqual(["b", "rest", "c"]);
    expect(exportedValueNames(src, "demo.tsx")).toEqual(["b", "rest", "c"]);
  });

  test("catches aliased useEffect subscriptions and computed DOM queries while ignoring string literals", () => {
    const dir = mkdtempSync(join(tmpdir(), "ast-ui-"));
    try {
      const files: Record<string, string> = {
        "scripts/check-ui-exempt.json": "[]",
        "market/board/src/client/clean.tsx": `export function Clean() { return <p>{"document.querySelector('.fake') useEffect(() => s.subscribe())"}</p>; }`,
        "market/board/src/client/evade.tsx": `
          import { useEffect as runSideEffect } from "react";
          export function Evade({ source }: { source: { subscribe: (fn: () => void) => void } }) {
            runSideEffect(() => {
              source["subscribe"](() => {});
            }, [source]);
            return <div data-node={window.document["querySelector"](".x")?.id} />;
          }
        `,
      };
      for (const [rel, content] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), content);
      }
      const problems = checkUi(dir, []);
      expect(problems).toHaveLength(2);
      expect(problems.every((p) => p.startsWith("market/board/src/client/evade.tsx:") && p.includes("Fix:"))).toBe(true);
      expect(problems.some((p) => p.includes("dom-query"))).toBe(true);
      expect(problems.some((p) => p.includes("self-subscribe"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("catches angle-bracket unsafe casts, Reflect/Object globalThis mutations, computed watch, and aliased checkUnit", () => {
    expect(countAsUnknown("const x = <unknown>value;\nconst s = 'not as unknown';", "a.ts")).toBe(1);
    expect(countUnsafeCasts("const a = <any>x; const b = y as never;", "a.ts")).toEqual({ any: 1, never: 1 });
    expect(writesGlobalThis("Object.assign(globalThis, { leaked: 1 });", "a.ts")).toBe(true);
    expect(writesGlobalThis("const msg = 'globalThis.foo = 1';", "a.ts")).toBe(false);
    expect(hasDomainWatch(`ctx["store"]?.["watch"]({}, () => {});`, "a.ts")).toBe(true);
    expect(hasDomainWatch(`const note = "ctx.store.watch({}, fn)";`, "a.ts")).toBe(false);
    expect(
      isUnitCheckedInTests(
        [
          {
            path: "pkg/test/u.test.ts",
            text: `import { checkUnit as verifyUnit } from "@pol/app-kit";\nimport { boardUnit as makeBoard } from "../src/units.ts";\nverifyUnit(makeBoard(), []);`,
          },
        ],
        "boardUnit",
      ),
    ).toBe(true);
  });

  test("parses multi-line re-exports accurately, ignores fake imports in strings, and attaches Fix guidance", () => {
    const code = `
      const example = 'import { fake } from "not-a-real-dep";';
      export {
        type Alpha,
        type Beta,
      } from "@pol/contract";
      export * as ns from "@pol/app-kit";
    `;
    expect(importsOf(code, "index.ts")).toEqual([
      { specifier: "@pol/contract", code: false },
      { specifier: "@pol/app-kit", code: true },
    ]);
    expect(fixForProblem("@pol/x: undeclared: imports y, which its package.json does not list")).toContain("check-deps.ts --write");
  });

  test("catches aliased new Context() while ignoring string literals", () => {
    expect(instantiatesContext(`import { Context as RootCtx } from "cordis";\nnew RootCtx();`, "a.ts")).toBe(true);
    expect(instantiatesContext(`const doc = "new Context()";`, "a.ts")).toBe(false);
  });
});
