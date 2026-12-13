import { execFileSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pins from "../vendor/cordis/upstream-differences.json" with { type: "json" };

const kernel = resolve(import.meta.dirname, "../vendor/cordis/lib");
const consumers = [
  "packages/boot/hmr",
  "packages/core/agent",
  "packages/core/agent-loop",
  "packages/core/tools",
  "packages/host/plugin-inventory",
  "packages/session/working-directory",
];

function prepare(root: string, repo: string, dependencies: string) {
  const archive = join(root, "plugins.tar");
  execFileSync("git", [
    "-C",
    repo,
    "archive",
    "--output",
    archive,
    pins.dsh,
    "--",
    "native/system",
    "packages",
    "vendor",
    "tsconfig.base.json",
    "tsconfig.node.base.json",
    "vitest.shared.ts",
    "package.json",
  ]);
  execFileSync("tar", ["-xf", archive, "-C", root]);
  rmSync(archive);
  for (const dir of ["", ...globSync(["packages/*/*", "vendor/*", "native/system/packages/*"], { cwd: root })]) {
    const source = resolve(dependencies, dir, "node_modules");
    if (existsSync(source)) symlinkSync(source, join(root, dir, "node_modules"), "dir");
  }
}

interface HarnessConfig {
  compilerOptions: { paths: Record<string, string[]> };
}

function configure(root: string) {
  const ts: {
    readConfigFile(path: string, read: (file: string) => string): { config: HarnessConfig; error?: unknown };
  } = createRequire(join(root, "package.json"))("typescript");
  const file = join(root, "tsconfig.base.json");
  const { config, error } = ts.readConfigFile(file, (name) => readFileSync(name, "utf8"));
  if (error) throw new Error("Could not read the pinned Harness TypeScript configuration.");
  const paths = config.compilerOptions.paths;
  paths["@deepseek-ai/cordis"] = [join(kernel, "index.d.ts")];
  writeFileSync(file, JSON.stringify(config));

  const alias: Record<string, string> = {};
  for (const [key, [target]] of Object.entries(paths)) {
    if (target && !key.includes("*")) alias[key] = resolve(root, target);
  }
  alias["@deepseek-ai/cordis"] = join(kernel, "index.js");
  alias["@deepseek-ai/dsh-llm-pi-ai/src/context.ts"] = join(root, "packages/llm/llm-pi-ai/src/context.ts");
  writeFileSync(
    join(root, "vitest.config.mjs"),
    `import { standardDecoratorPlugin, vitestExecArgv } from "./vitest.shared.ts"
const aliases = ${JSON.stringify(alias)}
export default {
  cacheDir: ".consumer-cache",
  resolve: { alias: Object.entries(aliases).map(([key,replacement]) => ({ find: new RegExp("^" + key + "$"), replacement })) },
  plugins: [standardDecoratorPlugin()],
  test: { execArgv: vitestExecArgv }
}
`,
  );
}

function check(root: string) {
  const home = join(root, "home");
  mkdirSync(home);
  const run = (script: string, args: string[]) =>
    execFileSync(process.execPath, [join(root, "node_modules", script), ...args], {
      cwd: root,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: "inherit",
    });
  run("typescript/bin/tsc", ["--build", ...consumers, "vendor/hmr", "--pretty", "false"]);
  const report = join(root, "results.json");
  run("vitest/vitest.mjs", [
    "run",
    "--no-cache",
    "--maxWorkers=1",
    "--testTimeout=30000",
    "--reporter=default",
    "--reporter=json",
    `--outputFile.json=${report}`,
    ...consumers.map((dir) => `${dir}/tests`),
    "--exclude=**/gen-tool-catalog.spec.ts",
    "--exclude=**/verify-export-jsdoc.spec.ts",
  ]);
  const { testResults }: { testResults: { assertionResults: { status: string }[] }[] } = JSON.parse(readFileSync(report, "utf8"));
  const tests = testResults.flatMap((suite) => suite.assertionResults);
  if (testResults.length !== 59 || tests.length !== 1166 || tests.some((test) => test.status !== "passed")) {
    throw new Error("The pinned Harness plugin suite changed or did not run completely.");
  }
}

const [, , repo, dependencies = repo] = process.argv;
if (!repo || !dependencies)
  throw new Error("Usage: npm run test:cordis:plugins -- <deepseek-harness repository> [installed Harness workspace]");
if (!existsSync(join(dependencies, "node_modules/typescript")) || !existsSync(join(dependencies, "node_modules/vitest"))) {
  throw new Error("Expected the dependencies of an installed Harness workspace.");
}
const root = realpathSync(mkdtempSync(join(tmpdir(), "pol-cordis-consumers-")));
try {
  prepare(root, repo, dependencies);
  configure(root);
  check(root);
} finally {
  rmSync(root, { recursive: true, force: true });
}
