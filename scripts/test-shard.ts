import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { computeAllTestDigests, loadPassSet, loadTimingsFile, writeTimingsFile } from "./test-cache.ts";

const ROOTS = ["apps", "packages", "market", "scripts"] as const;
const SKIP = new Set(["node_modules", "dist", ".git", ".worktrees", ".delta", ".claude", ".cache"]);
export const MIN_TIMING_WEIGHT_MS = 200;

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

function runVitest(
  root: string,
  assigned: readonly string[],
  vitestArgs: readonly string[],
  timingsOut?: string,
  planFile?: string,
): number {
  const bin = join(root, "node_modules", ".bin", "vitest");
  const env = planFile ? { ...process.env, POL_TEST_PLAN: resolve(planFile) } : process.env;
  if (!timingsOut) {
    const res = spawnSync(bin, ["run", ...assigned, ...vitestArgs], { cwd: root, stdio: "inherit", env });
    return res.status ?? 1;
  }
  mkdirSync(dirname(timingsOut), { recursive: true });
  const rawReport = `${timingsOut}.vitest.json`;
  const res = spawnSync(bin, ["run", ...assigned, ...vitestArgs, "--reporter=default", "--reporter=json", `--outputFile=${rawReport}`], {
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

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const argv = process.argv.slice(2);
  let dryRun = false;
  let cacheFile: string | undefined;
  let timingsFile: string | undefined;
  let timingsOut: string | undefined;
  let planOut: string | undefined;
  let runPlan: string | undefined;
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
    } else if (arg === "--run-plan" && i + 1 < argv.length) {
      runPlan = argv[++i];
    } else {
      positional.push(arg);
    }
  }

  if (runPlan) {
    const plan = JSON.parse(readFileSync(runPlan, "utf8")) as ShardPlan;
    if (plan.assigned.length === 0) process.exit(0);
    process.exit(runVitest(root, plan.assigned, plan.vitestArgs, timingsOut, runPlan));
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
