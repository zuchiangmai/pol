import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import config from "../vitest.config.ts";
import { PlanSequencer } from "./test-order.ts";
import { vitestCommand } from "./test-shard.ts";

const REPO = join(import.meta.dirname, "..");
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-test-order-"));
  symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"));
  mkdirSync(join(dir, "packages/a"), { recursive: true });
  for (const [name, padding] of [
    ["small", 1],
    ["middle", 400],
    ["large", 4000],
  ] as const) {
    writeFileSync(join(dir, `packages/a/${name}.test.ts`), `test("${name}", () => {});\n${"// size\n".repeat(padding)}`);
  }
  writeFileSync(join(dir, "packages/a/small.test.tsx"), 'test("small, the other one", () => {});\n');
  writeFileSync(
    join(dir, "vitest.config.ts"),
    `import { PlanSequencer } from ${JSON.stringify(join(REPO, "scripts/test-order.ts"))};
export default { test: { globals: true, cache: false, maxWorkers: 1, sequence: { sequencer: PlanSequencer } } };
`,
  );
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function startOrder(filters: readonly string[], order?: { readonly POL_TEST_ORDER: string }): string[] {
  const { POL_TEST_ORDER: _, ...env } = process.env;
  const report = join(dir, "report.json");
  const run = spawnSync(
    process.execPath,
    [join(REPO, "node_modules/vitest/vitest.mjs"), ...filters, "--root", dir, "--reporter=json", `--outputFile=${report}`],
    { cwd: dir, encoding: "utf8", env: { ...env, ...order } },
  );
  expect(run.status, run.stderr).toBe(0);
  const { testResults } = JSON.parse(readFileSync(report, "utf8")) as { testResults: { name: string; startTime: number }[] };
  return testResults.sort((a, b) => a.startTime - b.startTime).map((file) => basename(file.name).replace(".test", ""));
}

const inPlan = (...assigned: readonly string[]): string[] => {
  const { args, env } = vitestCommand(
    dir,
    assigned.map((name) => `packages/a/${name}`),
  );
  return startOrder(args, env);
};

test("the repository's own runs use the plan's order", () => {
  expect(config.test?.sequence?.sequencer).toBe(PlanSequencer);
});

test("a shard's files start in the plan's order, not by size", () => {
  expect(inPlan("small.test.ts", "large.test.ts", "middle.test.ts")).toEqual(["small.ts", "large.ts", "middle.ts"]);
  expect(startOrder(["run", "middle", "large"])).toEqual(["large.ts", "middle.ts"]);
}, 60_000);

test("a shard runs no file that another shard has, even when one name begins with the other", () => {
  expect(inPlan("small.test.ts", "middle.test.ts")).toEqual(["small.ts", "middle.ts"]);
  expect(inPlan("small.test.tsx", "small.test.ts")).toEqual(["small.tsx", "small.ts"]);
}, 60_000);

test("files the plan does not name start after the ones it names", () => {
  expect(startOrder(["run", "small.test.ts", "large"], { POL_TEST_ORDER: '["packages/a/small.test.ts"]' })[0]).toBe("small.ts");
}, 60_000);
