import type { Readable, Writable } from "node:stream";
import { boot, type Layer, type ModuleTable } from "@pol/boot";
import { extractGlobalFlags } from "@pol/command/args";
import { resolveCliDefaults } from "@pol/command/config-store";
import { extractMcpFlags, MCP_USAGE, type McpIo, normalizeAppsOption } from "@pol/command/mcp";
import { formatPassError, parsePass, type ScopedPass } from "@pol/command/pass";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { buildDeviceRuntimeBoot } from "./runtime.ts";

export interface McpServerOptions {
  readonly dir?: string;
  readonly city?: string;
  readonly local?: boolean;
  readonly readTimeoutMs?: number;
  readonly pass?: ScopedPass;
  readonly apps?: readonly string[];
  readonly compact?: boolean;
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly stderr?: Writable;
}

export async function runMcpServer(options: McpServerOptions = {}): Promise<number> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const compact = options.compact === true;

  let normalizedApps: readonly string[] | undefined;
  let defaults: ReturnType<typeof resolveCliDefaults>;
  try {
    normalizedApps = normalizeAppsOption(options.apps);
    defaults = resolveCliDefaults(options);
  } catch (err) {
    stderr.write(`pol mcp: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  const mcpIo: McpIo = {
    stdin,
    stdout,
    stderr,
    ...(options.pass !== undefined ? { pass: options.pass } : {}),
  };

  const extraModules: ModuleTable = {
    "@pol/mcp-io": async () => ({
      name: "mcp-io",
      apply(ctx: Context): void {
        ctx.provide("mcpIo", mcpIo);
      },
    }),
  };

  const mcpOverlay: Layer = {
    source: "pol-mcp-cli",
    patches: [
      { op: "insert", row: { id: "mcp-io", name: "@pol/mcp-io" } },
      { op: "inject", id: "mcp", inject: ["mcpIo"] },
      {
        op: "config",
        id: "mcp",
        config: {
          apps: normalizedApps ? [...normalizedApps] : [],
          compact,
          readTimeoutMs: defaults.readTimeoutMs,
          pass: "",
          version: pkg.version,
          autoStart: true,
        },
      },
    ],
  };

  const bootSpec = await buildDeviceRuntimeBoot({
    profile: "mcp",
    dir: defaults.dir,
    ...(defaults.city !== undefined ? { city: defaults.city } : {}),
    local: defaults.local,
    confirmPolicy: "deny",
    extraModules,
  });

  const app = await boot(bootSpec.profile, [bootSpec.overlay, mcpOverlay], { modules: bootSpec.modules });
  const stop = (): void => {
    void app.dispose();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    return await app.ctx.mcp.done;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await app.dispose();
  }
}

export async function runMcpCli(
  argv: readonly string[],
  streams?: { readonly stdin?: Readable; readonly stdout?: Writable; readonly stderr?: Writable },
): Promise<number> {
  const stdout = streams?.stdout ?? process.stdout;
  const stderr = streams?.stderr ?? process.stderr;
  let mcpFlags: ReturnType<typeof extractMcpFlags>;
  let flags: ReturnType<typeof extractGlobalFlags>;
  try {
    mcpFlags = extractMcpFlags(argv);
    flags = extractGlobalFlags(mcpFlags.remaining);
  } catch (err) {
    stderr.write(`pol mcp: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  if (flags.help) {
    stdout.write(`${MCP_USAGE}\n`);
    return 0;
  }
  if (flags.rest.length > 0) {
    stderr.write(`pol mcp: unexpected argument "${flags.rest[0] ?? ""}". Run "pol mcp --help" for usage.\n`);
    return 2;
  }
  let pass: ScopedPass | undefined;
  if (flags.pass !== undefined) {
    try {
      pass = parsePass(flags.pass);
    } catch (err) {
      stderr.write(`pol mcp: ${formatPassError(err)}\n`);
      return 1;
    }
  }
  return runMcpServer({
    ...(flags.dir !== undefined ? { dir: flags.dir } : {}),
    ...(flags.city !== undefined ? { city: flags.city } : {}),
    ...(flags.localSet ? { local: flags.local } : {}),
    ...(flags.readTimeoutMs !== undefined ? { readTimeoutMs: flags.readTimeoutMs } : {}),
    ...(pass !== undefined ? { pass } : {}),
    ...(mcpFlags.apps !== undefined ? { apps: mcpFlags.apps } : {}),
    ...(mcpFlags.compact ? { compact: true } : {}),
    ...(streams?.stdin ? { stdin: streams.stdin } : {}),
    ...(streams?.stdout ? { stdout: streams.stdout } : {}),
    ...(streams?.stderr ? { stderr: streams.stderr } : {}),
  });
}
