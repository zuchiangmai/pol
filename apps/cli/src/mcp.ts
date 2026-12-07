import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { type ActionOutcome, type CommandDescriptor, type CommandToolJsonSchema, commandDescriptorOf } from "@pol/contract/outcome";
import { Cid, type Value, valueProblem } from "@pol/zu";
import pkg from "../package.json" with { type: "json" };
import { extractGlobalFlags } from "./args.ts";
import type { AppSchemaEntry } from "./catalog.ts";
import { enforcePass, formatPassError, parsePass, passAllows, type ScopedPass } from "./pass.ts";
import { createApprovalToken } from "./resume.ts";
import { type CommandRuntime, missingAppOutcome, missingCommandOutcome, startCommandRuntime } from "./runtime.ts";
import { parseFieldsFlag, parseMaxItemsFlag, shapeOutputData } from "./shaping.ts";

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

interface McpResource {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

interface McpToolResult {
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent: Record<string, unknown>;
  readonly isError: boolean;
}

interface ParsedMetaArgs {
  readonly idempotencyKey?: string;
  readonly fields?: readonly string[];
  readonly maxItems?: number;
  readonly dryRun: boolean;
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

function toolResult(structuredContent: Record<string, unknown>, isError: boolean): McpToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    structuredContent,
    isError,
  };
}

function invalidToolError(field: string | undefined, messageKey: string, nextStep: string): McpToolResult {
  return toolResult(
    {
      ok: false,
      error: {
        code: "invalid",
        ...(field !== undefined ? { field } : {}),
        retryable: false,
        messageKey,
        nextStep,
      },
    },
    true,
  );
}

function toDrislCandidate(value: unknown): Value {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array ||
    Cid.isCid(value)
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(toDrislCandidate);
  if (typeof value === "object") {
    const out: Record<string, Value> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toDrislCandidate(v);
    }
    return out;
  }
  return null;
}

function extractFaultyField(problem: string): string | undefined {
  if (!problem.startsWith("input.")) return undefined;
  const rest = problem.slice("input.".length);
  const token = /^([^\s.[\]]+)/.exec(rest)?.[1];
  return token && token.length > 0 ? token : undefined;
}

function splitToolName(toolName: string, fallbackApp: string): { readonly appName: string; readonly cmdName: string } {
  const dot = toolName.indexOf(".");
  if (dot > 0) {
    return { appName: toolName.slice(0, dot), cmdName: toolName.slice(dot + 1) };
  }
  return { appName: fallbackApp, cmdName: toolName };
}

function filterEntryForPass(entry: AppSchemaEntry, pass: ScopedPass | undefined): AppSchemaEntry | undefined {
  if (!pass) return entry;
  const commands: Record<string, CommandDescriptor> = {};
  for (const [cmdName, desc] of Object.entries(entry.commands)) {
    if (passAllows(pass, entry.app, cmdName, desc.effect)) {
      commands[cmdName] = desc;
    }
  }
  if (Object.keys(commands).length === 0) return undefined;
  const tools = entry.tools.filter((tool) => {
    const { appName, cmdName } = splitToolName(tool.name, entry.app);
    return passAllows(pass, appName, cmdName, tool.effect);
  });
  return {
    ...entry,
    commands,
    tools,
  };
}

async function scopedSchemas(runtime: CommandRuntime, pass: ScopedPass | undefined): Promise<readonly AppSchemaEntry[]> {
  const all = await runtime.schemas();
  if (!pass) return all;
  const filtered: AppSchemaEntry[] = [];
  for (const entry of all) {
    const next = filterEntryForPass(entry, pass);
    if (next) filtered.push(next);
  }
  return filtered;
}

function augmentInputSchema(inputSchema: Record<string, unknown>, effect: CommandToolJsonSchema["effect"]): Record<string, unknown> {
  if (!isObject(inputSchema)) return inputSchema;
  const props = isObject(inputSchema.properties) ? inputSchema.properties : {};
  const extraProps: Record<string, unknown> = {};
  if (!Object.hasOwn(props, "_fields")) {
    extraProps._fields = {
      type: "string",
      description: "Optional comma-separated field paths to project from output data.",
    };
  }
  if (!Object.hasOwn(props, "_maxItems")) {
    extraProps._maxItems = {
      type: "integer",
      description: "Optional positive integer cap on array lengths in output data.",
    };
  }
  if (effect !== "read") {
    if (!Object.hasOwn(props, "_idempotencyKey")) {
      extraProps._idempotencyKey = {
        type: "string",
        description: "Optional idempotency key for safe write retries.",
      };
    }
    if (!Object.hasOwn(props, "_dryRun")) {
      extraProps._dryRun = {
        type: "boolean",
        description: "Validate arguments and permissions without executing the write.",
      };
    }
  }
  if (Object.keys(extraProps).length === 0) return inputSchema;
  return {
    ...inputSchema,
    properties: {
      ...props,
      ...extraProps,
    },
  };
}

async function listMcpTools(runtime: CommandRuntime, pass: ScopedPass | undefined): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  for (const entry of await scopedSchemas(runtime, pass)) {
    for (const tool of entry.tools) {
      tools.push({
        name: tool.name,
        description: tool.description,
        inputSchema: augmentInputSchema(tool.inputSchema, tool.effect),
        annotations: {
          readOnlyHint: tool.effect === "read",
          destructiveHint: tool.effect === "write" && Boolean(tool.confirm),
        },
      });
    }
  }
  return tools;
}

async function listMcpResources(runtime: CommandRuntime, pass: ScopedPass | undefined): Promise<readonly McpResource[]> {
  const entries = await scopedSchemas(runtime, pass);
  return [
    {
      uri: "pol://apps",
      name: "Pol App Catalog",
      description: "All Pol CLI/MCP apps and summaries",
      mimeType: "application/json",
    },
    ...entries.map((entry) => ({
      uri: `pol://schema/${entry.app}`,
      name: `${entry.title} Schema`,
      description: entry.summary,
      mimeType: "application/json",
    })),
  ];
}

async function readMcpResource(
  runtime: CommandRuntime,
  params: unknown,
  pass: ScopedPass | undefined,
): Promise<{ readonly ok: true; readonly result: Record<string, unknown> } | { readonly ok: false; readonly message: string }> {
  const rec = isObject(params) ? params : {};
  const uri = typeof rec.uri === "string" ? rec.uri.trim() : "";
  if (uri === "") {
    return { ok: false, message: "Unknown resource URI" };
  }
  const entries = await scopedSchemas(runtime, pass);
  if (uri === "pol://apps") {
    const payload = {
      apps: entries.map((entry) => ({
        app: entry.app,
        group: entry.group,
        title: entry.title,
        summary: entry.summary,
        commandCount: Object.keys(entry.commands).length,
      })),
    };
    return {
      ok: true,
      result: {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(payload),
          },
        ],
      },
    };
  }
  if (uri.startsWith("pol://schema/")) {
    const appName = uri.slice("pol://schema/".length);
    const entry = appName !== "" ? entries.find((item) => item.app === appName) : undefined;
    if (entry) {
      const payload = {
        app: entry.app,
        title: entry.title,
        summary: entry.summary,
        commands: entry.commands,
        tools: entry.tools,
      };
      return {
        ok: true,
        result: {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(payload),
            },
          ],
        },
      };
    }
  }
  return { ok: false, message: `Unknown resource URI: ${uri}` };
}

function outcomeToRecord(outcome: ActionOutcome<unknown>): Record<string, unknown> {
  return outcome.ok ? { ok: true, data: outcome.data } : { ok: false, error: outcome.error };
}

function parseMetaArgs(
  cleanArgs: Record<string, unknown>,
  specFields: Readonly<Record<string, unknown>>,
): { readonly ok: true; readonly meta: ParsedMetaArgs } | { readonly ok: false; readonly errorResult: McpToolResult } {
  let idempotencyKey: string | undefined;
  for (const keyName of ["_idempotencyKey", "idempotencyKey"] as const) {
    if (Object.hasOwn(specFields, keyName) || !Object.hasOwn(cleanArgs, keyName)) continue;
    const rawVal = cleanArgs[keyName];
    delete cleanArgs[keyName];
    if (rawVal === undefined) continue;
    if (typeof rawVal !== "string" || rawVal.trim() === "") {
      return {
        ok: false,
        errorResult: invalidToolError(keyName, `${keyName} must be a non-empty string.`, `Pass a non-empty string for ${keyName}.`),
      };
    }
    if (idempotencyKey === undefined) idempotencyKey = rawVal.trim();
  }

  let fields: readonly string[] | undefined;
  if (!Object.hasOwn(specFields, "_fields") && Object.hasOwn(cleanArgs, "_fields")) {
    const rawVal = cleanArgs._fields;
    delete cleanArgs._fields;
    if (rawVal !== undefined) {
      let rawText: string;
      if (typeof rawVal === "string") {
        rawText = rawVal;
      } else if (Array.isArray(rawVal) && rawVal.length > 0 && rawVal.every((item): item is string => typeof item === "string")) {
        rawText = rawVal.join(",");
      } else {
        return {
          ok: false,
          errorResult: invalidToolError(
            "_fields",
            "_fields must be a comma-separated string or non-empty string array.",
            "Pass a comma-separated field list or non-empty string array for _fields.",
          ),
        };
      }
      try {
        fields = parseFieldsFlag(rawText);
      } catch (err) {
        return {
          ok: false,
          errorResult: invalidToolError(
            "_fields",
            err instanceof Error ? err.message : String(err),
            'Pass comma-separated field paths (e.g. "id,text") for _fields.',
          ),
        };
      }
    }
  }

  let maxItems: number | undefined;
  if (!Object.hasOwn(specFields, "_maxItems") && Object.hasOwn(cleanArgs, "_maxItems")) {
    const rawVal = cleanArgs._maxItems;
    delete cleanArgs._maxItems;
    if (rawVal !== undefined) {
      if (typeof rawVal !== "number" || !Number.isSafeInteger(rawVal)) {
        return {
          ok: false,
          errorResult: invalidToolError(
            "_maxItems",
            "_maxItems must be a positive integer.",
            "Pass a positive integer (>= 1) for _maxItems.",
          ),
        };
      }
      try {
        maxItems = parseMaxItemsFlag(String(rawVal));
      } catch (err) {
        return {
          ok: false,
          errorResult: invalidToolError(
            "_maxItems",
            err instanceof Error ? err.message : String(err),
            "Pass a positive integer (>= 1) for _maxItems.",
          ),
        };
      }
    }
  }

  let dryRun = false;
  if (!Object.hasOwn(specFields, "_dryRun") && Object.hasOwn(cleanArgs, "_dryRun")) {
    const rawVal = cleanArgs._dryRun;
    delete cleanArgs._dryRun;
    if (rawVal !== undefined) {
      if (typeof rawVal !== "boolean") {
        return {
          ok: false,
          errorResult: invalidToolError("_dryRun", "_dryRun must be a boolean.", "Pass true or false for _dryRun."),
        };
      }
      dryRun = rawVal;
    }
  }

  return {
    ok: true,
    meta: {
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      ...(fields !== undefined ? { fields } : {}),
      ...(maxItems !== undefined ? { maxItems } : {}),
      dryRun,
    },
  };
}

async function handleToolCall(runtime: CommandRuntime, params: unknown, pass: ScopedPass | undefined): Promise<McpToolResult> {
  const rec = isObject(params) ? params : {};
  const rawName = typeof rec.name === "string" ? rec.name.trim() : "";
  const dot = rawName.indexOf(".");
  if (dot <= 0 || dot === rawName.length - 1) {
    return invalidToolError(
      undefined,
      `Invalid tool name "${rawName}". Expected "<app>.<command>".`,
      "Call tools/list to inspect valid tool names.",
    );
  }
  const appName = rawName.slice(0, dot);
  const cmdName = rawName.slice(dot + 1);
  const rawArgs = rec.arguments;
  const parsedArgs = isObject(rawArgs) ? rawArgs : {};

  const cmds = await runtime.commandsOf(appName);
  if (!cmds) {
    return toolResult(outcomeToRecord(missingAppOutcome(appName)), true);
  }
  const spec = cmds[cmdName];
  if (!spec) {
    return toolResult(outcomeToRecord(missingCommandOutcome(appName, cmdName)), true);
  }

  const specFields = spec.args.fields ?? {};
  const cleanArgs: Record<string, unknown> = { ...parsedArgs };
  const metaParsed = parseMetaArgs(cleanArgs, specFields);
  if (!metaParsed.ok) return metaParsed.errorResult;
  const { idempotencyKey, fields, maxItems, dryRun } = metaParsed.meta;

  const args =
    runtime.local && appName === "identity" && cmdName === "create" && !Object.hasOwn(cleanArgs, "submitPlc")
      ? { ...cleanArgs, submitPlc: false }
      : cleanArgs;

  if (pass) {
    const checked = await enforcePass(pass, appName, cmdName, spec.effect, { store: runtime.app.ctx.get("store") });
    if (!checked.ok) {
      return toolResult(outcomeToRecord(checked), true);
    }
  }

  const descriptor = commandDescriptorOf(spec);
  if (dryRun) {
    const problem = valueProblem(spec.args, toDrislCandidate(args), "input");
    if (problem !== undefined) {
      return invalidToolError(
        extractFaultyField(problem),
        `Invalid arguments: ${problem}`,
        `Provide valid arguments matching ${appName}.${cmdName}.`,
      );
    }
    return toolResult(
      {
        ok: true,
        dryRun: true,
        data: {
          app: appName,
          command: cmdName,
          effect: descriptor.effect,
          confirm: Boolean(descriptor.confirm),
          args,
        },
      },
      false,
    );
  }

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
    return toolResult(
      {
        ok: false,
        error: {
          code: "needs_approval",
          retryable: false,
          messageKey: "This action needs confirmation.",
          nextStep: `Run "pol resume ${approval.token}" to approve and execute ${appName}.${cmdName}.`,
        },
        approval,
      },
      true,
    );
  }

  const outcome = await spec.run(args, runtime.dispatchEnv(appName, idempotencyKey));
  if (!outcome.ok) {
    return toolResult({ ok: false, error: outcome.error }, true);
  }
  if (fields !== undefined || maxItems !== undefined) {
    const shaped = shapeOutputData(outcome.data, {
      ...(fields !== undefined ? { fields } : {}),
      ...(maxItems !== undefined ? { maxItems } : {}),
    });
    return toolResult(
      {
        ok: true,
        data: shaped.data,
        ...(shaped.meta ? { meta: shaped.meta } : {}),
      },
      false,
    );
  }
  return toolResult({ ok: true, data: outcome.data }, false);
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
          capabilities: { tools: {}, resources: {} },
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
    if (req.method === "resources/list") {
      if (hasId) writeJsonRpc(stdout, rpcOk(id, { resources: await listMcpResources(runtime, options.pass) }));
      return;
    }
    if (req.method === "resources/read") {
      const readRes = await readMcpResource(runtime, req.params, options.pass);
      if (hasId) {
        writeJsonRpc(stdout, readRes.ok ? rpcOk(id, readRes.result) : rpcErr(id, -32602, readRes.message));
      }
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
