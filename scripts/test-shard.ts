import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["apps", "packages", "market", "scripts"] as const;
const SKIP = new Set(["node_modules", "dist", ".git", ".worktrees", ".delta", ".claude"]);

export interface WeightedTestFile {
  readonly path: string;
  readonly weight: number;
}

function walkTests(root: string, relDir: string, out: string[]): void {
  const abs = join(root, relDir);
  if (!statSync(abs, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(abs)) {
    if (SKIP.has(name)) continue;
    const rel = `${relDir}/${name}`;
    const st = statSync(join(root, rel));
    if (st.isDirectory()) walkTests(root, rel, out);
    else if (/\.test\.[cm]?[jt]sx?$/.test(name)) out.push(rel);
  }
}

export function discoverTestFiles(root: string): string[] {
  const out: string[] = [];
  for (const dir of ROOTS) walkTests(root, dir, out);
  return out.sort();
}

export function estimateTestWeight(root: string, relPath: string): number {
  const text = readFileSync(join(root, relPath), "utf8");
  const bytes = Buffer.byteLength(text, "utf8");
  const dom = relPath.endsWith(".tsx") || text.includes("@vitest-environment happy-dom");
  let weight = 1200 + bytes * (dom ? 2.2 : 1.0);
  if (text.includes("events-matrix-harness")) weight += 28_000;
  else if (text.includes("build-market.ts") || text.includes("vite.config.ts")) weight += 10_000;
  if (text.includes("sync-session-fuzz-harness")) weight += 14_000;
  if (text.includes("child_process") && text.includes("spawn(")) weight += 16_000;
  if (relPath.includes("e2ee-simulation")) weight += 18_000;
  return Math.round(weight);
}

export function partitionShards(files: readonly WeightedTestFile[], totalShards: number): string[][] {
  const sorted = [...files].sort((a, b) => (b.weight !== a.weight ? b.weight - a.weight : a.path.localeCompare(b.path)));
  const buckets: string[][] = Array.from({ length: totalShards }, () => []);
  const loads = new Array<number>(totalShards).fill(0);
  for (const file of sorted) {
    let minIdx = 0;
    for (let i = 1; i < totalShards; i++) {
      if ((loads[i] ?? 0) < (loads[minIdx] ?? 0)) minIdx = i;
    }
    buckets[minIdx]?.push(file.path);
    loads[minIdx] = (loads[minIdx] ?? 0) + file.weight;
  }
  return buckets;
}

export function parseShardSpec(spec: string): { readonly index: number; readonly count: number } {
  const m = /^(\d+)\/(\d+)$/.exec(spec.trim());
  const index = Number(m?.[1]);
  const count = Number(m?.[2]);
  if (!m || !Number.isInteger(index) || !Number.isInteger(count) || count < 1 || index < 1 || index > count) {
    throw new Error(`Invalid shard spec "${spec}"; expected <1..N>/<N>`);
  }
  return { index, count };
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const filtered = args.filter((a) => a !== "--dry-run");
  const spec = filtered[0] ?? "";
  const extra = filtered.slice(1);
  const { index, count } = parseShardSpec(spec);
  const all = discoverTestFiles(root).map((path) => ({ path, weight: estimateTestWeight(root, path) }));
  const shards = partitionShards(all, count);
  const assigned = shards[index - 1] ?? [];

  if (dryRun) {
    console.log(`shard ${index}/${count}: ${assigned.length} files (top 5: ${assigned.slice(0, 5).join(", ")})`);
    process.exit(0);
  }

  if (assigned.length === 0) process.exit(0);
  const bin = join(root, "node_modules", ".bin", "vitest");
  const res = spawnSync(bin, ["run", ...assigned, ...extra], { cwd: root, stdio: "inherit" });
  process.exit(res.status ?? 1);
}
