import { readFile } from "node:fs/promises";
import { readLive } from "@pol/boot/config";
import { commandToolsJsonSchema, isCommandSpec } from "@pol/contract/outcome";
import { AI_QUERYABLE_PLUGINS, asArray, asObject } from "@pol/svc-kit";
import { hostCommands, needsDeviceAccess } from "./host-reads.ts";
import type { AgentTool, BuiltinToolOptions, ToolRunContext } from "./tools.ts";

const MISSING_HELPER = "pol-mcp-read missing";
const RUN_HELPER = `if command -v pol-mcp-read >/dev/null 2>&1; then exec pol-mcp-read; fi
if [ -s "$(command -v pol)" ] && command -v python3 >/dev/null 2>&1; then echo "${MISSING_HELPER}"; fi
exit 127`;

const reads: readonly Omit<AgentTool, "execute">[] = [
  {
    name: "apps",
    description: "List available public Pol app reads. Optionally filter by keyword.",
    parameters: { type: "object", properties: { query: { type: "string" } } },
  },
  {
    name: "describe",
    description: "Inspect the input schema of an app or one read command from pol_apps.",
    parameters: { type: "object", properties: { app: { type: "string" }, command: { type: "string" } }, required: ["app"] },
  },
  {
    name: "call",
    description: "Read public data with a permitted app.command from pol_describe. Check sync before reporting missing records.",
    parameters: {
      type: "object",
      properties: {
        tool: { type: "string", description: "app.command" },
        arguments: { type: "object", additionalProperties: true },
        _fields: { type: "string", description: "Comma-separated output field paths." },
        _maxItems: { type: "integer", minimum: 1 },
        _cursor: { type: "integer", minimum: 0 },
      },
      required: ["tool"],
    },
  },
];

export const MCP_READ_TOOLS = new Set(reads.map((read) => read.name));

function readResult(name: string, stdout: string) {
  const result = asObject(JSON.parse(stdout));
  if (!result || typeof result.ok !== "boolean") throw new Error("Invalid compact MCP output");
  if (!result.ok && asObject(result.error)?.code === "forbidden") {
    return { ok: false, error: { code: "forbidden", message: "Only granted public reads are available." } };
  }
  const data = asObject(result.data);
  const apps = name === "apps" && asArray(data?.apps);
  if (apps)
    return {
      ...result,
      data: {
        ...data,
        apps: apps.map((row) => {
          const app = asObject(row);
          return { app: app?.app, summary: app?.summary, commands: asArray(app?.commands)?.map((command) => asObject(command)?.name) };
        }),
      },
    };
  return result.sync ? { sync: result.sync, ...result } : result;
}

const denied = () => ({ ok: false, error: { code: "forbidden", message: "Only granted public reads are available." } });
const invalid = () => ({ ok: false, error: { code: "invalid", message: "Use pol_describe for supported public arguments." } });

function readCatalog(ctx: ToolRunContext, apps: string[]) {
  const entries = new Map<string, { name: string; description: string; inputSchema: Record<string, unknown>; computer: boolean }>();
  const reserved = new Set(hostCommands);
  const unknown = new Set(ctx.computerAvailable ? apps : []);
  for (const tool of ctx.hostReads ?? []) {
    const name = tool.commandName;
    reserved.add(name);
    if (tool.allows(ctx)) entries.set(name, { name, description: tool.description, inputSchema: tool.parameters, computer: false });
  }
  if (ctx.computerAvailable && ctx.pluginSchemas) {
    let schemas: ReturnType<typeof asObject>;
    try {
      schemas = asObject(JSON.parse(ctx.pluginSchemas));
    } catch {
      return { entries, reserved, unknown: new Set<string>() };
    }
    for (const app of apps) {
      if (schemas?.[app] !== undefined) unknown.delete(app);
      for (const [command, raw] of Object.entries(asObject(schemas?.[app]) ?? {})) {
        if (!/^[a-z][a-zA-Z0-9-]{0,31}$/.test(command) || reserved.has(`${app}.${command}`)) continue;
        const spec = { ...asObject(raw), run: () => {} };
        if (!isCommandSpec(spec) || spec.effect !== "read" || spec.confirm) continue;
        const [schema] = commandToolsJsonSchema(app, { [command]: spec });
        if (schema) entries.set(schema.name, { ...schema, computer: true });
      }
    }
  }
  return { entries, reserved, unknown };
}

async function directRead(name: string, input: Record<string, unknown>, ctx: ToolRunContext, apps: string[]) {
  const { entries, reserved, unknown } = readCatalog(ctx, apps);
  const offline = "Legacy CLI schema unavailable offline. A known public read can run on the computer.";
  if (name === "apps") {
    const query = typeof input.query === "string" ? input.query.trim().toLowerCase() : "";
    const groups = apps
      .map((app) => {
        const matches = [...entries.values()].filter(
          (e) => e.name.startsWith(`${app}.`) && (!query || `${e.name} ${e.description}`.toLowerCase().includes(query)),
        );
        const keys = (computer: boolean) => matches.filter((e) => e.computer === computer).map((e) => e.name.slice(app.length + 1));
        return {
          app,
          ...(unknown.has(app) && !matches.length && app.includes(query) ? { note: offline } : {}),
          commands: matches.map((e) => e.name.slice(app.length + 1)),
          requiresComputer: keys(true),
        };
      })
      .filter((g) => g.commands.length || g.note);
    return { ok: true, data: { apps: groups } };
  }
  if (name === "describe") {
    const commands = [...entries.values()].filter(
      (e) => e.name.startsWith(`${input.app}.`) && (input.command === undefined || e.name === `${input.app}.${input.command}`),
    );
    if (!commands.length && typeof input.app === "string" && unknown.has(input.app))
      return { ok: false, error: { code: "schema_unavailable", message: offline } };
    return commands.length ? { ok: true, data: { app: input.app, commands } } : denied();
  }
  const target = typeof input.tool === "string" ? entries.get(input.tool) : undefined;
  if (!target) {
    const app = typeof input.tool === "string" && /^([a-z][a-z0-9-]*)[.][a-z][a-zA-Z0-9-]{0,31}$/.exec(input.tool)?.[1];
    if (app && unknown.has(app) && !reserved.has(String(input.tool))) return;
    return denied();
  }
  if (target.computer) return;
  const tool = ctx.hostReads?.find((t) => t.commandName === target.name);
  if (!tool?.allows(ctx)) return denied();
  const args = input.arguments === undefined ? {} : asObject(input.arguments);
  if (!args) return invalid();
  if (needsDeviceAccess(target.name, args))
    return {
      ok: false,
      error: { code: "needs_approval", message: "Personal reads require device authorization. Use pol_propose_actions if available." },
    };
  try {
    tool.parseArguments(args);
  } catch {
    return invalid();
  }
  const data = await tool.execute(args, ctx);
  ctx.assertToolAllowed?.("call");
  if (!tool.allows(ctx)) return denied();
  const failure = asObject(data);
  if (failure?.error)
    return {
      ok: false,
      error: { code: failure.code, message: failure.error },
      sync: { settled: failure.code !== "unavailable", source: "host" },
    };
  return { ok: true, data, sync: { settled: true, source: "host" } };
}

export function createSandboxReads(opts: BuiltinToolOptions): readonly AgentTool[] {
  return reads.map((read) => ({
    ...read,
    async execute(input, ctx) {
      const apps = [...new Set(ctx.allowedPlugins ?? AI_QUERYABLE_PLUGINS)].filter((app) => /^[a-z][a-z0-9-]*$/.test(app)).sort();
      if (!apps.length || (ctx.allowedTools && !ctx.allowedTools.has(read.name))) throw new Error("Public app reads are disabled.");
      ctx.signal.throwIfAborted();
      ctx.assertToolAllowed?.(read.name);
      if (ctx.hostReads) {
        const direct = await directRead(read.name, input, ctx, apps);
        if (direct !== undefined) return direct;
      }
      if (ctx.computerAvailable === false) return denied();
      const sandbox = opts.getSandbox();
      if (!sandbox) throw new Error("The Pol CLI is unavailable.");
      const request = JSON.stringify({ scope: { apps, site: ctx.citySite }, params: { name: `pol.${read.name}`, arguments: input } });
      if (Buffer.byteLength(request) > 32 * 1024) throw new Error("Narrow the app query.");
      const options = {
        sessionId: ctx.sandboxSessionId ?? ctx.jobId,
        env: { POL_MCP_REQUEST: request },
        signal: ctx.signal,
        timeoutMs: readLive(opts.sandboxTimeoutMs),
        maxOutputBytes: 4 * 1024 * 1024,
      };
      await ctx.prepareComputer?.({ readOnly: true });
      ctx.signal.throwIfAborted();
      ctx.assertToolAllowed?.(read.name);
      let result = await sandbox.exec({ ...options, language: "sh", code: RUN_HELPER });
      if (!result.timedOut && result.exitCode === 127 && result.stdout.trim() === MISSING_HELPER) {
        const source = new URL("../../../deploy/agent-vm/bin/pol-mcp-read", import.meta.url);
        const code = await readFile(source, "utf8").catch(() => "");
        ctx.signal.throwIfAborted();
        ctx.assertToolAllowed?.(read.name);
        if (code) result = await sandbox.exec({ ...options, language: "py", code });
      }
      if (result.timedOut) throw new Error("The Pol app read timed out.");
      if (result.exitCode !== 0 || !result.stdout.trim()) throw new Error("The Pol CLI is unavailable. No app data was retrieved.");
      return readResult(read.name, result.stdout);
    },
  }));
}
