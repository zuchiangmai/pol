import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, beforeEach } from "vitest";
import type { CliIo } from "../src/command.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");

export function runPol(
  args: readonly string[],
  opts?: { readonly env?: Readonly<Record<string, string | undefined>>; readonly input?: string },
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const mergedEnv = { ...process.env };
  if (opts?.env) {
    for (const [k, v] of Object.entries(opts.env)) {
      if (v === undefined) delete mergedEnv[k];
      else mergedEnv[k] = v;
    }
  }
  const result = spawnSync(process.execPath, [POL_BIN, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: mergedEnv,
    ...(opts?.input !== undefined ? { input: opts.input } : {}),
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

export function captureIo(overrides: { readonly readStdin?: () => string; readonly isTTY?: boolean } = {}): {
  readonly io: CliIo;
  readonly out: string[];
  readonly err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      ...(overrides.readStdin ? { readStdin: overrides.readStdin } : {}),
      isTTY: overrides.isTTY ?? false,
    },
    out,
    err,
  };
}

export let dir: string;
const extraDirs: string[] = [];

export function trackDir(target: string): string {
  extraDirs.push(target);
  return target;
}

function stopAndCleanDir(targetDir: string): void {
  const metaPath = join(targetDir, "daemon.json");
  let pidToKill: number | undefined;
  let sockPath: string | undefined;
  try {
    const st = lstatSync(metaPath, { throwIfNoEntry: false });
    if (st && !st.isSymbolicLink() && st.isFile()) {
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { pid?: unknown; socket?: unknown };
      if (typeof meta.pid === "number") pidToKill = meta.pid;
      if (typeof meta.socket === "string") sockPath = meta.socket;
    }
  } catch {}
  try {
    runPol(["daemon", "stop", "--dir", targetDir, "--json"]);
  } catch {}
  if (pidToKill !== undefined && pidToKill > 0) {
    try {
      process.kill(pidToKill, "SIGKILL");
    } catch {}
  }
  if (sockPath && existsSync(sockPath)) {
    try {
      rmSync(sockPath, { force: true });
    } catch {}
  }
  rmSync(targetDir, { recursive: true, force: true });
}

beforeAll(() => {
  if (!existsSync(POL_BIN)) {
    execFileSync(join(REPO_ROOT, "node_modules", ".bin", "rolldown"), ["-c", "apps/cli/rolldown.config.mjs"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
  }
}, 60_000);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-d-"));
});

afterEach(() => {
  stopAndCleanDir(dir);
  while (extraDirs.length > 0) {
    const next = extraDirs.pop();
    if (next) stopAndCleanDir(next);
  }
});
