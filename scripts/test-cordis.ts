import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import expected from "../vendor/cordis/upstream-differences.json" with { type: "json" };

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
  "loader-config-diff",
  "volatile-config",
];

function extract(repo: string, revision: string, paths: string[], target: string) {
  mkdirSync(target, { recursive: true });
  const input = execFileSync("git", ["-C", repo, "archive", revision, "--", ...paths], { maxBuffer: 16_777_216 });
  execFileSync("tar", ["-xf", "-", "-C", target], { input });
}

const sharedPackages = ["cosmokit", "include", "loader", "schemastery", "timer"].map((name) => `vendor/${name}`);
const loaderPackages = [
  "vendor/group",
  "vendor/hmr",
  "packages/boot/app-boot",
  "packages/boot/cmdline",
  "packages/boot/hmr",
  ...["atomic-write", "error", "home-paths", "launch-environment", "native-command", "official-bundles", "package-manifest"].map(
    (name) => `packages/util/${name}`,
  ),
];

function prepareHarness(root: string, harness: string, dependencies?: string): Record<string, string> {
  const target = join(root, "dsh");
  const packages = dependencies ? sharedPackages.concat(loaderPackages) : sharedPackages;
  const tests = dependencies ? suites.concat("cordis-vendor-hmr-include", "loader-volatile-update") : suites;
  extract(
    harness,
    expected.dsh,
    [
      ...tests.map((suite) => `scripts/${suite}.spec.ts`),
      "scripts/volatile-config.fixture.ts",
      "packages/settings/settings/src/redact.ts",
      ...(dependencies ? ["vitest.shared.ts", "package.json"] : []),
      ...packages.flatMap((dir) => [`${dir}/src`, `${dir}/package.json`]),
    ],
    target,
  );
  const diff = join(target, "vendor/loader/src/config/diff.ts");
  rmSync(diff);
  symlinkSync(join(root, "packages/spec/src/diff.ts"), diff, "file");
  const alias: Record<string, string> = {};
  for (const dir of packages) {
    const { name } = JSON.parse(readFileSync(join(target, dir, "package.json"), "utf8"));
    alias[name] = join(target, dir, "src/index.ts");
  }
  if (dependencies) {
    if (!existsSync(resolve(dependencies, "node_modules/typescript"))) throw new Error("Expected an installed Harness workspace.");
    for (const dir of ["", ...packages]) {
      const source = resolve(dependencies, dir, "node_modules");
      if (existsSync(source)) symlinkSync(source, join(target, dir, "node_modules"), "dir");
    }
  }
  return alias;
}

function prepare(root: string, official: string, harness: string, dependencies?: string) {
  const packages = ["core", "group", "spec"];
  extract(official, expected.cordis, ["packages/fs/core/src", "tsconfig*.json", ...packages.map((pkg) => `packages/${pkg}/tests`)], root);
  for (const pkg of packages) {
    const source = join(here, "vendor", pkg === "core" ? "cordis" : `cordis-${pkg}`, "src");
    cpSync(source, join(root, "packages", pkg, "src"), { recursive: true });
  }
  const harnessAliases = prepareHarness(root, harness, dependencies);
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
    ...harnessAliases,
  };
  const imports = dependencies ? 'import { standardDecoratorPlugin, vitestExecArgv } from "./dsh/vitest.shared.ts"' : "";
  const extra = dependencies ? "plugins: [standardDecoratorPlugin()], test: { execArgv: vitestExecArgv }," : "";
  writeFileSync(join(root, "vitest.config.mjs"), `${imports}\nexport default { ${extra} resolve: ${JSON.stringify({ alias })} }\n`);
}

interface Suite {
  name: string;
  message: string;
  assertionResults: { fullName: string; status: string; failureMessages: string[] }[];
}

function compare(root: string, harnessCases: number) {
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
  if (unexpected || differences.size || passed.dsh !== harnessCases || passed.core !== 271 || passed.group !== 17 || passed.spec !== 43) {
    throw new Error(`${unexpected} changed results, ${differences.size} missing cases. Review both source pins and differences.`);
  }
}

const [, , official, harness, dependencies] = process.argv;
if (!official || !harness)
  throw new Error("Usage: npm run test:cordis -- <cordis repository> <deepseek-harness repository> [installed Harness workspace]");
const root = mkdtempSync(join(tmpdir(), "pol-cordis-"));
try {
  prepare(root, official, harness, dependencies);
  compare(root, dependencies ? 140 : 113);
} finally {
  rmSync(root, { recursive: true });
}
