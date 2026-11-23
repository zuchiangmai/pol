// check:deps (check-deps.ts) on a made-up repository: an import its
// package.json does not list fails, and --write lists it; an npm package
// listed and not imported fails, and --write takes it out, while a workspace
// package listed and not imported does not count; packages that import each
// other fail; listed, they pass; an entry that breaks nothing any more fails,
// and so does one main's list does not have; a package imports only what
// its kind may.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { check, type Exempt, importsOf, kindBreak, packageOf } from "./check-deps.ts";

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
    "packages/ui-kit/package.json": manifest("@pol/ui-kit", { dependencies: { "@pol/app-kit": "*", react: "19.3.0" } }),
    "packages/ui-kit/src/index.ts": `import { b } from "@pol/app-kit";\nimport React from "react";\nexport const a = b + React;`,
    "packages/app-kit/package.json": manifest("@pol/app-kit"),
    "packages/app-kit/src/index.ts": "export const b = 1;",
  });
  expect(check(r, [])).toEqual([]);
});

test("an import the manifest does not list fails; --write lists it, a workspace package as *, an npm one at another manifest's version", () => {
  const r = repo({
    "packages/ui-kit/package.json": manifest("@pol/ui-kit"),
    "packages/ui-kit/src/index.ts": `import type { B } from "@pol/app-kit";\nimport { x } from "lib/sub";\nexport const a: B = x;`,
    "packages/app-kit/package.json": manifest("@pol/app-kit", { dependencies: { lib: "2.0.0" } }),
    "packages/app-kit/src/index.ts": `import { x } from "lib";\nexport type B = typeof x;`,
  });
  expect(check(r, [])).toEqual([
    "@pol/ui-kit: undeclared: imports @pol/app-kit, which its package.json does not list",
    "@pol/ui-kit: undeclared: imports lib, which its package.json does not list",
  ]);
  expect(check(r, [], true)).toEqual([]);
  expect(JSON.parse(readFileSync(join(r, "packages/ui-kit/package.json"), "utf8")).dependencies).toEqual({
    "@pol/app-kit": "*",
    lib: "2.0.0",
  });
});

test("a workshop app's imports are listed in its devDependencies", () => {
  const r = repo({
    "market/board/package.json": manifest("@pol-market/board"),
    "market/board/src/index.ts": `import { cell } from "@pol/app-kit";\nexport const c = cell;`,
    "packages/app-kit/package.json": manifest("@pol/app-kit"),
    "packages/app-kit/src/index.ts": "export const cell = 1;",
  });
  expect(check(r, [], true)).toEqual([]);
  expect(JSON.parse(readFileSync(join(r, "market/board/package.json"), "utf8")).devDependencies).toEqual({ "@pol/app-kit": "*" });
});

test("an npm package listed and not imported fails, and --write takes it out; a workspace package listed and not imported does not count", () => {
  const files = {
    "packages/ui-kit/package.json": manifest("@pol/ui-kit", { dependencies: { "@pol/app-kit": "*", left: "1.0.0", kept: "1.0.0" } }),
    "packages/ui-kit/src/index.ts": "export const a = 1;",
    "packages/app-kit/package.json": manifest("@pol/app-kit"),
    "packages/app-kit/src/index.ts": "export const b = 1;",
  };
  const keptEntry: Exempt = { from: "@pol/ui-kit", to: "kept", rule: "unused", why: "another package imports it without listing it" };
  expect(check(repo(files, [keptEntry]), [keptEntry])).toEqual([
    "@pol/ui-kit: unused: lists left in dependencies, which its code does not import",
  ]);
  expect(check(root, [keptEntry], true)).toEqual([]);
  expect(JSON.parse(readFileSync(join(root, "packages/ui-kit/package.json"), "utf8")).dependencies).toEqual({
    "@pol/app-kit": "*",
    kept: "1.0.0",
  });
});

test("packages that import each other fail, each import of the cycle named; listed, they pass", () => {
  const files = {
    "packages/ui-kit/package.json": manifest("@pol/ui-kit", { dependencies: { "@pol/app-kit": "*" } }),
    "packages/ui-kit/src/index.ts": `import { b } from "@pol/app-kit";\nexport const a = b;`,
    "packages/app-kit/package.json": manifest("@pol/app-kit", { dependencies: { "@pol/ui-kit": "*" } }),
    "packages/app-kit/src/index.ts": `import type { a } from "@pol/ui-kit";\nexport const b = 1 as typeof a;`,
  };
  expect(check(repo(files), [])).toEqual([
    "@pol/app-kit: cycle: imports @pol/ui-kit, which imports it back, directly or around",
    "@pol/ui-kit: cycle: imports @pol/app-kit, which imports it back, directly or around",
  ]);
  const listed: Exempt[] = [
    { from: "@pol/ui-kit", to: "@pol/app-kit", rule: "cycle", why: "for now" },
    { from: "@pol/app-kit", to: "@pol/ui-kit", rule: "cycle", why: "for now" },
  ];
  expect(check(repo(files, listed), listed)).toEqual([]);
});

test("an entry that breaks nothing any more fails, and so does one main's list does not have", () => {
  const entry: Exempt = { from: "@pol/ui-kit", to: "@pol/app-kit", rule: "cycle", why: "for now" };
  const files = { "packages/ui-kit/package.json": manifest("@pol/ui-kit"), "packages/ui-kit/src/index.ts": "export const a = 1;" };
  expect(check(repo(files, [entry]), [entry])).toEqual([
    "scripts/check-deps-exempt.json: @pol/ui-kit → @pol/app-kit (cycle) breaks it no more: take the entry out",
  ]);
  expect(check(repo(files, [entry]), [])).toEqual([
    "scripts/check-deps-exempt.json: @pol/ui-kit → @pol/app-kit (cycle) breaks it no more: take the entry out",
    "scripts/check-deps-exempt.json: @pol/ui-kit → @pol/app-kit (cycle) is not in origin/main's list; the list only shrinks",
  ]);
});

test("imports are read with whether they bring code, and named by package", () => {
  expect(
    importsOf(
      [
        `import type { A } from "@pol/ui-kit";`,
        `import { type B, type C } from "@pol/b/sub";`,
        `import { d, type E } from "d";`,
        `export { f } from "./f.ts";`,
        `import "./x.css";`,
        `const g = await import("g");`,
      ].join("\n"),
    ),
  ).toEqual([
    { specifier: "@pol/ui-kit", code: false },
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

test("a package imports what its kind may: code of the base and the kits only; of a plugin its types; the base and the kits nothing of a plugin; framework nothing of a domain", () => {
  expect(kindBreak("domain", "kit", true)).toBeUndefined();
  expect(kindBreak("domain", "framework", false)).toBeUndefined();
  expect(kindBreak("domain", "framework", true)).toMatch(/takes code of a framework plugin/);
  expect(kindBreak("domain", "domain", true)).toMatch(/takes code of a domain plugin/);
  expect(kindBreak("kit", "framework", false)).toMatch(/is a kit/);
  expect(kindBreak("base", "kit", true)).toMatch(/is the base/);
  expect(kindBreak("framework", "domain", false)).toMatch(/knows no domain/);
  expect(kindBreak("compose", "domain", true)).toBeUndefined();
});

test("a package no kind names fails, and so does an import its kind may not make; a style sheet of a plugin is no import of its code", () => {
  const r = repo({
    "packages/thing/package.json": manifest("@pol/thing"),
    "packages/thing/src/index.ts": "export const t = 1;",
    "packages/ui-desk/package.json": manifest("@pol/ui-desk", { dependencies: { "@pol/device": "*", "@pol/ui-theme": "*" } }),
    "packages/ui-desk/src/index.ts": `import { v } from "@pol/device";\nimport "@pol/ui-theme/tokens.css";\nexport const d = v;`,
    "packages/device/package.json": manifest("@pol/device"),
    "packages/device/src/index.ts": "export const v = 1;",
    "packages/ui-theme/package.json": manifest("@pol/ui-theme"),
    "packages/ui-theme/src/index.ts": "export const name = 'ui-theme';",
  });
  expect(check(r, [])).toEqual([
    "@pol/thing: kind: is of no kind: name its kind in KINDS (scripts/check-deps.ts)",
    expect.stringMatching(/^@pol\/ui-desk: kind: takes code of a framework plugin.*\(@pol\/device\)$/),
  ]);
});
