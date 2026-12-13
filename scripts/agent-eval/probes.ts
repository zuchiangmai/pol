import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import cases from "./cases.json" with { type: "json" };

interface Report {
  testResults: { name: string; assertionResults: { title: string; status: string }[] }[];
}

const probes = new Map<string, { file: string; name: string; ids: string[] }>();
const unmapped: string[] = [];
for (const { id, probe } of cases) {
  if (!probe) {
    unmapped.push(id);
    continue;
  }
  const key = `${probe.file}#${probe.name}`;
  const entry = probes.get(key) ?? { ...probe, ids: [] };
  entry.ids.push(id);
  probes.set(key, entry);
}

export function summarize(report: Report) {
  const results = Array.from(probes.values(), (probe) => {
    const matches = report.testResults
      .filter((suite) => suite.name === probe.file || suite.name.replaceAll("\\", "/").endsWith(`/${probe.file}`))
      .flatMap((suite) => suite.assertionResults.filter((test) => test.title === probe.name));
    const status = matches.length > 1 ? "ambiguous" : (matches[0]?.status ?? "missing");
    return { ...probe, status };
  });
  return { unmapped, results };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const run = args[0] === "--run";
  const file = run ? args[1] : args[0];
  if (!file || args.length !== (run ? 2 : 1)) throw new Error("Usage: node scripts/agent-eval/probes.ts [--run] report.json");
  const report = resolve(file);
  if (run) {
    if (existsSync(report)) throw new Error("Choose a new report path for each run.");
    const root = resolve(import.meta.dirname, "../..");
    const files = [...new Set(Array.from(probes.values(), (probe) => probe.file))];
    const names = Array.from(probes.values(), (probe) => probe.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const result = spawnSync(
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        ...files,
        "-t",
        `(?:${names.join("|")})$`,
        "--maxWorkers=1",
        "--testTimeout=120000",
        "--hookTimeout=120000",
        "--reporter=json",
        `--outputFile=${report}`,
      ],
      { cwd: root, stdio: ["ignore", 2, 2] },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = 1;
  }
  const summary = summarize(JSON.parse(readFileSync(report, "utf8")));
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (summary.results.some((entry) => entry.status !== "passed")) process.exitCode = 1;
}
