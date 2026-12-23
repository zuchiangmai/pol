import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runCompletionCli } from "@pol/command/completion";
import { expect, test } from "vitest";
import { runDaemonCli } from "../src/daemon.ts";
import { captureIo, dir, runPol, trackDir } from "./daemon-harness.ts";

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
