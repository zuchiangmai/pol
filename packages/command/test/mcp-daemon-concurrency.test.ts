import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type CommandMap, type CommandRunContext, defineCommands, s } from "@pol/app-kit";
import { type App, boot, type Layer, type ModuleTable } from "@pol/boot";
import { buildCliModules } from "@pol/bundle-cli/modules";
import { profiles } from "@pol/profiles";
import type { Context } from "cordis";
import { afterEach, describe, expect, test } from "vitest";
import { probeActiveDaemon, tryExecViaDaemon } from "../src/daemon-client.ts";
import type { McpIo } from "../src/mcp.ts";
import { ReadWriteLock } from "../src/rwlock.ts";

function localDeviceOverlay(dir: string): Layer {
  return {
    source: "test-local-device",
    patches: [
      { op: "disabled", id: "sync", disabled: true },
      { op: "disabled", id: "host", disabled: true },
      { op: "config", id: "node-storage", config: { dir } },
      { op: "config", id: "commands", config: { dir, city: "", local: true, target: "" } },
      { op: "config", id: "app-identity", config: { city: "", local: true, registerUpgrade: true } },
    ],
  };
}

function readJsonLines(stream: PassThrough): () => Record<string, unknown>[] {
  let buf = "";
  const lines: Record<string, unknown>[] = [];
  stream.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line !== "") lines.push(JSON.parse(line) as Record<string, unknown>);
      nl = buf.indexOf("\n");
    }
  });
  return () => lines;
}

async function waitFor<T>(fn: () => T | undefined, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = fn();
    if (val !== undefined) return val;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("Timed out waiting for condition");
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

describe("ReadWriteLock", () => {
  test("runs readers concurrently, serializes writers exclusively, enforces writer fairness, and drains", async () => {
    const lock = new ReadWriteLock();
    const events: string[] = [];

    let releaseR1!: () => void;
    const r1Gate = new Promise<void>((res) => {
      releaseR1 = res;
    });
    let r2Entered!: () => void;
    const r2EnteredPromise = new Promise<void>((res) => {
      r2Entered = res;
    });

    const r1 = lock.runRead(async () => {
      events.push("r1:enter");
      await r1Gate;
      events.push("r1:exit");
    });
    const r2 = lock.runRead(async () => {
      events.push("r2:enter");
      r2Entered();
      await sleep(20);
      events.push("r2:exit");
    });

    await r2EnteredPromise;
    expect(events).toEqual(["r1:enter", "r2:enter"]);

    const w1 = lock.runWrite(async () => {
      events.push("w1:enter");
      await sleep(20);
      events.push("w1:exit");
    });
    const r3 = lock.runRead(async () => {
      events.push("r3:enter");
      events.push("r3:exit");
    });

    let drained = false;
    const drainPromise = lock.drain().then(() => {
      drained = true;
    });

    releaseR1();
    await Promise.all([r1, r2, w1, r3, drainPromise]);
    expect(drained).toBe(true);

    const w1Enter = events.indexOf("w1:enter");
    const w1Exit = events.indexOf("w1:exit");
    const r1Exit = events.indexOf("r1:exit");
    const r2Exit = events.indexOf("r2:exit");
    const r3Enter = events.indexOf("r3:enter");
    expect(w1Enter).toBeGreaterThan(r1Exit);
    expect(w1Enter).toBeGreaterThan(r2Exit);
    expect(r3Enter).toBeGreaterThan(w1Exit);
  });
});

describe("MCP progress, cancellation, and concurrency", () => {
  const tempDirs: string[] = [];
  let app: App | undefined;

  const makeTempDir = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  function createProbeOverlay(
    commands: CommandMap,
    mcpIo: McpIo,
    compact = false,
  ): { readonly modules: ModuleTable; readonly layer: Layer } {
    const modules: ModuleTable = {
      ...buildCliModules(),
      "@pol/test-mcp-io": async () => ({
        name: "test-mcp-io",
        apply(ctx: Context): void {
          ctx.provide("mcpIo", mcpIo);
        },
      }),
      "@pol/test-probe-model": async () => ({
        name: "test-probe-model",
        apply(ctx: Context): void {
          (ctx as unknown as { provide: (key: string, val: unknown) => void }).provide("model.probe", { sources: {}, commands });
        },
      }),
    };
    const layer: Layer = {
      source: "test-mcp-probe",
      patches: [
        { op: "insert", row: { id: "mcp-io", name: "@pol/test-mcp-io" } },
        { op: "insert", row: { id: "probe-model", name: "@pol/test-probe-model" } },
        { op: "inject", id: "mcp", inject: ["mcpIo"] },
        { op: "config", id: "mcp", config: { apps: [], compact, pass: "", version: "0.9.9-test", autoStart: true } },
      ],
    };
    return { modules, layer };
  }

  test("emits notifications/progress with matching progressToken and ignores late emits after completion", async () => {
    const dir = makeTempDir("pol-mcp-progress-");
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const messages = readJsonLines(stdout);

    let capturedEmit: ((event: Readonly<Record<string, unknown>>) => void) | undefined;
    const probeCommands = defineCommands({
      stream: {
        doc: "Emit progress events before resolving",
        effect: "read",
        args: s.object({ label: s.optional(s.string()) }),
        run: async ({ label }, env?: CommandRunContext) => {
          capturedEmit = env?.emit;
          env?.emit?.({ type: "step", message: `starting ${label ?? "job"}` });
          await sleep(10);
          env?.emit?.({ type: "halfway" });
          await sleep(10);
          env?.emit?.({ pct: 100 });
          return { ok: true, data: { done: true } };
        },
      },
    });

    const { modules, layer } = createProbeOverlay(probeCommands, { stdin, stdout, stderr }, false);
    app = await boot(profiles.mcp, [localDeviceOverlay(dir), layer], { modules });

    stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "probe.stream",
          arguments: { label: "sync" },
          _meta: { progressToken: "tok-alpha" },
        },
      })}\n`,
    );

    const response = await waitFor(() => messages().find((m) => m.id === 1));
    expect((response.result as { isError?: boolean } | undefined)?.isError).toBe(false);

    capturedEmit?.({ type: "late", message: "should-not-emit" });
    await sleep(20);

    const progressFrames = messages().filter((m) => m.method === "notifications/progress");
    expect(progressFrames).toHaveLength(3);
    expect(progressFrames.map((f) => f.params)).toEqual([
      { progressToken: "tok-alpha", progress: 1, message: "starting sync" },
      { progressToken: "tok-alpha", progress: 2, message: "halfway" },
      { progressToken: "tok-alpha", progress: 3, message: '{"pct":100}' },
    ]);

    const responseIdx = messages().findIndex((m) => m.id === 1);
    const lastProgressIdx = messages().findLastIndex((m) => m.method === "notifications/progress");
    expect(lastProgressIdx).toBeLessThan(responseIdx);
  }, 15_000);

  test("forwards progressToken through compact pol.call", async () => {
    const dir = makeTempDir("pol-mcp-compact-progress-");
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const messages = readJsonLines(stdout);

    const probeCommands = defineCommands({
      stream: {
        doc: "Emit one progress notification",
        effect: "read",
        args: s.object({}),
        run: async (_args, env?: CommandRunContext) => {
          env?.emit?.({ type: "work", message: "compact-tick" });
          return { ok: true, data: { ok: true } };
        },
      },
    });

    const { modules, layer } = createProbeOverlay(probeCommands, { stdin, stdout, stderr }, true);
    app = await boot(profiles.mcp, [localDeviceOverlay(dir), layer], { modules });

    stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "pol.call",
          arguments: { tool: "probe.stream", arguments: {} },
          _meta: { progressToken: 42 },
        },
      })}\n`,
    );

    const response = await waitFor(() => messages().find((m) => m.id === 2));
    expect((response.result as { isError?: boolean } | undefined)?.isError).toBe(false);
    const progressFrames = messages().filter((m) => m.method === "notifications/progress");
    expect(progressFrames).toHaveLength(1);
    expect(progressFrames[0]?.params).toEqual({
      progressToken: 42,
      progress: 1,
      message: "compact-tick",
    });
  }, 15_000);

  test("notifications/cancelled aborts an in-flight tools/call immediately without blocking behind it", async () => {
    const dir = makeTempDir("pol-mcp-cancel-");
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const messages = readJsonLines(stdout);

    let enteredResolve!: () => void;
    const entered = new Promise<void>((res) => {
      enteredResolve = res;
    });
    let abortedAt = 0;
    let abortReason: unknown;
    let abortedResolve!: () => void;
    const aborted = new Promise<void>((res) => {
      abortedResolve = res;
    });

    const probeCommands = defineCommands({
      hang: {
        doc: "Wait until cancelled",
        effect: "write",
        args: s.object({}),
        run: async (_args, env?: CommandRunContext) => {
          enteredResolve();
          await new Promise<void>((resolveWait) => {
            const onAbort = (): void => {
              abortedAt = Date.now();
              abortReason = env?.signal?.reason;
              env?.emit?.({ type: "post_abort", message: "must-be-suppressed" });
              abortedResolve();
              resolveWait();
            };
            if (env?.signal?.aborted) {
              onAbort();
              return;
            }
            env?.signal?.addEventListener("abort", onAbort, { once: true });
            const fallback = setTimeout(resolveWait, 10_000);
            env?.signal?.addEventListener("abort", () => clearTimeout(fallback), { once: true });
          });
          return { ok: true, data: { finished: true } };
        },
      },
    });

    const { modules, layer } = createProbeOverlay(probeCommands, { stdin, stdout, stderr }, false);
    app = await boot(profiles.mcp, [localDeviceOverlay(dir), layer], { modules });

    stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "probe.hang",
          arguments: {},
          _meta: { progressToken: "tok-cancel" },
        },
      })}\n`,
    );

    await entered;
    const sentCancelAt = Date.now();
    stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 10, reason: "user_cancelled" },
      })}\n`,
    );

    await aborted;
    expect(abortedAt - sentCancelAt).toBeLessThan(200);
    expect(abortReason).toBe("user_cancelled");

    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 11, method: "ping" })}\n`);
    const pingRes = await waitFor(() => messages().find((m) => m.id === 11));
    expect(pingRes.result).toEqual({});

    expect(messages().find((m) => m.id === 10)).toBeUndefined();
    expect(messages().filter((m) => m.method === "notifications/progress")).toEqual([]);
  }, 15_000);

  test("app.dispose() aborts in-flight MCP calls and resolves done promptly", async () => {
    const dir = makeTempDir("pol-mcp-dispose-");
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();

    let enteredResolve!: () => void;
    const entered = new Promise<void>((res) => {
      enteredResolve = res;
    });
    let sawAbort = false;

    const probeCommands = defineCommands({
      waitForever: {
        doc: "Block until signal aborts",
        effect: "read",
        args: s.object({}),
        run: async (_args, env?: CommandRunContext) => {
          enteredResolve();
          await new Promise<void>((resolveWait) => {
            if (env?.signal?.aborted) {
              sawAbort = true;
              resolveWait();
              return;
            }
            env?.signal?.addEventListener(
              "abort",
              () => {
                sawAbort = true;
                resolveWait();
              },
              { once: true },
            );
          });
          return { ok: true, data: {} };
        },
      },
    });

    const { modules, layer } = createProbeOverlay(probeCommands, { stdin, stdout, stderr }, false);
    app = await boot(profiles.mcp, [localDeviceOverlay(dir), layer], { modules });

    stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: { name: "probe.waitForever", arguments: {} },
      })}\n`,
    );
    await entered;

    const donePromise = app.ctx.mcp.done;
    const t0 = Date.now();
    await app.dispose();
    app = undefined;

    expect(await donePromise).toBe(0);
    expect(sawAbort).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1_000);
  }, 15_000);

  test("MCP runs overlapping read tools concurrently and serializes write tools exclusively", async () => {
    const dir = makeTempDir("pol-mcp-rwlock-");
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const messages = readJsonLines(stdout);

    let activeReads = 0;
    let maxConcurrentReads = 0;
    let activeWrites = 0;
    let overlapViolation = false;

    const probeCommands = defineCommands({
      slowRead: {
        doc: "Slow read command",
        effect: "read",
        args: s.object({ tag: s.string() }),
        run: async ({ tag }) => {
          if (activeWrites > 0) overlapViolation = true;
          activeReads += 1;
          if (activeReads > maxConcurrentReads) maxConcurrentReads = activeReads;
          await sleep(120);
          activeReads -= 1;
          return { ok: true, data: { tag } };
        },
      },
      slowWrite: {
        doc: "Slow write command",
        effect: "write",
        args: s.object({ tag: s.string() }),
        run: async ({ tag }) => {
          if (activeReads > 0 || activeWrites > 0) overlapViolation = true;
          activeWrites += 1;
          await sleep(80);
          if (activeReads > 0 || activeWrites !== 1) overlapViolation = true;
          activeWrites -= 1;
          return { ok: true, data: { tag } };
        },
      },
    });

    const { modules, layer } = createProbeOverlay(probeCommands, { stdin, stdout, stderr }, false);
    app = await boot(profiles.mcp, [localDeviceOverlay(dir), layer], { modules });

    stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "probe.slowRead", arguments: { tag: "r1" } } })}\n`,
    );
    stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "probe.slowRead", arguments: { tag: "r2" } } })}\n`,
    );
    stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "probe.slowWrite", arguments: { tag: "w1" } } })}\n`,
    );
    stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "probe.slowRead", arguments: { tag: "r3" } } })}\n`,
    );

    await waitFor(() => (messages().filter((m) => typeof m.id === "number").length >= 4 ? true : undefined));
    expect(maxConcurrentReads).toBe(2);
    expect(overlapViolation).toBe(false);
  }, 15_000);
});

describe("DaemonServerService writer-fair RWLock concurrency", () => {
  const tempDirs: string[] = [];
  let app: App | undefined;

  const makeTempDir = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("runs concurrent slow reads in parallel while serializing writes exclusively and keeping ping lock-free", async () => {
    const dir = makeTempDir("pol-dmn-rw-");

    let activeReads = 0;
    let maxConcurrentReads = 0;
    let activeWrites = 0;
    let overlapViolation = false;
    const timeline: string[] = [];
    const readDelayMs = 150;
    const writeDelayMs = 100;

    const probeCommands = defineCommands({
      slowRead: {
        doc: "Slow read command",
        effect: "read",
        args: s.object({ label: s.string() }),
        run: async ({ label }) => {
          if (activeWrites > 0) overlapViolation = true;
          activeReads += 1;
          if (activeReads > maxConcurrentReads) maxConcurrentReads = activeReads;
          timeline.push(`read:enter:${label}`);
          await sleep(readDelayMs);
          timeline.push(`read:exit:${label}`);
          activeReads -= 1;
          return { ok: true, data: { label } };
        },
      },
      slowWrite: {
        doc: "Slow write command",
        effect: "write",
        args: s.object({ label: s.string() }),
        run: async ({ label }) => {
          if (activeReads > 0 || activeWrites > 0) overlapViolation = true;
          activeWrites += 1;
          timeline.push(`write:enter:${label}`);
          await sleep(writeDelayMs);
          if (activeReads > 0 || activeWrites !== 1) overlapViolation = true;
          timeline.push(`write:exit:${label}`);
          activeWrites -= 1;
          return { ok: true, data: { label } };
        },
      },
    });

    const modules: ModuleTable = {
      ...buildCliModules(),
      "@pol/test-daemon-probe": async () => ({
        name: "test-daemon-probe",
        apply(ctx: Context): void {
          (ctx as unknown as { provide: (key: string, val: unknown) => void }).provide("model.probe", {
            sources: {},
            commands: probeCommands,
          });
        },
      }),
    };

    const daemonOverlay: Layer = {
      source: "test-daemon-rw",
      patches: [
        { op: "insert", row: { id: "probe-model", name: "@pol/test-daemon-probe" } },
        { op: "config", id: "daemon", config: { idleMs: 60_000, cityInput: "" } },
      ],
    };

    app = await boot(profiles.daemon, [localDeviceOverlay(dir), daemonOverlay], { modules });

    const tStartReads = Date.now();
    const [r1, r2] = await Promise.all([
      tryExecViaDaemon({ dataDir: dir, argv: ["probe", "slowRead", "--label", "a", "--local", "--dir", dir, "--json"], local: true }),
      tryExecViaDaemon({ dataDir: dir, argv: ["probe", "slowRead", "--label", "b", "--local", "--dir", dir, "--json"], local: true }),
    ]);
    const readElapsed = Date.now() - tStartReads;

    expect(r1?.code).toBe(0);
    expect(r2?.code).toBe(0);
    expect(maxConcurrentReads).toBe(2);
    expect(readElapsed).toBeLessThan(readDelayMs * 1.7);
    expect(overlapViolation).toBe(false);

    const enterA = timeline.indexOf("read:enter:a");
    const enterB = timeline.indexOf("read:enter:b");
    const exitA = timeline.indexOf("read:exit:a");
    const exitB = timeline.indexOf("read:exit:b");
    expect(Math.max(enterA, enterB)).toBeLessThan(Math.min(exitA, exitB));

    const writePromise = tryExecViaDaemon({
      dataDir: dir,
      argv: ["probe", "slowWrite", "--label", "w1", "--local", "--dir", dir, "--json"],
      local: true,
    });
    const concurrentReadPromise = tryExecViaDaemon({
      dataDir: dir,
      argv: ["probe", "slowRead", "--label", "c", "--local", "--dir", dir, "--json"],
      local: true,
    });
    const secondWritePromise = tryExecViaDaemon({
      dataDir: dir,
      argv: ["probe", "slowWrite", "--label", "w2", "--local", "--dir", dir, "--json"],
      local: true,
    });

    await waitFor(() => (activeWrites > 0 ? true : undefined));
    const tPing = Date.now();
    const pingRes = await probeActiveDaemon(dir);
    expect(pingRes?.ping.ok).toBe(true);
    expect(Date.now() - tPing).toBeLessThan(80);

    const [w1Res, rcRes, w2Res] = await Promise.all([writePromise, concurrentReadPromise, secondWritePromise]);
    expect(w1Res?.code).toBe(0);
    expect(rcRes?.code).toBe(0);
    expect(w2Res?.code).toBe(0);
    expect(overlapViolation).toBe(false);

    const dryRunRes = await tryExecViaDaemon({
      dataDir: dir,
      argv: ["probe", "slowWrite", "--label", "dry", "--dry-run", "--local", "--dir", dir, "--json"],
      local: true,
    });
    expect(dryRunRes?.code).toBe(0);
    expect(JSON.parse(dryRunRes?.stdout[0] ?? "{}")).toMatchObject({ ok: true, dryRun: true });
  }, 15_000);
});
