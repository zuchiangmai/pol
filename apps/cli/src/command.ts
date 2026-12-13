import { APP_CATALOG, findAppMeta, loadAllAppSchemas, loadAppSchema } from "@pol/bundle-cli/catalog";
import {
  type CliIo,
  type CliSchemaResolver,
  consumeResumePreflight,
  DEFAULT_CLI_IO,
  parseResumePreflight,
  prepareCliCommand,
  resolveAllSchemas,
  runSchemaWithCatalog,
} from "@pol/command/cli-runner";
import { stringifyJson } from "@pol/command/json-codec";
import type { CommandRuntime } from "./runtime.ts";

export type { CliIo };

function forwardedArgs(argv: readonly string[], readTimeoutMs?: number): readonly string[] {
  return process.env.POL_READ_TIMEOUT_MS?.trim() && readTimeoutMs !== undefined ? [`--read-timeout-ms=${readTimeoutMs}`, ...argv] : argv;
}

const STATIC_SCHEMA_RESOLVER: CliSchemaResolver = {
  catalog: APP_CATALOG,
  findAppMeta,
  loadAppSchema: async (app) => {
    const found = await loadAppSchema(app);
    if (found) return found;
    const { loadCliToolSchema } = await import("@pol/command/cli-tools");
    return loadCliToolSchema(app);
  },
  loadAllAppSchemas: async () => {
    const [catalogSchemas, { loadAllCliToolSchemas }] = await Promise.all([loadAllAppSchemas(), import("@pol/command/cli-tools")]);
    return [...catalogSchemas, ...loadAllCliToolSchemas()];
  },
  loadInstalledAppSchema: async (app, options) => {
    const { loadInstalledAppSchema } = await import("./runtime.ts");
    return loadInstalledAppSchema(app, options);
  },
  loadDynamicSchemas: async (flags) => {
    const { startCommandRuntime } = await import("./runtime.ts");
    const runtime = await startCommandRuntime({
      profile: "cli",
      ...(flags.dir !== undefined ? { dir: flags.dir } : {}),
      ...(flags.city !== undefined ? { city: flags.city } : {}),
      local: true,
      confirmPolicy: "deny",
    });
    try {
      return await runtime.schemas();
    } finally {
      await runtime.dispose({ flush: false });
    }
  },
};

export function loadCommandSchemas(options?: { dir: string; city?: string }) {
  return options ? resolveAllSchemas(STATIC_SCHEMA_RESOLVER, options) : STATIC_SCHEMA_RESOLVER.loadAllAppSchemas();
}

export async function runSchemaCli(argv: readonly string[], io: CliIo = DEFAULT_CLI_IO): Promise<number> {
  return runSchemaWithCatalog(argv, STATIC_SCHEMA_RESOLVER, io);
}

export async function runResumeCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_CLI_IO,
  options?: { readonly warmRuntime?: CommandRuntime; readonly signal?: AbortSignal },
): Promise<number> {
  if (options?.warmRuntime) {
    return options.warmRuntime.app.ctx.cliRunner.runResume(argv, io, {
      ...(options.signal ? { signal: options.signal } : {}),
      warm: true,
    });
  }

  const preflight = parseResumePreflight(argv, io);
  if (preflight.kind === "done") return preflight.code;

  const { stripDaemonFlag, tryResumeViaDaemon } = await import("@pol/command/daemon-client");
  const remoteResult = await tryResumeViaDaemon({
    dataDir: preflight.dataDir,
    argv: stripDaemonFlag(forwardedArgs(argv, preflight.flags.readTimeoutMs)),
    ...(preflight.effectiveLocal ? { local: true } : {}),
    ...(preflight.effectiveCity !== undefined ? { city: preflight.effectiveCity } : {}),
  });
  if (remoteResult) {
    for (const line of remoteResult.stdout) io.stdout(line);
    for (const line of remoteResult.stderr) io.stderr(line);
    return remoteResult.code;
  }

  const prepared = await consumeResumePreflight(preflight, STATIC_SCHEMA_RESOLVER, io);
  if (prepared.kind === "done") return prepared.code;

  const { pending, dataDir, effectiveCity, effectiveLocal } = prepared;
  const [{ boot }, { buildDeviceRuntimeBoot }] = await Promise.all([import("@pol/boot"), import("./runtime.ts")]);
  const bootSpec = await buildDeviceRuntimeBoot({
    profile: "cli",
    dir: dataDir,
    ...(pending.city !== undefined ? { city: pending.city } : effectiveCity !== undefined ? { city: effectiveCity } : {}),
    local: pending.local || effectiveLocal,
    target: pending.app,
    confirmPolicy: "approve",
  });
  const app = await boot(bootSpec.profile, [bootSpec.overlay], { modules: bootSpec.modules });
  try {
    return await app.ctx.cliRunner.executePreparedResume(prepared, io, {
      ...(options?.signal ? { signal: options.signal } : {}),
      warm: false,
    });
  } finally {
    await app.dispose();
  }
}

export async function runCommandCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_CLI_IO,
  options?: { readonly warmRuntime?: CommandRuntime; readonly signal?: AbortSignal; readonly expectedDid?: string | null },
): Promise<number> {
  const account = options?.expectedDid !== undefined ? { expectedDid: options.expectedDid } : {};
  if (options?.warmRuntime) {
    return options.warmRuntime.app.ctx.cliRunner.runCommand(argv, io, {
      ...account,
      ...(options.signal ? { signal: options.signal } : {}),
      warm: true,
    });
  }

  const prepared = await prepareCliCommand(argv, STATIC_SCHEMA_RESOLVER, io, account);
  if (prepared.kind === "done") return prepared.code;

  if (prepared.pass?.brokerToken !== undefined) {
    const { execViaDaemonBroker, stripDaemonFlag, stripPassFlag } = await import("@pol/command/daemon-client");
    const remoteResult = await execViaDaemonBroker({
      brokerToken: prepared.pass.brokerToken,
      argv: stripPassFlag(stripDaemonFlag(forwardedArgs(argv, prepared.flags.readTimeoutMs))),
      ...(prepared.pass.brokerSocket !== undefined ? { socket: prepared.pass.brokerSocket } : {}),
      dataDir: prepared.pass.brokerDataDir ?? prepared.dataDir,
      ...(prepared.flags.input === "-" && prepared.baseInput !== undefined ? { stdin: stringifyJson(prepared.baseInput) } : {}),
      jsonMode: prepared.flags.json,
    });
    for (const line of remoteResult.stdout) io.stdout(line);
    for (const line of remoteResult.stderr) io.stderr(line);
    return remoteResult.code;
  }

  if (prepared.effectiveDaemon && prepared.nonInteractive) {
    const { stripDaemonFlag, tryExecViaDaemon } = await import("@pol/command/daemon-client");
    const remoteResult = await tryExecViaDaemon({
      dataDir: prepared.dataDir,
      argv: stripDaemonFlag(forwardedArgs(argv, prepared.flags.readTimeoutMs)),
      local: prepared.effectiveLocal,
      ...(prepared.effectiveCity !== undefined ? { city: prepared.effectiveCity } : {}),
      ...(prepared.flags.input === "-" && prepared.baseInput !== undefined ? { stdin: stringifyJson(prepared.baseInput) } : {}),
    });
    if (remoteResult) {
      for (const line of remoteResult.stdout) io.stdout(line);
      for (const line of remoteResult.stderr) io.stderr(line);
      return remoteResult.code;
    }
  }

  const [{ boot }, { buildDeviceRuntimeBoot }] = await Promise.all([import("@pol/boot"), import("./runtime.ts")]);
  const bootSpec = await buildDeviceRuntimeBoot({
    profile: "cli",
    ...(prepared.flags.dir !== undefined ? { dir: prepared.flags.dir } : {}),
    ...(prepared.effectiveCity !== undefined ? { city: prepared.effectiveCity } : {}),
    local: prepared.effectiveLocal,
    target: prepared.appName,
    confirmPolicy:
      prepared.flags.yes && !prepared.pass
        ? "approve"
        : prepared.flags.json || io.isTTY !== true || prepared.pass !== undefined
          ? "deny"
          : "prompt",
  });
  const app = await boot(bootSpec.profile, [bootSpec.overlay], { modules: bootSpec.modules });
  try {
    return await app.ctx.cliRunner.executePreparedCommand(prepared, io, {
      ...(options?.signal ? { signal: options.signal } : {}),
      warm: false,
    });
  } finally {
    await app.dispose();
  }
}
