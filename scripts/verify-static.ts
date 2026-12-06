import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { check as checkComments, listAt as commentsAt } from "./check-comments.ts";
import { check as checkCommits, checkReleaseHygiene, messagesSince, releaseChangesSince } from "./check-commits.ts";
import { check as checkDeps, listAt as depsAt, fixForProblem, rulesAt } from "./check-deps.ts";
import { checkDocs, type DocProblem } from "./check-docs.ts";
import { checkEntrypoints } from "./check-entrypoints.ts";
import { check as checkExplicit, listAt as explicitAt } from "./check-explicit.ts";
import { check as checkFeatures } from "./check-features.ts";
import { check as checkGarden, listAt as gardenAt } from "./check-garden.ts";
import { checkAllMarket } from "./check-market.ts";
import { check as checkUi, listAt as uiAt } from "./check-ui.ts";
import { checkWords } from "./check-words.ts";
import { listCssAt } from "./css-audit.ts";

export interface GateResult {
  readonly name: string;
  readonly ok: boolean;
  readonly lines: readonly string[];
}

const PROC_GATES = new Set(["check", "typecheck"]);
const LANE_A = new Set(["check:ui", "check:explicit", "check:entrypoints", "check:deps", "check:features"]);
const LANE_B = new Set(["check:comments", "check:garden", "check:words", "check:docs", "check:commits"]);

function formatDocProblem(p: DocProblem): string {
  return `[${p.rule}] ${p.file}:${p.line}:${p.col} — ${p.message}\n  Fix: ${p.fix}`;
}

function runSpawnedGate(root: string, name: string, bin: string, args: readonly string[]): Promise<GateResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.once("error", (e) => resolve({ name, ok: false, lines: [String(e)] }));
    child.once("close", (code) => {
      const stdout = Buffer.concat(out).toString("utf8").trim();
      const stderr = Buffer.concat(err).toString("utf8").trim();
      const lines = [stdout, stderr].filter((s) => s !== "");
      resolve({ name, ok: code === 0, lines });
    });
  });
}

export async function runBuiltinGate(root: string, name: string): Promise<GateResult> {
  switch (name) {
    case "check":
      return runSpawnedGate(root, name, join(root, "node_modules", ".bin", "biome"), ["check", "."]);
    case "typecheck":
      return runSpawnedGate(root, name, join(root, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.json"]);
    case "check:entrypoints": {
      const problems = checkEntrypoints(root);
      return problems.length === 0
        ? { name, ok: true, lines: ["entry points: only profiles start pol"] }
        : { name, ok: false, lines: [`entry points:\n${problems.map((p) => `  - ${p}`).join("\n")}`] };
    }
    case "check:ui": {
      const problems = checkUi(root, uiAt(root, "origin/main"), listCssAt(root, "origin/main"));
      return problems.length === 0
        ? {
            name,
            ok: true,
            lines: ["ok  the front end's standard holds where it is checked (scripts/check-ui-exempt.json lists what came before it)"],
          }
        : { name, ok: false, lines: problems.map((p) => `BAD ${p}`) };
    }
    case "check:deps": {
      const problems = checkDeps(root, depsAt(root, "origin/main"), false, rulesAt(root, "origin/main"));
      if (problems.length === 0) {
        return {
          name,
          ok: true,
          lines: [
            "ok  each package lists what it imports, none imports another back, each imports what its kind may (scripts/check-deps-exempt.json lists what came before)",
          ],
        };
      }
      const lines: string[] = [];
      for (const p of problems) {
        lines.push(`BAD ${p}`);
        const fix = fixForProblem(p);
        if (fix) lines.push(`    ${fix}`);
      }
      return { name, ok: false, lines };
    }
    case "check:explicit": {
      const problems = checkExplicit(root, explicitAt(root, "origin/main"));
      return problems.length === 0
        ? { name, ok: true, lines: ["ok  explicitness rules hold (scripts/check-explicit-exempt.json ratchets legacy debt)"] }
        : { name, ok: false, lines: problems.map((p) => `BAD ${p}`) };
    }
    case "check:comments": {
      const problems = checkComments(root, commentsAt(root, "origin/main"));
      return problems.length === 0
        ? {
            name,
            ok: true,
            lines: ["ok  zero implementation or internal comments (scripts/check-comments-exempt.json ratchets legacy comments downward)"],
          }
        : { name, ok: false, lines: problems.map((p) => `BAD ${p}`) };
    }
    case "check:garden": {
      const problems = checkGarden(root, gardenAt(root, "origin/main"));
      return problems.length === 0
        ? {
            name,
            ok: true,
            lines: ["ok  codebase garden is pruned (scripts/check-garden-exempt.json ratchets legacy dead code downward)"],
          }
        : { name, ok: false, lines: problems.map((p) => `BAD ${p}`) };
    }
    case "check:features": {
      const problems = checkFeatures(root, false);
      return problems.length === 0
        ? { name, ok: true, lines: ["ok  docs/feature-map.json matches all shell routes and workshop apps"] }
        : { name, ok: false, lines: problems.map((p) => `BAD ${p}`) };
    }
    case "check:docs": {
      const problems = checkDocs(root);
      return problems.length === 0
        ? { name, ok: true, lines: ["ok  documentation links, paths, tombstones, and gate/skill tables hold"] }
        : { name, ok: false, lines: problems.map(formatDocProblem) };
    }
    case "check:commits": {
      const messages = messagesSince(root, "origin/main");
      const problems = [...checkCommits(messages)];
      if (process.env.POL_RELEASE !== "1") {
        problems.push(...checkReleaseHygiene(releaseChangesSince(root, "origin/main")));
      }
      return problems.length === 0
        ? { name, ok: true, lines: [`ok  the ${messages.length} commit message(s) not on origin/main are in English and release-clean`] }
        : { name, ok: false, lines: problems.map((p) => `BAD ${p}`) };
    }
    case "check:words": {
      const exempt = JSON.parse(readFileSync(join(root, "scripts/check-words-exempt.json"), "utf8")) as string[];
      const problems = checkWords(root, exempt);
      return problems.length === 0
        ? {
            name,
            ok: true,
            lines: ["ok  the code says its sentences in English (scripts/check-words-exempt.json lists the files not yet moved)"],
          }
        : { name, ok: false, lines: problems };
    }
    case "check:market": {
      const failed = await checkAllMarket();
      return { name, ok: failed === 0, lines: [] };
    }
    default: {
      const res = spawnSync("npm", ["run", "--silent", name], { cwd: root, encoding: "utf8" });
      const lines = [res.stdout?.trim(), res.stderr?.trim()].filter((s): s is string => Boolean(s));
      return { name, ok: res.status === 0, lines };
    }
  }
}

export function parseGateArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of args) {
    const m = /^npm\s+run\s+(\S+)$/.exec(raw.trim());
    out.push(m?.[1] ?? raw.trim());
  }
  return out.filter((s) => s !== "");
}

function runWorkerLane(root: string, gates: readonly string[]): Promise<GateResult[]> {
  if (gates.length === 0) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { root, gates },
    });
    worker.once("message", (results: GateResult[]) => resolve(results));
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code !== 0) reject(new Error(`verify-static worker exited with code ${code}`));
    });
  });
}

if (!isMainThread && parentPort) {
  const { root, gates } = workerData as { root: string; gates: readonly string[] };
  const results: GateResult[] = [];
  for (const gate of gates) {
    results.push(await runBuiltinGate(root, gate));
  }
  parentPort.postMessage(results);
} else if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const requested = parseGateArgs(process.argv.slice(2));
  const gates =
    requested.length > 0
      ? requested
      : [
          "check",
          "typecheck",
          "check:entrypoints",
          "check:ui",
          "check:deps",
          "check:explicit",
          "check:comments",
          "check:garden",
          "check:features",
          "check:docs",
          "check:commits",
          "check:market",
          "check:words",
        ];

  const proc = gates.filter((g) => PROC_GATES.has(g));
  const laneA = gates.filter((g) => LANE_A.has(g));
  const laneB = gates.filter((g) => LANE_B.has(g));
  const laneC = gates.filter((g) => g === "check:market");
  const extra = gates.filter((g) => !PROC_GATES.has(g) && !LANE_A.has(g) && !LANE_B.has(g) && g !== "check:market");

  const [resProc, resB, resC, resA, resExtra] = await Promise.all([
    Promise.all(proc.map((gate) => runBuiltinGate(root, gate))),
    runWorkerLane(root, laneB),
    runWorkerLane(root, laneC),
    (async (): Promise<GateResult[]> => {
      const out: GateResult[] = [];
      for (const gate of laneA) out.push(await runBuiltinGate(root, gate));
      return out;
    })(),
    (async (): Promise<GateResult[]> => {
      const out: GateResult[] = [];
      for (const gate of extra) out.push(await runBuiltinGate(root, gate));
      return out;
    })(),
  ]);

  const byName = new Map<string, GateResult>();
  for (const r of [...resProc, ...resA, ...resB, ...resC, ...resExtra]) byName.set(r.name, r);

  let failed = false;
  for (const gate of gates) {
    const r = byName.get(gate);
    if (!r) continue;
    for (const line of r.lines) {
      if (r.ok) console.log(line);
      else console.error(line);
    }
    if (!r.ok) failed = true;
  }
  if (failed) process.exit(1);
}
