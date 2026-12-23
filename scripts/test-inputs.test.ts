import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { importsOf } from "./check-deps.ts";
import { packageNameOfSpecifier, readRepo, scanModule, TestInputs } from "./test-inputs.ts";

const REPO_ROOT = join(import.meta.dirname, "..");
const SKIP = new Set([".git", "node_modules", "dist", ".worktrees", ".delta", ".claude", ".cache"]);

function inputsOf(files: Readonly<Record<string, string>>, test: string): readonly string[] {
  const root = mkdtempSync(join(tmpdir(), "pol-test-inputs-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return new TestInputs(readRepo(root)).inputsOf(test);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("extracts every import specifier found by Vite parseAst across the entire repository", () => {
  const missing: string[] = [];
  const walk = (rel: string): void => {
    const full = rel === "" ? REPO_ROOT : join(REPO_ROOT, rel);
    for (const name of readdirSync(full)) {
      if (SKIP.has(name)) continue;
      const path = rel === "" ? name : `${rel}/${name}`;
      const st = statSync(join(REPO_ROOT, path));
      if (st.isDirectory()) walk(path);
      else if (/\.(ts|tsx|js|jsx|mjs)$/.test(name) && !name.endsWith(".d.ts")) {
        const text = readFileSync(join(REPO_ROOT, path), "utf8");
        const expected = importsOf(text, path).map((x) => x.specifier);
        const actual = new Set(scanModule(text).specifiers);
        for (const spec of expected) {
          if (!actual.has(spec)) missing.push(`${path}: ${spec}`);
        }
      }
    }
  };
  walk("");
  expect(missing).toEqual([]);
}, 30_000);

it("reads specifiers, computed imports and globs from the text and resolves bare package names", () => {
  const mod = scanModule(
    [
      'import { x } from "@pol/zu/sub?raw";',
      'const y = await import("./y.ts");',
      'const u = new URL("../src/worker.ts", import.meta.url);',
      'const all = import.meta.glob(["./packs/*.json", "./packs/*.ts"], { import: "default" });',
    ].join("\n"),
  );
  expect(mod).toEqual({
    specifiers: ["@pol/zu/sub?raw", "./y.ts", "../src/worker.ts"],
    computed: false,
    globs: ["./packs/*.json", "./packs/*.ts"],
  });
  expect(scanModule("const rx = /[/*]//g; const m = await import(pathOf(rx));").computed).toBe(true);
  expect(scanModule("const m = await import(`./${name}.ts`);").computed).toBe(true);
  expect(scanModule("interface L { import(name: string): Promise<unknown> }").computed).toBe(false);
  expect(packageNameOfSpecifier("@pol/zu/sub?raw")).toBe("@pol/zu");
  expect(packageNameOfSpecifier("node:fs")).toBeUndefined();
  expect(packageNameOfSpecifier("./local.ts")).toBeUndefined();
});

it("binds a test to a package it loads by name in a string, and to the app a helper is asked to build", () => {
  const files = {
    "packages/quota/package.json": JSON.stringify({ name: "@pol/quota", exports: "./src/index.ts" }),
    "packages/quota/src/index.ts": 'export { LIMIT } from "./limit.ts";\n',
    "packages/quota/src/limit.ts": "export const LIMIT = 1;\n",
    "packages/host/package.json": JSON.stringify({ name: "@pol/host" }),
    "packages/host/test/load.test.ts": 'await loader.create({ name: "@pol/quota" });\n',
    "market/clock/package.json": JSON.stringify({ name: "@pol-market/clock" }),
    "market/clock/src/index.ts": "export const CLOCK = 1;\n",
    "market/board/package.json": JSON.stringify({ name: "@pol-market/board" }),
    "market/board/src/index.ts": "export const BOARD = 1;\n",
    "packages/host/test/apps.ts": 'export const APPS = ["clock"];\n',
    "packages/host/test/build.test.ts":
      'import { APPS } from "./apps.ts";\nconst MARKET = join(import.meta.dirname, "../../../market");\nfor (const app of APPS) await buildApp(join(MARKET, app));\n',
  };
  expect(inputsOf(files, "packages/host/test/load.test.ts")).toEqual(
    expect.arrayContaining(["file:packages/quota/src/index.ts", "file:packages/quota/src/limit.ts"]),
  );
  const built = inputsOf(files, "packages/host/test/build.test.ts");
  expect(built).toEqual(expect.arrayContaining(["file:market/clock/src/index.ts", "tree:market/clock"]));
  expect(built.filter((key) => key.includes("board"))).toEqual([]);
});

it("binds a test that hands the whole repository to a check to every file of it", () => {
  const files = { "scripts/all.test.ts": 'check(join(import.meta.dirname, ".."));\n', "docs/a.md": "a\n" };
  expect(inputsOf(files, "scripts/all.test.ts")).toContain("tree:");
});

it("follows a package's exports, patterns too, and binds only its manifest for a name it does not export", () => {
  const files = {
    "packages/kit/package.json": JSON.stringify({ name: "@pol/kit", exports: { ".": "./src/index.ts", "./svc/*": "./src/svc/*.ts" } }),
    "packages/kit/src/index.ts": "export const KIT = 1;\n",
    "packages/kit/src/svc/geo.ts": "export const GEO = 1;\n",
    "packages/kit/src/svc/quota.ts": "export const QUOTA = 1;\n",
    "packages/app/package.json": JSON.stringify({ name: "@pol/app" }),
    "packages/app/test/a.test.ts": 'import { GEO } from "@pol/kit/svc/geo";\n',
    "packages/app/test/b.test.ts": 'const known = ["@pol/kit/virtual"];\n',
  };
  const kit = (test: string): readonly string[] => inputsOf(files, test).filter((key) => key.includes("packages/kit"));
  expect(kit("packages/app/test/a.test.ts")).toEqual(["assets:packages/kit", "file:packages/kit/src/svc/geo.ts"]);
  expect(kit("packages/app/test/b.test.ts")).toEqual(["manifest:packages/kit"]);
});
