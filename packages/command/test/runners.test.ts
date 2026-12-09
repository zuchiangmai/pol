import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type App, boot, compose, dump, type Layer, type ModuleTable } from "@pol/boot";
import { buildCliModules } from "@pol/bundle-cli/modules";
import { profiles } from "@pol/profiles";
import type { Context } from "cordis";
import { afterEach, describe, expect, test } from "vitest";
import { type CliIo, CliRunnerService } from "../src/cli-runner.ts";
import { DaemonServerService } from "../src/daemon.ts";
import { daemonStatus, daemonStop, deriveSocketPath, META_FILE, probeActiveDaemon, tryExecViaDaemon } from "../src/daemon-client.ts";
import { type McpIo, McpServerService } from "../src/mcp.ts";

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

describe("CLI, MCP, and Daemon runner plugins", () => {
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

  test("profiles.cli, profiles.mcp, and profiles.daemon compose and dump cleanly with runner rows", () => {
    const cliDump = dump(compose(profiles.cli.layers));
    expect(cliDump).toContain("commands  @pol/command");
    expect(cliDump).toContain("cli-runner  @pol/command/cli-runner");
    expect(cliDump).not.toContain("mcp  @pol/command/mcp");
    expect(cliDump).not.toContain("daemon  @pol/command/daemon");

    const mcpDump = dump(compose(profiles.mcp.layers));
    expect(mcpDump).toContain("commands  @pol/command");
    expect(mcpDump).toContain("mcp  @pol/command/mcp");
    expect(mcpDump).not.toContain("cli-runner  @pol/command/cli-runner");
    expect(mcpDump).not.toContain("daemon  @pol/command/daemon");

    const daemonDump = dump(compose(profiles.daemon.layers));
    expect(daemonDump).toContain("commands  @pol/command");
    expect(daemonDump).toContain("cli-runner  @pol/command/cli-runner");
    expect(daemonDump).toContain("daemon  @pol/command/daemon");
    expect(daemonDump).not.toContain("mcp  @pol/command/mcp");
  });

  test("CliRunnerService boots via profiles.cli and executes declarative one-shot commands", async () => {
    const dir = makeTempDir("pol-cli-runner-");
    const out: string[] = [];
    const err: string[] = [];
    const cliIo: CliIo = {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      isTTY: false,
    };

    const modules: ModuleTable = {
      ...buildCliModules(),
      "@pol/test-cli-io": async () => ({
        name: "test-cli-io",
        apply(ctx: Context): void {
          ctx.provide("cliIo", cliIo);
        },
      }),
    };

    const execOverlay: Layer = {
      source: "test-cli-exec",
      patches: [
        { op: "insert", row: { id: "cli-io", name: "@pol/test-cli-io" } },
        { op: "inject", id: "cli-runner", inject: ["cliIo"] },
        {
          op: "config",
          id: "cli-runner",
          config: {
            mode: "exec",
            argv: ["notes", "list", "--local", "--dir", dir, "--json"],
            autoExit: true,
          },
        },
      ],
    };

    app = await boot(profiles.cli, [localDeviceOverlay(dir), execOverlay], { modules });
    expect(app.ctx.cliRunner).toBeInstanceOf(CliRunnerService);
    expect(app.ctx.cliRunner.autoExit).toBe(true);
    const code = await app.ctx.cliRunner.done;
    expect(code).toBe(0);
    expect(err).toEqual([]);
    const parsed = JSON.parse(out[0] ?? "{}") as { ok?: boolean; data?: { notes?: unknown[] } };
    expect(parsed.ok).toBe(true);
    expect(Array.isArray(parsed.data?.notes)).toBe(true);
  }, 15_000);

  test("McpServerService boots via profiles.mcp, serves JSON-RPC, and closes stdio cleanly on app.dispose()", async () => {
    const dir = makeTempDir("pol-mcp-runner-");
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const responses = readJsonLines(stdout);

    const mcpIo: McpIo = { stdin, stdout, stderr };
    const modules: ModuleTable = {
      ...buildCliModules(),
      "@pol/test-mcp-io": async () => ({
        name: "test-mcp-io",
        apply(ctx: Context): void {
          ctx.provide("mcpIo", mcpIo);
        },
      }),
    };

    const mcpOverlay: Layer = {
      source: "test-mcp-io",
      patches: [
        { op: "insert", row: { id: "mcp-io", name: "@pol/test-mcp-io" } },
        { op: "inject", id: "mcp", inject: ["mcpIo"] },
        { op: "config", id: "mcp", config: { apps: [], compact: true, pass: "", version: "0.9.9-test", autoStart: true } },
      ],
    };

    app = await boot(profiles.mcp, [localDeviceOverlay(dir), mcpOverlay], { modules });
    expect(app.ctx.mcp).toBeInstanceOf(McpServerService);

    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } })}\n`);
    const initRes = await waitFor(() => responses().find((r) => r.id === 1));
    expect(initRes.result).toMatchObject({
      protocolVersion: "2024-11-05",
      serverInfo: { name: "pol", version: "0.9.9-test" },
    });

    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    const toolsRes = await waitFor(() => responses().find((r) => r.id === 2));
    const tools = (toolsRes.result as { tools?: readonly { name: string }[] } | undefined)?.tools ?? [];
    expect(tools.map((t) => t.name)).toEqual(["pol.apps", "pol.describe", "pol.call"]);

    const donePromise = app.ctx.mcp.done;
    await app.dispose();
    app = undefined;

    expect(await donePromise).toBe(0);
    expect(stdin.listenerCount("data")).toBe(0);
  }, 15_000);

  test("DaemonServerService boots via profiles.daemon, answers ping/exec, and removes socket/meta on dispose()", async () => {
    const dir = makeTempDir("pol-dmn-");
    const daemonOverlay: Layer = {
      source: "test-daemon-cfg",
      patches: [{ op: "config", id: "daemon", config: { idleMs: 60_000, cityInput: "" } }],
    };

    app = await boot(profiles.daemon, [localDeviceOverlay(dir), daemonOverlay], { modules: buildCliModules() });
    expect(app.ctx.daemon).toBeInstanceOf(DaemonServerService);

    const sockPath = app.ctx.daemon.socketPath;
    const metaPath = join(dir, META_FILE);
    expect(sockPath).toBe(deriveSocketPath(dir));
    expect(existsSync(sockPath)).toBe(true);
    expect(existsSync(metaPath)).toBe(true);
    expect(statSync(sockPath).mode & 0o777).toBe(0o600);
    expect(statSync(metaPath).mode & 0o777).toBe(0o600);

    const active = await probeActiveDaemon(dir);
    expect(active?.ping).toMatchObject({ ok: true, pid: process.pid, dataDir: dir, local: true });

    const status = await daemonStatus(dir);
    expect(status).toMatchObject({ running: true, pid: process.pid, dataDir: dir, local: true });

    const execRes = await tryExecViaDaemon({
      dataDir: dir,
      argv: ["notes", "list", "--local", "--dir", dir, "--json"],
      local: true,
    });
    expect(execRes?.code).toBe(0);
    expect(JSON.parse(execRes?.stdout[0] ?? "{}")).toMatchObject({ ok: true });

    const donePromise = app.ctx.daemon.done;
    await app.dispose();
    app = undefined;
    await donePromise;

    expect(existsSync(sockPath)).toBe(false);
    expect(existsSync(metaPath)).toBe(false);
    expect(await daemonStatus(dir)).toEqual({ running: false, dataDir: dir });
  }, 15_000);

  test("DaemonServerService handles socket stop RPC gracefully", async () => {
    const dir = makeTempDir("pol-dmn-stop-");
    app = await boot(profiles.daemon, [localDeviceOverlay(dir)], { modules: buildCliModules() });
    const sockPath = app.ctx.daemon.socketPath;
    const metaPath = join(dir, META_FILE);
    expect(existsSync(sockPath)).toBe(true);

    const stopRes = await daemonStop(dir);
    expect(stopRes).toMatchObject({ stopped: true, pid: process.pid, dataDir: dir });
    await app.ctx.daemon.done;

    expect(existsSync(sockPath)).toBe(false);
    expect(existsSync(metaPath)).toBe(false);
  }, 15_000);
});
