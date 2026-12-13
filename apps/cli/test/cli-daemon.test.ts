import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runCompletionCli } from "@pol/command/completion";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { type CliIo, runCommandCli, runResumeCli } from "../src/command.ts";
import { runDaemonCli } from "../src/daemon.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");

function runPol(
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

function captureIo(overrides: { readonly readStdin?: () => string; readonly isTTY?: boolean } = {}): {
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

let dir: string;
const extraDirs: string[] = [];

function trackDir(target: string): string {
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

test("daemon help, completion, usage errors, and read-only status/stop on missing dir", async () => {
  const mainHelp = runPol(["--help"]);
  expect(mainHelp.status).toBe(0);
  expect(mainHelp.stdout).toContain("pol daemon <start|status|stop>");
  expect(mainHelp.stdout).toContain("--daemon");
  expect(mainHelp.stdout).toContain("pol tui --local");
  expect(mainHelp.stdout).toContain("pol identity whoami --local");
  expect(mainHelp.stdout).toContain("--no-daemon");

  const daemonHelp = runPol(["daemon", "--help"]);
  expect(daemonHelp.status).toBe(0);
  expect(daemonHelp.stdout).toContain("pol daemon start");
  expect(daemonHelp.stdout).toContain("pol daemon status");
  expect(daemonHelp.stdout).toContain("pol daemon stop");
  expect(daemonHelp.stdout).toContain("pol notes list --local --daemon --json");
  expect(daemonHelp.stdout).toContain("pol config set daemon true");

  const helpAlias = runPol(["--help", "daemon"]);
  expect(helpAlias.status).toBe(0);
  expect(helpAlias.stdout).toContain("pol daemon start");

  for (const sub of ["start", "status", "stop"] as const) {
    const cap = captureIo();
    expect(await runDaemonCli([sub, "--help"], cap.io)).toBe(0);
    expect(cap.out.join("\n")).toContain(`Usage: pol daemon ${sub}`);
  }

  for (const shell of ["bash", "zsh", "fish"] as const) {
    const cap = captureIo();
    expect(runCompletionCli([shell], cap.io)).toBe(0);
    const script = cap.out.join("\n");
    expect(script).toContain("daemon");
    expect(script).toContain(shell === "fish" ? "'daemon'" : "--daemon");
  }

  const badSub = captureIo();
  expect(await runDaemonCli(["bogus", "--json"], badSub.io)).toBe(2);
  expect(JSON.parse(badSub.out[0] ?? "{}")).toMatchObject({ ok: false, error: { code: "invalid" } });

  const badIdle = captureIo();
  expect(await runDaemonCli(["start", "--idle-ms", "100", "--dir", dir, "--json"], badIdle.io)).toBe(2);
  expect(JSON.parse(badIdle.out[0] ?? "{}")).toMatchObject({ ok: false, error: { code: "invalid" } });

  const missingDir = join(dir, "never-created");
  const statusMissing = captureIo();
  expect(await runDaemonCli(["status", "--dir", missingDir, "--json"], statusMissing.io)).toBe(0);
  expect(JSON.parse(statusMissing.out[0] ?? "{}")).toEqual({ ok: true, data: { running: false, dataDir: resolve(missingDir) } });
  expect(existsSync(missingDir)).toBe(false);

  const stopMissing = captureIo();
  expect(await runDaemonCli(["stop", "--dir", missingDir, "--json"], stopMissing.io)).toBe(0);
  expect(JSON.parse(stopMissing.out[0] ?? "{}")).toEqual({ ok: true, data: { stopped: false, dataDir: resolve(missingDir) } });
  expect(existsSync(missingDir)).toBe(false);
}, 30_000);

test("daemon status and terminal settings distinguish preference from a running process", async () => {
  const { client } = await import("../src/tui/client.ts");
  const { loadPage } = await import("../src/tui/pages.ts");
  const settings = async () => {
    const page = await loadPage(client({ dir, local: true }), "Settings", new AbortController().signal, { schemas: [] });
    if (page.kind !== "list") throw new Error("Expected Settings");
    return Object.fromEntries(page.items.map((row) => [row.title, row.meta]));
  };
  const status = () => runPol(["daemon", "status", "--dir", dir]);
  expect(status().stdout).toContain("pol daemon start");
  expect(runPol(["config", "set", "daemon", "true", "--dir", dir]).status).toBe(0);
  expect(await settings()).toMatchObject({ Daemon: "On", "Daemon Status": "Stopped" });
  expect(existsSync(join(dir, "daemon.json"))).toBe(false);
  expect(runPol(["daemon", "start", "--dir", dir, "--local", "--json"]).status).toBe(0);
  expect(status().stdout).toContain("--daemon");
  expect(await settings()).toMatchObject({ Daemon: "On", "Daemon Status": "Running" });
  expect(runPol(["config", "set", "daemon", "false", "--dir", dir]).status).toBe(0);
  expect(await settings()).toMatchObject({ Daemon: "Off", "Daemon Status": "Running" });
  expect(runPol(["daemon", "stop", "--dir", dir, "--json"]).status).toBe(0);
  expect(await settings()).toMatchObject({ Daemon: "Off", "Daemon Status": "Stopped" });
}, 30000);

test("daemon uses the invoking shell's read timeout and ignores its startup value", () => {
  const base = ["--dir", dir, "--local", "--json"];
  const invalid = { env: { POL_READ_TIMEOUT_MS: "invalid" } };
  const clean = { env: { POL_READ_TIMEOUT_MS: undefined } };
  expect(runPol(["daemon", "start", ...base], invalid).status).toBe(0);
  const args = ["notes", "list", "--daemon", ...base];
  expect(runPol(args, clean).status).toBe(0);
  expect(runPol([...args, "--input", "{}"], clean).status).toBe(0);
  expect(runPol([...args, "--read-timeout-ms", "200"], invalid).status).toBe(0);
  const failed = runPol(args, invalid);
  expect(failed.status).toBe(2);
  expect(JSON.parse(failed.stdout).error.nextStep).toContain("POL_READ_TIMEOUT_MS");
}, 30000);

test("daemon start idempotency, conflict guard, socket 0600 permissions, long path fallback, and stop cleanup", async () => {
  const started = runPol(["daemon", "start", "--dir", dir, "--local", "--json"]);
  expect(started.status, started.stderr).toBe(0);
  const startJson = JSON.parse(started.stdout) as {
    ok: boolean;
    data: { status: string; pid: number; socket: string; dataDir: string; city: string; local: boolean; idleMs: number };
  };
  expect(startJson.ok).toBe(true);
  expect(startJson.data.status).toBe("running");
  expect(startJson.data.pid).toBeGreaterThan(0);
  expect(startJson.data.dataDir).toBe(resolve(dir));
  expect(startJson.data.local).toBe(true);
  expect(startJson.data.idleMs).toBe(600_000);

  const sockStat = lstatSync(startJson.data.socket);
  expect(sockStat.isSocket()).toBe(true);
  expect(sockStat.isSymbolicLink()).toBe(false);
  expect(sockStat.mode & 0o777).toBe(0o600);

  const dirStat = lstatSync(dirname(startJson.data.socket));
  expect(dirStat.mode & 0o777).toBe(0o700);

  const metaStat = lstatSync(join(dir, "daemon.json"));
  expect(metaStat.mode & 0o777).toBe(0o600);

  const second = captureIo();
  expect(await runDaemonCli(["start", "--dir", dir, "--local", "--json"], second.io)).toBe(0);
  const secondJson = JSON.parse(second.out[0] ?? "{}") as { ok: boolean; data: { pid: number; socket: string } };
  expect(secondJson.data.pid).toBe(startJson.data.pid);
  expect(secondJson.data.socket).toBe(startJson.data.socket);

  const conflict = captureIo();
  expect(await runDaemonCli(["start", "--dir", dir, "--json"], conflict.io)).toBe(1);
  expect(JSON.parse(conflict.out[0] ?? "{}")).toMatchObject({ ok: false, error: { code: "conflict" } });

  const status = captureIo();
  expect(await runDaemonCli(["status", "--dir", dir, "--json"], status.io)).toBe(0);
  expect(JSON.parse(status.out[0] ?? "{}")).toMatchObject({
    ok: true,
    data: { running: true, pid: startJson.data.pid, socket: startJson.data.socket, local: true },
  });

  const stopped = captureIo();
  expect(await runDaemonCli(["stop", "--dir", dir, "--json"], stopped.io)).toBe(0);
  expect(JSON.parse(stopped.out[0] ?? "{}")).toMatchObject({ ok: true, data: { stopped: true, pid: startJson.data.pid } });
  expect(existsSync(startJson.data.socket)).toBe(false);
  expect(existsSync(join(dir, "daemon.json"))).toBe(false);

  const stoppedAgain = captureIo();
  expect(await runDaemonCli(["stop", "--dir", dir, "--json"], stoppedAgain.io)).toBe(0);
  expect(JSON.parse(stoppedAgain.out[0] ?? "{}")).toEqual({ ok: true, data: { stopped: false, dataDir: resolve(dir) } });

  const longDir = trackDir(join(dir, "nested-long-directory-segment-1234567890", "another-very-long-segment-abcdefghijklmnopqrstuvwxyz"));
  mkdirSync(longDir, { recursive: true, mode: 0o700 });
  const longStart = captureIo();
  expect(await runDaemonCli(["start", "--dir", longDir, "--local", "--json"], longStart.io)).toBe(0);
  const longJson = JSON.parse(longStart.out[0] ?? "{}") as { ok: boolean; data: { socket: string; pid: number } };
  expect(Buffer.byteLength(join(longDir, "daemon.sock"), "utf8")).toBeGreaterThan(96);
  expect(Buffer.byteLength(longJson.data.socket, "utf8")).toBeLessThanOrEqual(96);
  const expectedHash = createHash("sha256").update(resolve(longDir), "utf8").digest("hex").slice(0, 16);
  expect(longJson.data.socket).toContain(`${expectedHash}.sock`);
  expect(lstatSync(longJson.data.socket).mode & 0o777).toBe(0o600);
  expect(lstatSync(dirname(longJson.data.socket)).mode & 0o777).toBe(0o700);
}, 30_000);

test("warm --daemon and POL_DAEMON=1 execute identity -> notes -> shaping -> pass -> vault rotateKey -> resume", async () => {
  const warmDir = trackDir(mkdtempSync(join(tmpdir(), "pol-d-warm-")));
  const started = runPol(["daemon", "start", "--dir", warmDir, "--local", "--json"]);
  expect(started.status, started.stderr).toBe(0);
  const startData = JSON.parse(started.stdout) as { data: { pid: number } };

  const idCreated = runPol(["identity", "create", "--name", "Alice", "--local", "--daemon", "--json", "--dir", warmDir]);
  expect(idCreated.status, idCreated.stderr).toBe(0);
  const idJson = JSON.parse(idCreated.stdout) as { ok: boolean; data: { did: string; name: string } };
  expect(idJson.ok).toBe(true);
  expect(idJson.data.did).toMatch(/^did:zu:/);
  expect(idJson.data.name).toBe("alice");

  const wrote = captureIo();
  expect(
    await runCommandCli(
      ["notes", "write", "--text", "Warm daemon note", "--local", "--daemon", "--idempotency-key", "warm-k1", "--json", "--dir", warmDir],
      wrote.io,
    ),
  ).toBe(0);
  expect(JSON.parse(wrote.out[0] ?? "{}")).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });

  const envBackup = process.env.POL_DAEMON;
  process.env.POL_DAEMON = "1";
  try {
    const wroteStdin = captureIo({ readStdin: () => JSON.stringify({ text: "Second warm note" }) });
    expect(await runCommandCli(["notes", "write", "--input", "-", "--local", "--json", "--dir", warmDir], wroteStdin.io)).toBe(0);
    expect(JSON.parse(wroteStdin.out[0] ?? "{}")).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });
  } finally {
    if (envBackup === undefined) delete process.env.POL_DAEMON;
    else process.env.POL_DAEMON = envBackup;
  }

  const listed = runPol(["notes", "list", "--local", "--daemon", "--fields", "text,key", "--json", "--dir", warmDir]);
  expect(listed.status, listed.stderr).toBe(0);
  const listedJson = JSON.parse(listed.stdout) as { ok: boolean; data: { notes: { key: string; text: string }[] } };
  expect(listedJson.ok).toBe(true);
  expect(listedJson.data.notes).toHaveLength(2);
  expect(listedJson.data.notes.map((n) => n.text).sort()).toEqual(["Second warm note", "Warm daemon note"]);
  expect(Object.keys(listedJson.data.notes[0] ?? {}).sort()).toEqual(["key", "text"]);

  const readOnlyPass = JSON.stringify({ type: "cap/grant", allow: ["notes.list"] });
  const passDenied = captureIo();
  expect(
    await runCommandCli(
      ["notes", "write", "--text", "Blocked", "--local", "--daemon", "--pass", readOnlyPass, "--json", "--dir", warmDir],
      passDenied.io,
    ),
  ).toBe(1);
  expect(JSON.parse(passDenied.out[0] ?? "{}")).toMatchObject({ ok: false, error: { code: "forbidden" } });

  const passAllowed = captureIo();
  expect(
    await runCommandCli(["notes", "list", "--local", "--daemon", "--pass", readOnlyPass, "--json", "--dir", warmDir], passAllowed.io),
  ).toBe(0);

  const rotate = captureIo();
  expect(await runCommandCli(["vault", "rotateKey", "--local", "--daemon", "--json", "--dir", warmDir], rotate.io)).toBe(1);
  const rotateJson = JSON.parse(rotate.out[0] ?? "{}") as {
    ok: boolean;
    error: { code: string };
    approval?: { token: string };
  };
  expect(rotateJson.ok).toBe(false);
  expect(rotateJson.error.code).toBe("needs_approval");
  expect(typeof rotateJson.approval?.token).toBe("string");

  const resumed = captureIo();
  expect(await runResumeCli([rotateJson.approval?.token ?? "", "--dir", warmDir, "--json"], resumed.io)).toBe(0);
  expect(JSON.parse(resumed.out[0] ?? "{}")).toMatchObject({ ok: true, data: { currentKv: 2 } });

  const yesRotate = captureIo();
  expect(await runCommandCli(["vault", "rotateKey", "--local", "--yes", "--daemon", "--json", "--dir", warmDir], yesRotate.io)).toBe(0);
  expect(JSON.parse(yesRotate.out[0] ?? "{}")).toMatchObject({ ok: true, data: { currentKv: 3 } });

  const ttySkip = captureIo({ isTTY: true });
  expect(await runCommandCli(["notes", "list", "--local", "--daemon", "--dir", warmDir], ttySkip.io)).toBe(0);
  expect(ttySkip.out.join("\n")).toContain("Warm daemon note");

  const cityMismatch = captureIo();
  expect(
    await runCommandCli(
      ["notes", "list", "--local", "--daemon", "--city", "did:zu:city00000000000000000099", "--json", "--dir", warmDir],
      cityMismatch.io,
    ),
  ).toBe(0);
  expect(JSON.parse(cityMismatch.out[0] ?? "{}")).toMatchObject({ ok: true });

  const statusAfter = captureIo();
  expect(await runDaemonCli(["status", "--dir", warmDir, "--json"], statusAfter.io)).toBe(0);
  expect(JSON.parse(statusAfter.out[0] ?? "{}")).toMatchObject({ ok: true, data: { running: true, pid: startData.data.pid } });
}, 60_000);

test("warm daemon dispatch beats cold latency and falls back transparently after stop", async () => {
  const warmDir = trackDir(mkdtempSync(join(tmpdir(), "pol-d-lat-")));
  expect(await runDaemonCli(["start", "--dir", warmDir, "--local", "--json"], captureIo().io)).toBe(0);
  expect(
    await runCommandCli(["identity", "create", "--name", "Alice", "--local", "--daemon", "--json", "--dir", warmDir], captureIo().io),
  ).toBe(0);
  expect(
    await runCommandCli(["notes", "write", "--text", "Latency note", "--local", "--daemon", "--json", "--dir", warmDir], captureIo().io),
  ).toBe(0);

  const warmSamples: number[] = [];
  for (let i = 0; i < 5; i++) {
    const cap = captureIo();
    const t0 = performance.now();
    const code = await runCommandCli(["notes", "list", "--local", "--daemon", "--json", "--dir", warmDir], cap.io);
    const dt = performance.now() - t0;
    expect(code).toBe(0);
    warmSamples.push(dt);
  }
  const warmMedianMs = [...warmSamples].sort((a, b) => a - b)[2] ?? 0;

  const coldCap = captureIo();
  const coldT0 = performance.now();
  expect(await runCommandCli(["notes", "list", "--local", "--json", "--dir", warmDir], coldCap.io)).toBe(0);
  const coldInProcMs = performance.now() - coldT0;

  expect(warmMedianMs).toBeLessThan(coldInProcMs);
  expect(warmMedianMs).toBeLessThan(50);

  const subWarmT0 = performance.now();
  const subWarm = runPol(["notes", "list", "--local", "--daemon", "--json", "--dir", warmDir]);
  const subWarmMs = performance.now() - subWarmT0;
  expect(subWarm.status, subWarm.stderr).toBe(0);

  const stopped = runPol(["daemon", "stop", "--dir", warmDir, "--json"]);
  expect(stopped.status).toBe(0);

  const subColdT0 = performance.now();
  const subCold = runPol(["notes", "list", "--local", "--daemon", "--json", "--dir", warmDir]);
  const subColdMs = performance.now() - subColdT0;
  expect(subCold.status, subCold.stderr).toBe(0);
  expect(subWarmMs).toBeLessThan(subColdMs);

  const fallbackJson = JSON.parse(subCold.stdout) as { ok: boolean; data: { notes: { text: string }[] } };
  expect(fallbackJson.ok).toBe(true);
  expect(fallbackJson.data.notes).toHaveLength(1);
  expect(fallbackJson.data.notes[0]?.text).toBe("Latency note");
}, 60_000);

test("daemon rejects symlinks, cleans stale metadata after SIGKILL, and auto-exits after idle-ms", async () => {
  const symlinkDir = join(dir, "sym-target");
  const realDir = join(dir, "real-target");
  mkdirSync(realDir, { recursive: true, mode: 0o700 });
  symlinkSync(realDir, symlinkDir);

  const symStatus = captureIo();
  expect(await runDaemonCli(["status", "--dir", symlinkDir, "--json"], symStatus.io)).toBe(1);
  expect(JSON.parse(symStatus.out[0] ?? "{}")).toMatchObject({ ok: false, error: { code: "forbidden" } });

  const sockSymDir = trackDir(mkdtempSync(join(tmpdir(), "pol-d-sym-")));
  symlinkSync("/tmp/nonexistent-pol-sock", join(sockSymDir, "daemon.sock"));
  const sockSymStatus = captureIo();
  expect(await runDaemonCli(["status", "--dir", sockSymDir, "--json"], sockSymStatus.io)).toBe(1);
  expect(JSON.parse(sockSymStatus.out[0] ?? "{}")).toMatchObject({ ok: false, error: { code: "forbidden" } });

  const crashDir = trackDir(mkdtempSync(join(tmpdir(), "pol-d-crash-")));
  const crashStart = captureIo();
  expect(await runDaemonCli(["start", "--dir", crashDir, "--local", "--json"], crashStart.io)).toBe(0);
  const crashMeta = JSON.parse(crashStart.out[0] ?? "{}") as { data: { pid: number; socket: string } };
  process.kill(crashMeta.data.pid, "SIGKILL");
  const waitDead = Date.now() + 3_000;
  while (Date.now() < waitDead) {
    try {
      process.kill(crashMeta.data.pid, 0);
      await sleep(20);
    } catch {
      break;
    }
  }
  const afterCrash = captureIo();
  expect(await runDaemonCli(["status", "--dir", crashDir, "--json"], afterCrash.io)).toBe(0);
  expect(JSON.parse(afterCrash.out[0] ?? "{}")).toEqual({ ok: true, data: { running: false, dataDir: resolve(crashDir) } });
  expect(existsSync(join(crashDir, "daemon.json"))).toBe(false);
  expect(existsSync(crashMeta.data.socket)).toBe(false);

  const idleDir = trackDir(mkdtempSync(join(tmpdir(), "pol-d-idle-")));
  const idleStart = captureIo();
  expect(await runDaemonCli(["start", "--dir", idleDir, "--local", "--idle-ms", "600", "--json"], idleStart.io)).toBe(0);
  const idleData = JSON.parse(idleStart.out[0] ?? "{}") as { data: { pid: number; socket: string; idleMs: number } };
  expect(idleData.data.idleMs).toBe(600);

  const beforeIdle = captureIo();
  expect(await runDaemonCli(["status", "--dir", idleDir, "--json"], beforeIdle.io)).toBe(0);
  expect(JSON.parse(beforeIdle.out[0] ?? "{}")).toMatchObject({ ok: true, data: { running: true, pid: idleData.data.pid } });

  const deadline = Date.now() + 5_000;
  let stoppedByIdle = false;
  while (Date.now() < deadline) {
    await sleep(100);
    if (!existsSync(join(idleDir, "daemon.json")) && !existsSync(idleData.data.socket)) {
      stoppedByIdle = true;
      break;
    }
  }
  expect(stoppedByIdle).toBe(true);

  const afterIdle = captureIo();
  expect(await runDaemonCli(["status", "--dir", idleDir, "--json"], afterIdle.io)).toBe(0);
  expect(JSON.parse(afterIdle.out[0] ?? "{}")).toEqual({ ok: true, data: { running: false, dataDir: resolve(idleDir) } });
}, 30_000);

test("daemon serializes concurrent warm requests safely without SQLite contention", async () => {
  const started = captureIo();
  expect(await runDaemonCli(["start", "--dir", dir, "--local", "--json"], started.io)).toBe(0);

  const created = await runCommandCli(
    ["identity", "create", "--name", "Alice", "--local", "--daemon", "--json", "--dir", dir],
    captureIo().io,
  );
  expect(created).toBe(0);

  const writes = await Promise.all(
    Array.from({ length: 6 }, (_, idx) => {
      const cap = captureIo();
      return runCommandCli(["notes", "write", "--text", `Concurrent-${idx}`, "--local", "--daemon", "--json", "--dir", dir], cap.io).then(
        (code) => ({ code, out: cap.out.join("\n") }),
      );
    }),
  );
  for (const res of writes) {
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out)).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });
  }

  const listCap = captureIo();
  expect(await runCommandCli(["notes", "list", "--local", "--daemon", "--json", "--dir", dir], listCap.io)).toBe(0);
  const listJson = JSON.parse(listCap.out.join("\n")) as { ok: boolean; data: { notes: { text: string }[] } };
  expect(listJson.ok).toBe(true);
  expect(listJson.data.notes).toHaveLength(6);
}, 30_000);
