import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  buildDigestManifestFromDigests,
  type DigestManifest,
  loadPassSet,
  loadTimingsFile,
  validateManifestMeta,
  writeTimingsFile,
} from "./test-cache.ts";
import { computeAllTestDigests } from "./test-digests.ts";

const ROOTS = ["apps", "packages", "market", "scripts"] as const;
const SKIP = new Set(["node_modules", "dist", ".git", ".worktrees", ".delta", ".claude", ".cache"]);
const CHILD_SPAWN_RE = /\b(?:spawn|spawnSync|execFileSync|execSync)\s*\(/;
export const MIN_TIMING_WEIGHT_MS = 200;
export const DEFAULT_MAX_SHARDS = 8;
export const TARGET_SHARD_MS = 45_000;

export interface WeightedTestFile {
  readonly path: string;
  readonly weight: number;
}

export interface ShardPlan {
  readonly version: 1;
  readonly shard: string;
  readonly total: number;
  readonly cached: number;
  readonly uncached: number;
  readonly assigned: readonly string[];
  readonly vitestArgs: readonly string[];
}

export interface FrozenShardPlan {
  readonly version: 2;
  readonly shardCount: number;
  readonly total: number;
  readonly skipped: number;
  readonly uncached: number;
  readonly shards: readonly (readonly string[])[];
  readonly vitestArgs: readonly string[];
}

export type AnyShardPlan = ShardPlan | FrozenShardPlan;

export interface FrozenPlanOptions {
  readonly cacheFile?: string | undefined;
  readonly timingsFile?: string | undefined;
  readonly maxShards?: number | undefined;
  readonly targetShardMs?: number | undefined;
  readonly vitestArgs?: readonly string[] | undefined;
  readonly head?: string | undefined;
  readonly tree?: string | undefined;
}

export interface FrozenPlanResult {
  readonly plan: FrozenShardPlan;
  readonly manifest: DigestManifest;
}

function walkTests(root: string, relDir: string, out: string[]): void {
  const abs = join(root, relDir);
  if (!statSync(abs, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const name of readdirSync(abs)) {
    if (SKIP.has(name)) continue;
    const rel = `${relDir}/${name}`;
    const st = statSync(join(root, rel), { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) walkTests(root, rel, out);
    else if (st.isFile() && /\.test\.[cm]?[jt]sx?$/.test(name)) out.push(rel);
  }
}

export function discoverTestFiles(root: string): string[] {
  const out: string[] = [];
  for (const dir of ROOTS) walkTests(root, dir, out);
  return out.sort();
}

export function estimateTestWeight(root: string, relPath: string, timings?: Readonly<Record<string, number>>): number {
  const measured = timings?.[relPath];
  if (typeof measured === "number" && Number.isFinite(measured) && measured >= 0) {
    return Math.max(MIN_TIMING_WEIGHT_MS, Math.round(measured));
  }
  const text = readFileSync(join(root, relPath), "utf8");
  const bytes = Buffer.byteLength(text, "utf8");
  const dom = relPath.endsWith(".tsx") || text.includes("@vitest-environment happy-dom");
  let weight = 1200 + bytes * (dom ? 2.2 : 1.0);
  if (text.includes("events-matrix-harness")) weight += 28_000;
  else if (text.includes("build-market.ts") || text.includes("vite.config.ts")) weight += 10_000;
  if (text.includes("sync-session-fuzz-harness")) weight += 14_000;
  if (text.includes("child_process") && CHILD_SPAWN_RE.test(text)) weight += 16_000;
  if (relPath.includes("e2ee-simulation")) weight += 18_000;
  return Math.round(weight);
}

export function chooseShardCount(
  weighted: readonly WeightedTestFile[],
  maxShards: number = DEFAULT_MAX_SHARDS,
  targetShardMs: number = TARGET_SHARD_MS,
): number {
  if (weighted.length === 0 || maxShards <= 0) return 0;
  const totalWeightMs = weighted.reduce((sum, item) => sum + item.weight, 0);
  const desired = Math.ceil(totalWeightMs / Math.max(1, targetShardMs));
  return Math.min(maxShards, weighted.length, Math.max(1, desired));
}

export function partitionShards(files: readonly WeightedTestFile[], totalShards: number): string[][] {
  if (totalShards <= 0) return [];
  const sorted = [...files].sort((a, b) => (b.weight !== a.weight ? b.weight - a.weight : a.path.localeCompare(b.path)));
  const buckets: string[][] = Array.from({ length: totalShards }, () => []);
  const loads = new Array<number>(totalShards).fill(0);
  for (const file of sorted) {
    let minIdx = 0;
    for (let i = 1; i < totalShards; i++) {
      const loadDiff = (loads[i] ?? 0) - (loads[minIdx] ?? 0);
      if (loadDiff < 0 || (loadDiff === 0 && (buckets[i]?.length ?? 0) < (buckets[minIdx]?.length ?? 0))) {
        minIdx = i;
      }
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

export function buildShardPlan(
  root: string,
  spec: string,
  cacheFile?: string,
  vitestArgs: readonly string[] = [],
  timingsFile?: string,
): ShardPlan {
  const { index, count } = parseShardSpec(spec);
  const all = discoverTestFiles(root);
  let uncachedPaths = all;
  if (cacheFile) {
    const passSet = loadPassSet(cacheFile);
    if (passSet.size > 0) {
      const digests = computeAllTestDigests(root);
      uncachedPaths = all.filter((p) => {
        const d = digests.get(p);
        return d === undefined || !passSet.has(d);
      });
    }
  }
  const timings = timingsFile ? loadTimingsFile(timingsFile) : undefined;
  const weighted = uncachedPaths.map((path) => ({ path, weight: estimateTestWeight(root, path, timings) }));
  const shards = partitionShards(weighted, count);
  const assigned = shards[index - 1] ?? [];
  return {
    version: 1,
    shard: spec,
    total: all.length,
    cached: all.length - uncachedPaths.length,
    uncached: uncachedPaths.length,
    assigned,
    vitestArgs,
  };
}

export function buildFrozenShardPlan(root: string, options: FrozenPlanOptions = {}): FrozenPlanResult {
  const meta = { head: options.head, tree: options.tree };
  validateManifestMeta(meta);
  const maxShards = options.maxShards ?? DEFAULT_MAX_SHARDS;
  const targetShardMs = options.targetShardMs ?? TARGET_SHARD_MS;
  if (!Number.isInteger(maxShards) || maxShards < 1) {
    throw new Error(`Invalid maxShards "${String(maxShards)}"; expected positive integer`);
  }
  if (!Number.isFinite(targetShardMs) || targetShardMs <= 0) {
    throw new Error(`Invalid targetShardMs "${String(targetShardMs)}"; expected positive number`);
  }
  const digests = computeAllTestDigests(root);
  const manifest = buildDigestManifestFromDigests(digests, meta);
  const all = Object.keys(manifest.files);
  const passSet = options.cacheFile ? loadPassSet(options.cacheFile) : new Set<string>();
  const uncachedPaths =
    passSet.size > 0
      ? all.filter((p) => {
          const d = digests.get(p);
          return d === undefined || !passSet.has(d);
        })
      : all;
  const timings = options.timingsFile ? loadTimingsFile(options.timingsFile) : undefined;
  const weighted = uncachedPaths.map((path) => ({ path, weight: estimateTestWeight(root, path, timings) }));
  const shardCount = chooseShardCount(weighted, maxShards, targetShardMs);
  const shards = shardCount > 0 ? partitionShards(weighted, shardCount) : [];
  return {
    plan: {
      version: 2,
      shardCount,
      total: all.length,
      skipped: all.length - uncachedPaths.length,
      uncached: uncachedPaths.length,
      shards,
      vitestArgs: options.vitestArgs ?? [],
    },
    manifest,
  };
}

export function formatPlanOutputs(plan: FrozenShardPlan): string {
  const parts = Array.from({ length: plan.shardCount }, (_, i) => i + 1);
  return [
    `has_tests=${plan.shardCount > 0 ? "true" : "false"}`,
    `shard_count=${plan.shardCount}`,
    `matrix=${JSON.stringify({ part: parts })}`,
  ].join("\n");
}

export function resolvePlanFiles(
  plan: AnyShardPlan,
  shard?: number,
): { readonly assigned: readonly string[]; readonly vitestArgs: readonly string[]; readonly label: string } {
  if (plan.version === 1) {
    return { assigned: plan.assigned, vitestArgs: plan.vitestArgs, label: plan.shard };
  }
  if (plan.version === 2) {
    if (shard === undefined || !Number.isInteger(shard) || shard < 1 || shard > plan.shards.length) {
      throw new Error(`Invalid --shard "${String(shard)}"; expected integer 1..${plan.shards.length}`);
    }
    return {
      assigned: plan.shards[shard - 1] ?? [],
      vitestArgs: plan.vitestArgs,
      label: `${shard}/${plan.shardCount}`,
    };
  }
  throw new Error(`Unsupported shard plan version: ${String((plan as { version?: unknown }).version)}`);
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

export function extractVitestTimings(reportPath: string, root: string): Record<string, number> {
  const raw = readFileSync(reportPath, "utf8");
  const parsed = JSON.parse(raw) as { testResults?: readonly { name?: unknown; startTime?: unknown; endTime?: unknown }[] };
  if (!Array.isArray(parsed.testResults)) return {};
  const normRoot = safeRealpath(root);
  const resolvedRoot = resolve(root);
  const out: Record<string, number> = {};
  for (const entry of parsed.testResults) {
    if (typeof entry.name !== "string" || typeof entry.startTime !== "number" || typeof entry.endTime !== "number") continue;
    if (!Number.isFinite(entry.startTime) || !Number.isFinite(entry.endTime)) continue;
    let rel = relative(normRoot, safeRealpath(entry.name)).replace(/\\/g, "/");
    if (rel === "" || rel.startsWith("..") || rel.startsWith("/")) {
      rel = relative(resolvedRoot, resolve(entry.name)).replace(/\\/g, "/");
    }
    if (rel === "" || rel.startsWith("..") || rel.startsWith("/")) continue;
    out[rel] = Math.max(1, Math.round(entry.endTime - entry.startTime));
  }
  return out;
}

export function vitestCommand(
  root: string,
  assigned: readonly string[],
): { readonly args: readonly string[]; readonly env: { readonly POL_TEST_ORDER: string } } {
  const own = new Set(assigned);
  const alsoMatched = discoverTestFiles(root).filter((path) => !own.has(path) && assigned.some((filter) => path.includes(filter)));
  return {
    args: ["run", ...assigned, ...alsoMatched.flatMap((path) => ["--exclude", path])],
    env: { POL_TEST_ORDER: JSON.stringify(assigned) },
  };
}

function runVitest(root: string, assigned: readonly string[], vitestArgs: readonly string[], timingsOut?: string): number {
  const bin = join(root, "node_modules", ".bin", "vitest");
  const { args, env: order } = vitestCommand(root, assigned);
  const env = { ...process.env, ...order };
  if (!timingsOut) {
    const res = spawnSync(bin, [...args, ...vitestArgs], { cwd: root, stdio: "inherit", env });
    return res.status ?? 1;
  }
  mkdirSync(dirname(timingsOut), { recursive: true });
  const rawReport = `${timingsOut}.vitest.json`;
  const res = spawnSync(bin, [...args, ...vitestArgs, "--reporter=default", "--reporter=json", `--outputFile=${rawReport}`], {
    cwd: root,
    stdio: "inherit",
    env,
  });
  try {
    if (res.status === 0 && statSync(rawReport, { throwIfNoEntry: false })?.isFile()) {
      const timings = extractVitestTimings(rawReport, root);
      writeTimingsFile(timingsOut, timings);
      console.error(`test-shard: recorded ${Object.keys(timings).length} test timing(s) to ${timingsOut}`);
    }
  } catch (err) {
    console.error(`test-shard: skipped timing extraction: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    rmSync(rawReport, { force: true });
  }
  return res.status ?? 1;
}

function parsePositiveIntFlag(raw: string, flag: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid ${flag} value "${raw}"; expected positive integer`);
  return n;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const argv = process.argv.slice(2);
  let dryRun = false;
  let cacheFile: string | undefined;
  let timingsFile: string | undefined;
  let timingsOut: string | undefined;
  let planOut: string | undefined;
  let planAll: string | undefined;
  let manifestOut: string | undefined;
  let head: string | undefined;
  let tree: string | undefined;
  let maxShards: number | undefined;
  let targetShardMs: number | undefined;
  let runPlan: string | undefined;
  let shardIndex: number | undefined;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--cache-file" && i + 1 < argv.length) {
      cacheFile = argv[++i];
    } else if (arg === "--timings-file" && i + 1 < argv.length) {
      timingsFile = argv[++i];
    } else if (arg === "--timings-out" && i + 1 < argv.length) {
      timingsOut = argv[++i];
    } else if (arg === "--plan-out" && i + 1 < argv.length) {
      planOut = argv[++i];
    } else if (arg === "--plan-all" && i + 1 < argv.length) {
      planAll = argv[++i];
    } else if (arg === "--manifest-out" && i + 1 < argv.length) {
      manifestOut = argv[++i];
    } else if (arg === "--head" && i + 1 < argv.length) {
      head = argv[++i];
    } else if (arg === "--tree" && i + 1 < argv.length) {
      tree = argv[++i];
    } else if (arg === "--max-shards" && i + 1 < argv.length) {
      maxShards = parsePositiveIntFlag(argv[++i] ?? "", "--max-shards");
    } else if (arg === "--target-shard-ms" && i + 1 < argv.length) {
      targetShardMs = parsePositiveIntFlag(argv[++i] ?? "", "--target-shard-ms");
    } else if (arg === "--run-plan" && i + 1 < argv.length) {
      runPlan = argv[++i];
    } else if (arg === "--shard" && i + 1 < argv.length) {
      shardIndex = parsePositiveIntFlag(argv[++i] ?? "", "--shard");
    } else {
      positional.push(arg);
    }
  }

  if (runPlan) {
    const parsed = JSON.parse(readFileSync(runPlan, "utf8")) as AnyShardPlan;
    const { assigned, vitestArgs, label } = resolvePlanFiles(parsed, shardIndex);
    console.error(`test-shard ${label}: running ${assigned.length} file(s)`);
    if (assigned.length === 0) process.exit(0);
    process.exit(runVitest(root, assigned, vitestArgs, timingsOut));
  }

  if (planAll) {
    const { plan, manifest } = buildFrozenShardPlan(root, {
      cacheFile,
      timingsFile,
      maxShards,
      targetShardMs,
      vitestArgs: positional,
      head,
      tree,
    });
    mkdirSync(dirname(planAll), { recursive: true });
    writeFileSync(planAll, `${JSON.stringify(plan)}\n`);
    if (manifestOut) {
      mkdirSync(dirname(manifestOut), { recursive: true });
      writeFileSync(manifestOut, `${JSON.stringify(manifest)}\n`);
    }
    const pct = plan.total > 0 ? ((plan.skipped / plan.total) * 100).toFixed(1) : "0.0";
    console.error(
      `test-shard plan: ${plan.skipped}/${plan.total} cached (${pct}%), ${plan.uncached} uncached -> ${plan.shardCount} shard(s)`,
    );
    console.log(formatPlanOutputs(plan));
    process.exit(0);
  }

  const spec = positional[0] ?? "";
  const extra = positional.slice(1);
  const plan = buildShardPlan(root, spec, cacheFile, extra, timingsFile);
  const pct = plan.total > 0 ? ((plan.cached / plan.total) * 100).toFixed(1) : "0.0";

  if (planOut) {
    mkdirSync(dirname(planOut), { recursive: true });
    writeFileSync(planOut, `${JSON.stringify(plan)}\n`);
    console.error(
      `test-shard ${plan.shard}: ${plan.cached}/${plan.total} cached (${pct}%), ${plan.uncached} uncached -> running ${plan.assigned.length} file(s)`,
    );
    console.log(`empty=${plan.assigned.length === 0 ? "true" : "false"}`);
    process.exit(0);
  }

  if (dryRun) {
    console.log(
      `shard ${plan.shard}: ${plan.assigned.length} files (${plan.cached}/${plan.total} cached, top 5: ${plan.assigned.slice(0, 5).join(", ")})`,
    );
    process.exit(0);
  }

  console.error(`test-shard ${plan.shard}: ${plan.cached}/${plan.total} cached (${pct}%), running ${plan.assigned.length} file(s)`);
  if (plan.assigned.length === 0) process.exit(0);
  process.exit(runVitest(root, plan.assigned, extra, timingsOut));
}
