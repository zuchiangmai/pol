import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { hashId } from "../packages/locale/src/locale/i18n.ts";
import { type AstNode, parseModule, staticStringValue, walkAst } from "./ast.ts";
import { importsOf } from "./check-deps.ts";
import { packageNameOfSpecifier, type Repo, readRepo, scanModule, TestInputs } from "./test-inputs.ts";
import { Sentences } from "./test-words.ts";
import { saidIn } from "./words-calls.ts";

const REPO_ROOT = join(import.meta.dirname, "..");
const L10N = "packages/locale/src/locale/l10n/";
const SKIP = new Set([".git", "node_modules", "dist", ".worktrees", ".delta", ".claude", ".cache"]);

type Files = Readonly<Record<string, string>>;

function repoOf(files: Files): Repo {
  return { files: new Map(Object.entries(files)), sorted: Object.keys(files).sort(), text: (path) => files[path] ?? "" };
}

const inputsOf = (files: Files, test: string): readonly string[] => new TestInputs(repoOf(files)).inputsOf(test);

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

it("finds every sentence of the tables that the syntax trees of the repository hold", () => {
  const repo = readRepo(REPO_ROOT);
  const paths = repo.sorted.filter((path) => path.startsWith(L10N) && path.endsWith(".json"));
  const table = Object.fromEntries(
    paths.flatMap((path) => {
      const words = JSON.parse(repo.text(path)) as Record<string, unknown>;
      return path.includes("/hans/") ? Object.entries(words) : Object.values(words).flatMap((domain) => Object.entries(domain as object));
    }),
  );
  const code = repo.sorted.filter((path) => /\.[cm]?[jt]sx?$/.test(path) && !path.endsWith(".d.ts") && !path.startsWith(L10N));
  const words = new Sentences(
    new Map([["all", { all: table }]]),
    code.map((path) => repo.text(path)),
  );
  const missing: string[] = [];
  let found = 0;
  for (const path of code) {
    const text = repo.text(path);
    const said = words.saidIn(text);
    const check = (source: string, context?: string): void => {
      const id = hashId(source, context);
      if (!Object.hasOwn(table, id)) return;
      found++;
      if (!said.has(id)) missing.push(`${path}: ${source}`);
    };
    const ast = parseModule(text, path);
    walkAst(ast, (node) => {
      const value = staticStringValue(node);
      if (value !== undefined) check(value);
      if (node.type !== "CallExpression") return;
      const [first, second] = node.arguments as readonly AstNode[];
      const source = staticStringValue(first);
      const fields = second?.type === "ObjectExpression" ? (second.properties as readonly AstNode[]) : [];
      for (const field of fields) {
        const key = field.key as AstNode | undefined;
        const name = key?.type === "Identifier" ? key.name : staticStringValue(key);
        const context = name === "$ctx" ? staticStringValue(field.value) : undefined;
        if (source !== undefined && context !== undefined) check(source, context);
      }
    });
    for (const { src, ctx } of saidIn(ast, text, "app")) if (src !== undefined) check(src, ctx);
  }
  expect(missing).toEqual([]);
  expect(found).toBeGreaterThan(9000);
}, 60_000);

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
    prefixes: [],
    globs: ["./packs/*.json", "./packs/*.ts"],
  });
  expect(scanModule("const rx = /[/*]//g; const m = await import(pathOf(rx));").computed).toBe(true);
  expect(scanModule(`const m = await import(\`./\${name}.ts\`);`)).toMatchObject({ computed: true, prefixes: ["./"] });
  expect(scanModule("interface L { import(name: string): Promise<unknown> }").computed).toBe(false);
  expect(packageNameOfSpecifier("@pol/zu/sub?raw")).toBe("@pol/zu");
  expect(packageNameOfSpecifier("node:fs")).toBeUndefined();
  expect(packageNameOfSpecifier("./local.ts")).toBeUndefined();
});

it("binds a test to a package it loads by name in a string, and to every app when the app names come from another file", () => {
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
  expect(inputsOf(files, "packages/host/test/build.test.ts")).toEqual(
    expect.arrayContaining(["file:market/clock/src/index.ts", "file:market/board/src/index.ts", "tree:market"]),
  );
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

const named = (name: string, more: object = {}): string => JSON.stringify({ name, ...more });
const TEST = "scripts/t.test.ts";
const ROOT = 'const ROOT = join(import.meta.dirname, "..");\n';
const REPO: Files = {
  "README.md": "r",
  LICENSE: "l",
  "docs/x.md": "x",
  "docs/y.md": "y",
  "docs/plugins.yml": '- name: "@pol/a"',
  "docs/plugins.json": '[{ "name": "@pol/a" }]',
  "docs/apps.json": '["who"]',
  "packages/a/package.json": named("@pol/a", { exports: "./src/index.ts" }),
  "packages/a/src/index.ts": "export const A = 1;",
  "packages/a/src/b.ts": "export const B = 1;",
  "packages/a/src/look.css": "a {}",
  "packages/a/test/data.json": "{}",
  "market/who/package.json": named("@pol-market/who"),
  "market/who/src/index.ts": "export const WHO = 1;",
  "market/events/package.json": named("@pol-market/events"),
  "market/events/src/index.ts": "export const EVENTS = 1;",
  "scripts/run.ts": 'import "./dep.ts";',
  "scripts/dep.ts": "export const DEP = 1;",
};
const reader = (code: string): Files => ({ "scripts/read.ts": ROOT + code });
const readerOf = (head: string): Files => reader(`${head} { return readFileSync(join(ROOT, "docs", p)); }\nread("y.md");`);
const builderOf = (head: string): Files => reader(`${head} { return buildApp(join(ROOT, "market", name)); }`);

interface Case {
  readonly what: string;
  readonly test: string;
  readonly change: string;
  readonly more?: Files;
  readonly at?: string;
}

const CASES: readonly Case[] = [
  {
    what: "a name added to the path of a folder URL",
    test: 'import "@pol/a";',
    change: "docs/x.md",
    more: { "packages/a/src/index.ts": 'const D = new URL("../../../docs/", import.meta.url); readFileSync(D.pathname + name);' },
  },
  { what: "a path below the repository", test: `${ROOT}readFileSync(join(ROOT, "docs/x.md"));`, change: "docs/x.md" },
  { what: "a file that does not exist yet", test: `${ROOT}existsSync(join(ROOT, "docs/new.md"));`, change: "docs/new.md" },
  { what: "a computed name in a folder", test: `${ROOT}readFileSync(join(ROOT, "docs", name));`, change: "docs/x.md" },
  { what: "a new file in a listed folder", test: 'readdirSync("docs");', change: "docs/new.md" },
  { what: "a top file by its plain name", test: 'readFileSync("README.md");', change: "README.md" },
  { what: "an array join", test: `${ROOT}readFileSync([ROOT, "docs", "x.md"].join("/"));`, change: "docs/x.md" },
  { what: "a concat", test: `${ROOT}readFileSync(ROOT.concat("/docs/x.md"));`, change: "docs/x.md" },
  { what: "a replace", test: 'readFileSync(import.meta.dirname.replace("scripts", "docs") + "/x.md");', change: "docs/x.md" },
  {
    what: "a taken import.meta",
    test: 'const { dirname } = import.meta; readFileSync(join(dirname, "../docs/x.md"));',
    change: "docs/x.md",
  },
  { what: "the start folder of npm", test: 'const R = process.env.INIT_CWD; readFileSync(join(R, "docs/x.md"));', change: "docs/x.md" },
  { what: "a root option", test: `${ROOT}check({ root: ROOT });`, change: "docs/x.md" },
  { what: "a shell line", test: `${ROOT}spawnSync("sh", ["-c", "cat docs/x.md"], { cwd: ROOT });`, change: "docs/x.md" },
  { what: "git on the repository", test: `${ROOT}execSync("git ls-files", { cwd: ROOT });`, change: "docs/new.md" },
  {
    what: "a regular expression after a condition",
    test: `${ROOT}if (x) /[\`]/.test(y); readFileSync(join(ROOT, "docs", "x.md"));`,
    change: "docs/x.md",
  },
  {
    what: "a changed variable",
    test: `${ROOT}let p = join(ROOT, "docs/y.md"); p = other(p); readFileSync(p);`,
    change: "docs/x.md",
  },
  ...[
    'let f = "docs/y.md"; f = pick(); readFileSync(join(ROOT, f));',
    'const f = "docs/y.md"; { const a = 1, f = pick(); readFileSync(join(ROOT, f)); }',
    'const f = "docs/y.md"; { const { f } = pick(); readFileSync(join(ROOT, f)); }',
    'const f = "docs/y.md"; for (const f of pick()) readFileSync(join(ROOT, f));',
    'const f = "docs/y.md"; names.map((f) => readFileSync(join(ROOT, f)));',
    'const f = "docs/y.md"; class A { read(f: string): string { return readFileSync(join(ROOT, f)); } }',
    'const f = "docs/y.md"; class A { read(f?: string): string { return readFileSync(join(ROOT, f)); } }',
    'const f = "docs/y.md"; try { go(); } catch (f) { readFileSync(join(ROOT, f)); }',
    'const f = "docs/y.md"; function read({ at: [f] }) { return readFileSync(join(ROOT, f)); }',
    'const p = join(ROOT, "docs/y.md"); readFileSync(p.with(-4, "x"));',
    `const f = \`docs/\${pick()}\`; readFileSync(join(ROOT, f));`,
  ].map((code) => ({ what: `a name with more than one value: ${code}`, test: ROOT + code, change: "docs/x.md" })),
  ...["trim()", "normalize()", "at(0)", "toWellFormed()"].map((call) => ({
    what: `a path that goes through .${call}`,
    test: `${ROOT}const p = join(ROOT, "docs/x.md"); readFileSync(p.${call});`,
    change: "docs/x.md",
  })),
  ...[
    "readFileSync(join(ROOT, 'LICENSE')); await import(name);",
    "readFileSync(join(ROOT, 'LICENSE')); const M = '../packages/a/src/b.ts'; await import(M);",
    `readdirSync(join(ROOT, 'docs')); const id = \`@pol/\${name}\`; await import(id);`,
    `readFileSync(join(ROOT, 'LICENSE')); const s = \`\${await import(name)}\`;`,
  ].map((code) => ({ what: `a module whose name is made before: ${code}`, test: ROOT + code, change: "packages/a/src/b.ts" })),
  {
    what: "a vendor package named in YAML",
    test: `${ROOT}load(join(ROOT, "docs/more.yml"));`,
    change: "vendor/core/src/index.ts",
    more: {
      "docs/more.yml": "- name: core",
      "vendor/core/package.json": '{"name":"core","exports":"./src/index.ts"}',
      "vendor/core/src/index.ts": "export const CORE = 1;",
    },
  },
  { what: "a script it starts", test: 'spawnSync("node", ["scripts/run.ts"]);', change: "scripts/dep.ts" },
  {
    what: "a script a promisified call starts",
    test: 'const run = promisify(execFile); await run("node", ["scripts/run.ts"]);',
    change: "scripts/dep.ts",
  },
  {
    what: "what a script in a folder imports, when a promisified call starts one of them",
    test: `${ROOT}const run = promisify(execFile); await run("node", [join(ROOT, "scripts/jobs", name)]);`,
    change: "packages/a/src/b.ts",
    more: { "scripts/jobs/one.ts": 'import "../../packages/a/src/b.ts";' },
  },
  {
    what: "a script a helper starts",
    test: 'import { run } from "./go.ts"; run("scripts/run.ts");',
    change: "scripts/dep.ts",
    more: { "scripts/go.ts": 'export const run = (s) => spawnSync("node", [s]);' },
  },
  { what: "a package name made in a template", test: `await import(\`@pol/\${name}\`);`, change: "packages/a/src/index.ts" },
  { what: "a relative import made in a template", test: `await import(\`../packages/a/src/\${name}.ts\`);`, change: "packages/a/src/b.ts" },
  {
    what: "an import of a computed name in a package",
    test: "await import(name);",
    change: "packages/a/src/b.ts",
    at: "packages/a/test/t.test.ts",
  },
  { what: "a glob import", test: 'import.meta.glob("../packages/a/src/*.ts");', change: "packages/a/src/b.ts" },
  { what: "a style of an imported package", test: 'import "@pol/a";', change: "packages/a/src/look.css" },
  {
    what: "a fixture of its own package",
    test: "expect(1).toBe(1);",
    change: "packages/a/test/data.json",
    at: "packages/a/test/t.test.ts",
  },
  { what: "a plugin named in YAML", test: `${ROOT}load(join(ROOT, "docs/plugins.yml"));`, change: "packages/a/src/index.ts" },
  { what: "a plugin named in JSON", test: `${ROOT}load(join(ROOT, "docs/plugins.json"));`, change: "packages/a/src/index.ts" },
  ...[
    "export function read(p)",
    "export async function read(p)",
    "export default function read(p)",
    "export default async function read(p)",
    "export const read = (p) =>",
    "export const read = async (p) =>",
  ].map((head) => ({
    what: `the argument of a helper: ${head}`,
    test: 'import { read } from "./read.ts"; read("x.md");',
    change: "docs/x.md",
    more: readerOf(head),
  })),
  {
    what: "a helper exported by a list",
    test: 'import { read } from "./read.ts"; read("x.md");',
    change: "docs/x.md",
    more: reader('function read(p) { return readFileSync(join(ROOT, "docs", p)); } read("y.md"); export { read };'),
  },
  {
    what: "an app given to a helper",
    test: 'import { make } from "./read.ts"; await make("who");',
    change: "market/who/src/index.ts",
    more: builderOf("export async function make(name)"),
  },
  {
    what: "an app given to a helper that names another app",
    test: 'import { make } from "./read.ts"; await make("who");',
    change: "market/who/src/index.ts",
    more: builderOf('export const KIND = "events"; export function make(name)'),
  },
  {
    what: "an app named in a file, beside the name of another app",
    test: `${ROOT}const K = "events"; for (const name of JSON.parse(readFileSync(join(ROOT, "docs/apps.json")))) buildApp(join(ROOT, "market", name));`,
    change: "market/who/src/index.ts",
  },
  ...[
    `read("y.md"); const s = \`\${read("x.md")}\`;`,
    'read("y.md"); names.forEach(read);',
    'read("y.md"); const io = { read }; io.read("x.md");',
  ].map((uses) => ({
    what: `a private reader: ${uses}`,
    test: `${ROOT}const read = (p) => readFileSync(join(ROOT, "docs", p)); ${uses}`,
    change: "docs/x.md",
  })),
  {
    what: "a private reader given away under another name",
    test: `${ROOT}const io = { get: function read(p) { return readFileSync(join(ROOT, "docs", p)); } }; io.get("x.md");`,
    change: "docs/x.md",
  },
  {
    what: "a private reader with a default",
    test: `${ROOT}const read = (p = name) => readFileSync(join(ROOT, p)); read(); read("LICENSE");`,
    change: "README.md",
  },
  {
    what: "a private reader that changes its argument",
    test: `${ROOT}function read(p) { p = p + ".md"; return readFileSync(join(ROOT, p)); } read("README");`,
    change: "README.md",
  },
  ...["L.push(name);", "more(L);", "L[1] = name;"].map((grow) => ({
    what: `a list that grows: ${grow}`,
    test: `${ROOT}const L = ["LICENSE"]; ${grow} for (const f of L) readFileSync(join(ROOT, f));`,
    change: "README.md",
  })),
  ...["const f = other();", "const [f] = other();", "const { g: f } = other();"].map((again) => ({
    what: `a loop name declared again: ${again}`,
    test: `${ROOT}for (const f of ["LICENSE"]) { ${again} readFileSync(join(ROOT, f)); }`,
    change: "README.md",
  })),
  {
    what: "a loop name taken by an inner function",
    test: `${ROOT}for (const f of ["LICENSE"]) names.map((f) => readFileSync(join(ROOT, f)));`,
    change: "README.md",
  },
];

it.each(CASES)("reruns a test when this changes: $what", ({ test, change, more = {}, at = TEST }) => {
  const files: Files = { ...REPO, ...more, [at]: test };
  const digest = (repo: Files): string | undefined => new TestInputs(repoOf(repo)).digests("seed").get(at);
  expect(digest({ ...files, [change]: "changed" })).not.toBe(digest(files));
});

it("keeps a test when a file changes that a provable list of names leaves out", () => {
  const each = (code: string): Files => ({ ...REPO, [TEST]: ROOT + code });
  for (const code of [
    'for (const f of ["LICENSE"]) readFileSync(join(ROOT, f));',
    'const L = ["LICENSE"]; for (const f of L) readFileSync(join(ROOT, f)); expect(L.length).toBe(1);',
    'const read = (p) => readFileSync(join(ROOT, p)); read("LICENSE");',
    'function read(p: string): string { return readFileSync(join(ROOT, p)); } read("LICENSE");',
  ]) {
    const digest = (repo: Files): string | undefined => new TestInputs(repoOf(repo)).digests("seed").get(TEST);
    expect(digest({ ...each(code), "README.md": "changed" }), code).toBe(digest(each(code)));
    expect(digest({ ...each(code), LICENSE: "changed" }), code).not.toBe(digest(each(code)));
  }
});

it("reruns every test when the runner, what the runner imports, a vector or an outside dependency changes", () => {
  const lock = (inside: string, outside: string): string =>
    JSON.stringify({ packages: { "": {}, "packages/a": { version: inside }, "node_modules/x": { version: outside } } });
  const files: Files = {
    ...REPO,
    "vitest.config.ts": 'import { plugin } from "./scripts/plugin.ts";',
    "scripts/plugin.ts": 'import "./dep.ts";',
    "vectors/v.json": "{}",
    "package-lock.json": lock("1", "1"),
  };
  const runner = (more: Files): string => new TestInputs(repoOf({ ...files, ...more })).runner();
  for (const path of [
    "postcss.config.cjs",
    "vitest.config.ts",
    "scripts/plugin.ts",
    "scripts/dep.ts",
    "vectors/v.json",
    "scripts/lockfile-digest.ts",
    "scripts/test-paths.ts",
  ]) {
    expect(runner({ [path]: "changed" }), path).not.toBe(runner({}));
  }
  expect(runner({ "package-lock.json": lock("1", "2") })).not.toBe(runner({}));
  expect(runner({ "package-lock.json": lock("2", "1") })).toBe(runner({}));
  expect(runner({ "docs/x.md": "changed", "docs/new.md": "new", "README.md": "changed" })).toBe(runner({}));
});
