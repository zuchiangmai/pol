import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import {
  createSandboxExecutionEnv,
  DEFAULT_SANDBOX_COMMAND_TIMEOUT_MS,
  MAX_SANDBOX_COMMAND_TIMEOUT_SEC,
  openSandboxExecutionEnv,
  SANDBOX_ACTIVITY_HEARTBEAT_MS,
} from "../src/pi-env.ts";
import type { SandboxBackend, SandboxExecRequest } from "../src/sandbox.ts";
import { createPiVm } from "../src/testing.ts";

afterEach(() => {
  vi.useRealTimers();
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("pi-env command timeout ceiling and activity heartbeat", () => {
  test("defaults shell command timeout to 300s and clamps explicit timeouts up to 3600s", async () => {
    const recordedTimeouts: number[] = [];
    const sandbox: SandboxBackend = {
      name: "mock-sandbox",
      async exec(req: SandboxExecRequest) {
        recordedTimeouts.push(req.timeoutMs);
        return { exitCode: 0, stdout: "ok\n", stderr: "", timedOut: false };
      },
    };
    const env = createSandboxExecutionEnv({ sandbox, sessionId: "timeout-session" });

    const defaultRes = await env.exec("echo default", undefined, BACKGROUND_CONTEXT);
    expect(defaultRes.ok).toBe(true);
    expect(recordedTimeouts.at(-1)).toBe(DEFAULT_SANDBOX_COMMAND_TIMEOUT_MS);

    const longBuildRes = await env.exec("echo build", { timeout: 900 }, BACKGROUND_CONTEXT);
    expect(longBuildRes.ok).toBe(true);
    expect(recordedTimeouts.at(-1)).toBe(900_000);

    const clampedRes = await env.exec("echo huge", { timeout: 7_200 }, BACKGROUND_CONTEXT);
    expect(clampedRes.ok).toBe(true);
    expect(recordedTimeouts.at(-1)).toBe(MAX_SANDBOX_COMMAND_TIMEOUT_SEC * 1_000);

    const invalidRes = await env.exec("echo bad", { timeout: 0 }, BACKGROUND_CONTEXT);
    expect(invalidRes.ok).toBe(false);
    if (!invalidRes.ok) expect(invalidRes.error.code).toBe("timeout");
  });

  test("pulses onActivity every 30s during active sandbox.exec and stops pulsing in finally", async () => {
    vi.useFakeTimers();
    let resolveExec!: () => void;
    const sandbox: SandboxBackend = {
      name: "heartbeat-sandbox",
      exec: () =>
        new Promise((resolve) => {
          resolveExec = () => resolve({ exitCode: 0, stdout: "built\n", stderr: "", timedOut: false });
        }),
    };
    let pulses = 0;
    const env = createSandboxExecutionEnv({
      sandbox,
      sessionId: "hb-token",
      onActivity: () => {
        pulses += 1;
      },
    });

    const pending = env.exec("cargo build --release", { timeout: 900 }, BACKGROUND_CONTEXT);
    await Promise.resolve();
    expect(pulses).toBe(1);

    await vi.advanceTimersByTimeAsync(SANDBOX_ACTIVITY_HEARTBEAT_MS * 4);
    expect(pulses).toBe(5);

    resolveExec();
    const res = await pending;
    expect(res.ok).toBe(true);

    const settledPulses = pulses;
    await vi.advanceTimersByTimeAsync(SANDBOX_ACTIVITY_HEARTBEAT_MS * 5);
    expect(pulses).toBe(settledPulses);
  });

  test("clears onActivity interval when sandbox.exec rejects and forwards onActivity through daemon openSandboxExecutionEnv", async () => {
    vi.useFakeTimers();
    let rejectExec!: (err: Error) => void;
    const failingSandbox: SandboxBackend = {
      name: "failing-sandbox",
      exec: () =>
        new Promise((_resolve, reject) => {
          rejectExec = reject;
        }),
    };
    let pulses = 0;
    const failingEnv = createSandboxExecutionEnv({
      sandbox: failingSandbox,
      sessionId: "hb-fail",
      onActivity: () => {
        pulses += 1;
      },
    });

    const pendingFail = failingEnv.exec("false", { timeout: 600 }, BACKGROUND_CONTEXT);
    await vi.advanceTimersByTimeAsync(SANDBOX_ACTIVITY_HEARTBEAT_MS * 2);
    expect(pulses).toBe(3);

    rejectExec(new Error("transport reset"));
    const failRes = await pendingFail;
    expect(failRes.ok).toBe(false);

    const afterFail = pulses;
    await vi.advanceTimersByTimeAsync(SANDBOX_ACTIVITY_HEARTBEAT_MS * 3);
    expect(pulses).toBe(afterFail);

    vi.useRealTimers();
    const vm = createPiVm(makeTempDir("pol-pi-daemon-hb-"));
    const daemonSandbox = vm.sandbox();
    let daemonPulses = 0;
    const daemonEnv = await openSandboxExecutionEnv({
      sandbox: daemonSandbox,
      sessionId: "hb-daemon",
      onActivity: () => {
        daemonPulses += 1;
      },
    });
    try {
      const out = await daemonEnv.exec("echo ready", { timeout: 900 }, BACKGROUND_CONTEXT);
      expect(out.ok).toBe(true);
      expect(daemonPulses).toBeGreaterThanOrEqual(1);
    } finally {
      await daemonEnv.cleanup(BACKGROUND_CONTEXT);
      await daemonSandbox.dispose?.();
    }
  });
});
