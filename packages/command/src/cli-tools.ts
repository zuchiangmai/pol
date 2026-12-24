import { type CommandMap, commandDescriptorsOf } from "@pol/contract/outcome";
import type { streamAgentView } from "@pol/device/agent-watch";
import { type Context, Service } from "cordis";
import { createHostAgentCommands, runAgentCli } from "./agent.ts";
import { buildToolSchemas } from "./args.ts";
import type {} from "./cli-runner.ts";
import { createCompletionCommands, runCompletionCli } from "./completion.ts";
import { createConfigCommands } from "./config-tools.ts";
import { createHostCommands, runHostCli } from "./host-ops.ts";
import { createPassCommands } from "./pass-ops.ts";
import { createPluginCommands, runPluginCli } from "./plugin-dev.ts";
import type {} from "./service.ts";
import { createSvcCommands, runSvcCli } from "./svc.ts";
import type { AppCatalogMeta, AppSchemaEntry } from "./types.ts";

declare module "cordis" {
  interface Context {
    cliTools: CliToolsService;
  }
}

export interface CliToolIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly readStdin?: () => string;
  readonly fetch?: typeof fetch;
  readonly isTTY?: boolean;
  readonly cwd?: () => string;
  readonly now?: () => Date;
  readonly freeBytes?: (dir: string) => number;
  readonly rsync?: (args: string[]) => { readonly status: number | null; readonly stderr: string };
}

export interface CliToolEntry {
  readonly name: string;
  readonly title?: string;
  readonly summary: string;
  readonly deviceOnly?: boolean;
  readonly commands?: CommandMap;
  readonly run: (argv: readonly string[], io?: CliToolIo) => number | Promise<number>;
}

export const BUILTIN_CLI_TOOL_NAMES = ["host-agent", "svc", "host", "pass", "plugin", "completion", "config"] as const;

export function cliToolSchemaOf(entry: CliToolEntry): AppSchemaEntry | undefined {
  if (!entry.commands || Object.keys(entry.commands).length === 0) return undefined;
  const commands = commandDescriptorsOf(entry.commands);
  return {
    app: entry.name,
    group: "system",
    title: entry.title ?? entry.name,
    summary: entry.summary,
    commands,
    tools: buildToolSchemas(entry.name, commands),
  };
}

function buildBuiltinCliToolEntries(ctx?: Context, stream?: typeof streamAgentView): readonly CliToolEntry[] {
  const getCliIo = (): CliToolIo | undefined => (ctx ? (ctx.get("cliIo", false) as CliToolIo | undefined) : undefined);
  const getDataDir = (): string | undefined => ctx?.get("commands", false)?.dataDir;
  const getCity = (): string | undefined => {
    const city = ctx?.get("commands", false)?.cityDid;
    return city && city !== "" ? city : undefined;
  };
  const getFetch = (): typeof fetch | undefined => getCliIo()?.fetch;
  const getCatalog = (): readonly AppCatalogMeta[] => ctx?.get("commandCatalog", false)?.catalog ?? [];
  const passStoreCtx = ctx?.intercept("keys", { types: ["cap/grant"] });
  const getStore = () => passStoreCtx?.get("store", false);
  const runRegistered = (name: string, argv: readonly string[], io?: CliToolIo) => {
    const runner = ctx?.get("cliRunner", false);
    if (runner) return runner.runCommand([name, ...argv], io);
    const message = `pol ${name}: CLI runner is unavailable in this context.`;
    if (io) io.stderr(message);
    else process.stderr.write(`${message}\n`);
    return 1;
  };
  const getOwnerDid = (): string | undefined => {
    const did = ctx?.get("keys", false)?.did() ?? ctx?.get("city", false)?.now().me;
    return did && did !== "" ? did : undefined;
  };

  return [
    {
      name: "host-agent",
      title: "Host Agent",
      summary: "Drive host agent jobs over zu-svc",
      commands: createHostAgentCommands({ getDataDir, getCity, getFetch, stream }),
      run: (argv, io) => runAgentCli(argv, io, stream),
    },
    {
      name: "svc",
      title: "Host Services",
      summary: "Inspect and call host zu-svc services",
      commands: createSvcCommands({ getDataDir, getCity, getFetch }),
      run: (argv, io) => runSvcCli(argv, io),
    },
    {
      name: "host",
      title: "Host Operations",
      summary: "Inspect, back up, verify, restore, copy, and sync host data directories",
      commands: createHostCommands({
        getDataDir,
        now: () => getCliIo()?.now?.() ?? new Date(),
        freeBytes: (dir) => getCliIo()?.freeBytes?.(dir),
        rsync: (args) => getCliIo()?.rsync?.(args),
      }),
      run: (argv, io) => runHostCli(argv, io),
    },
    {
      name: "pass",
      title: "Capability Passes",
      summary: "Issue, list, inspect, and revoke cap/grant service passes and daemon broker tokens",
      commands: createPassCommands({
        getStore,
        getDataDir,
        getCity,
        getOwnerDid,
        getConfirm: () => ctx?.get("confirm", false),
        isMcpSession: () => Boolean(ctx?.get("mcp", false)),
        now: () => (getCliIo()?.now?.() ?? new Date()).getTime(),
      }),
      run: (argv, io) => runRegistered("pass", argv, io),
    },
    {
      name: "plugin",
      title: "Plugin Developer Tools",
      summary: "Scaffold, build, and check workshop plugins",
      commands: createPluginCommands({
        cwd: () => getCliIo()?.cwd?.() ?? process.cwd(),
      }),
      run: (argv, io) => runPluginCli(argv, io),
    },
    {
      name: "completion",
      title: "Shell Completions",
      summary: "Generate bash, zsh, or fish shell completions",
      commands: createCompletionCommands(getCatalog),
      run: (argv, io) => runCompletionCli(argv, io, getCatalog()),
    },
    {
      name: "config",
      title: "CLI Defaults",
      summary: "Manage saved CLI defaults for this device directory",
      deviceOnly: true,
      commands: createConfigCommands(getDataDir, () => ctx?.get("keys", false)?.did() ?? null),
      run: (argv, io) => runRegistered("config", argv, io),
    },
  ];
}

let staticToolSchemasCache: readonly AppSchemaEntry[] | undefined;

export function loadAllCliToolSchemas(): readonly AppSchemaEntry[] {
  if (staticToolSchemasCache) return staticToolSchemasCache;
  staticToolSchemasCache = buildBuiltinCliToolEntries()
    .map(cliToolSchemaOf)
    .filter((entry): entry is AppSchemaEntry => entry !== undefined);
  return staticToolSchemasCache;
}

export function loadCliToolSchema(name: string): AppSchemaEntry | undefined {
  return loadAllCliToolSchemas().find((entry) => entry.app === name);
}

export class CliToolsService extends Service {
  static readonly about = {
    title: "CLI Tools",
    summary: "Registry for operational and developer CLI subcommands",
    version: "0.1.0",
  };

  private readonly entries = new Map<string, CliToolEntry>();

  constructor(ctx: Context, stream?: typeof streamAgentView) {
    super(ctx, "cliTools");
    for (const entry of buildBuiltinCliToolEntries(ctx, stream)) {
      this.register(entry);
    }
  }

  register(entry: CliToolEntry): () => void {
    const toolName = entry.name.trim();
    if (toolName === "") {
      throw new Error("CLI tool name must be non-empty");
    }
    return this.ctx.effect(() => {
      if (this.entries.has(toolName)) {
        throw new Error(`CLI tool "${toolName}" is already registered`);
      }
      this.entries.set(toolName, entry);
      return () => {
        if (this.entries.get(toolName) === entry) {
          this.entries.delete(toolName);
        }
      };
    }, `cliTools.register(${toolName})`);
  }

  list(): readonly CliToolEntry[] {
    return [...this.entries.values()];
  }

  get(name: string): CliToolEntry | undefined {
    return this.entries.get(name);
  }

  async run(name: string, argv: readonly string[], io?: CliToolIo): Promise<number> {
    const effectiveIo = io ?? this.ctx.get("cliIo", false);
    const entry = this.entries.get(name);
    if (!entry) {
      const msg = `pol: unknown CLI tool "${name}".`;
      if (effectiveIo) effectiveIo.stderr(msg);
      else process.stderr.write(`${msg}\n`);
      return 2;
    }
    return await entry.run(argv, effectiveIo);
  }
}

export default CliToolsService;
