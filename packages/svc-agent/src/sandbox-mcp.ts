import { readLive } from "@pol/boot/config";
import { AI_QUERYABLE_PLUGINS, asArray, asObject } from "@pol/svc-kit";
import type { AgentTool, BuiltinToolOptions } from "./tools.ts";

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

export function createSandboxReads(opts: BuiltinToolOptions): readonly AgentTool[] {
  return reads.map((read) => ({
    ...read,
    async execute(input, ctx) {
      const apps = [...new Set(ctx.allowedPlugins ?? AI_QUERYABLE_PLUGINS)].filter((app) => /^[a-z][a-z0-9-]*$/.test(app)).sort();
      if (!apps.length || (ctx.allowedTools && !ctx.allowedTools.has(read.name))) throw new Error("Public app reads are disabled.");
      const sandbox = opts.getSandbox();
      if (!sandbox) throw new Error("The Pol CLI is unavailable.");
      const request = JSON.stringify({ scope: { apps, site: ctx.citySite }, params: { name: `pol.${read.name}`, arguments: input } });
      if (Buffer.byteLength(request) > 32 * 1024) throw new Error("Narrow the app query.");
      const result = await sandbox.exec({
        sessionId: ctx.jobId,
        language: "sh",
        code: "exec pol-mcp-read",
        env: { POL_MCP_REQUEST: request },
        signal: ctx.signal,
        timeoutMs: readLive(opts.sandboxTimeoutMs),
        maxOutputBytes: 4 * 1024 * 1024,
      });
      if (result.timedOut) throw new Error("The Pol app read timed out.");
      if (result.exitCode !== 0 || !result.stdout.trim()) throw new Error("The Pol CLI is unavailable. No app data was retrieved.");
      return readResult(read.name, result.stdout);
    },
  }));
}
