import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import expected from "../vendor/cordis/upstream-differences.json" with { type: "json" };
import { type AstNode, memberPropName, parseModule, walkAst } from "./ast.ts";

const here = resolve(import.meta.dirname, "..");
const suites = [
  "cordis-access-error",
  "cordis-config-access",
  "cordis-core-emit",
  "cordis-core-events-removal",
  "cordis-core-lifecycle",
  "cordis-core-rc12",
  "cordis-entry-commit",
  "cordis-entry-yaml",
  "cordis-include-journal",
  "cordis-loader-rc9",
  "cordis-loader-resolve",
  "cordis-timer",
  "volatile-config",
];

function extract(repo: string, revision: string, paths: string[], target: string) {
  mkdirSync(target, { recursive: true });
  const input = execFileSync("git", ["-C", repo, "archive", revision, "--", ...paths], { maxBuffer: 16_777_216 });
  execFileSync("tar", ["-xf", "-", "-C", target], { input });
}

function adaptAwaitedHandles(file: string): number {
  let code = readFileSync(file, "utf8");
  const edits: { start: number; end: number; text: string }[] = [];
  walkAst(parseModule(code, file), (node, parents) => {
    if (node.type !== "VariableDeclarator") return;
    const id = node.id as AstNode;
    const init = node.init as AstNode | null;
    if (id.type !== "Identifier" || init?.type !== "AwaitExpression") return;
    const call = init.argument as AstNode;
    if (call.type !== "CallExpression") return;
    const method = memberPropName(call.callee as AstNode);
    if (method !== "plugin" && method !== "inject") return;
    const declarations = parents.at(-1)?.declarations;
    if (!Array.isArray(declarations) || declarations.length !== 1) throw new Error("Unexpected grouped fiber declaration");
    const handle = code.slice(call.start, call.end).replace(".plugin(", ".use(");
    edits.push({ start: init.start, end: init.end, text: `${handle}; await ${id.name}` });
  });
  for (const { start, end, text } of edits.reverse()) code = code.slice(0, start) + text + code.slice(end);
  writeFileSync(file, code);
  return edits.length;
}

function prepare(root: string, official: string, harness: string) {
  const packages = ["core", "group", "spec"];
  extract(official, expected.cordis, ["packages/fs/core/src", "tsconfig*.json", ...packages.map((pkg) => `packages/${pkg}/tests`)], root);
  for (const pkg of packages) {
    const source = join(here, "vendor", pkg === "core" ? "cordis" : `cordis-${pkg}`, "src");
    cpSync(source, join(root, "packages", pkg, "src"), { recursive: true });
  }
  const files = suites.map((suite) => `scripts/${suite}.spec.ts`);
  const helpers = ["cosmokit", "include", "loader", "schemastery", "timer"];
  extract(
    harness,
    expected.dsh,
    [
      ...files,
      "scripts/volatile-config.fixture.ts",
      "packages/settings/settings/src/redact.ts",
      ...helpers.map((pkg) => `vendor/${pkg}/src`),
    ],
    join(root, "dsh"),
  );
  const handles = files.reduce((count, file) => count + adaptAwaitedHandles(join(root, "dsh", file)), 0);
  if (handles !== 7) throw new Error(`Recheck the Fiber adapter. Expected 7 assignments, observed ${handles}.`);
  symlinkSync(join(here, "node_modules"), join(root, "node_modules"), "dir");
  const tests = join(root, "packages/core/tests");
  const decorators = ["std.spec", "decorator.spec"];
  execFileSync(
    join(root, "node_modules/.bin/tsc"),
    [
      "--ignoreConfig",
      "--target",
      "es2022",
      "--module",
      "esnext",
      "--noCheck",
      "--noResolve",
      "--rootDir",
      tests,
      "--outDir",
      join(root, "emit"),
      ...decorators.map((name) => join(tests, `${name}.ts`)),
    ],
    { cwd: root },
  );
  for (const name of decorators) renameSync(join(root, "emit", `${name}.js`), join(tests, `${name}.ts`));
  const core = join(root, "packages/core/src/index.ts");
  const alias = {
    cordis: core,
    "@cordisjs/spec": join(root, "packages/spec/src/index.ts"),
    "@cordisjs/fs": join(root, "packages/fs/core/src/index.ts"),
    "@deepseek-ai/cordis": core,
    "@deepseek-ai/cordis-plugin-include": join(root, "dsh/vendor/include/src/index.ts"),
    "@deepseek-ai/cordis-plugin-loader": join(root, "dsh/vendor/loader/src/index.ts"),
    "@deepseek-ai/cordis-plugin-timer": join(root, "dsh/vendor/timer/src/index.ts"),
    "@deepseek-ai/cosmokit": join(root, "dsh/vendor/cosmokit/src/index.ts"),
    "@deepseek-ai/schemastery": join(root, "dsh/vendor/schemastery/src/index.ts"),
  };
  writeFileSync(join(root, "vitest.config.mjs"), `export default ${JSON.stringify({ resolve: { alias } })}\n`);
}

interface Suite {
  name: string;
  message: string;
  assertionResults: { fullName: string; status: string; failureMessages: string[] }[];
}

function compare(root: string) {
  const report = join(root, "report.json");
  const child = spawnSync(
    join(root, "node_modules/.bin/vitest"),
    [
      "run",
      "--no-cache",
      "--maxWorkers=2",
      "--testTimeout=12000",
      "--reporter=json",
      `--reporter=${join(here, "scripts/cordis-reporter.ts")}`,
      `--outputFile.json=${report}`,
      "packages",
      "dsh/scripts",
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (child.error) throw child.error;
  if (child.signal || child.status !== 1) throw new Error(`Unexpected Vitest exit: ${child.signal ?? child.status}`);
  const status: { reason: string; errors: unknown[]; timeouts: string[] } = JSON.parse(readFileSync(join(root, "run-status.json"), "utf8"));
  if (status.reason !== "failed" || status.errors.length || JSON.stringify(status.timeouts) !== JSON.stringify(expected.waits)) {
    throw new Error(`Unexpected test run outcome: ${JSON.stringify(status)}`);
  }
  const { testResults }: { testResults: Suite[] } = JSON.parse(readFileSync(report, "utf8"));
  const differences = new Map<string, string>();
  for (const key of [...expected.dshFiber, ...expected.dshLogger, ...expected.dataOnlyConfig]) differences.set(key, "failed");
  for (const key of expected.optionalImporter) differences.set(key, "skipped");
  const passed = { dsh: 0, core: 0, spec: 0, group: 0 };
  let unexpected = 0;
  for (const suite of testResults) {
    const [pkg, , file] = suite.name.replaceAll("\\", "/").split("/").slice(-3);
    if (pkg !== "dsh" && pkg !== "core" && pkg !== "spec" && pkg !== "group") throw new Error(suite.name);
    if (!suite.assertionResults.length) throw new Error(`${file} did not run. ${suite.message}`);
    for (const test of suite.assertionResults) {
      const key = `${pkg}/${file}  ${test.fullName}`;
      const wanted = differences.get(key) ?? "passed";
      differences.delete(key);
      if (test.status === "passed") passed[pkg]++;
      if (wanted === test.status) continue;
      unexpected++;
      console.error(`${key} expected ${wanted}, observed ${test.status}`, test.failureMessages[0] ?? "");
    }
  }
  console.log("Passing assertions", passed);
  console.log(
    `Incompatible waits within the documented differences: ${status.timeouts.length}. Unhandled errors: ${status.errors.length}.`,
  );
  console.log(
    `Documented differences: ${expected.dshFiber.length} Fiber, ${expected.dshLogger.length} logger, ${expected.dataOnlyConfig.length} expression. Optional skips: ${expected.optionalImporter.length}.`,
  );
  if (unexpected || differences.size || passed.dsh !== 102 || passed.core !== 272 || passed.group !== 17 || passed.spec !== 42) {
    throw new Error(`${unexpected} changed results, ${differences.size} missing cases. Review both source pins and differences.`);
  }
}

const [, , official, harness] = process.argv;
if (!official || !harness) throw new Error("Usage: npm run test:cordis -- <cordis repository> <deepseek-harness repository>");
const root = mkdtempSync(join(tmpdir(), "pol-cordis-"));
try {
  prepare(root, official, harness);
  compare(root);
} finally {
  rmSync(root, { recursive: true });
}
