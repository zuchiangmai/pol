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
  test("allows exported contract JSDoc and compiler directives while ignoring literals and regexes", () => {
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
    expect(findDisallowedComments(code, "entry.ts")).toEqual([]);
  });

  test("flags inline // comments, /* */ block comments, private helper JSDoc, and comments inside template expressions", () => {
    const code = [
      "// file banner prose",
      "/** Private helper JSDoc is not an exported contract. */",
      "function helper(x: number): number {",
      "  /* workaround timer excuse */",
      `  const s = \`prefix \${/* sneaky comment */ x}\`;`,
      "  return s.length; // trailing excuse",
      "}",
      "export const out = helper(1);",
    ].join("\n");
    const hits = findDisallowedComments(code, "bad.ts");
    expect(hits.map((h) => h.line)).toEqual([1, 2, 4, 5, 6]);
  });
});

describe("check comment ratchet", () => {
  test("rejects any disallowed comment in a new unlisted file with Fix instructions", () => {
    const root = fixture({
      "packages/demo/src/index.ts": "export function run(): number {\n  // excuse for hack\n  return 1;\n}\n",
    });
    const problems = check(root, []);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("packages/demo/src/index.ts:2:3: no-comments:");
    expect(problems[0]).toContain("Fix:");
  });

  test("enforces monotonic shrinking on ratcheted legacy files", () => {
    const baseline: CommentExempt[] = [{ file: "packages/demo/src/legacy.ts", max: 2 }];
    const cleanPass = fixture({ "packages/demo/src/legacy.ts": "// legacy 1\n// legacy 2\nexport const x = 1;\n" }, baseline);
    expect(check(cleanPass, baseline)).toEqual([]);
    rmSync(cleanPass, { recursive: true, force: true });

    const exceeded = fixture({ "packages/demo/src/legacy.ts": "// legacy 1\n// legacy 2\n// added 3\nexport const x = 1;\n" }, baseline);
    expect(check(exceeded, baseline)[0]).toContain("exceed ratcheted max 2");
    rmSync(exceeded, { recursive: true, force: true });

    const shrunkPassesCleanly = fixture({ "packages/demo/src/legacy.ts": "// legacy 1\nexport const x = 1;\n" }, baseline);
    expect(check(shrunkPassesCleanly, baseline)).toEqual([]);
    rmSync(shrunkPassesCleanly, { recursive: true, force: true });

    const raisedMax = fixture({ "packages/demo/src/legacy.ts": "// 1\n// 2\n// 3\nexport const x = 1;\n" }, [
      { file: "packages/demo/src/legacy.ts", max: 3 },
    ]);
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
