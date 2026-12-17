import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exeDevSandbox, flySpritesSandbox, type SandboxBackend, type SandboxExecRequest, type SandboxExecResult } from "@pol/svc-agent";

export interface BenchTarget {
  readonly name: string;
  readonly backend: SandboxBackend;
  readonly microsPerSecond: number;
  readonly note: string;
}

interface BenchStep {
  readonly label: string;
  readonly language: SandboxExecRequest["language"];
  readonly code: string;
}

export interface BenchSample {
  readonly ttftMs: number;
  readonly warmBorrowMs: number;
  readonly endToEndMs: number;
  readonly heldMs: number;
  readonly costMicros: number;
}

export interface BenchRow {
  readonly target: string;
  readonly note: string;
  readonly rounds: number;
  readonly ok: number;
  readonly microsPerSecond: number;
  readonly ttftMs?: number;
  readonly warmBorrowMs?: number;
  readonly endToEndMs?: number;
  readonly costMicros?: number;
  readonly errors: readonly string[];
}

const WARM_PROBES = 3;
const STEP_TIMEOUT_MS = 120_000;

export const DRAFT_STEPS: readonly BenchStep[] = [
  {
    label: "stage",
    language: "sh",
    code: 'mkdir -p draft && i=0; while [ $i -lt 400 ]; do echo "[$i] Neighbours met at the garden to plan the autumn planting, part $i."; i=$((i+1)); done > draft/transcript.txt && wc -l < draft/transcript.txt',
  },
  {
    label: "digest",
    language: "js",
    code: [
      "import { createHash } from 'node:crypto';",
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "const lines = readFileSync('draft/transcript.txt', 'utf8').trim().split('\\n');",
      "let digest = '';",
      "for (let round = 0; round < 4000; round++) digest = createHash('sha256').update(digest + lines[round % lines.length]).digest('hex');",
      "const words = new Map();",
      "for (const line of lines) for (const word of line.toLowerCase().match(/[a-z]+/g) ?? []) words.set(word, (words.get(word) ?? 0) + 1);",
      "const top = [...words].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([word, n]) => '- ' + word + ': ' + n);",
      "writeFileSync('draft/recap.md', '# Garden recap\\n\\n' + top.join('\\n') + '\\n\\nDigest ' + digest.slice(0, 12) + '\\n');",
      "console.log(top.length, digest.slice(0, 12));",
    ].join("\n"),
  },
  {
    label: "package",
    language: "sh",
    code: "tar -czf draft.tgz draft && ls -l draft.tgz | awk '{print $5}'",
  },
];

function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

async function checked(backend: SandboxBackend, req: SandboxExecRequest, label: string): Promise<SandboxExecResult> {
  const result = await backend.exec(req);
  if (result.exitCode !== 0 || result.timedOut) {
    throw new Error(`${label} exited ${result.exitCode}${result.timedOut ? " (timed out)" : ""}: ${result.stderr.trim().slice(0, 160)}`);
  }
  return result;
}

export async function benchOnce(
  target: BenchTarget,
  sessionId: string,
  now: () => number = performance.now.bind(performance),
): Promise<BenchSample> {
  const { backend } = target;
  const base = { timeoutMs: STEP_TIMEOUT_MS, sessionId, allowNet: false } as const;
  const started = now();
  try {
    await backend.ensureSession?.(sessionId, STEP_TIMEOUT_MS);
    await checked(backend, { ...base, code: "echo ready", language: "sh" }, "first command");
    const ttftMs = now() - started;
    const warm: number[] = [];
    for (let i = 0; i < WARM_PROBES; i++) {
      const at = now();
      await checked(backend, { ...base, code: "true", language: "sh" }, "warm probe");
      warm.push(now() - at);
    }
    for (const step of DRAFT_STEPS) await checked(backend, { ...base, code: step.code, language: step.language }, step.label);
    const endToEndMs = now() - started;
    return { ttftMs, warmBorrowMs: median(warm) ?? 0, endToEndMs, heldMs: endToEndMs, costMicros: 0 };
  } finally {
    await backend.closeSession?.(sessionId);
  }
}

export async function runBench(targets: readonly BenchTarget[], rounds: number, now?: () => number): Promise<BenchRow[]> {
  const rows: BenchRow[] = [];
  for (const target of targets) {
    const samples: BenchSample[] = [];
    const errors: string[] = [];
    for (let round = 0; round < rounds; round++) {
      try {
        const sample = await benchOnce(target, `bench-${Date.now().toString(36)}-${round}`, now);
        samples.push({ ...sample, costMicros: Math.ceil((sample.heldMs / 1000) * target.microsPerSecond) });
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
    const pick = (key: keyof BenchSample) => median(samples.map((sample) => Math.round(sample[key])));
    const ttftMs = pick("ttftMs");
    const warmBorrowMs = pick("warmBorrowMs");
    const endToEndMs = pick("endToEndMs");
    const costMicros = pick("costMicros");
    rows.push({
      target: target.name,
      note: target.note,
      rounds,
      ok: samples.length,
      microsPerSecond: target.microsPerSecond,
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      ...(warmBorrowMs !== undefined ? { warmBorrowMs } : {}),
      ...(endToEndMs !== undefined ? { endToEndMs } : {}),
      ...(costMicros !== undefined ? { costMicros } : {}),
      errors,
    });
  }
  return rows;
}

const cell = (value: number | undefined, unit = "") => (value === undefined ? "—" : `${value.toLocaleString("en-US")}${unit}`);

export function benchTable(rows: readonly BenchRow[]): string {
  const head = "| Backend | OK | First command (TTFT) | Warm borrow (median) | End to end per draft | Cost per draft | Rate |";
  const rule = "| --- | --- | --- | --- | --- | --- | --- |";
  const body = rows.map(
    (row) =>
      `| ${row.target} | ${row.ok}/${row.rounds} | ${cell(row.ttftMs, " ms")} | ${cell(row.warmBorrowMs, " ms")} | ${cell(row.endToEndMs, " ms")} | ${cell(row.costMicros, " µ$")} | ${row.microsPerSecond} µ$/s |`,
  );
  return [head, rule, ...body].join("\n");
}

export function benchReport(rows: readonly BenchRow[], skipped: readonly string[], at: Date): string {
  const notes = rows.map((row) => `- ${row.target}: ${row.note}${row.errors.length > 0 ? ` Errors: ${row.errors.join("; ")}` : ""}`);
  return [
    `# Sandbox benchmark, ${at.toISOString()}`,
    "",
    `Each round opens a fresh session, runs one command (TTFT), ${WARM_PROBES} warm probes (median shown), then a ${DRAFT_STEPS.length}-step draft workload (${DRAFT_STEPS.map((step) => step.label).join(", ")}), and closes the session. Figures are medians across rounds.`,
    "Cost is held seconds times the configured rate, not a provider invoice.",
    "",
    benchTable(rows),
    "",
    ...notes,
    ...skipped.map((line) => `- Not measured: ${line}`),
    "",
  ].join("\n");
}

export function localProcessSandbox(): SandboxBackend {
  const homes = new Map<string, string>();
  const home = (sessionId: string) => {
    let dir = homes.get(sessionId);
    if (!dir) {
      dir = mkdtempSync(join(tmpdir(), "pol-bench-"));
      homes.set(sessionId, dir);
    }
    return dir;
  };
  return {
    name: "local-process",
    async exec(req) {
      const dir = home(req.sessionId ?? "once");
      const ext = req.language === "js" ? "mjs" : req.language === "py" ? "py" : "sh";
      const file = join(dir, `.run.${ext}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, req.code);
      const bin = req.language === "js" ? process.execPath : req.language === "py" ? "python3" : "sh";
      return new Promise<SandboxExecResult>((resolve) => {
        const child = spawn(bin, [file], { cwd: dir, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), req.timeoutMs);
        child.stdout.on("data", (chunk) => {
          stdout += String(chunk);
        });
        child.stderr.on("data", (chunk) => {
          stderr += String(chunk);
        });
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          resolve({ stdout, stderr, exitCode: code ?? 137, ...(signal === "SIGKILL" ? { timedOut: true } : {}) });
        });
      });
    },
    async closeSession(sessionId) {
      const dir = homes.get(sessionId);
      homes.delete(sessionId);
      if (dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}

function flag(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const rounds = Number(flag(args, "--rounds") ?? 3);
  const out = flag(args, "--out");
  const exeRate = Number(flag(args, "--exe-rate") ?? 30);
  const spritesRate = Number(flag(args, "--sprites-rate") ?? 30);
  const targets: BenchTarget[] = [];
  const skipped: string[] = [];
  const exeToken = process.env.EXE_TOKEN;
  const spritesToken = process.env.SPRITES_TOKEN;
  if (exeToken) {
    targets.push({
      name: "exe.dev",
      backend: exeDevSandbox({
        baseUrl: process.env.EXE_BASE ?? "https://exe.dev",
        token: () => exeToken,
        image: process.env.EXE_IMAGE ?? "exeuntu",
        egress: "none",
        namePrefix: "pol-bench-",
      }),
      microsPerSecond: exeRate,
      note: "exe.dev through exeDevSandbox, egress none.",
    });
  } else skipped.push("exe.dev (set EXE_TOKEN to measure it).");
  if (spritesToken) {
    targets.push({
      name: "fly-sprites",
      backend: flySpritesSandbox({ token: () => spritesToken, namePrefix: "pol-bench-", egress: () => "none" }),
      microsPerSecond: spritesRate,
      note: "Fly Sprites through flySpritesSandbox, deny-all network policy.",
    });
  } else skipped.push("Fly Sprites (set SPRITES_TOKEN to measure it).");
  targets.push({
    name: "local-process",
    backend: localProcessSandbox(),
    microsPerSecond: 0,
    note: "Baseline: child processes on this machine, no VM and no isolation. It shows the workload's own cost, not a cloud option.",
  });
  const rows = await runBench(targets, rounds);
  const report = benchReport(rows, skipped, new Date());
  if (out) writeFileSync(out, report);
  process.stdout.write(report);
  await Promise.allSettled(targets.map((target) => target.backend.dispose?.()));
  if (rows.some((row) => row.ok === 0)) process.exitCode = 1;
}
