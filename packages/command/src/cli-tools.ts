import { type Context, Service } from "cordis";
import type {} from "./cli-runner.ts";
import type {} from "./service.ts";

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
  readonly summary: string;
  readonly run: (argv: readonly string[], io?: CliToolIo) => number | Promise<number>;
}

export class CliToolsService extends Service {
  static readonly about = {
    title: "CLI Tools",
    summary: "Registry for operational and developer CLI subcommands",
    version: "0.1.0",
  };

  private readonly serviceCtx: Context;
  private readonly entries = new Map<string, CliToolEntry>();

  constructor(ctx: Context) {
    super(ctx, "cliTools");
    this.serviceCtx = ctx;

    this.register({
      name: "agent",
      summary: "Drive host agent jobs over zu-svc",
      run: async (argv, io) => {
        const { runAgentCli } = await import("./agent.ts");
        return runAgentCli(argv, io);
      },
    });
    this.register({
      name: "svc",
      summary: "Inspect and call host zu-svc services",
      run: async (argv, io) => {
        const { runSvcCli } = await import("./svc.ts");
        return runSvcCli(argv, io);
      },
    });
    this.register({
      name: "host",
      summary: "Inspect, back up, verify, restore, copy, and sync host data directories",
      run: async (argv, io) => {
        const { runHostCli } = await import("./host-ops.ts");
        return runHostCli(argv, io);
      },
    });
    this.register({
      name: "plugin",
      summary: "Scaffold, build, and check workshop plugins",
      run: async (argv, io) => {
        const { runPluginCli } = await import("./plugin-dev.ts");
        return runPluginCli(argv, io);
      },
    });
    this.register({
      name: "completion",
      summary: "Generate bash, zsh, or fish shell completions",
      run: async (argv, io) => {
        const { runCompletionCli } = await import("./completion.ts");
        const catalog = this.serviceCtx.get("commandCatalog", false)?.catalog ?? [];
        return runCompletionCli(argv, io, catalog);
      },
    });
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
