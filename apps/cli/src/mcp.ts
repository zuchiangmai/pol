import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { type ActionOutcome, commandDescriptorOf, commandToolsJsonSchema } from "@pol/contract/outcome";
import pkg from "../package.json" with { type: "json" };
import { extractGlobalFlags } from "./args.ts";
import { enforcePass, formatPassError, parsePass, passAllows, type ScopedPass } from "./pass.ts";
import { createApprovalToken } from "./resume.ts";
import { type CommandRuntime, missingAppOutcome, missingCommandOutcome, startCommandRuntime } from "./runtime.ts";

interface JsonRpcRequest {
  readonly jsonrpc?: unknown;
  readonly id?: string | number | null;
  readonly method?: unknown;
  readonly params?: unknown;
}

interface McpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
  };
}

export interface McpServerOptions {
  readonly dir?: string;
  readonly city?: string;
  readonly local?: boolean;
  readonly pass?: ScopedPass;
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly stderr?: Writable;
}

const DEFAULT_PROTOCOL_VERSION = "2024-11-05";
const MCP_USAGE = `Usage: pol mcp [--dir <path>] [--city <did-or-url>] [--local] [--pass <token-or-file>]

Start the stdio Model Context Protocol (MCP) server exposing all 31 Pol apps as tools.`;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function writeJsonRpc(stdout: Writable, payload: unknown): void {
  stdout.write(`${JSON.stringify(payload)}\n`);
}

function rpcOk(id: string | number | null, result: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

function rpcErr(id: string | number | null, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function listMcpTools(runtime: CommandRuntime, pass: ScopedPass | undefined): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  for (const entry of await runtime.schemas()) {
    for (const tool of commandToolsJsonSchema(entry.app, entry.commands)) {
      const dot = tool.name.indexOf(".");
      const appName = dot > 0 ? tool.name.slice(0, dot) : entry.app;
      const cmdName = dot > 0 ? tool.name.slice(dot + 1) : tool.name;
      if (pass && !passAllows(pass, appName, cmdName, tool.effect)) continue;
      let inputSchema = tool.inputSchema;
      if (tool.effect !== "read" && isObject(inputSchema)) {
        const props = isObject(inputSchema.properties) ? inputSchema.properties : {};
        if (!Object.hasOwn(props, "_idempotencyKey")) {
          inputSchema = {
            ...inputSchema,
            properties: {
              ...props,
              _idempotencyKey: {
                type: "string",
                description: "Optional idempotency key for safe write retries.",
              },
            },
          };
        }
      }
      tools.push({
        name: tool.name,
        description: tool.description,
        inputSchema,
        annotations: {
          readOnlyHint: tool.effect === "read",
          destructiveHint: tool.effect === "write" && Boolean(tool.confirm),
        },
      });
    }
  }
  return tools;
}

function outcomeToRecord(outcome: ActionOutcome<unknown>): Record<string, unknown> {
  return outcome.ok ? { ok: true, data: outcome.data } : { ok: false, error: outcome.error };
}

async function handleToolCall(
  runtime: CommandRuntime,
  params: unknown,
  pass: ScopedPass | undefined,
): Promise<{
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent: Record<string, unknown>;
  readonly isError: boolean;
}> {
  const rec = isObject(params) ? params : {};
  const rawName = typeof rec.name === "string" ? rec.name.trim() : "";
  const dot = rawName.indexOf(".");
  if (dot <= 0 || dot === rawName.length - 1) {
    const out = {
      ok: false,
      error: {
        code: "invalid",
        retryable: false,
        messageKey: `Invalid tool name "${rawName}". Expected "<app>.<command>".`,
        nextStep: "Call tools/list to inspect valid tool names.",
      },
    };
    return {
      content: [{ type: "text", text: JSON.stringify(out) }],
      structuredContent: out,
      isError: true,
    };
  }
  const appName = rawName.slice(0, dot);
  const cmdName = rawName.slice(dot + 1);
  const rawArgs = rec.arguments;
  const parsedArgs = isObject(rawArgs) ? rawArgs : {};

  const cmds = await runtime.commandsOf(appName);
  if (!cmds) {
    const out = outcomeToRecord(missingAppOutcome(appName));
    return {
      content: [{ type: "text", text: JSON.stringify(out) }],
      structuredContent: out,
      isError: true,
    };
  }
  const spec = cmds[cmdName];
  if (!spec) {
    const out = outcomeToRecord(missingCommandOutcome(appName, cmdName));
    return {
      content: [{ type: "text", text: JSON.stringify(out) }],
      structuredContent: out,
      isError: true,
    };
  }

  const specFields = spec.args.fields ?? {};
  const cleanArgs: Record<string, unknown> = { ...parsedArgs };
  let idempotencyKey: string | undefined;
  for (const keyName of ["_idempotencyKey", "idempotencyKey"] as const) {
    if (Object.hasOwn(specFields, keyName) || !Object.hasOwn(cleanArgs, keyName)) continue;
    const rawVal = cleanArgs[keyName];
    delete cleanArgs[keyName];
    if (rawVal === undefined) continue;
    if (typeof rawVal !== "string" || rawVal.trim() === "") {
      const out = {
        ok: false,
        error: {
          code: "invalid",
          field: keyName,
          retryable: false,
          messageKey: `${keyName} must be a non-empty string.`,
          nextStep: `Pass a non-empty string for ${keyName}.`,
        },
      };
      return {
        content: [{ type: "text", text: JSON.stringify(out) }],
        structuredContent: out,
        isError: true,
      };
    }
    if (idempotencyKey === undefined) idempotencyKey = rawVal.trim();
  }

  const args =
    runtime.local && appName === "identity" && cmdName === "create" && !Object.hasOwn(cleanArgs, "submitPlc")
      ? { ...cleanArgs, submitPlc: false }
      : cleanArgs;

  if (pass) {
    const checked = await enforcePass(pass, appName, cmdName, spec.effect, { store: runtime.app.ctx.get("store") });
    if (!checked.ok) {
      const out = outcomeToRecord(checked);
      return {
        content: [{ type: "text", text: JSON.stringify(out) }],
        structuredContent: out,
        isError: true,
      };
    }
  }

  const descriptor = commandDescriptorOf(spec);
  if (descriptor.confirm) {
    const prompt = typeof spec.confirm === "function" ? spec.confirm(args) : undefined;
    const approval = createApprovalToken(runtime.dataDir, {
      app: appName,
      command: cmdName,
      args,
      ...(runtime.cityDid !== "" ? { city: runtime.cityDid } : {}),
      local: runtime.local,
      ...(pass ? { passDigest: pass.rawDigest } : {}),
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      ...(prompt ? { prompt } : {}),
    });
    const out = {
      ok: false,
      error: {
        code: "needs_approval",
        retryable: false,
        messageKey: "This action needs confirmation.",
        nextStep: `Run "pol resume ${approval.token}" to approve and execute ${appName}.${cmdName}.`,
      },
      approval,
    };
    return {
      content: [{ type: "text", text: JSON.stringify(out) }],
      structuredContent: out,
      isError: true,
    };
  }

  const outcome = await spec.run(args, runtime.dispatchEnv(appName, idempotencyKey));
  const structured: Record<string, unknown> = outcome.ok ? { ok: true, data: outcome.data } : { ok: false, error: outcome.error };
  return {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError: !outcome.ok,
  };
}

export async function runMcpServer(options: McpServerOptions = {}): Promise<number> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const runtime = await startCommandRuntime({
    profile: "mcp",
    ...(options.dir !== undefined ? { dir: options.dir } : {}),
    ...(options.city !== undefined ? { city: options.city } : {}),
    local: options.local === true,
    confirmPolicy: "deny",
  });

  const handleRequest = async (req: JsonRpcRequest): Promise<void> => {
    const hasId = req.id !== undefined;
    const id = req.id ?? null;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      if (hasId) writeJsonRpc(stdout, rpcErr(id, -32600, "Invalid Request"));
      return;
    }
    if (req.method === "notifications/initialized" || req.method.startsWith("notifications/")) {
      return;
    }
    if (req.method === "initialize") {
      const params = isObject(req.params) ? req.params : {};
      const protocolVersion =
        typeof params.protocolVersion === "string" && params.protocolVersion !== "" ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
      writeJsonRpc(
        stdout,
        rpcOk(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "pol", version: pkg.version },
        }),
      );
      return;
    }
    if (req.method === "ping") {
      writeJsonRpc(stdout, rpcOk(id, {}));
      return;
    }
    if (req.method === "tools/list") {
      writeJsonRpc(stdout, rpcOk(id, { tools: await listMcpTools(runtime, options.pass) }));
      return;
    }
    if (req.method === "tools/call") {
      const result = await handleToolCall(runtime, req.params, options.pass);
      writeJsonRpc(stdout, rpcOk(id, result));
      return;
    }
    if (hasId) {
      writeJsonRpc(stdout, rpcErr(id, -32601, `Method not found: ${req.method}`));
    }
  };

  let chain: Promise<void> = Promise.resolve();
  const rl = createInterface({ input: stdin, crlfDelay: Number.POSITIVE_INFINITY });

  const done = new Promise<void>((resolve) => {
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (trimmed === "") return;
      chain = chain.then(async () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          writeJsonRpc(stdout, rpcErr(null, -32700, "Parse error"));
          return;
        }
        if (!isObject(parsed)) {
          writeJsonRpc(stdout, rpcErr(null, -32600, "Invalid Request"));
          return;
        }
        try {
          await handleRequest(parsed as JsonRpcRequest);
        } catch (err) {
          const reqId = (parsed as JsonRpcRequest).id;
          if (reqId !== undefined) {
            writeJsonRpc(stdout, rpcErr(reqId, -32603, err instanceof Error ? err.message : "Internal error"));
          }
        }
      });
    });
    rl.once("close", () => {
      void chain.finally(() => resolve());
    });
  });

  const stop = (): void => {
    rl.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    await done;
    return 0;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await runtime.dispose();
  }
}

export async function runMcpCli(
  argv: readonly string[],
  streams?: { readonly stdin?: Readable; readonly stdout?: Writable; readonly stderr?: Writable },
): Promise<number> {
  const stdout = streams?.stdout ?? process.stdout;
  const stderr = streams?.stderr ?? process.stderr;
  let flags: ReturnType<typeof extractGlobalFlags>;
  try {
    flags = extractGlobalFlags(argv);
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
    local: flags.local,
    ...(pass !== undefined ? { pass } : {}),
    ...(streams?.stdin ? { stdin: streams.stdin } : {}),
    ...(streams?.stdout ? { stdout: streams.stdout } : {}),
    ...(streams?.stderr ? { stderr: streams.stderr } : {}),
  });
}
