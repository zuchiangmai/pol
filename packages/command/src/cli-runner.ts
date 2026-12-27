import { createHash } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { CommandProgressEvent } from "@pol/app-kit";
import { field, fields } from "@pol/boot/config";
import type { ActionErrorCode, ActionOutcome, CommandSpec, Prompt } from "@pol/contract/outcome";
import { commandDescriptorOf } from "@pol/contract/outcome";
import type {} from "@pol/device";
import type {} from "@pol/device/node-storage";
import { bodyCid, Cid, type Value, type ValueMap, valueProblem } from "@pol/zu";
import { type Context, Service } from "cordis";
import {
  assertNoControlChars,
  buildToolSchemas,
  CliUsageError,
  coerceJsonInput,
  extractGlobalFlags,
  type GlobalCliFlags,
  parseCommandFlags,
  suggestClosest,
} from "./args.ts";
import { publicAppSchema } from "./catalog-format.ts";
import {
  type CliConfig,
  ConfigSecurityError,
  configSetPositionals,
  configValueProblem,
  nonEmptyEnv,
  parseEnvBoolean,
  readCliConfig,
  resolveReadTimeoutMs,
} from "./config-store.ts";
import { DEFAULT_READ_TIMEOUT_MS } from "./flags.ts";
import {
  cliNextStep,
  formatAppHelp,
  formatAppList,
  formatCommandHelp,
  formatDryRunHuman,
  formatHumanData,
  formatHumanError,
  formatMainHelp,
} from "./format.ts";
import { normalizeForJson, stringifyJson } from "./json-codec.ts";
import type { ScopedPass } from "./pass.ts";
import { type CreatedApproval, consumeApprovalToken, createApprovalToken, type PendingApproval } from "./resume.ts";
import { defaultDataDir, hasMarketplaceStateOnDisk, missingAppOutcome, missingCommandOutcome, type RuntimeSyncResult } from "./service.ts";
import { parseCursorFlag, type ShapingMeta, type ShapingOptions, shapeOutputData } from "./shaping.ts";
import type { AppCatalogMeta, AppSchemaEntry, CommandCatalog } from "./types.ts";

declare module "cordis" {
  interface Context {
    cliRunner: CliRunnerService;
    cliIo?: CliIo;
  }
}

/** Input/output streams and terminal capabilities for CLI command execution. */
export interface CliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly readStdin?: () => string;
  readonly isTTY?: boolean;
  readonly stdoutIsTTY?: boolean;
}

export interface CliRunnerConfig {
  readonly mode: string;
  readonly argv: readonly string[];
  readonly autoExit: boolean;
}

/** Schema resolver abstraction used by both zero-boot CLI preflight and in-tree runner execution. */
export interface CliSchemaResolver extends CommandCatalog {
  readonly loadInstalledAppSchema?: (
    app: string,
    options: { readonly dir?: string; readonly city?: string; readonly local?: boolean },
  ) => Promise<AppSchemaEntry | undefined>;
  readonly loadDynamicSchemas?: (options: { readonly dir?: string; readonly city?: string }) => Promise<readonly AppSchemaEntry[]>;
}

export type PreparedCliCommand =
  | { readonly kind: "done"; readonly code: number }
  | {
      readonly kind: "execute";
      readonly argv: readonly string[];
      readonly flags: GlobalCliFlags;
      readonly appName: string;
      readonly cmdName: string;
      readonly expectedDid?: string | null;
      readonly parsedArgs: Record<string, unknown>;
      readonly baseInput?: Record<string, unknown>;
      readonly pass?: ScopedPass;
      readonly dataDir: string;
      readonly effectiveCity?: string;
      readonly effectiveLocal: boolean;
      readonly effectiveDaemon: boolean;
      readonly nonInteractive: boolean;
    };

export type ResumePreflightResult =
  | { readonly kind: "done"; readonly code: number }
  | {
      readonly kind: "ready";
      readonly argv: readonly string[];
      readonly flags: GlobalCliFlags;
      readonly token: string;
      readonly dataDir: string;
      readonly effectiveCity?: string;
      readonly effectiveLocal: boolean;
    };

export type PreparedCliResume =
  | { readonly kind: "done"; readonly code: number }
  | {
      readonly kind: "execute";
      readonly flags: GlobalCliFlags;
      readonly pending: PendingApproval;
      readonly pass?: ScopedPass;
      readonly dataDir: string;
      readonly effectiveCity?: string;
      readonly effectiveLocal: boolean;
    };

const STDIN_WAIT = new Int32Array(new SharedArrayBuffer(4));

export function readStdinSync(): string {
  const chunks: Buffer[] = [];
  const scratch = Buffer.allocUnsafe(65_536);
  for (;;) {
    try {
      const n = readSync(0, scratch, 0, scratch.byteLength, null);
      if (n === 0) break;
      chunks.push(Buffer.from(scratch.subarray(0, n)));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EAGAIN" || code === "EINTR") {
        Atomics.wait(STDIN_WAIT, 0, 0, 2);
        continue;
      }
      throw err;
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Default stdio-backed CLI IO implementation. */
export const DEFAULT_CLI_IO: CliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
  readStdin: readStdinSync,
  isTTY: Boolean(process.stdin.isTTY && process.stderr.isTTY),
  stdoutIsTTY: Boolean(process.stdout.isTTY),
};

const EXTRA_TOP_LEVEL_COMMANDS = [
  "tui",
  "host-agent",
  "config",
  "resume",
  "mcp",
  "svc",
  "host",
  "pass",
  "daemon",
  "plugin",
  "completion",
] as const;

const RESUME_USAGE = `Usage: pol resume <token> [--dir <path>] [--city <did-or-url>] [--local] [--json]

Approve and execute a command that returned a needs_approval token.`;

function shouldTruncateHumanOutput(io: CliIo): boolean {
  return io.stdoutIsTTY ?? Boolean(io.isTTY);
}

function createCommandSignal(external?: AbortSignal): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController();
  const abort = (): void => {
    if (!controller.signal.aborted) controller.abort();
  };
  if (external?.aborted) {
    abort();
    return { signal: controller.signal, cleanup: () => undefined };
  }
  external?.addEventListener("abort", abort, { once: true });
  process.on("SIGINT", abort);
  process.on("SIGTERM", abort);
  return {
    signal: controller.signal,
    cleanup: () => {
      external?.removeEventListener("abort", abort);
      process.off("SIGINT", abort);
      process.off("SIGTERM", abort);
    },
  };
}

function createProgressEmitter(json: boolean, io: CliIo): (event: CommandProgressEvent) => void {
  return (event) => {
    if (json) {
      io.stderr(stringifyJson({ event: "progress", ...event }));
      return;
    }
    if (event.type === "login_code" && typeof event.url === "string") {
      io.stderr(`Login code URL: ${event.url}`);
      if (typeof event.checkNumber === "string" && event.checkNumber !== "") {
        io.stderr(`Check number: ${event.checkNumber}`);
      }
      io.stderr("Waiting for another device to approve login... (Ctrl-C to cancel)");
      return;
    }
    if (event.type === "login_check" && typeof event.checkNumber === "string") {
      const who = typeof event.did === "string" && event.did !== "" ? ` (${event.did})` : "";
      io.stderr(`Check number: ${event.checkNumber}${who}`);
      return;
    }
    if (typeof event.message === "string" && event.message !== "") {
      io.stderr(event.message);
      return;
    }
    io.stderr(stringifyJson(event));
  };
}

function defaultReadInput(raw: string, io: CliIo): Record<string, unknown> {
  const text = raw === "-" ? (io.readStdin ? io.readStdin() : readStdinSync()) : raw;
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliUsageError("--input must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function toDrislMap(obj: Record<string, unknown>): ValueMap {
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = toDrislCandidate(v);
  }
  return out;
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

function unknownAppNextStep(appName: string, catalog: readonly AppCatalogMeta[], cmdName?: string): string {
  const candidates = [...catalog.map((entry) => entry.app), ...EXTRA_TOP_LEVEL_COMMANDS];
  const suggestion = suggestClosest(appName, candidates);
  if (!suggestion) return 'Run "pol --list" to see available apps.';
  const example = cmdName ? `pol ${suggestion} ${cmdName}` : `pol ${suggestion}`;
  return `Did you mean "${example}"? Run "pol --list" to see available apps.`;
}

function unknownCommandNextStep(appName: string, cmdName: string, validCommands: readonly string[]): string {
  const suggestion = suggestClosest(cmdName, validCommands);
  if (!suggestion) return `Run "pol ${appName} --help" to list available commands.`;
  return `Did you mean "pol ${appName} ${suggestion}"? Run "pol ${appName} --help" to list available commands.`;
}

function loadSavedConfigOrOutcome(
  dataDir: string,
  jsonMode: boolean,
  io: CliIo,
  override: number | undefined,
  warm?: boolean,
): { readonly ok: true; readonly config: CliConfig; readonly readTimeoutMs: number } | { readonly ok: false; readonly code: number } {
  let config: CliConfig;
  try {
    config = readCliConfig(dataDir);
  } catch (err) {
    const isForbidden = err instanceof ConfigSecurityError;
    const code = emitOutcome(
      {
        ok: false,
        error: {
          code: isForbidden ? "forbidden" : "invalid",
          retryable: false,
          messageKey: err instanceof Error ? err.message : String(err),
          nextStep: isForbidden
            ? "Remove any symlinks in the CLI data directory and retry."
            : 'Run "pol config list" or fix config.json in the CLI data directory.',
        },
      },
      jsonMode,
      io,
    );
    return { ok: false, code };
  }
  try {
    return { ok: true, config, readTimeoutMs: resolveReadTimeoutMs(config, override, warm) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, code: emitUsageError(message, "Correct or unset POL_READ_TIMEOUT_MS and try again.", jsonMode, io) };
  }
}

function applyLocalDefaults(appName: string, cmdName: string, args: Record<string, unknown>, local: boolean): Record<string, unknown> {
  if (local && appName === "identity" && cmdName === "create" && !Object.hasOwn(args, "submitPlc")) {
    return { ...args, submitPlc: false };
  }
  return args;
}

function emitUsageError(message: string, nextStep: string, jsonMode: boolean, io: CliIo, code: ActionErrorCode = "invalid"): number {
  if (jsonMode) {
    io.stdout(
      stringifyJson({
        ok: false,
        error: {
          code,
          retryable: false,
          messageKey: message,
          nextStep,
        },
      }),
    );
  } else {
    io.stderr(`pol: ${message}`);
    if (nextStep !== "") io.stderr(`Next: ${nextStep}`);
  }
  return 2;
}

function precheckOutputFile(rawOutPath: string): ActionOutcome<never> | undefined {
  const targetPath = resolve(rawOutPath);
  const parentDir = dirname(targetPath);
  const parentSt = lstatSync(parentDir, { throwIfNoEntry: false });
  if (parentSt && (parentSt.isSymbolicLink() || !parentSt.isDirectory())) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: `Refusing to write into symlink or non-directory "${parentDir}".`,
        nextStep: "Pass a regular output file path inside a real directory to --out.",
      },
    };
  }
  const existing = lstatSync(targetPath, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: `Refusing to overwrite symlink "${targetPath}".`,
        nextStep: "Pass a regular file path (not a symlink) to --out.",
      },
    };
  }
  if (existing && !existing.isFile()) {
    return {
      ok: false,
      error: {
        code: "invalid",
        retryable: false,
        messageKey: `Output path "${targetPath}" is not a regular file.`,
        nextStep: "Pass a regular file path to --out.",
      },
    };
  }
  return undefined;
}

function writeOutcomeOutputFile(outcome: ActionOutcome<unknown>, rawOutPath: string): ActionOutcome<unknown> {
  if (!outcome.ok) return outcome;
  const blocked = precheckOutputFile(rawOutPath);
  if (blocked) return blocked;

  const targetPath = resolve(rawOutPath);
  const parentDir = dirname(targetPath);
  let bytes: Uint8Array;
  let nextData: Record<string, unknown>;

  if (outcome.data instanceof Uint8Array) {
    bytes = outcome.data;
    nextData = { writtenFile: targetPath, byteLength: bytes.byteLength };
  } else if (outcome.data !== null && typeof outcome.data === "object" && !Array.isArray(outcome.data) && !Cid.isCid(outcome.data)) {
    const rec = outcome.data as Record<string, unknown>;
    const byteEntries = Object.entries(rec).filter((entry): entry is [string, Uint8Array] => entry[1] instanceof Uint8Array);
    if (byteEntries.length === 1) {
      const onlyByteEntry = byteEntries[0];
      if (!onlyByteEntry) {
        bytes = new Uint8Array(0);
        nextData = { writtenFile: targetPath, byteLength: 0 };
      } else {
        const [byteKey, byteVal] = onlyByteEntry;
        bytes = byteVal;
        const metaEntries: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rec)) {
          if (k !== byteKey && v !== undefined) {
            metaEntries[k] = v;
          }
        }
        nextData = {
          ...metaEntries,
          writtenFile: targetPath,
          byteLength: bytes.byteLength,
        };
      }
    } else {
      const formatted = `${stringifyJson(outcome.data, 2)}\n`;
      bytes = Buffer.from(formatted, "utf8");
      nextData = { writtenFile: targetPath, byteLength: bytes.byteLength };
    }
  } else if (typeof outcome.data === "string") {
    bytes = Buffer.from(outcome.data, "utf8");
    nextData = { writtenFile: targetPath, byteLength: bytes.byteLength };
  } else {
    const formatted = `${stringifyJson(outcome.data, 2)}\n`;
    bytes = Buffer.from(formatted, "utf8");
    nextData = { writtenFile: targetPath, byteLength: bytes.byteLength };
  }

  try {
    const parentSt = lstatSync(parentDir, { throwIfNoEntry: false });
    if (!parentSt) {
      mkdirSync(parentDir, { recursive: true });
      const created = lstatSync(parentDir);
      if (created.isSymbolicLink() || !created.isDirectory()) {
        return {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: `Refusing to write into symlink or non-directory "${parentDir}".`,
            nextStep: "Pass a regular output file path inside a real directory to --out.",
          },
        };
      }
    }
    const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
    const fd = openSync(targetPath, constants.O_CREAT | constants.O_TRUNC | constants.O_WRONLY | noFollow, 0o644);
    try {
      writeFileSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "unavailable",
        retryable: false,
        messageKey: `Failed to write output file "${targetPath}": ${err instanceof Error ? err.message : String(err)}`,
        nextStep: "Check target directory permissions and pass a writable regular file path to --out.",
      },
    };
  }

  return { ok: true, data: nextData };
}

function formatTruncationNote(meta: ShapingMeta | undefined): string | undefined {
  if (!meta?.truncated || !meta.truncatedArrays) return undefined;
  const parts = Object.entries(meta.truncatedArrays).map(([key, info]) => `${key}: ${info.shown}/${info.total}`);
  return parts.length > 0 ? `(truncated ${parts.join(", ")})` : undefined;
}

function cliGuidance(outcome: ActionOutcome<unknown>, app: string, commands: Readonly<Record<string, unknown>>): ActionOutcome<unknown> {
  if (outcome.ok || !outcome.error.nextStep) return outcome;
  const nextStep = cliNextStep(outcome.error.nextStep, app, commands);
  return { ok: false, error: { ...outcome.error, nextStep } };
}

function emitOutcome(
  outcome: ActionOutcome<unknown>,
  jsonMode: boolean,
  io: CliIo,
  extra?: {
    readonly dryRun?: boolean;
    readonly approval?: CreatedApproval;
    readonly shaping?: ShapingOptions;
    readonly sync?: RuntimeSyncResult;
    readonly returnDoc?: string;
  },
): number {
  let effectiveOutcome = outcome;
  let meta: ShapingMeta | undefined;
  if (
    outcome.ok &&
    extra?.shaping &&
    (extra.shaping.fields !== undefined || extra.shaping.maxItems !== undefined || extra.shaping.cursor !== undefined)
  ) {
    const shaped = shapeOutputData(outcome.data, extra.shaping);
    effectiveOutcome = { ok: true, data: shaped.data };
    meta = shaped.meta;
  }
  const sync = extra?.sync;
  const incomplete = sync && (!sync.settled || sync.offline);
  const payload =
    extra?.dryRun || extra?.approval || meta || incomplete
      ? {
          ...effectiveOutcome,
          ...(extra?.dryRun ? { dryRun: true } : {}),
          ...(extra?.approval ? { approval: extra.approval } : {}),
          ...(meta ? { meta } : {}),
          ...(incomplete ? { sync } : {}),
        }
      : effectiveOutcome;
  if (jsonMode) {
    io.stdout(stringifyJson(payload));
    return effectiveOutcome.ok ? 0 : 1;
  }
  if (incomplete)
    io.stderr(
      sync.offline
        ? "Offline. Showing saved data."
        : "Sync incomplete. Some results may be missing. Retry with a longer --read-timeout-ms.",
    );
  if (effectiveOutcome.ok) {
    if (
      extra?.dryRun &&
      effectiveOutcome.data !== null &&
      typeof effectiveOutcome.data === "object" &&
      "app" in effectiveOutcome.data &&
      "command" in effectiveOutcome.data &&
      "effect" in effectiveOutcome.data &&
      "confirm" in effectiveOutcome.data &&
      "args" in effectiveOutcome.data
    ) {
      io.stdout(
        formatDryRunHuman(
          effectiveOutcome.data as {
            readonly app: string;
            readonly command: string;
            readonly effect: string;
            readonly confirm: boolean;
            readonly args: Record<string, unknown>;
          },
        ),
      );
    } else {
      const rendered = formatHumanData(effectiveOutcome.data, {
        truncate: shouldTruncateHumanOutput(io),
        returnDoc: incomplete ? undefined : extra?.returnDoc,
      });
      const note = formatTruncationNote(meta);
      io.stdout(note ? `${rendered}\n${note}` : rendered);
    }
    return 0;
  }
  io.stderr(formatHumanError(effectiveOutcome, extra?.approval));
  return 1;
}

function buildConfirmPrompt(spec: CommandSpec, args: Record<string, unknown>): Prompt | undefined {
  if (typeof spec.confirm === "function") return spec.confirm(args);
  return undefined;
}

export async function resolveAllSchemas(
  resolver: CliSchemaResolver,
  flags: { readonly dir?: string; readonly city?: string },
): Promise<readonly AppSchemaEntry[]> {
  const dataDir = resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
  if (resolver.loadDynamicSchemas && hasMarketplaceStateOnDisk(dataDir, flags.city)) {
    return resolver.loadDynamicSchemas({
      dir: dataDir,
      ...(flags.city !== undefined && flags.city.trim() !== "" ? { city: flags.city.trim() } : {}),
    });
  }
  return resolver.loadAllAppSchemas();
}

async function resolveSingleSchema(
  resolver: CliSchemaResolver,
  appName: string,
  flags: { readonly dir?: string; readonly city?: string; readonly local?: boolean },
): Promise<AppSchemaEntry | undefined> {
  const staticEntry = await resolver.loadAppSchema(appName);
  if (staticEntry) return staticEntry;
  if (!resolver.loadInstalledAppSchema) return undefined;
  return resolver.loadInstalledAppSchema(appName, flags);
}

async function discoveryCatalog(
  source: CliSchemaResolver,
  flags: GlobalCliFlags,
  io: CliIo,
  brokerPass?: ScopedPass,
): Promise<CliSchemaResolver | number> {
  if (!brokerPass && flags.pass === undefined) return source;
  const { formatPassError, parsePass } = await import("./pass.ts");
  const { filterEntryForScope } = await import("./catalog-scope.ts");
  let pass: ScopedPass | undefined;
  try {
    if (flags.pass !== undefined) pass = parsePass(flags.pass);
  } catch (err) {
    return emitOutcome(
      {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: formatPassError(err),
          nextStep: "Pass a valid cap/grant JSON token, base64url pass, or regular file path.",
        },
      },
      flags.schema || flags.json,
      io,
    );
  }
  const entries: AppSchemaEntry[] = [];
  for (const entry of await resolveAllSchemas(source, flags)) {
    const scoped = filterEntryForScope(entry, pass, undefined);
    const allowed = scoped && filterEntryForScope(scoped, brokerPass, undefined);
    if (allowed) entries.push(allowed);
  }
  const catalog = entries.map(({ app, group, summary, title }) => ({ app, group, summary, title }));
  return {
    catalog,
    findAppMeta: (app) => catalog.find((entry) => entry.app === app),
    loadAppSchema: async (app) => entries.find((entry) => entry.app === app),
    loadAllAppSchemas: async () => entries,
  };
}

/** Handles `pol [<app>] --schema` using a schema resolver without booting Cordis unless needed. */
export async function runSchemaWithCatalog(
  argv: readonly string[],
  source: CliSchemaResolver,
  io: CliIo = DEFAULT_CLI_IO,
): Promise<number> {
  let flags: GlobalCliFlags;
  try {
    flags = extractGlobalFlags(argv);
  } catch (err) {
    return emitUsageError(err instanceof Error ? err.message : String(err), 'Run "pol --help" for usage.', argv.includes("--json"), io);
  }
  const resolver = await discoveryCatalog(source, flags, io);
  return typeof resolver === "number" ? resolver : emitSchema(flags, resolver, io);
}

async function emitSchema(flags: GlobalCliFlags, resolver: CliSchemaResolver, io: CliIo): Promise<number> {
  const appName = flags.rest[0];
  if (!appName) {
    const apps = await resolveAllSchemas(resolver, flags);
    io.stdout(
      stringifyJson({
        apps: apps.map(publicAppSchema),
      }),
    );
    return 0;
  }
  const entry = await resolveSingleSchema(resolver, appName, flags);
  if (!entry) {
    const outcome = missingAppOutcome(appName);
    const dataDir = resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
    const candidates =
      resolver.loadDynamicSchemas && hasMarketplaceStateOnDisk(dataDir, flags.city)
        ? (await resolveAllSchemas(resolver, flags)).map((item) => item.app)
        : resolver.catalog.map((item) => item.app);
    const suggestion = suggestClosest(appName, candidates);
    if (!suggestion || outcome.ok) return emitOutcome(outcome, true, io);
    return emitOutcome(
      {
        ok: false,
        error: {
          ...outcome.error,
          nextStep: `Did you mean "pol ${suggestion} --schema"? ${outcome.error.nextStep ?? ""}`.trim(),
        },
      },
      true,
      io,
    );
  }
  io.stdout(stringifyJson(publicAppSchema(entry)));
  return 0;
}

/** Parses `pol resume` flags and saved config before attempting daemon forwarding or token consumption. */
export function parseResumePreflight(
  argv: readonly string[],
  io: CliIo = DEFAULT_CLI_IO,
  overrides?: { readonly dataDir?: string; readonly warm?: boolean },
): ResumePreflightResult {
  let flags: GlobalCliFlags;
  try {
    flags = extractGlobalFlags(argv);
  } catch (err) {
    return {
      kind: "done",
      code: emitUsageError(
        err instanceof Error ? err.message : String(err),
        'Run "pol resume --help" for usage.',
        argv.includes("--json"),
        io,
      ),
    };
  }
  if (flags.help) {
    io.stdout(RESUME_USAGE);
    return { kind: "done", code: 0 };
  }
  if (flags.pass !== undefined) {
    return {
      kind: "done",
      code: emitOutcome(
        {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: "Scoped passes cannot approve resume tokens.",
            nextStep: 'Run "pol resume <token>" directly as the account owner without --pass.',
          },
        },
        flags.json,
        io,
      ),
    };
  }
  if (nonEmptyEnv(process.env.POL_DAEMON_BROKER) !== undefined) {
    return {
      kind: "done",
      code: emitOutcome(
        {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: "Broker tokens cannot stop the daemon or approve resume tokens.",
            nextStep: 'Run "pol resume <token>" directly as the account owner without POL_DAEMON_BROKER.',
          },
        },
        flags.json,
        io,
      ),
    };
  }
  const [token, extraToken] = flags.rest;
  if (!token) {
    return {
      kind: "done",
      code: emitUsageError(
        "Usage: pol resume <token> [--dir <path>] [--json]",
        "Pass the approval token returned by a needs_approval command.",
        flags.json,
        io,
      ),
    };
  }
  if (extraToken !== undefined) {
    return {
      kind: "done",
      code: emitUsageError(`unexpected argument "${extraToken}"`, 'Run "pol resume --help" for usage.', flags.json, io),
    };
  }

  const dataDir = overrides?.dataDir ?? resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
  const loadedCfg = loadSavedConfigOrOutcome(dataDir, flags.json, io, flags.readTimeoutMs, overrides?.warm);
  if (!loadedCfg.ok) return { kind: "done", code: loadedCfg.code };
  const savedConfig = loadedCfg.config;
  const flagCity = flags.city !== undefined && flags.city.trim() !== "" ? flags.city.trim() : undefined;
  const effectiveCity = flagCity ?? nonEmptyEnv(process.env.POL_CITY) ?? savedConfig.city;
  const effectiveLocal = flags.localSet ? flags.local : (parseEnvBoolean(process.env.POL_LOCAL) ?? savedConfig.local ?? false);

  return {
    kind: "ready",
    argv,
    flags: { ...flags, readTimeoutMs: loadedCfg.readTimeoutMs },
    token,
    dataDir,
    ...(effectiveCity !== undefined ? { effectiveCity } : {}),
    effectiveLocal,
  };
}

/** Consumes a pending approval token for human owner execution. */
export async function consumeResumePreflight(
  preflight: Extract<ResumePreflightResult, { readonly kind: "ready" }>,
  _resolver: CliSchemaResolver,
  io: CliIo = DEFAULT_CLI_IO,
): Promise<PreparedCliResume> {
  const { flags, token, dataDir, effectiveCity, effectiveLocal } = preflight;
  if (flags.pass !== undefined) {
    return {
      kind: "done",
      code: emitOutcome(
        {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: "Scoped passes cannot approve resume tokens.",
            nextStep: 'Run "pol resume <token>" directly as the account owner without --pass.',
          },
        },
        flags.json,
        io,
      ),
    };
  }
  if (nonEmptyEnv(process.env.POL_DAEMON_BROKER) !== undefined) {
    return {
      kind: "done",
      code: emitOutcome(
        {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: "Broker tokens cannot stop the daemon or approve resume tokens.",
            nextStep: 'Run "pol resume <token>" directly as the account owner without POL_DAEMON_BROKER.',
          },
        },
        flags.json,
        io,
      ),
    };
  }
  const consumed = consumeApprovalToken(dataDir, token);
  if (!consumed.ok) {
    return { kind: "done", code: emitOutcome(consumed, flags.json, io) };
  }
  const pending = consumed.data;

  return {
    kind: "execute",
    flags,
    pending,
    dataDir,
    ...(effectiveCity !== undefined ? { effectiveCity } : {}),
    effectiveLocal,
  };
}

/** Runs pure zero-boot preflight checks (help, list, schema, arg validation, dry-run, pass, `--out`). */
export async function prepareCliCommand(
  argv: readonly string[],
  source: CliSchemaResolver,
  io: CliIo = DEFAULT_CLI_IO,
  overrides?: {
    readonly dataDir?: string;
    readonly defaultLocal?: boolean;
    readonly warm?: boolean;
    readonly brokerPass?: ScopedPass;
    readonly expectedDid?: string | null;
  },
): Promise<PreparedCliCommand> {
  let flags: GlobalCliFlags;
  try {
    flags = extractGlobalFlags(argv);
  } catch (err) {
    return {
      kind: "done",
      code: emitUsageError(err instanceof Error ? err.message : String(err), 'Run "pol --help" for usage.', argv.includes("--json"), io),
    };
  }

  const resolver = flags.schema || flags.help || flags.list ? await discoveryCatalog(source, flags, io, overrides?.brokerPass) : source;
  if (typeof resolver === "number") return { kind: "done", code: resolver };
  if (flags.schema) {
    return { kind: "done", code: await emitSchema(flags, resolver, io) };
  }

  const [appName, cmdName, ...cmdTokens] = flags.rest;

  try {
    if (appName !== undefined) assertNoControlChars("app name", appName);
    if (cmdName !== undefined) assertNoControlChars("command name", cmdName);
  } catch (err) {
    return {
      kind: "done",
      code: emitUsageError(err instanceof Error ? err.message : String(err), 'Run "pol --list" to see valid app names.', flags.json, io),
    };
  }

  if (flags.list && !appName) {
    const dataDir = overrides?.dataDir ?? resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
    let catalog: readonly AppCatalogMeta[] = resolver.catalog;
    if (resolver.loadDynamicSchemas && hasMarketplaceStateOnDisk(dataDir, flags.city)) {
      const schemas = await resolveAllSchemas(resolver, flags);
      catalog = schemas
        .filter((entry) => entry.installed || entry.app === "board" || resolver.findAppMeta(entry.app))
        .map((entry) => ({
          app: entry.app,
          group: entry.group,
          title: entry.title,
          summary: entry.summary,
        }));
    }
    io.stdout(formatAppList(catalog, flags.json));
    return { kind: "done", code: 0 };
  }

  if (flags.help) {
    if (!appName) {
      io.stdout(formatMainHelp(resolver.catalog));
      return { kind: "done", code: 0 };
    }
    const schemaEntry = await resolveSingleSchema(resolver, appName, flags);
    if (!schemaEntry) {
      return {
        kind: "done",
        code: emitUsageError(
          `unknown app "${appName}".`,
          unknownAppNextStep(appName, resolver.catalog, cmdName),
          flags.json,
          io,
          "not_found",
        ),
      };
    }
    if (!cmdName) {
      io.stdout(formatAppHelp(schemaEntry));
      return { kind: "done", code: 0 };
    }
    const descriptor = schemaEntry.commands[cmdName];
    if (!descriptor) {
      return {
        kind: "done",
        code: emitUsageError(
          `unknown command "${appName} ${cmdName}".`,
          unknownCommandNextStep(appName, cmdName, Object.keys(schemaEntry.commands)),
          flags.json,
          io,
          "not_found",
        ),
      };
    }
    io.stdout(formatCommandHelp(schemaEntry, cmdName, descriptor));
    return { kind: "done", code: 0 };
  }

  if (!appName) {
    return { kind: "done", code: emitUsageError("missing app and command.", 'Run "pol --help" for usage.', flags.json, io) };
  }

  if (!cmdName) {
    if (!resolver.findAppMeta(appName) && !(await resolveSingleSchema(resolver, appName, flags))) {
      return {
        kind: "done",
        code: emitUsageError(`unknown app "${appName}".`, unknownAppNextStep(appName, resolver.catalog), flags.json, io, "not_found"),
      };
    }
    return {
      kind: "done",
      code: emitUsageError(`missing command for "${appName}".`, `Run "pol ${appName} --help" to list available commands.`, flags.json, io),
    };
  }

  const schemaEntry = await resolveSingleSchema(resolver, appName, flags);
  if (!schemaEntry) {
    return {
      kind: "done",
      code: emitUsageError(
        `unknown app "${appName}".`,
        unknownAppNextStep(appName, resolver.catalog, cmdName),
        flags.json,
        io,
        "not_found",
      ),
    };
  }
  const staticDescriptor = schemaEntry.commands[cmdName];
  if (!staticDescriptor) {
    return {
      kind: "done",
      code: emitUsageError(
        `unknown command "${appName} ${cmdName}".`,
        unknownCommandNextStep(appName, cmdName, Object.keys(schemaEntry.commands)),
        flags.json,
        io,
        "not_found",
      ),
    };
  }

  let baseInput: Record<string, unknown> | undefined;
  if (flags.input !== undefined) {
    try {
      baseInput = defaultReadInput(flags.input, io);
    } catch (err) {
      return {
        kind: "done",
        code: emitUsageError(err instanceof Error ? err.message : String(err), "Pass a valid JSON object to --input.", flags.json, io),
      };
    }
  }

  const specFields = staticDescriptor.args.fields ?? {};
  if (appName === "config" && overrides?.dataDir && flags.dir !== undefined && resolve(flags.dir.trim()) !== resolve(overrides.dataDir)) {
    return {
      kind: "done",
      code: emitOutcome(
        {
          ok: false,
          error: { code: "forbidden", messageKey: "Use the current device directory.", retryable: false, nextStep: "Omit --dir." },
        },
        flags.json,
        io,
      ),
    };
  }
  const routePassToCommand =
    appName === "pass" &&
    cmdName === "inspect" &&
    flags.pass !== undefined &&
    cmdTokens.length === 0 &&
    (baseInput === undefined || !Object.hasOwn(baseInput, "pass"));

  let pass: ScopedPass | undefined;
  if (!routePassToCommand && flags.pass !== undefined) {
    const { formatPassError, parsePass } = await import("./pass.ts");
    try {
      pass = parsePass(flags.pass);
    } catch (err) {
      return {
        kind: "done",
        code: emitOutcome(
          {
            ok: false,
            error: {
              code: "forbidden",
              retryable: false,
              messageKey: formatPassError(err),
              nextStep: "Pass a valid cap/grant JSON token, base64url pass, or regular file path.",
            },
          },
          flags.json,
          io,
        ),
      };
    }
  } else if (!routePassToCommand && !overrides?.brokerPass) {
    const envBroker = nonEmptyEnv(process.env.POL_DAEMON_BROKER);
    if (envBroker !== undefined) {
      const { parsePass } = await import("./pass.ts");
      try {
        pass = parsePass(envBroker);
      } catch {
        pass = {
          rawDigest: createHash("sha256").update(envBroker).digest("hex").slice(0, 32),
          allow: ["*.*"],
          brokerToken: envBroker,
          signed: false,
        };
      }
    }
  }

  const routeCursorToCommand =
    flags.cursorRaw !== undefined &&
    Object.hasOwn(specFields, "cursor") &&
    (flags.maxItems === undefined || !/^[+-]?\d+$/.test(flags.cursorRaw.trim()));
  const routeOutToCommand = flags.out !== undefined && Object.hasOwn(specFields, "out");
  let shapingCursor: number | undefined;
  if (flags.cursorRaw !== undefined && !routeCursorToCommand) {
    try {
      shapingCursor = parseCursorFlag(flags.cursorRaw);
    } catch (err) {
      return {
        kind: "done",
        code: emitUsageError(err instanceof Error ? err.message : String(err), 'Run "pol --help" for usage.', flags.json, io),
      };
    }
  }
  const forwardedTokens: string[] = [];
  if (routeCursorToCommand && flags.cursorRaw !== undefined) forwardedTokens.push("--cursor", flags.cursorRaw);
  if (routeOutToCommand && flags.out !== undefined) forwardedTokens.push("--out", flags.out);
  if (routePassToCommand && flags.pass !== undefined) forwardedTokens.push("--pass", flags.pass);
  const effectiveCmdTokens = forwardedTokens.length > 0 ? [...forwardedTokens, ...cmdTokens] : cmdTokens;
  const { cursor: _origCursor, out: origOut, pass: origPass, ...flagsBase } = flags;
  const effectiveFlags: GlobalCliFlags = {
    ...flagsBase,
    ...(!routeCursorToCommand && _origCursor !== undefined ? { cursor: _origCursor } : {}),
    ...(shapingCursor !== undefined ? { cursor: shapingCursor } : {}),
    ...(!routeOutToCommand && origOut !== undefined ? { out: origOut } : {}),
    ...(!routePassToCommand && origPass !== undefined ? { pass: origPass } : {}),
  };

  let parsedArgs: Record<string, unknown>;
  try {
    const positionalConfig = appName === "config" && cmdName === "set" && !baseInput ? configSetPositionals(effectiveCmdTokens) : undefined;
    parsedArgs = positionalConfig
      ? coerceJsonInput(positionalConfig, staticDescriptor.args)
      : parseCommandFlags(effectiveCmdTokens, staticDescriptor.args, baseInput);
    if (
      staticDescriptor.args.req?.includes("city") &&
      specFields.city?.type === "string" &&
      !Object.hasOwn(parsedArgs, "city") &&
      flags.city !== undefined &&
      !/^https?:\/\//i.test(flags.city.trim())
    ) {
      parsedArgs.city = flags.city;
    }
  } catch (err) {
    return {
      kind: "done",
      code: emitUsageError(
        err instanceof Error ? err.message : String(err),
        `Run "pol ${appName} ${cmdName} --help" to inspect valid options.`,
        flags.json,
        io,
      ),
    };
  }

  const dataDir = overrides?.dataDir ?? resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
  const loadedCfg = loadSavedConfigOrOutcome(dataDir, flags.json, io, flags.readTimeoutMs, overrides?.warm);
  if (!loadedCfg.ok) return { kind: "done", code: loadedCfg.code };
  const savedConfig = loadedCfg.config;

  const flagCity = flags.city !== undefined && flags.city.trim() !== "" ? flags.city.trim() : undefined;
  const effectiveCity = flagCity ?? nonEmptyEnv(process.env.POL_CITY) ?? savedConfig.city;
  const effectiveLocal =
    appName === "config" ||
    (flags.localSet ? flags.local : (parseEnvBoolean(process.env.POL_LOCAL) ?? savedConfig.local ?? overrides?.defaultLocal ?? false));
  const effectiveDaemon = flags.daemonSet ? flags.daemon : (parseEnvBoolean(process.env.POL_DAEMON) ?? savedConfig.daemon ?? false);

  parsedArgs = applyLocalDefaults(appName, cmdName, parsedArgs, effectiveLocal);

  const vp =
    valueProblem(staticDescriptor.args, toDrislCandidate(parsedArgs), "input") ??
    (appName === "config" && cmdName === "set" ? configValueProblem(parsedArgs) : undefined);
  if (vp !== undefined) {
    if (flags.dryRun) {
      return {
        kind: "done",
        code: emitOutcome(
          {
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: `Invalid arguments: ${vp}`,
              nextStep: `Run "pol ${appName} ${cmdName} --help" and provide all required options.`,
            },
          },
          flags.json,
          io,
        ),
      };
    }
    return {
      kind: "done",
      code: emitUsageError(
        `Invalid arguments: ${vp}`,
        `Run "pol ${appName} ${cmdName} --help" to inspect required options.`,
        flags.json,
        io,
      ),
    };
  }

  if (flags.dryRun) {
    if (overrides?.brokerPass) {
      const { enforcePass } = await import("./pass.ts");
      const checked = await enforcePass(overrides.brokerPass, appName, cmdName, staticDescriptor.effect);
      if (!checked.ok) return { kind: "done", code: emitOutcome(checked, flags.json, io) };
    }
    if (pass) {
      const { enforcePass } = await import("./pass.ts");
      const checked = await enforcePass(pass, appName, cmdName, staticDescriptor.effect);
      if (!checked.ok) return { kind: "done", code: emitOutcome(checked, flags.json, io) };
    }

    const tool = buildToolSchemas(appName, { [cmdName]: staticDescriptor })[0];
    return {
      kind: "done",
      code: emitOutcome(
        {
          ok: true,
          data: {
            app: appName,
            command: cmdName,
            effect: staticDescriptor.effect,
            confirm: Boolean(staticDescriptor.confirm),
            args: parsedArgs,
            schema: tool,
          },
        },
        flags.json,
        io,
        { dryRun: true },
      ),
    };
  }

  if (overrides?.brokerPass) {
    const { enforcePass } = await import("./pass.ts");
    const precheck = await enforcePass(overrides.brokerPass, appName, cmdName, staticDescriptor.effect);
    if (!precheck.ok) return { kind: "done", code: emitOutcome(precheck, flags.json, io) };
  }
  const forwardToDaemonBroker = !overrides?.brokerPass && pass?.brokerToken !== undefined;
  const expectedDid = overrides?.expectedDid;
  if (forwardToDaemonBroker && expectedDid !== undefined) {
    return {
      kind: "done",
      code: emitOutcome(
        {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: "The broker cannot verify the selected account.",
            nextStep: "Use the scoped CLI directly.",
          },
        },
        flags.json,
        io,
      ),
    };
  }
  if (pass && !forwardToDaemonBroker) {
    const { enforcePass } = await import("./pass.ts");
    const precheck = await enforcePass(pass, appName, cmdName, staticDescriptor.effect);
    if (!precheck.ok) return { kind: "done", code: emitOutcome(precheck, flags.json, io) };
  }

  if (effectiveFlags.out !== undefined) {
    const precheckErr = precheckOutputFile(effectiveFlags.out);
    if (precheckErr) {
      return { kind: "done", code: emitOutcome(precheckErr, flags.json, io) };
    }
  }

  const nonInteractive = forwardToDaemonBroker || flags.json || flags.yes || io.isTTY !== true;
  return {
    kind: "execute",
    argv,
    flags: { ...effectiveFlags, readTimeoutMs: loadedCfg.readTimeoutMs },
    appName,
    cmdName,
    ...(expectedDid !== undefined ? { expectedDid } : {}),
    parsedArgs,
    ...(baseInput !== undefined ? { baseInput } : {}),
    ...(pass ? { pass } : {}),
    dataDir,
    ...(effectiveCity !== undefined ? { effectiveCity } : {}),
    effectiveLocal,
    effectiveDaemon: expectedDid === undefined && (forwardToDaemonBroker || effectiveDaemon),
    nonInteractive,
  };
}

export class CliRunnerService extends Service {
  static readonly inject = ["commands"];
  static readonly about = {
    title: "CLI Runner",
    summary: "Executes Pol CLI commands and approval resumptions inside a device tree",
    version: "0.1.0",
  };
  static readonly Config = fields<CliRunnerConfig>({
    mode: field.string("idle"),
    argv: field.strings([]),
    autoExit: field.boolean(false),
  });

  readonly done: Promise<number> | undefined;
  private readonly config: CliRunnerConfig;

  constructor(ctx: Context, config: CliRunnerConfig) {
    super(ctx, "cliRunner");
    this.config = config;
    if (config.mode === "exec" || config.mode === "resume") {
      const controller = new AbortController();
      ctx.effect(
        () => () => {
          if (!controller.signal.aborted) controller.abort();
        },
        "cli-runner.declarative",
      );
      const io = ctx.get("cliIo", false) ?? DEFAULT_CLI_IO;
      this.done =
        config.mode === "resume"
          ? this.runResume(config.argv, io, { signal: controller.signal, warm: false })
          : this.runCommand(config.argv, io, { signal: controller.signal, warm: false });
    }
  }

  get autoExit(): boolean {
    return this.config.autoExit;
  }

  private resolver(): CliSchemaResolver {
    const catalog = this.ctx.get("commandCatalog", false);
    const cliTools = this.ctx.get("cliTools", false);
    return {
      catalog: catalog?.catalog ?? [],
      findAppMeta: (app) => catalog?.findAppMeta(app),
      loadAppSchema: async (app) =>
        (await catalog?.loadAppSchema(app)) ?? (cliTools ? this.ctx.commands.installedAppSchema(app) : undefined),
      loadAllAppSchemas: async () => this.ctx.commands.schemas(),
      loadInstalledAppSchema: async (app) => this.ctx.commands.installedAppSchema(app),
      loadDynamicSchemas: async () => this.ctx.commands.schemas(),
    };
  }

  async runSchema(argv: readonly string[], io: CliIo = this.ctx.get("cliIo", false) ?? DEFAULT_CLI_IO): Promise<number> {
    return runSchemaWithCatalog(argv, this.resolver(), io);
  }

  async executePreparedResume(
    prepared: Extract<PreparedCliResume, { readonly kind: "execute" }>,
    io: CliIo = this.ctx.get("cliIo", false) ?? DEFAULT_CLI_IO,
    options?: { readonly signal?: AbortSignal; readonly warm?: boolean },
  ): Promise<number> {
    const { flags, pending, pass } = prepared;
    const deviceOnly = this.ctx.get("cliTools", false)?.get(pending.app)?.deviceOnly;
    const warm = options?.warm === true;
    const commands = this.ctx.commands;
    let didWrite = false;
    const { signal, cleanup: cleanupSignal } = createCommandSignal(options?.signal);
    const emit = createProgressEmitter(flags.json, io);
    try {
      if ((pending.city && !commands.matchesTarget(pending.city)) || (pending.local && !commands.local)) {
        return emitOutcome(
          {
            ok: false,
            error: {
              code: "conflict",
              field: "city",
              retryable: false,
              messageKey: "The active city changed.",
              nextStep: "Check the active city and repeat the action.",
            },
          },
          flags.json,
          io,
        );
      }
      if (warm) await commands.catchUp();
      const cmds = await commands.commandsOf(pending.app);
      if (!cmds) return emitOutcome(missingAppOutcome(pending.app), flags.json, io);
      const spec = cmds[pending.command];
      if (!spec) return emitOutcome(missingCommandOutcome(pending.app, pending.command), flags.json, io);
      if (pass) {
        const { enforcePass } = await import("./pass.ts");
        const checked = await enforcePass(pass, pending.app, pending.command, spec.effect, { store: this.ctx.get("store", false) });
        if (!checked.ok) return emitOutcome(checked, flags.json, io);
      }
      const sync =
        !deviceOnly && spec.effect === "read" && !commands.local
          ? await commands.settleReads({ signal, timeoutMs: flags.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS })
          : undefined;
      const confirm = this.ctx.get("confirm", false);
      const restoreConfirm = confirm && warm ? confirm.setHandler(() => true) : undefined;
      try {
        const resumedArgs = coerceJsonInput(pending.args, spec.args);
        didWrite = !deviceOnly && spec.effect === "write";
        let outcome = await spec.run(
          resumedArgs,
          commands.dispatchEnv(pending.app, {
            idempotencyKey: flags.idempotencyKey ?? pending.idempotencyKey,
            signal,
            emit,
          }),
        );
        if (didWrite) outcome = await commands.settlePublication(outcome, signal);
        outcome = cliGuidance(outcome, pending.app, cmds);
        if (flags.out !== undefined && outcome.ok) {
          outcome = writeOutcomeOutputFile(outcome, flags.out);
        }
        const shaping: ShapingOptions | undefined =
          flags.fields !== undefined || flags.maxItems !== undefined || flags.cursor !== undefined
            ? {
                ...(flags.fields !== undefined ? { fields: flags.fields } : {}),
                ...(flags.maxItems !== undefined ? { maxItems: flags.maxItems } : {}),
                ...(flags.cursor !== undefined ? { cursor: flags.cursor } : {}),
              }
            : undefined;
        return emitOutcome(outcome, flags.json, io, {
          ...(shaping ? { shaping } : {}),
          ...(sync ? { sync } : {}),
          ...(spec.effect === "read" && !shaping && spec.ret?.doc ? { returnDoc: spec.ret.doc } : {}),
        });
      } finally {
        restoreConfirm?.();
      }
    } finally {
      cleanupSignal();
      if (didWrite) {
        if (warm) {
          await commands.flushOutbox().catch(() => undefined);
          await commands.catchUp().catch(() => undefined);
          await this.ctx
            .get("nodeStorage", false)
            ?.flush()
            .catch(() => undefined);
        } else {
          await commands.flush().catch(() => undefined);
        }
      }
    }
  }

  async runResume(
    argv: readonly string[],
    io: CliIo = this.ctx.get("cliIo", false) ?? DEFAULT_CLI_IO,
    options?: { readonly signal?: AbortSignal; readonly warm?: boolean },
  ): Promise<number> {
    const preflight = parseResumePreflight(argv, io, { dataDir: this.ctx.commands.dataDir, warm: options?.warm === true });
    if (preflight.kind === "done") return preflight.code;
    const prepared = await consumeResumePreflight(preflight, this.resolver(), io);
    if (prepared.kind === "done") return prepared.code;
    return this.executePreparedResume(prepared, io, options);
  }

  async executePreparedCommand(
    prepared: Extract<PreparedCliCommand, { readonly kind: "execute" }>,
    io: CliIo = this.ctx.get("cliIo", false) ?? DEFAULT_CLI_IO,
    options?: { readonly signal?: AbortSignal; readonly warm?: boolean; readonly skipCatchUp?: boolean; readonly brokerPass?: ScopedPass },
  ): Promise<number> {
    const { flags, appName, cmdName, parsedArgs, pass, effectiveCity, expectedDid } = prepared;
    const brokerPass = options?.brokerPass;
    const activePass = pass ?? brokerPass;
    const restrictedSession = activePass !== undefined;
    const autoApprove = flags.yes && !restrictedSession;
    const warm = options?.warm === true;
    const commands = this.ctx.commands;
    const accountChanged = () => expectedDid !== undefined && (this.ctx.get("keys", false)?.did() ?? null) !== expectedDid;
    const rejectChange = () =>
      emitOutcome(
        {
          ok: false,
          error: {
            code: "conflict",
            field: "expectedDid",
            retryable: false,
            messageKey: "The active account changed.",
            nextStep: "Check the active account and repeat the action.",
          },
        },
        flags.json,
        io,
      );
    let didWrite = false;
    const { signal, cleanup: cleanupSignal } = createCommandSignal(options?.signal);
    const emit = createProgressEmitter(flags.json, io);
    try {
      if (warm && !options?.skipCatchUp) await commands.catchUp();
      if (accountChanged()) return rejectChange();
      const cmds = await commands.commandsOf(appName);
      if (!cmds) return emitOutcome(missingAppOutcome(appName), flags.json, io);
      const spec = cmds[cmdName];
      if (!spec) return emitOutcome(missingCommandOutcome(appName, cmdName), flags.json, io);

      if (brokerPass) {
        const { enforcePass } = await import("./pass.ts");
        const checked = await enforcePass(brokerPass, appName, cmdName, spec.effect, { store: this.ctx.get("store", false) });
        if (!checked.ok) return emitOutcome(checked, flags.json, io);
      }
      if (pass) {
        const { enforcePass } = await import("./pass.ts");
        const checked = await enforcePass(pass, appName, cmdName, spec.effect, { store: this.ctx.get("store", false) });
        if (!checked.ok) return emitOutcome(checked, flags.json, io);
      }

      const deviceOnly = this.ctx.get("cliTools", false)?.get(appName)?.deviceOnly;
      const sync =
        !deviceOnly && spec.effect === "read" && !commands.local
          ? await commands.settleReads({ signal, timeoutMs: flags.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS })
          : undefined;

      if (expectedDid !== undefined) {
        await commands.catchUp();
        if (accountChanged()) return rejectChange();
      }
      const descriptor = commandDescriptorOf(spec);
      if (descriptor.confirm && !autoApprove) {
        const nonInteractive = restrictedSession || flags.json || io.isTTY !== true;
        const prompt = buildConfirmPrompt(spec, parsedArgs);
        if (nonInteractive) {
          const approval = createApprovalToken(commands.dataDir, {
            app: appName,
            command: cmdName,
            args: normalizeForJson(parsedArgs) as Record<string, unknown>,
            ...(commands.targetCity ? { city: commands.targetCity } : effectiveCity ? { city: effectiveCity } : {}),
            local: commands.local,
            ...(activePass ? { passDigest: activePass.rawDigest } : {}),
            ...(flags.idempotencyKey !== undefined ? { idempotencyKey: flags.idempotencyKey } : {}),
            ...(prompt ? { prompt } : {}),
          });
          return emitOutcome(
            {
              ok: false,
              error: {
                code: "needs_approval",
                retryable: false,
                messageKey: "This action needs confirmation.",
                nextStep: `Run "pol resume ${approval.token}" to approve and execute ${appName}.${cmdName}.`,
              },
            },
            flags.json,
            io,
            { approval },
          );
        }
        const confirm = this.ctx.get("confirm", false);
        const allowed = confirm
          ? await confirm.confirm({
              plugin: appName,
              record: {
                by: this.ctx.get("city", false)?.now().me ?? "",
                at: Date.now(),
                type: `${appName}.${cmdName}`,
                key: cmdName,
                body: bodyCid(toDrislMap(parsedArgs)),
              },
              ...(prompt ? { prompt } : {}),
            })
          : false;
        if (!allowed) {
          return emitOutcome(
            {
              ok: false,
              error: {
                code: "forbidden",
                retryable: false,
                messageKey: "Action cancelled by user.",
                nextStep: `Re-run pol ${appName} ${cmdName} and confirm to proceed.`,
              },
            },
            flags.json,
            io,
          );
        }
        if (expectedDid !== undefined) {
          await commands.catchUp();
          if (accountChanged()) return rejectChange();
        }
      }

      let capturedApproval: CreatedApproval | undefined;
      const confirm = this.ctx.get("confirm", false);
      const restoreConfirm =
        confirm && (restrictedSession || ((flags.json || io.isTTY !== true) && !autoApprove))
          ? confirm.setHandler((req) => {
              capturedApproval = createApprovalToken(commands.dataDir, {
                app: appName,
                command: cmdName,
                args: normalizeForJson(parsedArgs) as Record<string, unknown>,
                ...(commands.targetCity ? { city: commands.targetCity } : effectiveCity ? { city: effectiveCity } : {}),
                local: commands.local,
                ...(activePass ? { passDigest: activePass.rawDigest } : {}),
                ...(flags.idempotencyKey !== undefined ? { idempotencyKey: flags.idempotencyKey } : {}),
                ...(req.prompt ? { prompt: req.prompt } : {}),
              });
              return false;
            })
          : confirm && autoApprove && warm
            ? confirm.setHandler(() => true)
            : undefined;

      try {
        didWrite = !deviceOnly && spec.effect === "write";
        let outcome = await spec.run(
          parsedArgs,
          commands.dispatchEnv(appName, {
            idempotencyKey: flags.idempotencyKey,
            signal,
            emit,
            ...(activePass ? { pass: activePass } : {}),
          }),
        );
        if (didWrite) outcome = await commands.settlePublication(outcome, signal);
        outcome = cliGuidance(outcome, appName, cmds);
        if (!outcome.ok && capturedApproval) {
          didWrite = false;
          return emitOutcome(
            {
              ok: false,
              error: {
                code: "needs_approval",
                retryable: false,
                messageKey: "This action needs confirmation.",
                nextStep: `Run "pol resume ${capturedApproval.token}" to approve and execute ${appName}.${cmdName}.`,
              },
            },
            flags.json,
            io,
            { approval: capturedApproval },
          );
        }
        if (flags.out !== undefined && outcome.ok) {
          outcome = writeOutcomeOutputFile(outcome, flags.out);
        }
        const shaping: ShapingOptions | undefined =
          flags.fields !== undefined || flags.maxItems !== undefined || flags.cursor !== undefined
            ? {
                ...(flags.fields !== undefined ? { fields: flags.fields } : {}),
                ...(flags.maxItems !== undefined ? { maxItems: flags.maxItems } : {}),
                ...(flags.cursor !== undefined ? { cursor: flags.cursor } : {}),
              }
            : undefined;
        return emitOutcome(outcome, flags.json, io, {
          ...(shaping ? { shaping } : {}),
          ...(sync ? { sync } : {}),
          ...(spec.effect === "read" && !shaping && spec.ret?.doc ? { returnDoc: spec.ret.doc } : {}),
        });
      } finally {
        restoreConfirm?.();
      }
    } finally {
      cleanupSignal();
      if (didWrite) {
        if (warm) {
          await commands.flushOutbox().catch(() => undefined);
          await commands.catchUp().catch(() => undefined);
          await this.ctx
            .get("nodeStorage", false)
            ?.flush()
            .catch(() => undefined);
        } else {
          await commands.flush().catch(() => undefined);
        }
      }
    }
  }

  async runCommand(
    argv: readonly string[],
    io: CliIo = this.ctx.get("cliIo", false) ?? DEFAULT_CLI_IO,
    options?: {
      readonly signal?: AbortSignal;
      readonly warm?: boolean;
      readonly skipCatchUp?: boolean;
      readonly brokerPass?: ScopedPass;
      readonly expectedDid?: string | null;
    },
  ): Promise<number> {
    const prepared = await prepareCliCommand(argv, this.resolver(), io, {
      dataDir: this.ctx.commands.dataDir,
      defaultLocal: this.ctx.commands.local,
      warm: options?.warm === true,
      ...(options?.brokerPass ? { brokerPass: options.brokerPass } : {}),
      ...(options?.expectedDid !== undefined ? { expectedDid: options.expectedDid } : {}),
    });
    if (prepared.kind === "done") return prepared.code;
    return this.executePreparedCommand(prepared, io, options);
  }
}

export default CliRunnerService;
