// check:deps (check-deps.ts) on a made-up repository: an import its
// package.json does not list fails, and --write lists it; an npm package
// listed and not imported fails, and --write takes it out, while a workspace
// package listed and not imported does not count; packages that import each
// other fail; listed, they pass; an entry that breaks nothing any more fails,
// and so does one main's list does not have.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { check, type Exempt, importsOf, packageOf } from "./check-deps.ts";

let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

function repo(files: Record<string, string>, exempt: Exempt[] = []): string {
  root = mkdtempSync(join(tmpdir(), "check-deps-"));
  for (const [path, text] of Object.entries({ ...files, "scripts/check-deps-exempt.json": JSON.stringify(exempt) })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const manifest = (name: string, sections: Record<string, Record<string, string>> = {}): string => JSON.stringify({ name, ...sections });

test("a package whose manifest lists what its code imports passes", () => {
  const r = repo({
    "packages/a/package.json": manifest("@pol/a", { dependencies: { "@pol/b": "*", react: "19.3.0" } }),
    "packages/a/src/index.ts": `import { b } from "@pol/b";\nimport React from "react";\nexport const a = b + React;`,
    "packages/b/package.json": manifest("@pol/b"),
    "packages/b/src/index.ts": "export const b = 1;",
  });
  expect(check(r, [])).toEqual([]);
});

test("an import the manifest does not list fails; --write lists it, a workspace package as *, an npm one at another manifest's version", () => {
  const r = repo({
    "packages/a/package.json": manifest("@pol/a"),
    "packages/a/src/index.ts": `import type { B } from "@pol/b";\nimport { x } from "lib/sub";\nexport const a: B = x;`,
    "packages/b/package.json": manifest("@pol/b", { dependencies: { lib: "2.0.0" } }),
    "packages/b/src/index.ts": `import { x } from "lib";\nexport type B = typeof x;`,
  });
  expect(check(r, [])).toEqual([
    "@pol/a: undeclared: imports @pol/b, which its package.json does not list",
    "@pol/a: undeclared: imports lib, which its package.json does not list",
  ]);
  expect(check(r, [], true)).toEqual([]);
  expect(JSON.parse(readFileSync(join(r, "packages/a/package.json"), "utf8")).dependencies).toEqual({ "@pol/b": "*", lib: "2.0.0" });
});

test("a workshop app's imports are listed in its devDependencies", () => {
  const r = repo({
    "market/board/package.json": manifest("@pol-market/board"),
    "market/board/src/index.ts": `import { cell } from "@pol/kit";\nexport const c = cell;`,
    "packages/kit/package.json": manifest("@pol/kit"),
    "packages/kit/src/index.ts": "export const cell = 1;",
  });
  expect(check(r, [], true)).toEqual([]);
  expect(JSON.parse(readFileSync(join(r, "market/board/package.json"), "utf8")).devDependencies).toEqual({ "@pol/kit": "*" });
});

test("an npm package listed and not imported fails, and --write takes it out; a workspace package listed and not imported does not count", () => {
  const files = {
    "packages/a/package.json": manifest("@pol/a", { dependencies: { "@pol/b": "*", left: "1.0.0", kept: "1.0.0" } }),
    "packages/a/src/index.ts": "export const a = 1;",
    "packages/b/package.json": manifest("@pol/b"),
    "packages/b/src/index.ts": "export const b = 1;",
  };
  const keptEntry: Exempt = { from: "@pol/a", to: "kept", rule: "unused", why: "another package imports it without listing it" };
  expect(check(repo(files, [keptEntry]), [keptEntry])).toEqual([
    "@pol/a: unused: lists left in dependencies, which its code does not import",
  ]);
  expect(check(root, [keptEntry], true)).toEqual([]);
  expect(JSON.parse(readFileSync(join(root, "packages/a/package.json"), "utf8")).dependencies).toEqual({ "@pol/b": "*", kept: "1.0.0" });
});

test("packages that import each other fail, each import of the cycle named; listed, they pass", () => {
  const files = {
    "packages/a/package.json": manifest("@pol/a", { dependencies: { "@pol/b": "*" } }),
    "packages/a/src/index.ts": `import { b } from "@pol/b";\nexport const a = b;`,
    "packages/b/package.json": manifest("@pol/b", { dependencies: { "@pol/a": "*" } }),
    "packages/b/src/index.ts": `import type { a } from "@pol/a";\nexport const b = 1 as typeof a;`,
  };
  expect(check(repo(files), [])).toEqual([
    "@pol/a: cycle: imports @pol/b, which imports it back, directly or around",
    "@pol/b: cycle: imports @pol/a, which imports it back, directly or around",
  ]);
  const listed: Exempt[] = [
    { from: "@pol/a", to: "@pol/b", rule: "cycle", why: "for now" },
    { from: "@pol/b", to: "@pol/a", rule: "cycle", why: "for now" },
  ];
  expect(check(repo(files, listed), listed)).toEqual([]);
});

test("an entry that breaks nothing any more fails, and so does one main's list does not have", () => {
  const entry: Exempt = { from: "@pol/a", to: "@pol/b", rule: "cycle", why: "for now" };
  const files = { "packages/a/package.json": manifest("@pol/a"), "packages/a/src/index.ts": "export const a = 1;" };
  expect(check(repo(files, [entry]), [entry])).toEqual([
    "scripts/check-deps-exempt.json: @pol/a → @pol/b (cycle) breaks it no more: take the entry out",
  ]);
  expect(check(repo(files, [entry]), [])).toEqual([
    "scripts/check-deps-exempt.json: @pol/a → @pol/b (cycle) breaks it no more: take the entry out",
    "scripts/check-deps-exempt.json: @pol/a → @pol/b (cycle) is not in origin/main's list; the list only shrinks",
  ]);
});

test("imports are read with whether they bring code, and named by package", () => {
  expect(
    importsOf(
      [
        `import type { A } from "@pol/a";`,
        `import { type B, type C } from "@pol/b/sub";`,
        `import { d, type E } from "d";`,
        `export { f } from "./f.ts";`,
        `import "./x.css";`,
        `const g = await import("g");`,
      ].join("\n"),
    ),
  ).toEqual([
    { specifier: "@pol/a", code: false },
    { specifier: "@pol/b/sub", code: false },
    { specifier: "d", code: true },
    { specifier: "./f.ts", code: true },
    { specifier: "./x.css", code: true },
    { specifier: "g", code: true },
  ]);
  expect([
    packageOf("@pol/b/sub"),
    packageOf("pdfjs-dist/build/pdf.worker.mjs?url"),
    packageOf("./f.ts"),
    packageOf("node:fs"),
    packageOf("fs"),
  ]).toEqual(["@pol/b", "pdfjs-dist", undefined, undefined, undefined]);
});
