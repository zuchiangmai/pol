import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { CommandProgressEvent } from "@pol/app-kit";
import { field, fields } from "@pol/boot/config";
import { type ActionOutcome, type CommandDescriptor, type CommandToolJsonSchema, commandDescriptorOf } from "@pol/contract/outcome";
import type {} from "@pol/device";
import { Cid, type Value, valueProblem } from "@pol/zu";
import { type Context, Service } from "cordis";
import { CliUsageError, coerceJsonInput } from "./args.ts";
import { publicAppSchema } from "./catalog-format.ts";
import { filterEntryForScope, splitToolName } from "./catalog-scope.ts";
import { configValueProblem } from "./config-store.ts";
import { DEFAULT_READ_TIMEOUT_MS, MAX_READ_TIMEOUT_MS } from "./flags.ts";
import { normalizeForJson, stringifyJson } from "./json-codec.ts";
import { enforcePass, formatPassError, parsePass, passAllows, type ScopedPass } from "./pass.ts";
import { type CreatedApproval, createApprovalToken } from "./resume.ts";
import { ReadWriteLock } from "./rwlock.ts";
import { type CommandService, missingAppOutcome, missingCommandOutcome } from "./service.ts";
import { containsControlChar, parseCursorFlag, parseFieldsFlag, parseMaxItemsFlag, shapeOutputData } from "./shaping.ts";
import { McpSessionTaint } from "./taint.ts";
import type { AppSchemaEntry } from "./types.ts";

declare module "cordis" {
  interface Context {
    mcp: McpServerService;
    mcpIo?: McpIo;
  }
}

/** Injectable stdio stream and pass bundle for `McpServerService`. */
export interface McpIo {
  readonly stdin: Readable;
  readonly stdout: Writable;
  readonly stderr: Writable;
  readonly pass?: ScopedPass;
}

export interface McpServerConfig {
  readonly apps: readonly string[];
  readonly compact: boolean;
  readonly pass: string;
  readonly version: string;
  readonly autoStart: boolean;
  readonly readTimeoutMs: number;
}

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
  readonly outputSchema: Record<string, unknown>;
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
  readonly cursor?: number;
  readonly dryRun: boolean;
}

interface DescribedToolSchema {
  readonly name: string;
  readonly description: string;
  readonly effect: CommandToolJsonSchema["effect"];
  readonly confirm: boolean;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema: Record<string, unknown>;
}

interface ToolCallExecutionContext {
  readonly signal?: AbortSignal;
  readonly emit?: (event: CommandProgressEvent) => void;
}

const DEFAULT_PROTOCOL_VERSION = "2024-11-05";

/** Usage text for `pol mcp`. */
export const MCP_USAGE = `Usage: pol mcp [--dir <path>] [--city <did-or-url>] [--local | --no-local] [--pass <token-or-file>] [--apps <a,b,c>] [--compact]

Start the stdio Model Context Protocol (MCP) server exposing Pol apps as tools.

Options:
  --no-local      Override saved local mode for this session
  --read-timeout-ms <ms>  Wait for city data before returning a partial read
  --apps <a,b,c>  Expose only the listed comma-separated apps
  --compact       Expose 3 progressive meta-tools (pol.apps, pol.describe, pol.call)`;

const VALUE_GLOBAL_FLAGS: ReadonlySet<string> = new Set([
  "--dir",
  "--city",
  "--pass",
  "--input",
  "--out",
  "--idempotency-key",
  "--fields",
  "--max-items",
  "--cursor",
  "--read-timeout-ms",
]);

const SUCCESS = { required: ["data"], properties: { ok: { const: true }, data: { type: "object" } } };
const FAILURE = { required: ["error"], properties: { ok: { const: false }, error: { type: "object" } } };
const META_OUTPUT = {
  type: "object",
  required: ["ok"],
  properties: { ok: { type: "boolean" } },
  oneOf: [SUCCESS, FAILURE],
};

const COMPACT_META_TOOLS: readonly McpTool[] = [
  {
    name: "pol.apps",
    description: "List permitted Pol apps and command summaries, optionally filtered by keyword.",
    outputSchema: META_OUTPUT,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional keyword filter." },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
    },
  },
  {
    name: "pol.describe",
    description: "Return full JSON Schema tool definitions for a permitted app or single command.",
    outputSchema: META_OUTPUT,
    inputSchema: {
      type: "object",
      properties: {
        app: { type: "string", description: "App name." },
        command: { type: "string", description: "Optional command name." },
      },
      required: ["app"],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
    },
  },
  {
    name: "pol.call",
    description: "Execute a permitted <app>.<command> tool with optional dry-run, idempotency, and output shaping.",
    outputSchema: META_OUTPUT,
    inputSchema: {
      type: "object",
      properties: {
        tool: { type: "string", description: "Target <app>.<command>." },
        arguments: { type: "object", description: "Command arguments." },
        _dryRun: { type: "boolean", description: "Validate without mutating state." },
        _fields: { type: "string", description: "Comma-separated output field paths." },
        _maxItems: { type: "integer", description: "Positive cap on output array items." },
        _cursor: { type: "integer", description: "Zero-based array offset." },
        _idempotencyKey: { type: "string", description: "Idempotency key for safe write retries." },
      },
      required: ["tool"],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
    },
  },
];

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function extractProgressToken(params: unknown): string | number | undefined {
  if (!isObject(params) || !isObject(params._meta)) return undefined;
  const token = params._meta.progressToken;
  if (typeof token === "string" || (typeof token === "number" && Number.isFinite(token))) {
    return token;
  }
  return undefined;
}

function formatProgressMessage(event: CommandProgressEvent): string {
  if (typeof event.message === "string" && event.message !== "") return event.message;
  if (typeof event.type === "string" && event.type !== "") return event.type;
  try {
    return stringifyJson(event);
  } catch {
    return "progress";
  }
}

function writeJsonRpc(stdout: Writable, payload: unknown): void {
  stdout.write(`${stringifyJson(payload)}\n`);
}

function rpcOk(id: string | number | null, result: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

function rpcErr(id: string | number | null, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolResult(structuredContent: Record<string, unknown>, isError: boolean): McpToolResult {
  const normalized = normalizeForJson(structuredContent) as Record<string, unknown>;
  return {
    content: [{ type: "text", text: stringifyJson(normalized) }],
    structuredContent: normalized,
    isError,
  };
}

function forbiddenToolError(messageKey: string, nextStep: string): McpToolResult {
  return toolResult(
    {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey,
        nextStep,
      },
    },
    true,
  );
}

function forbiddenAppError(appName: string, cmdName: string | undefined, allowedApps: ReadonlySet<string>): McpToolResult {
  const target = cmdName !== undefined ? `${appName}.${cmdName}` : appName;
  const allowedList = [...allowedApps].sort().join(",");
  return forbiddenToolError(
    `App "${appName}" is not enabled for this MCP session (${target}).`,
    `Choose an allowed app (${allowedList}) or restart "pol mcp" with "${appName}" included in --apps.`,
  );
}

function parseAppsFlag(raw: string): readonly string[] {
  if (containsControlChar(raw)) {
    throw new Error("--apps contains invalid control characters");
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new Error("--apps requires at least one app name");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawPart of trimmed.split(",")) {
    const part = rawPart.trim();
    if (part === "") {
      throw new Error("--apps contains an empty app name");
    }
    if (!seen.has(part)) {
      seen.add(part);
      out.push(part);
    }
  }
  return out;
}

/** Validates and deduplicates an optional MCP `--apps` allowlist. */
export function normalizeAppsOption(apps: readonly string[] | undefined): readonly string[] | undefined {
  if (apps === undefined) return undefined;
  if (apps.length === 0) {
    throw new Error("--apps requires at least one app name");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawItem of apps) {
    for (const part of parseAppsFlag(rawItem)) {
      if (!seen.has(part)) {
        seen.add(part);
        out.push(part);
      }
    }
  }
  return out;
}

/** Extracts `--apps` and `--compact` flags from `pol mcp` arguments while preserving global flags. */
export function extractMcpFlags(argv: readonly string[]): {
  readonly apps?: readonly string[];
  readonly compact: boolean;
  readonly remaining: readonly string[];
} {
  let apps: readonly string[] | undefined;
  let compact = false;
  const remaining: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") {
      remaining.push("--", ...argv.slice(i + 1));
      break;
    }
    if (VALUE_GLOBAL_FLAGS.has(token)) {
      remaining.push(token);
      if (i + 1 < argv.length) {
        remaining.push(argv[i + 1] ?? "");
        i += 1;
      }
      continue;
    }
    if (token === "--compact") {
      compact = true;
      continue;
    }
    if (token === "--apps") {
      const next = argv[i + 1];
      if (next === undefined) {
        throw new Error("--apps requires a value");
      }
      i += 1;
      apps = parseAppsFlag(next);
      continue;
    }
    if (token.startsWith("--apps=")) {
      apps = parseAppsFlag(token.slice("--apps=".length));
      continue;
    }
    remaining.push(token);
  }

  return {
    ...(apps !== undefined ? { apps } : {}),
    compact,
    remaining,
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

async function scopedSchemas(
  commands: CommandService,
  pass: ScopedPass | undefined,
  allowedApps: ReadonlySet<string> | undefined,
): Promise<readonly AppSchemaEntry[]> {
  const all = await commands.schemas();
  if (!pass && allowedApps === undefined) return all;
  const filtered: AppSchemaEntry[] = [];
  for (const entry of all) {
    const next = filterEntryForScope(entry, pass, allowedApps);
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
      description: "Comma-separated output paths.",
    };
  }
  if (!Object.hasOwn(props, "_maxItems")) {
    extraProps._maxItems = {
      type: "integer",
      description: "Positive limit per array.",
    };
  }
  if (!Object.hasOwn(props, "_cursor")) {
    extraProps._cursor = {
      type: "integer",
      description: "Zero-based array offset.",
    };
  }
  if (effect !== "read") {
    if (!Object.hasOwn(props, "_idempotencyKey")) {
      extraProps._idempotencyKey = {
        type: "string",
        description: "Reuse this key on retries.",
      };
    }
    if (!Object.hasOwn(props, "_dryRun")) {
      extraProps._dryRun = {
        type: "boolean",
        description: "Validate input and pass only. Access is checked on execution.",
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

function jsonResultField(schema: Record<string, unknown>): Record<string, unknown> {
  if (schema.type === "integer") return { anyOf: [schema, { type: "string", pattern: "^-?[0-9]{16,}$" }] };
  if (isObject(schema.items)) return { ...schema, items: jsonResultField(schema.items) };
  if (!isObject(schema.properties)) return schema;
  const fields = Object.entries(schema.properties);
  if (fields.length === 1 && (fields[0]?.[0] === "$bytes" || fields[0]?.[0] === "$link")) return { type: "string" };
  return {
    ...schema,
    properties: Object.fromEntries(fields.map(([key, field]) => [key, isObject(field) ? jsonResultField(field) : field])),
  };
}

function resultSchema(data: Record<string, unknown> = { type: "object" }): Record<string, unknown> {
  return {
    ...META_OUTPUT,
    oneOf: [
      FAILURE,
      {
        ...SUCCESS,
        not: { required: ["dryRun"] },
        anyOf: [
          { properties: { data: jsonResultField(data) } },
          { required: ["meta"], properties: { meta: { type: "object", required: ["fields"] } } },
        ],
      },
      {
        required: ["data", "dryRun"],
        properties: {
          ok: { const: true },
          dryRun: { const: true },
          data: { type: "object", required: ["app", "command", "effect", "confirm", "args"] },
        },
      },
    ],
  };
}

function describeToolSchema(tool: CommandToolJsonSchema): DescribedToolSchema {
  return {
    name: tool.name,
    description: tool.description,
    effect: tool.effect,
    confirm: Boolean(tool.confirm),
    inputSchema: augmentInputSchema(tool.inputSchema, tool.effect),
    outputSchema: resultSchema(tool.outputSchema),
  };
}

function listMcpTools(entries: readonly AppSchemaEntry[]): readonly McpTool[] {
  const tools: McpTool[] = [];
  for (const entry of entries) {
    for (const tool of entry.tools) {
      const { name, description, inputSchema, outputSchema } = describeToolSchema(tool);
      tools.push({
        name,
        description,
        inputSchema,
        outputSchema,
        annotations: {
          readOnlyHint: tool.effect === "read",
          destructiveHint: tool.effect === "write" && Boolean(tool.confirm),
        },
      });
    }
  }
  return tools;
}

function listMcpResources(entries: readonly AppSchemaEntry[]): readonly McpResource[] {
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

function listDigest(items: readonly McpTool[] | readonly McpResource[]): string {
  return createHash("sha256").update(stringifyJson(items)).digest("hex");
}

async function readMcpResource(
  commands: CommandService,
  params: unknown,
  pass: ScopedPass | undefined,
  allowedApps: ReadonlySet<string> | undefined,
): Promise<{ readonly ok: true; readonly result: Record<string, unknown> } | { readonly ok: false; readonly message: string }> {
  const rec = isObject(params) ? params : {};
  const uri = typeof rec.uri === "string" ? rec.uri.trim() : "";
  if (uri === "") {
    return { ok: false, message: "Unknown resource URI" };
  }
  const entries = await scopedSchemas(commands, pass, allowedApps);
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
            text: stringifyJson(payload),
          },
        ],
      },
    };
  }
  if (uri.startsWith("pol://schema/")) {
    const appName = uri.slice("pol://schema/".length);
    const entry = appName !== "" ? entries.find((item) => item.app === appName) : undefined;
    if (entry) {
      const payload = { ...publicAppSchema(entry), tools: entry.tools.map(describeToolSchema) };
      return {
        ok: true,
        result: {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: stringifyJson(payload),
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

  let fieldsOpt: readonly string[] | undefined;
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
        fieldsOpt = parseFieldsFlag(rawText);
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

  let cursor: number | undefined;
  if (!Object.hasOwn(specFields, "_cursor") && Object.hasOwn(cleanArgs, "_cursor")) {
    const rawVal = cleanArgs._cursor;
    delete cleanArgs._cursor;
    if (rawVal !== undefined) {
      if (typeof rawVal === "number") {
        if (!Number.isSafeInteger(rawVal) || rawVal < 0) {
          return {
            ok: false,
            errorResult: invalidToolError(
              "_cursor",
              "_cursor must be a non-negative integer.",
              "Pass a non-negative integer (>= 0) for _cursor.",
            ),
          };
        }
        cursor = rawVal;
      } else if (typeof rawVal === "string") {
        try {
          cursor = parseCursorFlag(rawVal);
        } catch (err) {
          return {
            ok: false,
            errorResult: invalidToolError(
              "_cursor",
              err instanceof Error ? err.message : String(err),
              "Pass a non-negative integer (>= 0) for _cursor.",
            ),
          };
        }
      } else {
        return {
          ok: false,
          errorResult: invalidToolError(
            "_cursor",
            "_cursor must be a non-negative integer.",
            "Pass a non-negative integer (>= 0) for _cursor.",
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
      ...(fieldsOpt !== undefined ? { fields: fieldsOpt } : {}),
      ...(maxItems !== undefined ? { maxItems } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
      dryRun,
    },
  };
}

export class McpServerService extends Service {
  static readonly inject = ["commands"];
  static readonly about = {
    title: "MCP Server",
    summary: "Serves Pol device commands over stdio JSON-RPC 2.0",
    version: "0.1.0",
  };
  static readonly Config = fields<McpServerConfig>({
    apps: field.strings([]),
    compact: field.boolean(false),
    pass: field.string(""),
    version: field.string("0.1.0"),
    autoStart: field.boolean(true),
    readTimeoutMs: field.integer(1, MAX_READ_TIMEOUT_MS, DEFAULT_READ_TIMEOUT_MS),
  });

  readonly done: Promise<number>;
  private readonly config: McpServerConfig;
  private resolveDone!: (code: number) => void;
  private finished = false;
  private started = false;

  constructor(ctx: Context, config: McpServerConfig) {
    super(ctx, "mcp");
    this.config = config;
    this.done = new Promise<number>((res) => {
      this.resolveDone = res;
    });
  }

  async [Service.init](): Promise<void> {
    if (this.config.autoStart) {
      await this.start();
    }
  }

  private finish(code: number): void {
    if (this.finished) return;
    this.finished = true;
    this.resolveDone(code);
  }

  private async checkPassActive(pass: ScopedPass | undefined): Promise<McpToolResult | undefined> {
    if (!pass) return undefined;
    const probe = await enforcePass(pass, "__probe__", "__probe__", undefined, { store: this.ctx.get("store", false) });
    if (!probe.ok && !probe.error.messageKey.startsWith("Pass does not allow ")) {
      return toolResult(outcomeToRecord(probe), true);
    }
    return undefined;
  }

  private async handlePolApps(
    parsedArgs: Record<string, unknown>,
    pass: ScopedPass | undefined,
    allowedApps: ReadonlySet<string> | undefined,
  ): Promise<McpToolResult> {
    if (parsedArgs.query !== undefined && typeof parsedArgs.query !== "string") {
      return invalidToolError("query", "query must be a string.", "Pass a string keyword filter or omit query.");
    }
    const inactive = await this.checkPassActive(pass);
    if (inactive) return inactive;

    const needle = typeof parsedArgs.query === "string" ? parsedArgs.query.trim().toLowerCase() : "";
    const entries = await scopedSchemas(this.ctx.commands, pass, allowedApps);
    const apps: {
      readonly app: string;
      readonly group: AppSchemaEntry["group"];
      readonly title: string;
      readonly summary: string;
      readonly commands: readonly {
        readonly name: string;
        readonly effect: CommandDescriptor["effect"];
        readonly confirm?: true;
        readonly doc: string;
      }[];
    }[] = [];

    for (const entry of entries) {
      const commands = Object.entries(entry.commands).map(([name, desc]) => ({
        name,
        effect: desc.effect,
        ...(desc.confirm ? { confirm: true as const } : {}),
        doc: desc.doc,
      }));
      const matches =
        needle === "" ||
        entry.app.toLowerCase().includes(needle) ||
        entry.title.toLowerCase().includes(needle) ||
        entry.summary.toLowerCase().includes(needle) ||
        commands.some(
          (cmd) =>
            cmd.name.toLowerCase().includes(needle) ||
            `${entry.app}.${cmd.name}`.toLowerCase().includes(needle) ||
            cmd.doc.toLowerCase().includes(needle),
        );
      if (matches) {
        apps.push({
          app: entry.app,
          group: entry.group,
          title: entry.title,
          summary: entry.summary,
          ...(entry.settings?.length ? { settings: entry.settings } : {}),
          commands,
        });
      }
    }

    return toolResult(
      {
        ok: true,
        data: {
          totalApps: apps.length,
          apps,
        },
      },
      false,
    );
  }

  private async handlePolDescribe(
    parsedArgs: Record<string, unknown>,
    pass: ScopedPass | undefined,
    allowedApps: ReadonlySet<string> | undefined,
  ): Promise<McpToolResult> {
    if (typeof parsedArgs.app !== "string" || parsedArgs.app.trim() === "") {
      return invalidToolError("app", "app must be a non-empty string.", "Pass an app name from pol.apps.");
    }
    if (parsedArgs.command !== undefined && (typeof parsedArgs.command !== "string" || parsedArgs.command.trim() === "")) {
      return invalidToolError(
        "command",
        "command must be a non-empty string when provided.",
        "Pass a command name or omit command to describe the entire app.",
      );
    }
    const inactive = await this.checkPassActive(pass);
    if (inactive) return inactive;

    const rawApp = parsedArgs.app.trim();
    const rawCommand = typeof parsedArgs.command === "string" ? parsedArgs.command.trim() : undefined;
    let appName = rawApp;
    let cmdName = rawCommand;
    if (cmdName === undefined) {
      const dot = rawApp.indexOf(".");
      if (dot >= 0) {
        appName = rawApp.slice(0, dot).trim();
        cmdName = rawApp.slice(dot + 1).trim();
        if (appName === "" || cmdName === "") {
          return invalidToolError("app", `Invalid app target "${rawApp}".`, 'Pass "<app>" or "<app>.<command>".');
        }
      }
    } else if (cmdName.startsWith(`${appName}.`)) {
      const stripped = cmdName.slice(appName.length + 1).trim();
      if (stripped === "") {
        return invalidToolError("command", `Invalid command "${rawCommand}".`, "Pass a valid command name.");
      }
      cmdName = stripped;
    }

    const allSchemas = await this.ctx.commands.schemas();
    const entry = allSchemas.find((item) => item.app === appName);
    if (!entry) {
      return toolResult(outcomeToRecord(missingAppOutcome(appName)), true);
    }
    if (allowedApps !== undefined && !allowedApps.has(appName)) {
      return forbiddenAppError(appName, cmdName, allowedApps);
    }

    if (cmdName !== undefined) {
      const desc = entry.commands[cmdName];
      const tool = entry.tools.find((item) => splitToolName(item.name, entry.app).cmdName === cmdName);
      if (!desc || !tool) {
        return toolResult(outcomeToRecord(missingCommandOutcome(appName, cmdName)), true);
      }
      if (pass && !passAllows(pass, appName, cmdName, desc.effect)) {
        return forbiddenToolError(
          `Pass does not allow ${appName}.${cmdName}.`,
          `Request a cap/grant pass that includes "${appName}.${cmdName}" or "${appName}.*", or run without --pass as the account owner.`,
        );
      }
      return toolResult(
        {
          ok: true,
          data: {
            app: entry.app,
            group: entry.group,
            title: entry.title,
            summary: entry.summary,
            command: cmdName,
            ...(entry.settings?.includes(cmdName) ? { settings: [cmdName] } : {}),
            tools: [describeToolSchema(tool)],
          },
        },
        false,
      );
    }

    const permittedTools = entry.tools.filter((tool) => {
      const split = splitToolName(tool.name, entry.app);
      return !pass || passAllows(pass, split.appName, split.cmdName, tool.effect);
    });
    if (pass && permittedTools.length === 0) {
      return forbiddenToolError(
        `Pass does not allow any commands in "${appName}".`,
        `Request a cap/grant pass that includes "${appName}.*", or run without --pass as the account owner.`,
      );
    }
    return toolResult(
      {
        ok: true,
        data: {
          app: entry.app,
          group: entry.group,
          title: entry.title,
          summary: entry.summary,
          ...(entry.settings
            ? { settings: entry.settings.filter((name) => permittedTools.some((tool) => tool.name === `${appName}.${name}`)) }
            : {}),
          tools: permittedTools.map(describeToolSchema),
        },
      },
      false,
    );
  }

  private async classifyToolCall(
    params: unknown,
    allowedApps: ReadonlySet<string> | undefined,
    allowDynamicLookup: boolean,
  ): Promise<"read" | "write"> {
    const rec = isObject(params) ? params : {};
    let rawName = typeof rec.name === "string" ? rec.name.trim() : "";
    let parsedArgs = isObject(rec.arguments) ? rec.arguments : {};

    if (rawName === "pol.apps" || rawName === "pol.describe") {
      return "read";
    }
    if (rawName === "pol.call") {
      if (typeof parsedArgs.tool !== "string" || parsedArgs.tool.trim() === "") return "read";
      rawName = parsedArgs.tool.trim();
      if (rawName === "pol.call" || rawName === "pol.apps" || rawName === "pol.describe") return "read";
      const nestedArgs = isObject(parsedArgs.arguments) ? { ...parsedArgs.arguments } : {};
      if (Object.hasOwn(parsedArgs, "_dryRun") && parsedArgs._dryRun !== undefined && !Object.hasOwn(nestedArgs, "_dryRun")) {
        nestedArgs._dryRun = parsedArgs._dryRun;
      }
      parsedArgs = nestedArgs;
    }

    const dot = rawName.indexOf(".");
    if (dot <= 0 || dot === rawName.length - 1) return "read";
    const appName = rawName.slice(0, dot);
    const cmdName = rawName.slice(dot + 1);
    if (appName === "pol") return "read";
    if (allowedApps !== undefined && !allowedApps.has(appName)) return "read";

    const catalog = this.ctx.get("commandCatalog", false);
    const staticEntry = catalog ? await catalog.loadAppSchema(appName).catch(() => undefined) : undefined;
    const staticDesc = staticEntry?.commands[cmdName];
    if (staticDesc) {
      const specFields = staticDesc.args.fields ?? {};
      if (!Object.hasOwn(specFields, "_dryRun") && parsedArgs._dryRun === true) return "read";
      return staticDesc.effect === "read" ? "read" : "write";
    }

    if (!allowDynamicLookup) return "write";

    const dynamicDesc = this.ctx.commands.peekCommandDescriptor(appName, cmdName);
    if (!dynamicDesc) return "write";
    const specFields = dynamicDesc.args.fields ?? {};
    if (!Object.hasOwn(specFields, "_dryRun") && parsedArgs._dryRun === true) return "read";
    return dynamicDesc.effect === "read" ? "read" : "write";
  }

  private async handlePolCall(
    parsedArgs: Record<string, unknown>,
    pass: ScopedPass | undefined,
    allowedApps: ReadonlySet<string> | undefined,
    sessionTaint: McpSessionTaint,
    execCtx?: ToolCallExecutionContext,
  ): Promise<McpToolResult | undefined> {
    if (typeof parsedArgs.tool !== "string" || parsedArgs.tool.trim() === "") {
      return invalidToolError(
        "tool",
        'tool must be a non-empty "<app>.<command>" string.',
        "Call pol.apps and pol.describe to inspect available tool names.",
      );
    }
    const targetTool = parsedArgs.tool.trim();
    if (targetTool === "pol.call") {
      return invalidToolError("tool", 'pol.call cannot invoke "pol.call" recursively.', 'Pass a target "<app>.<command>" tool name.');
    }
    if (parsedArgs.arguments !== undefined && !isObject(parsedArgs.arguments)) {
      return invalidToolError(
        "arguments",
        "arguments must be a JSON object when provided.",
        "Pass an object matching the target command inputSchema.",
      );
    }
    const mergedArgs: Record<string, unknown> = isObject(parsedArgs.arguments) ? { ...parsedArgs.arguments } : {};
    for (const key of ["_dryRun", "_fields", "_maxItems", "_cursor"] as const) {
      if (Object.hasOwn(parsedArgs, key) && parsedArgs[key] !== undefined && !Object.hasOwn(mergedArgs, key)) {
        mergedArgs[key] = parsedArgs[key];
      }
    }
    if (
      Object.hasOwn(parsedArgs, "_idempotencyKey") &&
      parsedArgs._idempotencyKey !== undefined &&
      !Object.hasOwn(mergedArgs, "_idempotencyKey") &&
      !Object.hasOwn(mergedArgs, "idempotencyKey")
    ) {
      mergedArgs._idempotencyKey = parsedArgs._idempotencyKey;
    }
    return this.handleToolCall({ name: targetTool, arguments: mergedArgs }, pass, allowedApps, sessionTaint, execCtx);
  }

  private async handleToolCall(
    params: unknown,
    pass: ScopedPass | undefined,
    allowedApps: ReadonlySet<string> | undefined,
    sessionTaint: McpSessionTaint,
    execCtx?: ToolCallExecutionContext,
  ): Promise<McpToolResult | undefined> {
    const signal = execCtx?.signal;
    if (signal?.aborted) return undefined;
    const commands = this.ctx.commands;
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

    if (appName === "pol") {
      if (cmdName === "apps") return this.handlePolApps(parsedArgs, pass, allowedApps);
      if (cmdName === "describe") return this.handlePolDescribe(parsedArgs, pass, allowedApps);
      if (cmdName === "call") return this.handlePolCall(parsedArgs, pass, allowedApps, sessionTaint, execCtx);
      return toolResult(outcomeToRecord(missingCommandOutcome("pol", cmdName)), true);
    }

    if (allowedApps !== undefined && !allowedApps.has(appName)) {
      return forbiddenAppError(appName, cmdName, allowedApps);
    }

    const cmds = await commands.commandsOf(appName);
    if (signal?.aborted) return undefined;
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
    const { idempotencyKey, fields: fieldsOpt, maxItems, cursor, dryRun } = metaParsed.meta;

    const baseArgs =
      commands.local && appName === "identity" && cmdName === "create" && !Object.hasOwn(cleanArgs, "submitPlc")
        ? { ...cleanArgs, submitPlc: false }
        : cleanArgs;

    let args: Record<string, unknown>;
    try {
      args = coerceJsonInput(baseArgs, spec.args);
    } catch (err) {
      if (err instanceof CliUsageError) {
        return invalidToolError(undefined, err.message, `Provide valid arguments matching ${appName}.${cmdName}.`);
      }
      throw err;
    }

    if (pass) {
      const checked = await enforcePass(pass, appName, cmdName, spec.effect, { store: this.ctx.get("store", false) });
      if (signal?.aborted) return undefined;
      if (!checked.ok) {
        return toolResult(outcomeToRecord(checked), true);
      }
    }

    const descriptor = commandDescriptorOf(spec);
    if (dryRun) {
      const problem =
        valueProblem(spec.args, toDrislCandidate(args), "input") ??
        (appName === "config" && cmdName === "set" ? configValueProblem(args) : undefined);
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

    const taintEscalated = sessionTaint.requiresWriteEscalation(appName, cmdName, descriptor.effect, { dryRun });
    if (descriptor.confirm || taintEscalated) {
      const taintSources = taintEscalated ? [...sessionTaint.sources()] : undefined;
      const basePrompt = typeof spec.confirm === "function" ? spec.confirm(args) : undefined;
      const prompt =
        basePrompt ??
        (taintSources
          ? {
              title: `Approve ${appName}.${cmdName} after private data access`,
              rows: [
                ["Tool", `${appName}.${cmdName}`],
                ["Private sources", taintSources.join(", ")],
              ] as [string, string][],
              yes: "Approve",
            }
          : undefined);
      const approval = createApprovalToken(commands.dataDir, {
        app: appName,
        command: cmdName,
        args: normalizeForJson(args) as Record<string, unknown>,
        ...(commands.cityDid !== "" ? { city: commands.cityDid } : {}),
        local: commands.local,
        ...(pass ? { passDigest: pass.rawDigest } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        ...(prompt ? { prompt } : {}),
      });
      const messageKey = taintSources
        ? `Session read private data (${taintSources.join(", ")}); human approval is required before executing ${appName}.${cmdName}.`
        : "This action needs confirmation.";
      return toolResult(
        {
          ok: false,
          ...(taintSources
            ? {
                tainted: true,
                taintSources,
                meta: {
                  tainted: true,
                  taintSources,
                },
              }
            : {}),
          error: {
            code: "needs_approval",
            retryable: false,
            messageKey,
            nextStep: `Run "pol resume ${approval.token}" to approve and execute ${appName}.${cmdName}.`,
          },
          approval,
        },
        true,
      );
    }

    if (signal?.aborted) return undefined;
    const deviceOnly = this.ctx.get("cliTools", false)?.get(appName)?.deviceOnly;
    const sync =
      !deviceOnly && spec.effect === "read" && !commands.local
        ? await commands.settleReads({ timeoutMs: this.config.readTimeoutMs, ...(signal ? { signal } : {}) })
        : undefined;
    if (signal?.aborted) return undefined;
    const syncInfo = sync && (!sync.settled || sync.offline) ? { sync } : {};
    let capturedApproval: CreatedApproval | undefined;
    const confirmSvc = this.ctx.get("confirm", false);
    const restoreConfirm = confirmSvc
      ? confirmSvc.setHandler((req) => {
          capturedApproval = createApprovalToken(commands.dataDir, {
            app: appName,
            command: cmdName,
            args: normalizeForJson(args) as Record<string, unknown>,
            ...(commands.cityDid !== "" ? { city: commands.cityDid } : {}),
            local: commands.local,
            ...(pass ? { passDigest: pass.rawDigest } : {}),
            ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
            ...(req.prompt ? { prompt: req.prompt } : {}),
          });
          return false;
        })
      : undefined;
    let outcome: ActionOutcome<unknown>;
    try {
      outcome = await spec.run(
        args,
        commands.dispatchEnv(appName, {
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
          ...(signal !== undefined ? { signal } : {}),
          ...(execCtx?.emit !== undefined ? { emit: execCtx.emit } : {}),
          ...(pass ? { pass } : {}),
        }),
      );
    } finally {
      restoreConfirm?.();
    }
    if (signal?.aborted) return undefined;
    if (!outcome.ok && capturedApproval) {
      return toolResult(
        {
          ok: false,
          error: {
            code: "needs_approval",
            retryable: false,
            messageKey: "This action needs confirmation.",
            nextStep: `Run "pol resume ${capturedApproval.token}" to approve and execute ${appName}.${cmdName}.`,
          },
          approval: capturedApproval,
        },
        true,
      );
    }
    if (!deviceOnly && spec.effect === "write" && outcome.ok && !commands.local) {
      await commands.flushOutbox(signal ? { signal } : undefined);
      if (signal?.aborted) return undefined;
    }
    if (!outcome.ok) {
      return toolResult({ ok: false, error: outcome.error }, true);
    }
    sessionTaint.recordAccess(appName, cmdName, args, outcome.data);
    if (fieldsOpt !== undefined || maxItems !== undefined || cursor !== undefined) {
      const shaped = shapeOutputData(outcome.data, {
        ...(fieldsOpt !== undefined ? { fields: fieldsOpt } : {}),
        ...(maxItems !== undefined ? { maxItems } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
      });
      return toolResult(
        {
          ok: true,
          data: shaped.data,
          ...syncInfo,
          ...(shaped.meta ? { meta: shaped.meta } : {}),
        },
        false,
      );
    }
    return toolResult({ ok: true, data: outcome.data, ...syncInfo }, false);
  }

  async start(ioOverride?: Partial<McpIo>, overrides?: { readonly pass?: ScopedPass }): Promise<void> {
    if (this.started) return;
    this.started = true;

    const injectedIo = this.ctx.get("mcpIo", false);
    const stdin = ioOverride?.stdin ?? injectedIo?.stdin ?? process.stdin;
    const stdout = ioOverride?.stdout ?? injectedIo?.stdout ?? process.stdout;
    const stderr = ioOverride?.stderr ?? injectedIo?.stderr ?? process.stderr;
    const compact = this.config.compact;
    const commands = this.ctx.commands;

    let normalizedApps: readonly string[] | undefined;
    if (this.config.apps.length > 0) {
      try {
        normalizedApps = normalizeAppsOption(this.config.apps);
      } catch (err) {
        stderr.write(`pol mcp: ${err instanceof Error ? err.message : String(err)}\n`);
        this.finish(2);
        return;
      }
    }

    let pass = overrides?.pass ?? injectedIo?.pass;
    if (!pass && this.config.pass.trim() !== "") {
      try {
        pass = parsePass(this.config.pass);
      } catch (err) {
        stderr.write(`pol mcp: ${formatPassError(err)}\n`);
        this.finish(1);
        return;
      }
    }

    let allowedApps: ReadonlySet<string> | undefined;
    if (normalizedApps !== undefined) {
      const allSchemas = await commands.schemas();
      const knownApps = new Set(allSchemas.map((entry) => entry.app));
      const unknownApps = normalizedApps.filter((appName) => !knownApps.has(appName));
      if (unknownApps.length > 0) {
        const available = [...knownApps].sort().join(", ");
        stderr.write(
          `pol mcp: unknown app${unknownApps.length > 1 ? "s" : ""} in --apps: ${unknownApps.map((name) => `"${name}"`).join(", ")}. Available apps: ${available}.\n`,
        );
        this.finish(2);
        return;
      }
      allowedApps = new Set(normalizedApps);
    }

    const sessionTaint = new McpSessionTaint();
    const exposed = new Map<"tools" | "resources", { readonly digest: string; readonly version: number }>();
    const visible = () => scopedSchemas(commands, pass, allowedApps);
    let initialized = false;
    let ready = false;
    let catalogVersion = 0;
    let scheduleCatalogCheck = (): void => {};

    const handleRequest = async (req: JsonRpcRequest, execCtx: ToolCallExecutionContext | undefined, exclusive: boolean): Promise<void> => {
      const signal = execCtx?.signal;
      if (signal?.aborted) return;
      const hasId = req.id !== undefined;
      const id = req.id ?? null;
      if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
        if (hasId) writeJsonRpc(stdout, rpcErr(id, -32600, "Invalid Request"));
        return;
      }
      if (req.method.startsWith("notifications/")) {
        if (req.method === "notifications/initialized" && initialized) {
          ready = true;
          for (const entry of exposed.values()) {
            if (entry.version < catalogVersion) {
              scheduleCatalogCheck();
              break;
            }
          }
        }
        return;
      }
      if (req.method === "initialize") {
        initialized = true;
        ready = false;
        exposed.clear();
        const params = isObject(req.params) ? req.params : {};
        const protocolVersion =
          typeof params.protocolVersion === "string" && params.protocolVersion !== "" ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
        writeJsonRpc(
          stdout,
          rpcOk(id, {
            protocolVersion,
            capabilities: { tools: { listChanged: true }, resources: { listChanged: true } },
            serverInfo: { name: "pol", version: this.config.version },
          }),
        );
        return;
      }
      if (req.method === "ping") {
        writeJsonRpc(stdout, rpcOk(id, {}));
        return;
      }
      if (exclusive && (req.method.startsWith("tools/") || req.method.startsWith("resources/"))) {
        await commands.catchUp();
        if (signal?.aborted) return;
      }
      if (req.method === "tools/list") {
        const versionBefore = catalogVersion;
        const tools = compact ? COMPACT_META_TOOLS : listMcpTools(await visible());
        if (!signal?.aborted) {
          if (!compact) exposed.set("tools", { digest: listDigest(tools), version: versionBefore });
          writeJsonRpc(stdout, rpcOk(id, { tools }));
          if (!compact && catalogVersion !== versionBefore) scheduleCatalogCheck();
        }
        return;
      }
      if (req.method === "tools/call") {
        const result = await this.handleToolCall(req.params, pass, allowedApps, sessionTaint, execCtx);
        if (result !== undefined && !signal?.aborted) {
          writeJsonRpc(stdout, rpcOk(id, result));
        }
        return;
      }
      if (req.method === "resources/list") {
        const versionBefore = catalogVersion;
        const resources = listMcpResources(await visible());
        if (hasId && !signal?.aborted) {
          exposed.set("resources", { digest: listDigest(resources), version: versionBefore });
          writeJsonRpc(stdout, rpcOk(id, { resources }));
          if (catalogVersion !== versionBefore) scheduleCatalogCheck();
        }
        return;
      }
      if (req.method === "resources/read") {
        const readRes = await readMcpResource(commands, req.params, pass, allowedApps);
        if (hasId && !signal?.aborted) {
          writeJsonRpc(stdout, readRes.ok ? rpcOk(id, readRes.result) : rpcErr(id, -32602, readRes.message));
        }
        return;
      }
      if (hasId && !signal?.aborted) {
        writeJsonRpc(stdout, rpcErr(id, -32601, `Method not found: ${req.method}`));
      }
    };

    this.ctx.effect(() => {
      const rwlock = new ReadWriteLock();
      const inFlight = new Map<string | number, AbortController>();
      const activeTasks = new Set<Promise<void>>();
      let dispatchGate: Promise<void> = Promise.resolve();
      let disposed = false;
      const rl = createInterface({ input: stdin, crlfDelay: Number.POSITIVE_INFINITY });

      const trackTask = (task: Promise<void>): void => {
        activeTasks.add(task);
        void task.finally(() => {
          activeTasks.delete(task);
        });
      };

      let queued = false;
      scheduleCatalogCheck = () => {
        if (!ready || disposed || this.finished || queued || !exposed.size) return;
        queued = true;
        trackTask(
          rwlock
            .runWrite(async () => {
              queued = false;
              if (!ready || disposed || !exposed.size) return;
              const checkVersion = catalogVersion;
              await this.ctx.get("podSession", false)?.settle();
              if (!ready || disposed || !exposed.size) return;
              const entries = await visible();
              if (!ready || disposed) return;
              for (const [kind, previous] of [...exposed.entries()]) {
                const items = kind === "tools" ? listMcpTools(entries) : listMcpResources(entries);
                const nextDigest = listDigest(items);
                if (previous.digest === nextDigest) {
                  exposed.set(kind, { digest: nextDigest, version: checkVersion });
                  continue;
                }
                exposed.delete(kind);
                writeJsonRpc(stdout, { jsonrpc: "2.0", method: `notifications/${kind}/list_changed` });
              }
              if (catalogVersion !== checkVersion && exposed.size > 0) {
                scheduleCatalogCheck();
              }
            })
            .catch(() => {
              if (!disposed) stderr.write("pol mcp: Could not refresh the app catalog.\n");
            }),
        );
      };

      const stopWatching = commands.watchCatalog(() => {
        catalogVersion += 1;
        scheduleCatalogCheck();
      });

      rl.on("line", (line) => {
        const trimmed = line.trim();
        if (trimmed === "") return;

        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          dispatchGate = dispatchGate.then(() => {
            if (!disposed) writeJsonRpc(stdout, rpcErr(null, -32700, "Parse error"));
          });
          return;
        }
        if (!isObject(parsed)) {
          dispatchGate = dispatchGate.then(() => {
            if (!disposed) writeJsonRpc(stdout, rpcErr(null, -32600, "Invalid Request"));
          });
          return;
        }

        const req = parsed as JsonRpcRequest;
        if (req.jsonrpc === "2.0" && req.method === "notifications/cancelled") {
          const cancelParams = isObject(req.params) ? req.params : {};
          const reqId = cancelParams.requestId;
          if (typeof reqId === "string" || typeof reqId === "number") {
            const controller = inFlight.get(reqId);
            if (controller && !controller.signal.aborted) {
              controller.abort(typeof cancelParams.reason === "string" ? cancelParams.reason : undefined);
            }
          }
          return;
        }

        const trackableId = typeof req.id === "string" || typeof req.id === "number" ? req.id : undefined;
        const controller = new AbortController();
        if (trackableId !== undefined) {
          inFlight.set(trackableId, controller);
        }

        const releaseTrackedId = (): void => {
          if (trackableId !== undefined && inFlight.get(trackableId) === controller) {
            inFlight.delete(trackableId);
          }
        };

        const needsDiskCheck =
          req.jsonrpc === "2.0" &&
          typeof req.method === "string" &&
          (req.method.startsWith("tools/") || req.method.startsWith("resources/"));

        const executeRequest = async (exclusive: boolean): Promise<void> => {
          let completed = false;
          let progress = 0;
          const progressToken = req.method === "tools/call" ? extractProgressToken(req.params) : undefined;
          const emit =
            progressToken !== undefined
              ? (event: CommandProgressEvent): void => {
                  if (completed || controller.signal.aborted || disposed) return;
                  progress += 1;
                  writeJsonRpc(stdout, {
                    jsonrpc: "2.0",
                    method: "notifications/progress",
                    params: {
                      progressToken,
                      progress,
                      message: formatProgressMessage(event),
                    },
                  });
                }
              : undefined;
          try {
            if (controller.signal.aborted || disposed) return;
            await handleRequest(
              req,
              {
                signal: controller.signal,
                ...(emit !== undefined ? { emit } : {}),
              },
              exclusive,
            );
          } catch (err) {
            if (!controller.signal.aborted && !disposed && req.id !== undefined) {
              writeJsonRpc(stdout, rpcErr(req.id, -32603, err instanceof Error ? err.message : "Internal error"));
            }
          } finally {
            completed = true;
            releaseTrackedId();
          }
        };

        dispatchGate = dispatchGate.then(async () => {
          if (controller.signal.aborted || disposed) {
            releaseTrackedId();
            return;
          }
          let effect: "read" | "write" = "read";
          if (req.jsonrpc === "2.0") {
            if (req.method === "initialize" || req.method === "notifications/initialized") {
              effect = "write";
            } else if (req.method === "tools/call") {
              effect = await this.classifyToolCall(req.params, allowedApps, !rwlock.hasPendingWrite);
            }
          }
          if (controller.signal.aborted || disposed) {
            releaseTrackedId();
            return;
          }
          if (effect === "write") {
            trackTask(rwlock.runWrite(() => executeRequest(true)));
            return;
          }
          const readTask = (async () => {
            let executed = false;
            try {
              let needsUpgrade = false;
              await rwlock.runRead(async () => {
                if (controller.signal.aborted || disposed) return;
                if (needsDiskCheck && (await commands.needsCatchUp())) {
                  needsUpgrade = true;
                  return;
                }
                if (
                  req.jsonrpc === "2.0" &&
                  req.method === "tools/call" &&
                  (await this.classifyToolCall(req.params, allowedApps, true)) !== "read"
                ) {
                  needsUpgrade = true;
                  return;
                }
                executed = true;
                await executeRequest(false);
              });
              if (!needsUpgrade) return;
              if (controller.signal.aborted || disposed) return;
              executed = true;
              await rwlock.runWrite(() => executeRequest(true));
            } finally {
              if (!executed) releaseTrackedId();
            }
          })();
          trackTask(readTask);
        });
      });

      rl.once("close", () => {
        ready = false;
        stopWatching();
        void (async () => {
          await dispatchGate.catch(() => undefined);
          await Promise.allSettled([...activeTasks]);
          await rwlock.drain();
          this.finish(0);
        })();
      });

      return async () => {
        disposed = true;
        rl.close();
        for (const controller of inFlight.values()) {
          if (!controller.signal.aborted) controller.abort("Server shutting down");
        }
        await dispatchGate.catch(() => undefined);
        await Promise.allSettled([...activeTasks]);
        await rwlock.drain();
        await commands.flush().catch(() => undefined);
        this.finish(0);
      };
    }, "mcp.stdio");
  }
}

export default McpServerService;
