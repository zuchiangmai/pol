import "./suppress-sqlite-warning.ts";
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { APP_CATALOG, type AppCatalogMeta, type AppSchemaEntry, loadAllAppSchemas, loadAppSchema } from "@pol/bundle-cli/catalog";
import { formatAppList, formatMainHelp } from "@pol/command/format";
import { suggestClosest } from "@pol/command/suggest";
import pkg from "../package.json" with { type: "json" };

const FAST_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--dir",
  "--city",
  "--pass",
  "--input",
  "--out",
  "--idempotency-key",
  "--fields",
  "--max-items",
]);

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function resolveFastDataDir(explicitDir?: string): string {
  if (explicitDir !== undefined && explicitDir.trim() !== "") {
    return resolve(explicitDir.trim());
  }
  const xdg = process.env.XDG_DATA_HOME?.trim();
  const base = xdg && xdg !== "" ? xdg : join(homedir(), ".local", "share");
  return resolve(join(base, "pol"));
}

async function hasDynamicMarketplaceApps(dataDir: string): Promise<boolean> {
  const cliAppsPath = join(dataDir, "cli-apps.json");
  const appsSt = lstatSync(cliAppsPath, { throwIfNoEntry: false });
  if (appsSt && !appsSt.isSymbolicLink() && appsSt.isFile()) {
    try {
      const parsed = JSON.parse(readFileSync(cliAppsPath, "utf8")) as { apps?: unknown };
      if (
        Array.isArray(parsed.apps) &&
        parsed.apps.some(
          (entry) =>
            entry !== null &&
            typeof entry === "object" &&
            !Array.isArray(entry) &&
            typeof (entry as { publisher?: unknown }).publisher === "string" &&
            (entry as { publisher: string }).publisher !== "pol",
        )
      ) {
        return true;
      }
    } catch {}
  }
  const recordsDbPath = join(dataDir, "records-pol-records.sqlite");
  const recSt = lstatSync(recordsDbPath, { throwIfNoEntry: false });
  if (!recSt || recSt.isSymbolicLink() || !recSt.isFile()) return false;
  const { DatabaseSync } = await import("node:sqlite");
  let db: InstanceType<typeof DatabaseSync> | undefined;
  try {
    db = new DatabaseSync(recordsDbPath, { readOnly: true });
    const row = db.prepare("SELECT 1 AS ok FROM records WHERE type = 'app/listing' LIMIT 1").get();
    return row !== undefined;
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

async function loadDynamicSchemas(dataDir: string, city?: string): Promise<readonly AppSchemaEntry[]> {
  const { startCommandRuntime } = await import("./runtime.ts");
  const runtime = await startCommandRuntime({
    profile: "cli",
    dir: dataDir,
    ...(city !== undefined ? { city } : {}),
    local: true,
    confirmPolicy: "deny",
  });
  try {
    return await runtime.schemas();
  } finally {
    await runtime.dispose({ flush: false });
  }
}

function emitFastUsageError(message: string, jsonMode: boolean): number {
  if (jsonMode) {
    process.stdout.write(
      `${JSON.stringify({
        ok: false,
        error: {
          code: "invalid",
          retryable: false,
          messageKey: message,
          nextStep: 'Run "pol --help" for usage.',
        },
      })}\n`,
    );
  } else {
    process.stderr.write(`pol: ${message}. Run "pol --help" for usage.\n`);
  }
  return 2;
}

function isFastListInvocation(argv: readonly string[]): boolean {
  if (
    !argv.includes("--list") ||
    argv.includes("--schema") ||
    argv.includes("--profile") ||
    argv.includes("--help") ||
    argv.includes("-h")
  ) {
    return false;
  }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") return false;
    if (FAST_VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (!token.startsWith("-")) return false;
  }
  return true;
}

async function runFastList(argv: readonly string[]): Promise<number> {
  const jsonMode = argv.includes("--json");
  let dir: string | undefined;
  let city: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--list" || token === "--json" || token === "--local" || token === "--no-local") {
      continue;
    }
    if (token === "--dir") {
      const val = argv[i + 1];
      if (val === undefined) return emitFastUsageError("--dir requires a value", jsonMode);
      if (hasControlChar(val)) return emitFastUsageError("--dir contains invalid control characters", jsonMode);
      dir = val;
      i += 1;
      continue;
    }
    if (token.startsWith("--dir=")) {
      const val = token.slice("--dir=".length);
      if (hasControlChar(val)) return emitFastUsageError("--dir contains invalid control characters", jsonMode);
      dir = val;
      continue;
    }
    if (token === "--city") {
      const val = argv[i + 1];
      if (val === undefined) return emitFastUsageError("--city requires a value", jsonMode);
      if (hasControlChar(val)) return emitFastUsageError("--city contains invalid control characters", jsonMode);
      city = val;
      i += 1;
      continue;
    }
    if (token.startsWith("--city=")) {
      const val = token.slice("--city=".length);
      if (hasControlChar(val)) return emitFastUsageError("--city contains invalid control characters", jsonMode);
      city = val;
      continue;
    }
    return emitFastUsageError(`unknown option "${token}"`, jsonMode);
  }

  const dataDir = resolveFastDataDir(dir);
  let apps: readonly AppCatalogMeta[] = APP_CATALOG;
  if (await hasDynamicMarketplaceApps(dataDir)) {
    const schemas = await loadDynamicSchemas(dataDir, city);
    apps = schemas.map((entry) => ({
      app: entry.app,
      group: entry.group,
      title: entry.title,
      summary: entry.summary,
    }));
  }
  process.stdout.write(`${formatAppList(apps, jsonMode)}\n`);
  return 0;
}

async function runFastSchema(argv: readonly string[]): Promise<number> {
  let dir: string | undefined;
  let city: string | undefined;
  let local = true;
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token === "--dir") {
      const val = argv[i + 1];
      if (val === undefined) return emitFastUsageError("--dir requires a value", true);
      if (hasControlChar(val)) return emitFastUsageError("--dir contains invalid control characters", true);
      dir = val;
      i += 1;
      continue;
    }
    if (token.startsWith("--dir=")) {
      const val = token.slice("--dir=".length);
      if (hasControlChar(val)) return emitFastUsageError("--dir contains invalid control characters", true);
      dir = val;
      continue;
    }
    if (token === "--city") {
      const val = argv[i + 1];
      if (val === undefined) return emitFastUsageError("--city requires a value", true);
      if (hasControlChar(val)) return emitFastUsageError("--city contains invalid control characters", true);
      city = val;
      i += 1;
      continue;
    }
    if (token.startsWith("--city=")) {
      const val = token.slice("--city=".length);
      if (hasControlChar(val)) return emitFastUsageError("--city contains invalid control characters", true);
      city = val;
      continue;
    }
    if (token === "--no-local") {
      local = false;
      continue;
    }
    if (token === "--local") {
      local = true;
      continue;
    }
    if (FAST_VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (!token.startsWith("-")) {
      positionals.push(token);
    }
  }

  const appName = positionals[0];
  const dataDir = resolveFastDataDir(dir);
  const hasDynamic = await hasDynamicMarketplaceApps(dataDir);

  if (!appName) {
    const apps = hasDynamic ? await loadDynamicSchemas(dataDir, city) : await loadAllAppSchemas();
    process.stdout.write(
      `${JSON.stringify({
        apps: apps.map((entry) => ({
          app: entry.app,
          title: entry.title,
          summary: entry.summary,
          commands: entry.commands,
          tools: entry.tools,
        })),
      })}\n`,
    );
    return 0;
  }

  let entry = await loadAppSchema(appName);
  if (!entry && hasDynamic) {
    const { loadInstalledAppSchema } = await import("./runtime.ts");
    entry = await loadInstalledAppSchema(appName, {
      dir: dataDir,
      ...(city !== undefined ? { city } : {}),
      local,
    });
  }
  if (!entry) {
    const candidates = hasDynamic ? (await loadDynamicSchemas(dataDir, city)).map((item) => item.app) : APP_CATALOG.map((item) => item.app);
    const suggestion = suggestClosest(appName, candidates);
    const nextStep = suggestion
      ? `Did you mean "pol ${suggestion} --schema"? Run "pol --list" to see available apps.`
      : 'Run "pol --list" to see available apps.';
    process.stdout.write(
      `${JSON.stringify({
        ok: false,
        error: {
          code: "not_found",
          retryable: false,
          messageKey: `Unknown app "${appName}".`,
          nextStep,
        },
      })}\n`,
    );
    return 1;
  }
  process.stdout.write(
    `${JSON.stringify({
      app: entry.app,
      title: entry.title,
      summary: entry.summary,
      commands: entry.commands,
      tools: entry.tools,
    })}\n`,
  );
  return 0;
}

async function isLocalAgentCommand(rest: readonly string[]): Promise<boolean> {
  const hasHost = rest.some((token) => token === "--host" || token.startsWith("--host="));
  if (hasHost) return false;
  const sub = rest[0];
  if (sub === "status" || sub === "open") return true;
  if (sub === "get" || sub === "watch") return false;
  const hasLocalOnlyFlag = rest.some(
    (token) => token === "--local" || token === "--no-local" || token === "--dry-run" || token === "--pass" || token.startsWith("--pass="),
  );
  if (hasLocalOnlyFlag) return true;
  let explicitDir: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i] ?? "";
    if (token === "--dir") {
      explicitDir = rest[i + 1];
      i += 1;
    } else if (token.startsWith("--dir=")) {
      explicitDir = token.slice("--dir=".length);
    }
  }
  if (explicitDir !== undefined) {
    if (process.env.POL_HOST?.trim()) return false;
    const { readCliConfig, resolveConfigDataDir } = await import("@pol/command/config-store");
    try {
      const cfg = readCliConfig(resolveConfigDataDir(explicitDir));
      if (cfg.host !== undefined) return false;
    } catch {
      return false;
    }
    return true;
  }
  return false;
}

function errorCodeOf(err: unknown): string {
  if (err !== null && typeof err === "object" && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const first = argv[0];

  if (!first) {
    process.stderr.write(`${formatMainHelp(APP_CATALOG)}\n`);
    return 2;
  }

  if (first === "--version" || first === "-V") {
    const extra = argv.slice(1).find((token) => token !== "--json");
    if (extra !== undefined) {
      process.stderr.write(`pol: unknown option "${extra}". Run "pol --help" for usage.\n`);
      return 2;
    }
    if (argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ name: "pol", version: pkg.version })}\n`);
    } else {
      process.stdout.write(`pol ${pkg.version}\n`);
    }
    return 0;
  }

  if (first === "--help" || first === "-h") {
    const nonFlags = argv.slice(1).filter((token) => !token.startsWith("-"));
    if (nonFlags.length > 0) {
      const target = nonFlags[0];
      const rest = nonFlags.slice(1);
      if (target === "agent") {
        if (rest[0] === "status" || rest[0] === "open") {
          const { runCommandCli } = await import("./command.ts");
          return runCommandCli([...nonFlags, "--help"]);
        }
        const { runAgentCli } = await import("@pol/command/agent");
        return runAgentCli([...rest, "--help"]);
      }
      if (target === "svc") {
        const { runSvcCli } = await import("@pol/command/svc");
        return runSvcCli([...rest, "--help"]);
      }
      if (target === "host") {
        const { runHostCli } = await import("@pol/command/host-ops");
        return runHostCli([...rest, "--help"]);
      }
      if (target === "daemon") {
        const { runDaemonCli } = await import("./daemon.ts");
        return runDaemonCli([...rest, "--help"]);
      }
      if (target === "plugin") {
        const { runPluginCli } = await import("@pol/command/plugin-dev");
        return runPluginCli([...rest, "--help"]);
      }
      if (target === "completion") {
        const { runCompletionCli } = await import("@pol/command/completion");
        return runCompletionCli(["--help"], undefined, APP_CATALOG);
      }
      if (target === "mcp") {
        const { runMcpCli } = await import("./mcp.ts");
        return runMcpCli(["--help"]);
      }
      if (target === "resume") {
        const { runResumeCli } = await import("./command.ts");
        return runResumeCli(["--help"]);
      }
      if (target === "config") {
        const { runConfigCli } = await import("@pol/command/config-store");
        return runConfigCli([...rest, "--help"]);
      }
      const { runCommandCli } = await import("./command.ts");
      return runCommandCli([...nonFlags, "--help"]);
    }
    process.stdout.write(`${formatMainHelp(APP_CATALOG)}\n`);
    return 0;
  }

  if (first === "--list" || isFastListInvocation(argv)) {
    return runFastList(argv);
  }

  if (argv.includes("--schema") && !argv.includes("--profile")) {
    return runFastSchema(argv);
  }

  if (first === "agent") {
    const rest = argv.slice(1);
    if (await isLocalAgentCommand(rest)) {
      const { runCommandCli } = await import("./command.ts");
      return runCommandCli(argv);
    }
    const { runAgentCli } = await import("@pol/command/agent");
    return runAgentCli(rest);
  }

  if (first === "config") {
    const { runConfigCli } = await import("@pol/command/config-store");
    return runConfigCli(argv.slice(1));
  }

  if (first === "resume") {
    const { runResumeCli } = await import("./command.ts");
    return runResumeCli(argv.slice(1));
  }

  if (first === "mcp") {
    const { runMcpCli } = await import("./mcp.ts");
    return runMcpCli(argv.slice(1));
  }

  if (first === "svc") {
    const { runSvcCli } = await import("@pol/command/svc");
    return runSvcCli(argv.slice(1));
  }

  if (first === "host") {
    const { runHostCli } = await import("@pol/command/host-ops");
    return runHostCli(argv.slice(1));
  }

  if (first === "daemon") {
    const { runDaemonCli } = await import("./daemon.ts");
    return runDaemonCli(argv.slice(1));
  }

  if (first === "plugin") {
    const { runPluginCli } = await import("@pol/command/plugin-dev");
    return runPluginCli(argv.slice(1));
  }

  if (first === "completion") {
    const { runCompletionCli } = await import("@pol/command/completion");
    return runCompletionCli(argv.slice(1), undefined, APP_CATALOG);
  }

  if (!first.startsWith("-")) {
    const { runCommandCli } = await import("./command.ts");
    return runCommandCli(argv);
  }

  const [{ readFileSync }, { parseArgs }, { BootError, boot, ConfigError, compose, dump, parseLayer }, { isProfileName, profiles }] =
    await Promise.all([import("node:fs"), import("node:util"), import("@pol/boot"), import("@pol/profiles")]);

  const readLayer = (path: string) => {
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      throw new ConfigError(`${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return parseLayer(value, path);
  };

  try {
    const { values } = parseArgs({
      args: argv,
      options: { profile: { type: "string" }, patch: { type: "string", multiple: true }, dump: { type: "boolean" } },
      strict: true,
    });
    if (values.profile === undefined || !isProfileName(values.profile)) {
      const bad = values.profile !== undefined ? `unknown profile "${values.profile}"` : "missing --profile";
      const suggestion = values.profile !== undefined ? suggestClosest(values.profile, Object.keys(profiles)) : undefined;
      const hint = suggestion ? `Did you mean "${suggestion}"? ` : "";
      process.stderr.write(`pol: ${bad}. ${hint}Run "pol --help" for usage.\n`);
      return 2;
    }
    const profile = profiles[values.profile];
    const overlays = (values.patch ?? []).map(readLayer);
    if (values.dump) {
      console.log(dump(compose([...profile.layers, ...overlays])));
      return 0;
    }
    if (profile.runtime === "browser") {
      process.stderr.write(`pol: the ${values.profile} profile starts in the browser (apps/web), not here\n`);
      return 2;
    }
    let bootOverlays = overlays;
    let bootOptions: Parameters<typeof boot>[2];
    if (profile.kind === "device") {
      const { buildDeviceRuntimeBoot } = await import("./runtime.ts");
      const prepared = await buildDeviceRuntimeBoot({
        profile: values.profile as "cli" | "mcp" | "daemon",
        explicitDir: false,
      });
      bootOverlays = [prepared.overlay, ...overlays];
      bootOptions = { modules: prepared.modules };
    }
    let stopping = false;
    let app: Awaited<ReturnType<typeof boot>> | undefined;
    const close = (started: NonNullable<typeof app>): void => {
      started.dispose().then(
        () => process.exit(0),
        (err: unknown) => {
          process.stderr.write(`pol: stopping failed: ${err instanceof Error ? err.message : String(err)}\n`);
          process.exit(1);
        },
      );
    };
    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      if (app) close(app);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    app = await boot(profile, bootOverlays, bootOptions);
    if (stopping) {
      close(app);
      return -1;
    }
    const mcpSvc = app.ctx.get("mcp", false) as { readonly done: Promise<number> } | undefined;
    if (mcpSvc) {
      const code = await mcpSvc.done;
      await app.dispose();
      return code;
    }
    const daemonSvc = app.ctx.get("daemon", false) as { readonly done: Promise<void> } | undefined;
    if (daemonSvc) {
      await daemonSvc.done;
      await app.dispose();
      return 0;
    }
    const cliRunner = app.ctx.get("cliRunner", false) as { readonly done?: Promise<number> } | undefined;
    if (cliRunner?.done) {
      const code = await cliRunner.done;
      await app.dispose();
      return code;
    }
    return -1;
  } catch (err) {
    if (errorCodeOf(err).startsWith("ERR_PARSE_ARGS_")) {
      const msg = err instanceof Error ? err.message : String(err);
      const flagCandidate = first.startsWith("--")
        ? suggestClosest(first, ["--help", "--version", "--list", "--schema", "--profile", "--patch", "--dump"], 3)
        : undefined;
      const hint = flagCandidate ? `Did you mean "${flagCandidate}"? ` : "";
      process.stderr.write(`pol: ${msg}. ${hint}Run "pol --help" for usage.\n`);
      return 2;
    }
    if (err instanceof BootError || err instanceof ConfigError) {
      process.stderr.write(`pol: ${err.message}\n`);
      return 1;
    }
    process.stderr.write(`pol: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

async function drainOutput(): Promise<void> {
  const flush = (stream: NodeJS.WriteStream): Promise<void> =>
    stream.writableLength > 0 ? new Promise((resolve) => stream.write("", () => resolve())) : Promise.resolve();
  await Promise.all([flush(process.stdout), flush(process.stderr)]);
}

if (import.meta.main || Reflect.get(globalThis, Symbol.for("pol.cli.bin")) === true) {
  main()
    .then(async (code) => {
      if (code >= 0) {
        await drainOutput();
        process.exit(code);
      }
    })
    .catch(async (err: unknown) => {
      process.stderr.write(`pol: ${err instanceof Error ? err.message : String(err)}\n`);
      await drainOutput();
      process.exit(1);
    });
}
