import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { CACHE_SCHEMA, writePassCacheFile, writeTimingsFile } from "./test-cache.ts";
import { computeAllTestDigests } from "./test-digests.ts";
import {
  buildFrozenShardPlan,
  buildShardPlan,
  chooseShardCount,
  discoverTestFiles,
  estimateTestWeight,
  extractVitestTimings,
  formatPlanOutputs,
  parseShardSpec,
  partitionShards,
  resolvePlanFiles,
} from "./test-shard.ts";

test("partitionShards covers 100% of repository test files with zero duplicates and balanced weights", () => {
  const root = join(import.meta.dirname, "..");
  const all = discoverTestFiles(root);
  expect(all.length).toBeGreaterThanOrEqual(735);

  const weighted = all.map((path) => ({ path, weight: estimateTestWeight(root, path) }));
  const shards = partitionShards(weighted, 8);
  expect(shards).toHaveLength(8);

  const flat = shards.flat();
  expect(flat).toHaveLength(all.length);
  expect([...new Set(flat)].sort()).toEqual(all);

  const weightByPath = new Map(weighted.map((w) => [w.path, w.weight]));
  const loads = shards.map((s) => s.reduce((sum, p) => sum + (weightByPath.get(p) ?? 0), 0));
  const maxLoad = Math.max(...loads);
  const minLoad = Math.min(...loads);
  expect(maxLoad - minLoad).toBeLessThan(maxLoad * 0.05);
});

test("parseShardSpec validates 1-based shard indices", () => {
  expect(parseShardSpec("3/8")).toEqual({ index: 3, count: 8 });
  expect(() => parseShardSpec("0/8")).toThrow(/Invalid shard spec/);
  expect(() => parseShardSpec("9/8")).toThrow(/Invalid shard spec/);
});

test("buildShardPlan skips cached digests and partitions only uncached test files", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-shard-plan-"));
  try {
    mkdirSync(join(dir, "packages/a/src"), { recursive: true });
    mkdirSync(join(dir, "packages/a/test"), { recursive: true });
    writeFileSync(join(dir, "packages/a/package.json"), JSON.stringify({ name: "@pol/a" }));
    writeFileSync(join(dir, "packages/a/src/index.ts"), "export const A = 1;\n");
    for (const n of ["t1", "t2", "t3", "t4", "t5"]) {
      writeFileSync(join(dir, `packages/a/test/${n}.test.ts`), `import { A } from "../src/index.ts";\nexport const X = A + ${n.length};\n`);
    }

    const digests = computeAllTestDigests(dir);
    expect(digests.size).toBe(5);
    const keepUncached = new Set(["packages/a/test/t1.test.ts", "packages/a/test/t3.test.ts", "packages/a/test/t5.test.ts"]);
    const cachedDigests = [...digests.entries()].filter(([p]) => !keepUncached.has(p)).map(([, d]) => d);
    const cacheFile = join(dir, "digests.json");
    writePassCacheFile(cacheFile, cachedDigests);

    const p1 = buildShardPlan(dir, "1/4", cacheFile);
    const p2 = buildShardPlan(dir, "2/4", cacheFile);
    const p3 = buildShardPlan(dir, "3/4", cacheFile);
    const p4 = buildShardPlan(dir, "4/4", cacheFile);

    expect(p1.cached).toBe(2);
    expect(p1.uncached).toBe(3);
    expect(p4.assigned).toEqual([]);
    expect([...p1.assigned, ...p2.assigned, ...p3.assigned, ...p4.assigned].sort()).toEqual([...keepUncached].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildShardPlan prefers measured timings over byte heuristics and extractVitestTimings parses JSON output", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-shard-timings-"));
  try {
    mkdirSync(join(dir, "packages/a/test"), { recursive: true });
    for (const n of ["slow1", "slow2", "fast1", "fast2"]) {
      writeFileSync(join(dir, `packages/a/test/${n}.test.ts`), "export const X = 1;\n");
    }
    const timingsFile = join(dir, "timings.json");
    writeTimingsFile(timingsFile, {
      "packages/a/test/slow1.test.ts": 25_000,
      "packages/a/test/slow2.test.ts": 24_000,
      "packages/a/test/fast1.test.ts": 300,
      "packages/a/test/fast2.test.ts": 300,
    });
    const s1 = buildShardPlan(dir, "1/2", undefined, [], timingsFile);
    const s2 = buildShardPlan(dir, "2/2", undefined, [], timingsFile);
    expect(s1.assigned.includes("packages/a/test/slow1.test.ts")).not.toBe(s1.assigned.includes("packages/a/test/slow2.test.ts"));
    expect(s2.assigned.includes("packages/a/test/slow1.test.ts")).not.toBe(s2.assigned.includes("packages/a/test/slow2.test.ts"));

    const reportPath = join(dir, "vitest.json");
    writeFileSync(
      reportPath,
      JSON.stringify({
        testResults: [
          { name: join(dir, "packages/a/test/slow1.test.ts"), startTime: 1000, endTime: 4520 },
          { name: join(dir, "packages/a/test/fast1.test.ts"), startTime: 2000, endTime: 2150 },
        ],
      }),
    );
    expect(extractVitestTimings(reportPath, dir)).toEqual({
      "packages/a/test/slow1.test.ts": 3520,
      "packages/a/test/fast1.test.ts": 150,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chooseShardCount dynamically scales 0..8 and never creates empty shards", () => {
  expect(chooseShardCount([], 8, 45_000)).toBe(0);
  expect(chooseShardCount([{ path: "a.test.ts", weight: 200_000 }], 8, 45_000)).toBe(1);
  expect(
    chooseShardCount(
      [
        { path: "a.test.ts", weight: 20_000 },
        { path: "b.test.ts", weight: 20_000 },
      ],
      8,
      45_000,
    ),
  ).toBe(1);
  expect(
    chooseShardCount(
      [
        { path: "a.test.ts", weight: 30_000 },
        { path: "b.test.ts", weight: 30_000 },
        { path: "c.test.ts", weight: 30_000 },
      ],
      8,
      45_000,
    ),
  ).toBe(2);
  expect(
    chooseShardCount(
      Array.from({ length: 20 }, (_, i) => ({ path: `t${i}.test.ts`, weight: 40_000 })),
      8,
      45_000,
    ),
  ).toBe(8);
});

test("buildFrozenShardPlan produces disjoint exhaustive shards, scales 0..8, and resolves v1/v2 plans", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-frozen-plan-"));
  try {
    mkdirSync(join(dir, "packages/a/src"), { recursive: true });
    mkdirSync(join(dir, "packages/a/test"), { recursive: true });
    writeFileSync(join(dir, "packages/a/package.json"), JSON.stringify({ name: "@pol/a" }));
    writeFileSync(join(dir, "packages/a/src/index.ts"), "export const A = 1;\n");
    const names = ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10"];
    for (const n of names) {
      writeFileSync(join(dir, `packages/a/test/${n}.test.ts`), `import { A } from "../src/index.ts";\nexport const V = A + ${n.length};\n`);
    }

    const head = "a".repeat(40);
    const tree = "b".repeat(40);
    const timingsFile = join(dir, "timings.json");
    writeTimingsFile(timingsFile, Object.fromEntries(names.map((n) => [`packages/a/test/${n}.test.ts`, 45_000])));

    const cold = buildFrozenShardPlan(dir, { timingsFile, head, tree, maxShards: 8, targetShardMs: 45_000 });
    expect(cold.manifest).toMatchObject({ version: 1, schema: CACHE_SCHEMA, head, tree });
    expect(Object.keys(cold.manifest.files)).toHaveLength(10);
    expect(cold.plan.version).toBe(2);
    expect(cold.plan.shardCount).toBe(8);
    expect(cold.plan.total).toBe(10);
    expect(cold.plan.skipped).toBe(0);
    expect(cold.plan.uncached).toBe(10);
    expect(cold.plan.shards).toHaveLength(8);
    expect(cold.plan.shards.every((s) => s.length >= 1)).toBe(true);
    const flatCold = cold.plan.shards.flat();
    expect(flatCold).toHaveLength(10);
    expect([...new Set(flatCold)].sort()).toEqual(Object.keys(cold.manifest.files));
    expect(formatPlanOutputs(cold.plan)).toBe('has_tests=true\nshard_count=8\nmatrix={"part":[1,2,3,4,5,6,7,8]}');

    const cacheFile = join(dir, "digests.json");
    const allDigests = Object.entries(cold.manifest.files);
    const uncachedSubset = new Set(["packages/a/test/t1.test.ts", "packages/a/test/t4.test.ts", "packages/a/test/t9.test.ts"]);
    writePassCacheFile(
      cacheFile,
      allDigests.filter(([p]) => !uncachedSubset.has(p)).map(([, d]) => d),
    );

    const partial = buildFrozenShardPlan(dir, { cacheFile, timingsFile, head, tree, maxShards: 8, targetShardMs: 45_000 });
    expect(partial.plan.shardCount).toBe(3);
    expect(partial.plan.skipped).toBe(7);
    expect(partial.plan.uncached).toBe(3);
    const flatPartial = partial.plan.shards.flat();
    expect(flatPartial).toHaveLength(3);
    expect([...new Set(flatPartial)].sort()).toEqual([...uncachedSubset].sort());
    expect(formatPlanOutputs(partial.plan)).toBe('has_tests=true\nshard_count=3\nmatrix={"part":[1,2,3]}');
    expect(resolvePlanFiles(partial.plan, 2)).toEqual({
      assigned: partial.plan.shards[1],
      vitestArgs: [],
      label: "2/3",
    });
    expect(() => resolvePlanFiles(partial.plan, 0)).toThrow(/Invalid --shard/);
    expect(() => resolvePlanFiles(partial.plan, 4)).toThrow(/Invalid --shard/);

    writePassCacheFile(
      cacheFile,
      allDigests.map(([, d]) => d),
    );
    const fullyCached = buildFrozenShardPlan(dir, { cacheFile, timingsFile, head, tree, maxShards: 8, targetShardMs: 45_000 });
    expect(fullyCached.plan.shardCount).toBe(0);
    expect(fullyCached.plan.skipped).toBe(10);
    expect(fullyCached.plan.uncached).toBe(0);
    expect(fullyCached.plan.shards).toEqual([]);
    expect(formatPlanOutputs(fullyCached.plan)).toBe('has_tests=false\nshard_count=0\nmatrix={"part":[]}');

    const legacy = buildShardPlan(dir, "1/2");
    expect(resolvePlanFiles(legacy)).toEqual({
      assigned: legacy.assigned,
      vitestArgs: legacy.vitestArgs,
      label: "1/2",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("discoverTestFiles ignores broken symlinks and estimateTestWeight recognizes sync child_process calls", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-shard-symlink-"));
  try {
    mkdirSync(join(dir, "packages/a/test"), { recursive: true });
    writeFileSync(join(dir, "packages/a/test/plain.test.ts"), "export const X = 1;\n");
    writeFileSync(join(dir, "packages/a/test/spawn-sync.test.ts"), 'import { spawnSync } from "node:child_process";\nspawnSync("echo");\n');
    writeFileSync(
      join(dir, "packages/a/test/exec-file-sync.test.ts"),
      'import { execFileSync } from "node:child_process";\nexecFileSync("echo");\n',
    );
    writeFileSync(join(dir, "packages/a/test/exec-sync.test.ts"), 'import { execSync } from "node:child_process";\nexecSync("echo");\n');
    symlinkSync(join(dir, "packages/a/test/does-not-exist.test.ts"), join(dir, "packages/a/test/broken.test.ts"));

    const found = discoverTestFiles(dir);
    expect(found).toEqual([
      "packages/a/test/exec-file-sync.test.ts",
      "packages/a/test/exec-sync.test.ts",
      "packages/a/test/plain.test.ts",
      "packages/a/test/spawn-sync.test.ts",
    ]);

    const plainWeight = estimateTestWeight(dir, "packages/a/test/plain.test.ts");
    expect(estimateTestWeight(dir, "packages/a/test/spawn-sync.test.ts")).toBeGreaterThan(plainWeight + 15_000);
    expect(estimateTestWeight(dir, "packages/a/test/exec-file-sync.test.ts")).toBeGreaterThan(plainWeight + 15_000);
    expect(estimateTestWeight(dir, "packages/a/test/exec-sync.test.ts")).toBeGreaterThan(plainWeight + 15_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
