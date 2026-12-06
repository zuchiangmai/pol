import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { type CommentExempt, check, findDisallowedComments, findDisallowedCssComments } from "./check-comments.ts";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function fixture(files: Record<string, string>, exempt: CommentExempt[] = []): string {
  dir = mkdtempSync(join(tmpdir(), "pol-comments-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "scripts/check-comments-exempt.json"), JSON.stringify(exempt, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

describe("findDisallowedComments", () => {
  test("allows public contract JSDoc and compiler directives while rejecting unexported or non-public JSDoc", () => {
    const code = [
      "#!/usr/bin/env node",
      '/// <reference types="node" />',
      "/** Public record contract. */",
      "export interface Entry {",
      "  /** Stable identifier. */",
      "  readonly id: string;",
      "}",
      "/** Build an Entry from raw text. */",
      "export function parseEntry(raw: string): Entry {",
      "  const proto = /^https?:\\/\\/[^/*]+\\/*$/;",
      '  const sample = "// not a comment /* neither */";',
      `  const tpl = \`https://zuzalu.ink/\${raw}/*still-string*\`;`,
      "  // @ts-expect-error intentional invalid probe in test",
      "  const ignored: string = 123;",
      "  // biome-ignore lint/style/noNonNullAssertion: checked length",
      "  const pureVal = /* @__PURE__ */ Object.freeze({ id: proto.source + sample + tpl + ignored! });",
      "  return pureVal;",
      "}",
    ].join("\n");
    expect(findDisallowedComments(code, "entry.ts", new Set(["Entry", "parseEntry"]))).toEqual([]);
    expect(findDisallowedComments(code, "entry.ts", new Set(["Entry"])).map((h) => h.line)).toEqual([8]);
    expect(findDisallowedComments(code, "entry.ts", new Set()).map((h) => h.line)).toEqual([3, 5, 8]);
  });

  test("flags inline // comments, /* */ block comments, private helper JSDoc, and local object JSDoc inside exported classes", () => {
    const code = [
      "// file banner prose",
      "/** Private helper JSDoc is not an exported contract. */",
      "function helper(x: number): number {",
      "  /* workaround timer excuse */",
      `  const s = \`prefix \${/* sneaky comment */ x}\`;`,
      "  return s.length; // trailing excuse",
      "}",
      "export class Box {",
      "  /** Public field contract. */",
      "  readonly value = helper(1);",
      "  run(): number {",
      "    const local: {",
      "      /** Sneaky local type signature inside method body. */",
      "      readonly x: number;",
      "    } = { x: 1 };",
      "    return local.x;",
      "  }",
      "}",
    ].join("\n");
    const hits = findDisallowedComments(code, "bad.ts", new Set(["Box"]));
    expect(hits.map((h) => h.line)).toEqual([1, 2, 4, 5, 6, 13]);
  });
});

describe("public API contract boundary", () => {
  test("allows JSDoc only on SDK exports or cross-package imported contracts and bans internal, app, script, and unconsumed exports", () => {
    const root = fixture({
      "packages/app-kit/package.json": JSON.stringify({
        name: "@pol/app-kit",
        exports: { ".": "./src/index.ts" },
      }),
      "packages/app-kit/src/index.ts": ['export { type PublicOptions, makeThing } from "./public.ts";'].join("\n"),
      "packages/app-kit/src/public.ts": [
        "/** Options for makeThing. */",
        "export interface PublicOptions {",
        "  /** Max retries before failing. */",
        "  readonly retries: number;",
        "}",
        "/** Construct a thing with public options. */",
        "export function makeThing(opts: PublicOptions): number {",
        "  return opts.retries;",
        "}",
        "/** Internal sibling export not re-exported by package.json. */",
        "export const INTERNAL_CAP = 5;",
      ].join("\n"),
      "packages/app-kit/src/internal.ts": [
        "/** Internal helper file never exported by package.json. */",
        "export function helper(): number { return 1; }",
      ].join("\n"),
      "apps/web/package.json": JSON.stringify({
        name: "@pol/web",
        exports: { ".": "./src/config.ts" },
      }),
      "apps/web/src/config.ts": ["/** Restating env var in app config. */", "export const HOST = 'http://127.0.0.1:4100';"].join("\n"),
      "scripts/tool.ts": ["/** Restating script helper. */", "export function runTool(): void {}"].join("\n"),
      "market/events/package.json": JSON.stringify({
        name: "@pol-market/events",
        exports: { ".": "./src/index.ts" },
      }),
      "market/events/src/index.ts": [
        'export type { ConsumedSlotOwner, UnconsumedType } from "./model.ts";',
        "/** Disallowed JSDoc on Cordis plugin wiring export. */",
        'export const name = "events";',
      ].join("\n"),
      "market/events/src/model.ts": [
        "/** Allowed cross-plugin type contract imported by another package. */",
        "export interface ConsumedSlotOwner { readonly sub: string; }",
        "/** Disallowed JSDoc on domain type nobody outside imports. */",
        "export interface UnconsumedType { readonly x: number; }",
      ].join("\n"),
      "market/archive/package.json": JSON.stringify({
        name: "@pol-market/archive",
        exports: { ".": "./src/index.ts" },
      }),
      "market/archive/src/index.ts": [
        'import type { ConsumedSlotOwner } from "@pol-market/events";',
        "export type Tmp = ConsumedSlotOwner;",
      ].join("\n"),
    });

    const problems = check(root, []);
    expect(problems.map((p) => p.split(": no-comments:")[0])).toEqual([
      "apps/web/src/config.ts:1:1",
      "market/events/src/index.ts:2:1",
      "market/events/src/model.ts:3:1",
      "packages/app-kit/src/internal.ts:1:1",
      "packages/app-kit/src/public.ts:10:1",
      "scripts/tool.ts:1:1",
    ]);
  });
});

describe("check comment ratchet", () => {
  test("rejects any disallowed comment in a new unlisted file with Fix instructions", () => {
    const root = fixture({
      "packages/demo/package.json": JSON.stringify({
        name: "@pol/demo",
        exports: { ".": "./src/index.ts" },
      }),
      "packages/demo/src/index.ts": "export function run(): number {\n  // excuse for hack\n  return 1;\n}\n",
    });
    const problems = check(root, []);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("packages/demo/src/index.ts:2:3: no-comments:");
    expect(problems[0]).toContain("Fix:");
  });

  test("enforces monotonic shrinking on ratcheted legacy files", () => {
    const baseline: CommentExempt[] = [{ file: "packages/demo/src/legacy.ts", max: 2 }];
    const cleanPass = fixture(
      {
        "packages/demo/src/legacy.ts": "// legacy 1\n// legacy 2\nexport const x = 1;\n",
      },
      baseline,
    );
    expect(check(cleanPass, baseline)).toEqual([]);
    rmSync(cleanPass, { recursive: true, force: true });

    const exceeded = fixture(
      {
        "packages/demo/src/legacy.ts": "// legacy 1\n// legacy 2\n// added 3\nexport const x = 1;\n",
      },
      baseline,
    );
    expect(check(exceeded, baseline)[0]).toContain("exceed ratcheted max 2");
    rmSync(exceeded, { recursive: true, force: true });

    const shrunkPassesCleanly = fixture({ "packages/demo/src/legacy.ts": "// legacy 1\nexport const x = 1;\n" }, baseline);
    expect(check(shrunkPassesCleanly, baseline)).toEqual([]);
    rmSync(shrunkPassesCleanly, { recursive: true, force: true });

    const raisedMax = fixture(
      {
        "packages/demo/src/legacy.ts": "// 1\n// 2\n// 3\nexport const x = 1;\n",
      },
      [{ file: "packages/demo/src/legacy.ts", max: 3 }],
    );
    expect(check(raisedMax, baseline)).toContain(
      "scripts/check-comments-exempt.json: packages/demo/src/legacy.ts raised max from 2 to 3; the comment ratchet only shrinks",
    );
  });

  test("rejects CSS block comments across workspace stylesheets while allowing biome-ignore directives and CSS strings", () => {
    expect(
      findDisallowedCssComments(
        '.desk {\n  /* biome-ignore lint/suspicious/noDuplicateProperties: fallback */\n  min-height: 100vh;\n  min-height: 100svh;\n  content: "/* not a comment */";\n}\n',
      ),
    ).toEqual([]);

    const root = fixture({
      "market/demo/src/client/demo.css": ".card {\n  /* section banner */\n  color: var(--ink);\n}\n",
    });
    const problems = check(root, []);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("market/demo/src/client/demo.css:2:3: no-comments:");
    expect(problems[0]).toContain("Fix:");
  });
});
