import { APP_CATALOG, loadAllAppSchemas, loadAppSchema } from "./catalog.ts";
import { formatAppList, formatMainHelp } from "./format.ts";

async function runFastSchema(argv: readonly string[]): Promise<number> {
  const appName = argv.find((token) => !token.startsWith("-"));
  if (!appName) {
    const apps = await loadAllAppSchemas();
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
  const entry = await loadAppSchema(appName);
  if (!entry) {
    process.stdout.write(
      `${JSON.stringify({
        ok: false,
        error: {
          code: "not_found",
          retryable: false,
          messageKey: `Unknown app "${appName}".`,
          nextStep: 'Run "pol --list" to see available apps.',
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

function stripProfileFlag(argv: readonly string[]): { readonly profile?: string; readonly rest: string[] } {
  let profile: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--profile") {
      profile = argv[i + 1];
      i += 1;
      continue;
    }
    if (token.startsWith("--profile=")) {
      profile = token.slice("--profile=".length);
      continue;
    }
    rest.push(token);
  }
  return { ...(profile !== undefined ? { profile } : {}), rest };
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

  if (first === "--help" || first === "-h") {
    const nonFlags = argv.slice(1).filter((token) => !token.startsWith("-"));
    if (nonFlags.length > 0) {
      const { runCommandCli } = await import("./command.ts");
      return runCommandCli([...nonFlags, "--help"]);
    }
    process.stdout.write(`${formatMainHelp(APP_CATALOG)}\n`);
    return 0;
  }

  if (first === "--list") {
    const extra = argv.slice(1).find((token) => token !== "--json");
    if (extra !== undefined) {
      process.stderr.write(`pol: unknown option "${extra}". Run "pol --help" for usage.\n`);
      return 2;
    }
    process.stdout.write(`${formatAppList(APP_CATALOG, argv.includes("--json"))}\n`);
    return 0;
  }

  if (argv.includes("--schema") && !argv.includes("--profile")) {
    return runFastSchema(argv);
  }

  if (first === "agent") {
    const { runAgentCli } = await import("./agent.ts");
    return runAgentCli(argv.slice(1));
  }

  if (first === "resume") {
    const { runResumeCli } = await import("./command.ts");
    return runResumeCli(argv.slice(1));
  }

  if (first === "mcp") {
    const { runMcpCli } = await import("./mcp.ts");
    return runMcpCli(argv.slice(1));
  }

  if (!first.startsWith("-")) {
    const { runCommandCli } = await import("./command.ts");
    return runCommandCli(argv);
  }

  const peek = stripProfileFlag(argv);
  if (peek.profile === "mcp" && !argv.includes("--dump")) {
    const { runMcpCli } = await import("./mcp.ts");
    return runMcpCli(peek.rest);
  }
  if (peek.profile === "cli" && !argv.includes("--dump")) {
    const { runCommandCli } = await import("./command.ts");
    return runCommandCli(peek.rest);
  }

  const [{ readFileSync }, { parseArgs }, { BootError, boot, ConfigError, compose, dump, parseLayer }, { isProfileName, profiles }] =
    await Promise.all([import("node:fs"), import("node:util"), import("@pol/boot"), import("./profiles.ts")]);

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
      process.stderr.write(`pol: ${bad}. Run "pol --help" for usage.\n`);
      return 2;
    }
    const profile = profiles[values.profile];
    if (values.profile === "device") {
      process.stderr.write("pol: the device profile starts in the device page (apps/web), not here\n");
      return 2;
    }
    const overlays = (values.patch ?? []).map(readLayer);
    if (values.dump) {
      console.log(dump(compose([...profile.layers, ...overlays])));
      return 0;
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
    app = await boot(profile, overlays);
    if (stopping) close(app);
    return -1;
  } catch (err) {
    if (errorCodeOf(err).startsWith("ERR_PARSE_ARGS_")) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`pol: ${msg}. Run "pol --help" for usage.\n`);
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

if (import.meta.main) {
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
