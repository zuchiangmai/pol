import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import config from "../vitest.config.ts";
import { PlanSequencer } from "./test-order.ts";

const REPO = join(import.meta.dirname, "..");
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-test-order-"));
  symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"));
  mkdirSync(join(dir, "a"));
  for (const [name, padding] of [
    ["small", 1],
    ["middle", 400],
    ["large", 4000],
  ] as const) {
    writeFileSync(join(dir, `a/${name}.test.ts`), `test("${name}", () => {});\n${"// size\n".repeat(padding)}`);
  }
  writeFileSync(
    join(dir, "vitest.config.ts"),
    `import { PlanSequencer } from ${JSON.stringify(join(REPO, "scripts/test-order.ts"))};
export default { test: { globals: true, cache: false, maxWorkers: 1, sequence: { sequencer: PlanSequencer } } };
`,
  );
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function startOrder(assigned?: readonly string[]): string[] {
  const { POL_TEST_PLAN: _, ...env } = process.env;
  const plan = join(dir, "plan.json");
  if (assigned) writeFileSync(plan, JSON.stringify({ assigned }));
  const report = join(dir, "report.json");
  const run = spawnSync(
    process.execPath,
    [join(REPO, "node_modules/vitest/vitest.mjs"), "run", "--root", dir, "--reporter=json", `--outputFile=${report}`],
    { cwd: dir, encoding: "utf8", env: assigned ? { ...env, POL_TEST_PLAN: plan } : env },
  );
  expect(run.status, run.stderr).toBe(0);
  const { testResults } = JSON.parse(readFileSync(report, "utf8")) as { testResults: { name: string; startTime: number }[] };
  return testResults.sort((a, b) => a.startTime - b.startTime).map((file) => basename(file.name, ".test.ts"));
}

test("the repository's own runs use the plan's order", () => {
  expect(config.test?.sequence?.sequencer).toBe(PlanSequencer);
});

test("files start in the plan's order, not by size, and files the plan does not name start after them", () => {
  expect(startOrder(["a/small.test.ts", "a/large.test.ts", "a/middle.test.ts"])).toEqual(["small", "large", "middle"]);
  expect(startOrder(["a/small.test.ts"])).toEqual(["small", "large", "middle"]);
  expect(startOrder()).toEqual(["large", "middle", "small"]);
}, 60_000);
