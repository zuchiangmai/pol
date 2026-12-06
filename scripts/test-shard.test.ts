import { join } from "node:path";
import { expect, test } from "vitest";
import { discoverTestFiles, estimateTestWeight, parseShardSpec, partitionShards } from "./test-shard.ts";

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
