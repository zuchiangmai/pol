import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { computeAllTestDigests, writePassCacheFile, writeTimingsFile } from "./test-cache.ts";
import {
  buildShardPlan,
  discoverTestFiles,
  estimateTestWeight,
  extractVitestTimings,
  parseShardSpec,
  partitionShards,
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
