import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { loadPassSet, writePassCacheFile } from "./test-cache.ts";
import { computeAllTestDigests } from "./test-digests.ts";

export interface LocalArgs {
  readonly all: boolean;
  readonly dryRun: boolean;
  readonly filters: readonly string[];
  readonly vitestFlags: readonly string[];
}

export interface LocalPlan {
  readonly selected: readonly string[];
  readonly cached: readonly string[];
  readonly run: readonly string[];
}

export interface FileOutcome {
  readonly path: string;
  readonly passed: boolean;
}

export function parseLocalArgs(argv: readonly string[]): LocalArgs {
  let all = false;
  let dryRun = false;
  const filters: string[] = [];
  const vitestFlags: string[] = [];
  for (const arg of argv) {
    if (arg === "--all") all = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg.startsWith("-")) vitestFlags.push(arg);
    else filters.push(arg.replace(/^\.\//, ""));
  }
  return { all, dryRun, filters, vitestFlags };
}

export function localCacheFile(root: string, platform: string, arch: string, nodeVersion: string): string {
  const major = /^v?(\d+)/.exec(nodeVersion)?.[1] ?? "unknown";
  return join(root, "node_modules", ".cache", "pol-test-pass", `${platform}-${arch}-node${major}.json`);
}

export function planLocalRun(digests: ReadonlyMap<string, string>, passed: ReadonlySet<string>, args: LocalArgs): LocalPlan {
  const selected = [...digests.keys()].filter((p) => args.filters.length === 0 || args.filters.some((f) => p.includes(f))).sort();
  const cached = args.all ? [] : selected.filter((p) => passed.has(digests.get(p) ?? ""));
  const skip = new Set(cached);
  return { selected, cached, run: selected.filter((p) => !skip.has(p)) };
}

export function outcomesOf(root: string, reportJson: string): FileOutcome[] {
  const report = JSON.parse(reportJson) as {
    testResults?: { name?: unknown; status?: unknown; assertionResults?: { status?: unknown }[] }[];
  };
  const out: FileOutcome[] = [];
  for (const file of report.testResults ?? []) {
    if (typeof file.name !== "string") continue;
    const results = file.assertionResults ?? [];
    const passed =
      file.status === "passed" &&
      results.some((r) => r.status === "passed") &&
      results.every((r) => r.status === "passed" || r.status === "skipped");
    out.push({ path: relative(root, file.name).split("\\").join("/"), passed });
  }
  return out;
}

export function digestsToRecord(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  ran: readonly string[],
  outcomes: readonly FileOutcome[],
): string[] {
  const ranSet = new Set(ran);
  const out: string[] = [];
  for (const { path, passed } of outcomes) {
    const digest = before.get(path);
    if (passed && ranSet.has(path) && digest !== undefined && after.get(path) === digest) out.push(digest);
  }
  return out;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const args = parseLocalArgs(process.argv.slice(2));
  const cacheFile = localCacheFile(root, process.platform, process.arch, process.version);
  const before = computeAllTestDigests(root);
  const plan = planLocalRun(before, loadPassSet(cacheFile), args);

  if (plan.selected.length === 0) {
    console.error(`test-local: no test file matches ${args.filters.join(", ")}`);
    process.exit(1);
  }
  console.error(
    `test-local: ${plan.cached.length}/${plan.selected.length} test file(s) already passed with these exact inputs, running ${plan.run.length}`,
  );
  if (args.dryRun) {
    for (const path of plan.run) console.log(path);
    process.exit(0);
  }
  if (plan.run.length === 0) process.exit(0);

  const tmp = mkdtempSync(join(tmpdir(), "pol-test-local-"));
  const reportFile = join(tmp, "report.json");
  const bin = join(root, "node_modules", ".bin", "vitest");
  const res = spawnSync(
    bin,
    ["run", ...plan.run, "--reporter=default", "--reporter=json", `--outputFile.json=${reportFile}`, ...args.vitestFlags],
    { cwd: root, stdio: "inherit" },
  );

  let recorded = 0;
  try {
    const record = digestsToRecord(before, computeAllTestDigests(root), plan.run, outcomesOf(root, readFileSync(reportFile, "utf8")));
    if (record.length > 0) writePassCacheFile(cacheFile, record);
    recorded = record.length;
  } catch (err) {
    console.error(`test-local: nothing recorded (${(err as Error).message})`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.error(`test-local: recorded ${recorded}/${plan.run.length} passing file(s) in ${relative(root, cacheFile)}`);
  process.exit(res.status ?? 1);
}
