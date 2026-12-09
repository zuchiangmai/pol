import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { CommandProgressEvent } from "@pol/app-kit";
import {
  APP_CATALOG,
  type AppCatalogMeta,
  type AppSchemaEntry,
  findAppMeta,
  loadAllAppSchemas,
  loadAppSchema,
} from "@pol/bundle-cli/catalog";
import {
  assertNoControlChars,
  CliUsageError,
  coerceJsonInput,
  extractGlobalFlags,
  parseCommandFlags,
  suggestClosest,
} from "@pol/command/args";
import { type CliConfig, ConfigSecurityError, nonEmptyEnv, parseEnvBoolean, readCliConfig } from "@pol/command/config-store";
import {
  formatAppHelp,
  formatAppList,
  formatCommandHelp,
  formatDryRunHuman,
  formatHumanData,
  formatHumanError,
  formatMainHelp,
} from "@pol/command/format";
import { normalizeForJson, stringifyJson } from "@pol/command/json-codec";
import type { ScopedPass } from "@pol/command/pass";
import { type CreatedApproval, consumeApprovalToken, createApprovalToken } from "@pol/command/resume";
import { type ShapingMeta, type ShapingOptions, shapeOutputData } from "@pol/command/shaping";
import type { ActionErrorCode, ActionOutcome, CommandSpec, Prompt } from "@pol/contract/outcome";
import { commandDescriptorOf, commandToolsJsonSchema } from "@pol/contract/outcome";
import { bodyCid, Cid, type Value, type ValueMap, valueProblem } from "@pol/zu";
import {
  type CommandRuntime,
  defaultDataDir,
  hasMarketplaceStateOnDisk,
  loadInstalledAppSchema,
  missingAppOutcome,
  missingCommandOutcome,
  startCommandRuntime,
} from "./runtime.ts";

export interface CliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly readStdin?: () => string;
  readonly isTTY?: boolean;
  readonly stdoutIsTTY?: boolean;
}

const DEFAULT_IO: CliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
  readStdin: () => readFileSync(0, "utf8"),
  isTTY: Boolean(process.stdin.isTTY && process.stderr.isTTY),
  stdoutIsTTY: Boolean(process.stdout.isTTY),
};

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

const RESUME_USAGE = `Usage: pol resume <token> [--dir <path>] [--city <did-or-url>] [--local] [--pass <token-or-file>] [--json]

Approve and execute a command that returned a needs_approval token.`;

function defaultReadInput(raw: string, io: CliIo): Record<string, unknown> {
  const text = raw === "-" ? (io.readStdin ? io.readStdin() : readFileSync(0, "utf8")) : raw;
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

const TOP_LEVEL_CANDIDATES: readonly string[] = [
  ...APP_CATALOG.map((entry) => entry.app),
  "config",
  "resume",
  "mcp",
  "svc",
  "host",
  "daemon",
  "completion",
];

function unknownAppNextStep(appName: string, cmdName?: string): string {
  const suggestion = suggestClosest(appName, TOP_LEVEL_CANDIDATES);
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
): { readonly ok: true; readonly config: CliConfig } | { readonly ok: false; readonly code: number } {
  try {
    return { ok: true, config: readCliConfig(dataDir) };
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

async function loadSchemasForDir(flags: { readonly dir?: string; readonly city?: string }): Promise<readonly AppSchemaEntry[]> {
  const dataDir = resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
  if (!hasMarketplaceStateOnDisk(dataDir)) {
    return loadAllAppSchemas();
  }
  const runtime = await startCommandRuntime({
    profile: "cli",
    dir: dataDir,
    ...(flags.city !== undefined && flags.city.trim() !== "" ? { city: flags.city.trim() } : {}),
    local: true,
    confirmPolicy: "deny",
  });
  try {
    return await runtime.schemas();
  } finally {
    await runtime.dispose({ flush: false });
  }
}

function formatTruncationNote(meta: ShapingMeta | undefined): string | undefined {
  if (!meta?.truncated || !meta.truncatedArrays) return undefined;
  const parts = Object.entries(meta.truncatedArrays).map(([key, info]) => `${key}: ${info.shown}/${info.total}`);
  return parts.length > 0 ? `(truncated ${parts.join(", ")})` : undefined;
}

function emitOutcome(
  outcome: ActionOutcome<unknown>,
  jsonMode: boolean,
  io: CliIo,
  extra?: { readonly dryRun?: boolean; readonly approval?: CreatedApproval; readonly shaping?: ShapingOptions },
): number {
  let effectiveOutcome = outcome;
  let meta: ShapingMeta | undefined;
  if (outcome.ok && extra?.shaping && (extra.shaping.fields !== undefined || extra.shaping.maxItems !== undefined)) {
    const shaped = shapeOutputData(outcome.data, extra.shaping);
    effectiveOutcome = { ok: true, data: shaped.data };
    meta = shaped.meta;
  }
  const payload =
    extra?.dryRun || extra?.approval || meta
      ? {
          ...effectiveOutcome,
          ...(extra?.dryRun ? { dryRun: true } : {}),
          ...(extra?.approval ? { approval: extra.approval } : {}),
          ...(meta ? { meta } : {}),
        }
      : effectiveOutcome;
  if (jsonMode) {
    io.stdout(stringifyJson(payload));
    return effectiveOutcome.ok ? 0 : 1;
  }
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
      const rendered = formatHumanData(effectiveOutcome.data, { truncate: shouldTruncateHumanOutput(io) });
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

export async function runSchemaCli(argv: readonly string[], io: CliIo = DEFAULT_IO): Promise<number> {
  let flags: ReturnType<typeof extractGlobalFlags>;
  try {
    flags = extractGlobalFlags(argv);
  } catch (err) {
    return emitUsageError(err instanceof Error ? err.message : String(err), 'Run "pol --help" for usage.', argv.includes("--json"), io);
  }
  const appName = flags.rest[0];
  if (!appName) {
    const apps = await loadSchemasForDir(flags);
    io.stdout(
      stringifyJson({
        apps: apps.map((entry) => ({
          app: entry.app,
          title: entry.title,
          summary: entry.summary,
          commands: entry.commands,
          tools: entry.tools,
        })),
      }),
    );
    return 0;
  }
  const entry = (await loadAppSchema(appName)) ?? (await loadInstalledAppSchema(appName, flags));
  if (!entry) {
    const outcome = missingAppOutcome(appName);
    const dataDir = resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
    const candidates = hasMarketplaceStateOnDisk(dataDir)
      ? (await loadSchemasForDir(flags)).map((item) => item.app)
      : APP_CATALOG.map((item) => item.app);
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
  io.stdout(
    stringifyJson({
      app: entry.app,
      title: entry.title,
      summary: entry.summary,
      commands: entry.commands,
      tools: entry.tools,
    }),
  );
  return 0;
}

export async function runResumeCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
  options?: { readonly warmRuntime?: CommandRuntime; readonly signal?: AbortSignal },
): Promise<number> {
  let flags: ReturnType<typeof extractGlobalFlags>;
  try {
    flags = extractGlobalFlags(argv);
  } catch (err) {
    return emitUsageError(
      err instanceof Error ? err.message : String(err),
      'Run "pol resume --help" for usage.',
      argv.includes("--json"),
      io,
    );
  }
  if (flags.help) {
    io.stdout(RESUME_USAGE);
    return 0;
  }
  const [token, extraToken] = flags.rest;
  if (!token) {
    return emitUsageError(
      "Usage: pol resume <token> [--dir <path>] [--json]",
      "Pass the approval token returned by a needs_approval command.",
      flags.json,
      io,
    );
  }
  if (extraToken !== undefined) {
    return emitUsageError(`unexpected argument "${extraToken}"`, 'Run "pol resume --help" for usage.', flags.json, io);
  }

  const dataDir = resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
  const loadedCfg = loadSavedConfigOrOutcome(dataDir, flags.json, io);
  if (!loadedCfg.ok) return loadedCfg.code;
  const savedConfig = loadedCfg.config;
  const flagCity = flags.city !== undefined && flags.city.trim() !== "" ? flags.city.trim() : undefined;
  const effectiveCity = flagCity ?? nonEmptyEnv(process.env.POL_CITY) ?? savedConfig.city;
  const effectiveLocal = flags.localSet ? flags.local : (parseEnvBoolean(process.env.POL_LOCAL) ?? savedConfig.local ?? false);

  const warmRuntime = options?.warmRuntime;
  if (!warmRuntime) {
    const { stripDaemonFlag, tryResumeViaDaemon } = await import("./daemon.ts");
    const remoteResult = await tryResumeViaDaemon({
      dataDir,
      argv: stripDaemonFlag(argv),
      ...(effectiveLocal ? { local: true } : {}),
      ...(effectiveCity !== undefined ? { city: effectiveCity } : {}),
    });
    if (remoteResult) {
      for (const line of remoteResult.stdout) io.stdout(line);
      for (const line of remoteResult.stderr) io.stderr(line);
      return remoteResult.code;
    }
  }

  const consumed = consumeApprovalToken(dataDir, token);
  if (!consumed.ok) {
    return emitOutcome(consumed, flags.json, io);
  }
  const pending = consumed.data;

  let pass: ScopedPass | undefined;
  if (flags.pass !== undefined) {
    const { enforcePass, formatPassError, parsePass } = await import("@pol/command/pass");
    try {
      pass = parsePass(flags.pass);
    } catch (err) {
      return emitOutcome(
        {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: formatPassError(err),
            nextStep: "Provide a valid cap/grant pass token or file.",
          },
        },
        flags.json,
        io,
      );
    }
    if (pending.passDigest === undefined || pass.rawDigest === pending.passDigest) {
      const staticDescriptor = (await loadAppSchema(pending.app))?.commands[pending.command];
      const precheck = await enforcePass(pass, pending.app, pending.command, staticDescriptor?.effect);
      if (!precheck.ok) return emitOutcome(precheck, flags.json, io);
    }
  }
  if (pending.passDigest !== undefined && (!pass || pass.rawDigest !== pending.passDigest)) {
    return emitOutcome(
      {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: "Approval token requires the matching --pass credential.",
          nextStep: "Pass the same --pass credential used when creating this approval token.",
        },
      },
      flags.json,
      io,
    );
  }

  const runtime =
    warmRuntime ??
    (await startCommandRuntime({
      profile: "cli",
      dir: dataDir,
      ...(pending.city !== undefined ? { city: pending.city } : effectiveCity !== undefined ? { city: effectiveCity } : {}),
      local: pending.local || effectiveLocal,
      target: pending.app,
      confirmPolicy: "approve",
    }));
  let didWrite = false;
  const { signal, cleanup: cleanupSignal } = createCommandSignal(options?.signal);
  const emit = createProgressEmitter(flags.json, io);
  try {
    if (warmRuntime) await runtime.catchUp();
    const cmds = await runtime.commandsOf(pending.app);
    if (!cmds) return emitOutcome(missingAppOutcome(pending.app), flags.json, io);
    const spec = cmds[pending.command];
    if (!spec) return emitOutcome(missingCommandOutcome(pending.app, pending.command), flags.json, io);
    if (pass) {
      const { enforcePass } = await import("@pol/command/pass");
      const checked = await enforcePass(pass, pending.app, pending.command, spec.effect, { store: runtime.app.ctx.get("store") });
      if (!checked.ok) return emitOutcome(checked, flags.json, io);
    }
    if (spec.effect === "read" && !runtime.local) {
      await runtime.settleReads({ signal });
    }
    const confirm = runtime.app.ctx.get("confirm");
    const restoreConfirm = confirm && warmRuntime ? confirm.setHandler(() => true) : undefined;
    try {
      const resumedArgs = coerceJsonInput(pending.args, spec.args);
      didWrite = spec.effect === "write";
      let outcome = await spec.run(
        resumedArgs,
        runtime.dispatchEnv(pending.app, {
          idempotencyKey: flags.idempotencyKey ?? pending.idempotencyKey,
          signal,
          emit,
        }),
      );
      if (flags.out !== undefined && outcome.ok) {
        outcome = writeOutcomeOutputFile(outcome, flags.out);
      }
      const shaping: ShapingOptions | undefined =
        flags.fields !== undefined || flags.maxItems !== undefined
          ? {
              ...(flags.fields !== undefined ? { fields: flags.fields } : {}),
              ...(flags.maxItems !== undefined ? { maxItems: flags.maxItems } : {}),
            }
          : undefined;
      return emitOutcome(outcome, flags.json, io, shaping ? { shaping } : undefined);
    } finally {
      restoreConfirm?.();
    }
  } finally {
    cleanupSignal();
    if (warmRuntime) {
      if (didWrite) {
        await warmRuntime.flushOutbox().catch(() => undefined);
        await warmRuntime.catchUp().catch(() => undefined);
        await warmRuntime.app.ctx
          .get("nodeStorage")
          ?.flush()
          .catch(() => undefined);
      }
    } else {
      await runtime.dispose({ flush: didWrite });
    }
  }
}

export async function runCommandCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
  options?: { readonly warmRuntime?: CommandRuntime; readonly signal?: AbortSignal },
): Promise<number> {
  let flags: ReturnType<typeof extractGlobalFlags>;
  try {
    flags = extractGlobalFlags(argv);
  } catch (err) {
    return emitUsageError(err instanceof Error ? err.message : String(err), 'Run "pol --help" for usage.', argv.includes("--json"), io);
  }

  if (flags.schema) {
    return runSchemaCli(argv, io);
  }

  const [appName, cmdName, ...cmdTokens] = flags.rest;

  try {
    if (appName !== undefined) assertNoControlChars("app name", appName);
    if (cmdName !== undefined) assertNoControlChars("command name", cmdName);
  } catch (err) {
    return emitUsageError(err instanceof Error ? err.message : String(err), 'Run "pol --list" to see valid app names.', flags.json, io);
  }

  if (flags.list && !appName) {
    const dataDir = resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
    let catalog: readonly AppCatalogMeta[] = APP_CATALOG;
    if (hasMarketplaceStateOnDisk(dataDir)) {
      const schemas = await loadSchemasForDir(flags);
      catalog = schemas.map((entry) => ({
        app: entry.app,
        group: entry.group,
        title: entry.title,
        summary: entry.summary,
      }));
    }
    io.stdout(formatAppList(catalog, flags.json));
    return 0;
  }

  if (flags.help) {
    if (!appName) {
      io.stdout(formatMainHelp(APP_CATALOG));
      return 0;
    }
    const schemaEntry = (await loadAppSchema(appName)) ?? (await loadInstalledAppSchema(appName, flags));
    if (!schemaEntry) {
      return emitUsageError(`unknown app "${appName}".`, unknownAppNextStep(appName, cmdName), flags.json, io, "not_found");
    }
    if (!cmdName) {
      io.stdout(formatAppHelp(schemaEntry));
      return 0;
    }
    const descriptor = schemaEntry.commands[cmdName];
    if (!descriptor) {
      return emitUsageError(
        `unknown command "${appName} ${cmdName}".`,
        unknownCommandNextStep(appName, cmdName, Object.keys(schemaEntry.commands)),
        flags.json,
        io,
        "not_found",
      );
    }
    io.stdout(formatCommandHelp(schemaEntry, cmdName, descriptor));
    return 0;
  }

  if (!appName) {
    return emitUsageError("missing app and command.", 'Run "pol --help" for usage.', flags.json, io);
  }

  if (!cmdName) {
    if (!findAppMeta(appName) && !(await loadInstalledAppSchema(appName, flags))) {
      return emitUsageError(`unknown app "${appName}".`, unknownAppNextStep(appName), flags.json, io, "not_found");
    }
    return emitUsageError(`missing command for "${appName}".`, `Run "pol ${appName} --help" to list available commands.`, flags.json, io);
  }

  const schemaEntry = (await loadAppSchema(appName)) ?? (await loadInstalledAppSchema(appName, flags));
  if (!schemaEntry) {
    return emitUsageError(`unknown app "${appName}".`, unknownAppNextStep(appName, cmdName), flags.json, io, "not_found");
  }
  const staticDescriptor = schemaEntry.commands[cmdName];
  if (!staticDescriptor) {
    return emitUsageError(
      `unknown command "${appName} ${cmdName}".`,
      unknownCommandNextStep(appName, cmdName, Object.keys(schemaEntry.commands)),
      flags.json,
      io,
      "not_found",
    );
  }

  let pass: ScopedPass | undefined;
  if (flags.pass !== undefined) {
    const { formatPassError, parsePass } = await import("@pol/command/pass");
    try {
      pass = parsePass(flags.pass);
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
        flags.json,
        io,
      );
    }
  }

  let baseInput: Record<string, unknown> | undefined;
  if (flags.input !== undefined) {
    try {
      baseInput = defaultReadInput(flags.input, io);
    } catch (err) {
      return emitUsageError(err instanceof Error ? err.message : String(err), "Pass a valid JSON object to --input.", flags.json, io);
    }
  }

  let parsedArgs: Record<string, unknown>;
  try {
    parsedArgs = parseCommandFlags(cmdTokens, staticDescriptor.args, baseInput);
  } catch (err) {
    return emitUsageError(
      err instanceof Error ? err.message : String(err),
      `Run "pol ${appName} ${cmdName} --help" to inspect valid options.`,
      flags.json,
      io,
    );
  }

  const warmRuntime = options?.warmRuntime;
  const dataDir = warmRuntime?.dataDir ?? resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
  const loadedCfg = loadSavedConfigOrOutcome(dataDir, flags.json, io);
  if (!loadedCfg.ok) return loadedCfg.code;
  const savedConfig = loadedCfg.config;

  const flagCity = flags.city !== undefined && flags.city.trim() !== "" ? flags.city.trim() : undefined;
  const effectiveCity = flagCity ?? nonEmptyEnv(process.env.POL_CITY) ?? savedConfig.city;
  const effectiveLocal = flags.localSet
    ? flags.local
    : (parseEnvBoolean(process.env.POL_LOCAL) ?? savedConfig.local ?? (warmRuntime ? warmRuntime.local : false));
  const effectiveDaemon = flags.daemonSet ? flags.daemon : (parseEnvBoolean(process.env.POL_DAEMON) ?? savedConfig.daemon ?? false);

  parsedArgs = applyLocalDefaults(appName, cmdName, parsedArgs, effectiveLocal);

  const vp = valueProblem(staticDescriptor.args, toDrislCandidate(parsedArgs), "input");
  if (vp !== undefined) {
    if (flags.dryRun) {
      return emitOutcome(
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
      );
    }
    return emitUsageError(
      `Invalid arguments: ${vp}`,
      `Run "pol ${appName} ${cmdName} --help" to inspect required options.`,
      flags.json,
      io,
    );
  }

  if (flags.dryRun) {
    if (pass) {
      const { enforcePass } = await import("@pol/command/pass");
      const checked = await enforcePass(pass, appName, cmdName, staticDescriptor.effect);
      if (!checked.ok) return emitOutcome(checked, flags.json, io);
    }

    const tool = commandToolsJsonSchema(appName, { [cmdName]: staticDescriptor })[0];
    return emitOutcome(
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
    );
  }

  if (pass) {
    const { enforcePass } = await import("@pol/command/pass");
    const precheck = await enforcePass(pass, appName, cmdName, staticDescriptor.effect);
    if (!precheck.ok) return emitOutcome(precheck, flags.json, io);
  }

  if (flags.out !== undefined) {
    const precheckErr = precheckOutputFile(flags.out);
    if (precheckErr) {
      return emitOutcome(precheckErr, flags.json, io);
    }
  }

  const nonInteractive = flags.json || flags.yes || io.isTTY !== true;
  if (!warmRuntime && effectiveDaemon && nonInteractive) {
    const { stripDaemonFlag, tryExecViaDaemon } = await import("./daemon.ts");
    const remoteResult = await tryExecViaDaemon({
      dataDir,
      argv: stripDaemonFlag(argv),
      local: effectiveLocal,
      ...(effectiveCity !== undefined ? { city: effectiveCity } : {}),
      ...(flags.input === "-" && baseInput !== undefined ? { stdin: stringifyJson(baseInput) } : {}),
    });
    if (remoteResult) {
      for (const line of remoteResult.stdout) io.stdout(line);
      for (const line of remoteResult.stderr) io.stderr(line);
      return remoteResult.code;
    }
  }

  const runtime =
    warmRuntime ??
    (await startCommandRuntime({
      profile: "cli",
      ...(flags.dir !== undefined ? { dir: flags.dir } : {}),
      ...(effectiveCity !== undefined ? { city: effectiveCity } : {}),
      local: effectiveLocal,
      target: appName,
      confirmPolicy: flags.yes ? "approve" : flags.json || io.isTTY !== true ? "deny" : "prompt",
    }));

  let didWrite = false;
  const { signal, cleanup: cleanupSignal } = createCommandSignal(options?.signal);
  const emit = createProgressEmitter(flags.json, io);
  try {
    if (warmRuntime) await runtime.catchUp();
    const cmds = await runtime.commandsOf(appName);
    if (!cmds) return emitOutcome(missingAppOutcome(appName), flags.json, io);
    const spec = cmds[cmdName];
    if (!spec) return emitOutcome(missingCommandOutcome(appName, cmdName), flags.json, io);

    if (pass) {
      const { enforcePass } = await import("@pol/command/pass");
      const checked = await enforcePass(pass, appName, cmdName, spec.effect, { store: runtime.app.ctx.get("store") });
      if (!checked.ok) return emitOutcome(checked, flags.json, io);
    }

    if (spec.effect === "read" && !runtime.local) {
      await runtime.settleReads({ signal });
    }

    const descriptor = commandDescriptorOf(spec);
    if (descriptor.confirm && !flags.yes) {
      const nonInteractive = flags.json || io.isTTY !== true;
      const prompt = buildConfirmPrompt(spec, parsedArgs);
      if (nonInteractive) {
        const approval = createApprovalToken(runtime.dataDir, {
          app: appName,
          command: cmdName,
          args: normalizeForJson(parsedArgs) as Record<string, unknown>,
          ...(effectiveCity !== undefined ? { city: effectiveCity } : runtime.cityDid !== "" ? { city: runtime.cityDid } : {}),
          local: runtime.local,
          ...(pass ? { passDigest: pass.rawDigest } : {}),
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
      const confirm = runtime.app.ctx.get("confirm");
      const allowed = confirm
        ? await confirm.confirm({
            plugin: appName,
            record: {
              by: runtime.app.ctx.get("city")?.now().me ?? "",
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
              nextStep: `Re-run ${appName}.${cmdName} and confirm to proceed.`,
            },
          },
          flags.json,
          io,
        );
      }
    }

    let capturedApproval: CreatedApproval | undefined;
    const confirm = runtime.app.ctx.get("confirm");
    const restoreConfirm =
      confirm && (flags.json || io.isTTY !== true) && !flags.yes
        ? confirm.setHandler((req) => {
            capturedApproval = createApprovalToken(runtime.dataDir, {
              app: appName,
              command: cmdName,
              args: normalizeForJson(parsedArgs) as Record<string, unknown>,
              ...(effectiveCity !== undefined ? { city: effectiveCity } : runtime.cityDid !== "" ? { city: runtime.cityDid } : {}),
              local: runtime.local,
              ...(pass ? { passDigest: pass.rawDigest } : {}),
              ...(flags.idempotencyKey !== undefined ? { idempotencyKey: flags.idempotencyKey } : {}),
              ...(req.prompt ? { prompt: req.prompt } : {}),
            });
            return false;
          })
        : confirm && flags.yes && warmRuntime
          ? confirm.setHandler(() => true)
          : undefined;

    try {
      didWrite = spec.effect === "write";
      let outcome = await spec.run(
        parsedArgs,
        runtime.dispatchEnv(appName, {
          idempotencyKey: flags.idempotencyKey,
          signal,
          emit,
        }),
      );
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
        flags.fields !== undefined || flags.maxItems !== undefined
          ? {
              ...(flags.fields !== undefined ? { fields: flags.fields } : {}),
              ...(flags.maxItems !== undefined ? { maxItems: flags.maxItems } : {}),
            }
          : undefined;
      return emitOutcome(outcome, flags.json, io, shaping ? { shaping } : undefined);
    } finally {
      restoreConfirm?.();
    }
  } finally {
    cleanupSignal();
    if (warmRuntime) {
      if (didWrite) {
        await warmRuntime.flushOutbox().catch(() => undefined);
        await warmRuntime.catchUp().catch(() => undefined);
        await warmRuntime.app.ctx
          .get("nodeStorage")
          ?.flush()
          .catch(() => undefined);
      }
    } else {
      await runtime.dispose({ flush: didWrite });
    }
  }
}
