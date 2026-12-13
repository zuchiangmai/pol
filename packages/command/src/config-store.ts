import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_READ_TIMEOUT_MS, READ_TIMEOUT_HINT, readTimeoutValue } from "./flags.ts";
import { formatHumanData } from "./format.ts";
import { containsControlChar } from "./shaping.ts";
import { suggestClosest } from "./suggest.ts";

export const CONFIG_KEYS = ["city", "host", "local", "daemon", "readTimeoutMs"] as const;
export const CONFIG_SUBCOMMANDS = ["set", "get", "list", "unset"] as const;

export type CliConfigKey = (typeof CONFIG_KEYS)[number];

export interface CliConfig {
  readonly city?: string;
  readonly host?: string;
  readonly local?: boolean;
  readonly daemon?: boolean;
  readonly readTimeoutMs?: number;
}

export interface ConfigCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

const DEFAULT_IO: ConfigCliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

const CONFIG_FILE = "config.json";
export const TERMINAL_PREFS = "terminal.json";

const CONFIG_USAGE = `Usage:
  pol config set <${CONFIG_KEYS.join("|")}> <value> [--dir <path>] [--dry-run] [--json]
  pol config get <${CONFIG_KEYS.join("|")}> [--dir <path>] [--json]
  pol config list [--dir <path>] [--json]
  pol config unset <${CONFIG_KEYS.join("|")}> [--dir <path>] [--dry-run] [--json]

Read or update persistent user defaults in config.json (0600).`;

const CONFIG_SUB_USAGE: Readonly<Record<string, string>> = {
  set: `Usage: pol config set <${CONFIG_KEYS.join("|")}> <value> [--dir <path>] [--dry-run] [--json]

Persist a default CLI setting in config.json with 0600 permissions.
daemon true prefers a running process. Start it with pol daemon start.
readTimeoutMs ${READ_TIMEOUT_HINT}`,
  get: `Usage: pol config get <${CONFIG_KEYS.join("|")}> [--dir <path>] [--json]

Read a single CLI setting from config.json without modifying disk.`,
  list: `Usage: pol config list [--dir <path>] [--json]

List all persisted CLI settings from config.json without modifying disk.`,
  unset: `Usage: pol config unset <${CONFIG_KEYS.join("|")}> [--dir <path>] [--dry-run] [--json]

Remove a persisted CLI setting from config.json.`,
};

export class ConfigSecurityError extends Error {
  override name = "ConfigSecurityError";
}

export class ConfigValidationError extends Error {
  override name = "ConfigValidationError";
}

export function isCliConfigKey(value: string): value is CliConfigKey {
  return CONFIG_KEYS.some((key) => key === value);
}

export function nonEmptyEnv(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed !== undefined && trimmed !== "" ? trimmed : undefined;
}

export function parseEnvBoolean(raw: string | undefined): boolean | undefined {
  const trimmed = raw?.trim().toLowerCase();
  if (trimmed === undefined || trimmed === "") return undefined;
  if (trimmed === "1" || trimmed === "true" || trimmed === "yes") return true;
  if (trimmed === "0" || trimmed === "false" || trimmed === "no") return false;
  return undefined;
}

export function resolveConfigDataDir(rawDir?: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  if (rawDir !== undefined) {
    if (containsControlChar(rawDir)) {
      throw new ConfigValidationError("--dir contains invalid control characters.");
    }
    const trimmed = rawDir.trim();
    if (trimmed === "") {
      throw new ConfigValidationError("--dir requires a non-empty path.");
    }
    return resolve(trimmed);
  }
  const xdg = env.XDG_DATA_HOME?.trim();
  const base = xdg && xdg !== "" ? xdg : join(homedir(), ".local", "share");
  return resolve(join(base, "pol"));
}

function validateCityValue(raw: string): string {
  if (containsControlChar(raw)) {
    throw new ConfigValidationError("city contains invalid control characters.");
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new ConfigValidationError("city requires a non-empty DID or http(s) URL.");
  }
  if (trimmed.startsWith("did:")) {
    if (trimmed.length <= 4 || /\s/.test(trimmed)) {
      throw new ConfigValidationError(`city must be a valid DID or http(s) URL, got "${raw}".`);
    }
    return trimmed;
  }
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new ConfigValidationError(`city must be a valid DID or http(s) URL, got "${raw}".`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new ConfigValidationError(`city URL must use http or https, got "${parsed.protocol}".`);
    }
    return trimmed;
  }
  throw new ConfigValidationError(`city must be a DID (did:...) or http(s) URL, got "${raw}".`);
}

function validateHostValue(raw: string): string {
  if (containsControlChar(raw)) {
    throw new ConfigValidationError("host contains invalid control characters.");
  }
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ConfigValidationError(`host must be a valid http(s) URL, got "${raw}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigValidationError(`host must use http or https, got "${parsed.protocol}".`);
  }
  return trimmed;
}

function validateBooleanValue(key: "local" | "daemon", raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  if (lower === "true" || lower === "1" || lower === "yes") return true;
  if (lower === "false" || lower === "0" || lower === "no") return false;
  throw new ConfigValidationError(`${key} expects a boolean (true or false), got "${raw}".`);
}

function validateReadTimeout(raw: string | number, label = "readTimeoutMs"): number {
  const timeout = readTimeoutValue(raw);
  if (timeout === undefined) throw new ConfigValidationError(`${label} ${READ_TIMEOUT_HINT}`);
  return timeout;
}

export function resolveReadTimeoutMs(config: CliConfig, override?: number | string, warm = false): number {
  if (override !== undefined) return validateReadTimeout(override, "--read-timeout-ms");
  const env = warm ? undefined : nonEmptyEnv(process.env.POL_READ_TIMEOUT_MS);
  return env === undefined ? (config.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS) : validateReadTimeout(env, "POL_READ_TIMEOUT_MS");
}

function ensurePrivateDir(dir: string): void {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const created = lstatSync(dir);
    if (created.isSymbolicLink() || !created.isDirectory()) {
      throw new ConfigSecurityError("Refusing to use non-directory or symlink for CLI config storage.");
    }
    chmodSync(dir, 0o700);
  } else if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new ConfigSecurityError("Refusing to use non-directory or symlink for CLI config storage.");
  } else if ((st.mode & 0o777) !== 0o700) {
    chmodSync(dir, 0o700);
  }
}

type PreferenceFile = typeof CONFIG_FILE | typeof TERMINAL_PREFS;

function readPrivateConfigText(dataDir: string, file: PreferenceFile = CONFIG_FILE): string | undefined {
  const dirStat = lstatSync(dataDir, { throwIfNoEntry: false });
  if (!dirStat) return undefined;
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new ConfigSecurityError("Refusing to read CLI config from symlink or non-directory.");
  }
  const filePath = join(dataDir, file);
  const st = lstatSync(filePath, { throwIfNoEntry: false });
  if (!st) return undefined;
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new ConfigSecurityError(`Refusing to read symlink or non-regular ${file}.`);
  }
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const fd = openSync(filePath, constants.O_RDONLY | noFollow);
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) {
      throw new ConfigSecurityError(`Refusing to read symlink or non-regular ${file}.`);
    }
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

function writePrivateConfigText(dataDir: string, content: string, file: PreferenceFile = CONFIG_FILE): void {
  ensurePrivateDir(dataDir);
  const filePath = join(dataDir, file);
  const st = lstatSync(filePath, { throwIfNoEntry: false });
  if (st && (st.isSymbolicLink() || !st.isFile())) {
    throw new ConfigSecurityError(`Refusing to write symlink or non-regular ${file}.`);
  }
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const fd = openSync(filePath, constants.O_CREAT | constants.O_RDWR | constants.O_TRUNC | noFollow, 0o600);
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) {
      throw new ConfigSecurityError(`Refusing to write symlink or non-regular ${file}.`);
    }
    fchmodSync(fd, 0o600);
    writeFileSync(fd, content, "utf8");
  } finally {
    closeSync(fd);
  }
}

export const readTerminalConfigText = (dataDir: string) => readPrivateConfigText(dataDir, TERMINAL_PREFS);
export const writeTerminalConfigText = (dataDir: string, content: string) => writePrivateConfigText(dataDir, content, TERMINAL_PREFS);

/** Reads and validates persistent CLI settings from `config.json` in `dataDir`. */
export function readCliConfig(dataDir: string): CliConfig {
  const rawText = readPrivateConfigText(dataDir);
  if (rawText === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ConfigValidationError("Malformed JSON in config.json.");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigValidationError("config.json must contain a JSON object.");
  }
  const rec = parsed as Record<string, unknown>;
  let city: string | undefined;
  let host: string | undefined;
  let local: boolean | undefined;
  let daemon: boolean | undefined;
  let readTimeoutMs: number | undefined;

  if (rec.city !== undefined) {
    if (typeof rec.city !== "string") throw new ConfigValidationError('config.json field "city" must be a string.');
    city = validateCityValue(rec.city);
  }
  if (rec.host !== undefined) {
    if (typeof rec.host !== "string") throw new ConfigValidationError('config.json field "host" must be a string.');
    host = validateHostValue(rec.host);
  }
  if (rec.local !== undefined) {
    if (typeof rec.local !== "boolean") throw new ConfigValidationError('config.json field "local" must be a boolean.');
    local = rec.local;
  }
  if (rec.daemon !== undefined) {
    if (typeof rec.daemon !== "boolean") throw new ConfigValidationError('config.json field "daemon" must be a boolean.');
    daemon = rec.daemon;
  }
  if (rec.readTimeoutMs !== undefined) {
    if (typeof rec.readTimeoutMs !== "number") throw new ConfigValidationError('config.json field "readTimeoutMs" must be a number.');
    readTimeoutMs = validateReadTimeout(rec.readTimeoutMs);
  }

  return {
    ...(city !== undefined ? { city } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(local !== undefined ? { local } : {}),
    ...(daemon !== undefined ? { daemon } : {}),
    ...(readTimeoutMs !== undefined ? { readTimeoutMs } : {}),
  };
}

export function resolveCliDefaults(
  options: {
    readonly dir?: string | undefined;
    readonly city?: string | undefined;
    readonly local?: boolean | undefined;
    readonly readTimeoutMs?: number | string | undefined;
  } = {},
): { dir: string; config: CliConfig; city?: string; local: boolean; readTimeoutMs: number } {
  const dir = resolveConfigDataDir(options.dir);
  const config = readCliConfig(dir);
  const city = nonEmptyEnv(options.city) ?? nonEmptyEnv(process.env.POL_CITY) ?? config.city;
  const local = options.local ?? parseEnvBoolean(process.env.POL_LOCAL) ?? config.local ?? false;
  return {
    dir,
    config,
    ...(city !== undefined ? { city } : {}),
    local,
    readTimeoutMs: resolveReadTimeoutMs(config, options.readTimeoutMs),
  };
}

function serializeConfig(config: CliConfig): string {
  const ordered: Record<string, string | boolean | number> = {};
  if (config.city !== undefined) ordered.city = config.city;
  if (config.host !== undefined) ordered.host = config.host;
  if (config.local !== undefined) ordered.local = config.local;
  if (config.daemon !== undefined) ordered.daemon = config.daemon;
  if (config.readTimeoutMs !== undefined) ordered.readTimeoutMs = config.readTimeoutMs;
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

function parseCliConfigValue(key: CliConfigKey, rawValue: string): string | boolean | number {
  if (key === "city") return validateCityValue(rawValue);
  if (key === "host") return validateHostValue(rawValue);
  if (key === "readTimeoutMs") return validateReadTimeout(rawValue);
  return validateBooleanValue(key, rawValue);
}

export function configValueProblem(args: Record<string, unknown>): string | undefined {
  if (typeof args.key !== "string" || !isCliConfigKey(args.key)) return "Unknown config key.";
  const value = args.value;
  if (typeof value !== "string" && typeof value !== "boolean" && typeof value !== "number") return "Expected a string, boolean or integer.";
  try {
    parseCliConfigValue(args.key, String(value));
    return undefined;
  } catch (error) {
    if (error instanceof ConfigValidationError) return error.message;
    throw error;
  }
}

export function setCliConfigValue(dataDir: string, key: CliConfigKey, rawValue: string): string | boolean | number {
  const parsedValue = parseCliConfigValue(key, rawValue);
  const current = readCliConfig(dataDir);
  const next: CliConfig = {
    ...current,
    [key]: parsedValue,
  };
  writePrivateConfigText(dataDir, serializeConfig(next));
  return parsedValue;
}

/** Removes a single CLI configuration key from `config.json` (`0600`). */
export function unsetCliConfigValue(dataDir: string, key: CliConfigKey): boolean {
  const existingText = readPrivateConfigText(dataDir);
  if (existingText === undefined) return false;
  const current = readCliConfig(dataDir);
  const hadKey = Object.hasOwn(current, key);
  const next: CliConfig = {
    ...(key !== "city" && current.city !== undefined ? { city: current.city } : {}),
    ...(key !== "host" && current.host !== undefined ? { host: current.host } : {}),
    ...(key !== "local" && current.local !== undefined ? { local: current.local } : {}),
    ...(key !== "daemon" && current.daemon !== undefined ? { daemon: current.daemon } : {}),
    ...(key !== "readTimeoutMs" && current.readTimeoutMs !== undefined ? { readTimeoutMs: current.readTimeoutMs } : {}),
  };
  writePrivateConfigText(dataDir, serializeConfig(next));
  return hadKey;
}

function emitConfigError(
  code: "invalid" | "forbidden",
  messageKey: string,
  nextStep: string,
  jsonMode: boolean,
  io: ConfigCliIo,
  exitCode: number,
): number {
  if (jsonMode) {
    io.stdout(
      JSON.stringify({
        ok: false,
        error: {
          code,
          retryable: false,
          messageKey,
          nextStep,
        },
      }),
    );
  } else {
    io.stderr(`pol config: ${messageKey}`);
    if (nextStep !== "") io.stderr(`Next: ${nextStep}`);
  }
  return exitCode;
}

function invalidKeyNextStep(rawKey: string, sub: string): string {
  const suggestion = suggestClosest(rawKey, CONFIG_KEYS);
  const validList = `Supported keys: ${CONFIG_KEYS.join(", ")}.`;
  return suggestion ? `Did you mean "pol config ${sub} ${suggestion}"? ${validList}` : validList;
}

/** Executes the `pol config <set|get|list|unset>` subcommand. */
export function runConfigCli(argv: readonly string[], io: ConfigCliIo = DEFAULT_IO): number {
  const jsonHint = argv.includes("--json");

  let values: { dir?: string; json?: boolean; help?: boolean };
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        dir: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (err) {
    return emitConfigError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      'Run "pol config --help" for usage.',
      jsonHint,
      io,
      2,
    );
  }

  const jsonMode = values.json === true;
  const [sub, ...rest] = positionals;

  if (values.help === true) {
    if (!sub) {
      io.stdout(CONFIG_USAGE);
      return 0;
    }
    const subHelp = CONFIG_SUB_USAGE[sub];
    if (subHelp) {
      io.stdout(subHelp);
      return 0;
    }
    const suggestion = suggestClosest(sub, CONFIG_SUBCOMMANDS);
    const nextStep = suggestion
      ? `Did you mean "pol config ${suggestion}"? Run "pol config --help" for usage.`
      : 'Run "pol config --help" for usage.';
    return emitConfigError("invalid", `Unknown config subcommand "${sub}".`, nextStep, jsonMode, io, 2);
  }

  if (!sub) {
    if (jsonMode) {
      return emitConfigError("invalid", "Missing config subcommand.", 'Run "pol config --help" for usage.', true, io, 2);
    }
    io.stderr(CONFIG_USAGE);
    return 2;
  }

  if (sub !== "set" && sub !== "get" && sub !== "list" && sub !== "unset") {
    const suggestion = suggestClosest(sub, CONFIG_SUBCOMMANDS);
    const nextStep = suggestion
      ? `Did you mean "pol config ${suggestion}"? Run "pol config --help" for usage.`
      : 'Run "pol config --help" for usage.';
    return emitConfigError("invalid", `Unknown config subcommand "${sub}".`, nextStep, jsonMode, io, 2);
  }

  let dataDir: string;
  try {
    dataDir = resolveConfigDataDir(values.dir);
  } catch (err) {
    return emitConfigError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      "Pass a valid directory path to --dir.",
      jsonMode,
      io,
      2,
    );
  }

  try {
    if (sub === "list") {
      if (rest.length > 0) {
        return emitConfigError(
          "invalid",
          `Unexpected argument "${rest[0] ?? ""}".`,
          'Run "pol config list --help" for usage.',
          jsonMode,
          io,
          2,
        );
      }
      const cfg = readCliConfig(dataDir);
      if (jsonMode) {
        io.stdout(JSON.stringify({ ok: true, data: cfg }));
      } else {
        io.stdout(formatHumanData(cfg));
      }
      return 0;
    }

    if (sub === "get") {
      const [rawKey, extra] = rest;
      if (!rawKey) {
        return emitConfigError("invalid", "Missing config key.", `Run "pol config get <${CONFIG_KEYS.join("|")}>".`, jsonMode, io, 2);
      }
      if (extra !== undefined) {
        return emitConfigError("invalid", `Unexpected argument "${extra}".`, 'Run "pol config get --help" for usage.', jsonMode, io, 2);
      }
      if (!isCliConfigKey(rawKey)) {
        return emitConfigError("invalid", `Unknown config key "${rawKey}".`, invalidKeyNextStep(rawKey, "get"), jsonMode, io, 2);
      }
      const cfg = readCliConfig(dataDir);
      const val = cfg[rawKey];
      if (jsonMode) {
        io.stdout(JSON.stringify({ ok: true, data: { key: rawKey, value: val ?? null } }));
      } else {
        io.stdout(val !== undefined ? String(val) : "(unset)");
      }
      return 0;
    }

    if (sub === "unset") {
      const [rawKey, extra] = rest;
      if (!rawKey) {
        return emitConfigError("invalid", "Missing config key.", `Run "pol config unset <${CONFIG_KEYS.join("|")}>".`, jsonMode, io, 2);
      }
      if (extra !== undefined) {
        return emitConfigError("invalid", `Unexpected argument "${extra}".`, 'Run "pol config unset --help" for usage.', jsonMode, io, 2);
      }
      if (!isCliConfigKey(rawKey)) {
        return emitConfigError("invalid", `Unknown config key "${rawKey}".`, invalidKeyNextStep(rawKey, "unset"), jsonMode, io, 2);
      }
      unsetCliConfigValue(dataDir, rawKey);
      if (jsonMode) {
        io.stdout(JSON.stringify({ ok: true, data: { key: rawKey, unset: true } }));
      } else {
        io.stdout(formatHumanData({ unset: rawKey }));
      }
      return 0;
    }

    const [rawKey, rawValue, extra] = rest;
    if (!rawKey) {
      return emitConfigError(
        "invalid",
        "Missing config key and value.",
        `Run "pol config set <${CONFIG_KEYS.join("|")}> <value>".`,
        jsonMode,
        io,
        2,
      );
    }
    if (!isCliConfigKey(rawKey)) {
      return emitConfigError("invalid", `Unknown config key "${rawKey}".`, invalidKeyNextStep(rawKey, "set"), jsonMode, io, 2);
    }
    if (rawValue === undefined) {
      return emitConfigError("invalid", `Missing value for "${rawKey}".`, `Run "pol config set ${rawKey} <value>".`, jsonMode, io, 2);
    }
    if (extra !== undefined) {
      return emitConfigError("invalid", `Unexpected argument "${extra}".`, 'Run "pol config set --help" for usage.', jsonMode, io, 2);
    }
    const saved = setCliConfigValue(dataDir, rawKey, rawValue);
    if (jsonMode) {
      io.stdout(JSON.stringify({ ok: true, data: { key: rawKey, value: saved } }));
    } else {
      io.stdout(formatHumanData({ [rawKey]: saved }));
    }
    return 0;
  } catch (err) {
    if (err instanceof ConfigSecurityError) {
      return emitConfigError("forbidden", err.message, "Remove any symlinks in the CLI data directory and retry.", jsonMode, io, 1);
    }
    if (err instanceof ConfigValidationError) {
      return emitConfigError("invalid", err.message, 'Run "pol config --help" for valid keys and value types.', jsonMode, io, 2);
    }
    return emitConfigError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      'Run "pol config --help" for usage.',
      jsonMode,
      io,
      1,
    );
  }
}
