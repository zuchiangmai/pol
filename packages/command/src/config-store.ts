import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import type { ResolvedCityInfo } from "./disk-discovery.ts";
import { DEFAULT_READ_TIMEOUT_MS, READ_TIMEOUT_HINT, readTimeoutValue } from "./flags.ts";
import { formatHumanData } from "./format.ts";
import { containsControlChar } from "./shaping.ts";
import { suggestClosest } from "./suggest.ts";

export const CONFIG_KEYS = ["city", "host", "local", "daemon", "readTimeoutMs"] as const;
export const CONFIG_SUBCOMMANDS = ["set", "get", "list", "unset"] as const;

export type ConfigScope = "device" | "account";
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
  pol config set <${CONFIG_KEYS.join("|")}> <value> [--scope device|account] [--dir <path>] [--dry-run] [--json]
  pol config get <${CONFIG_KEYS.join("|")}> [--scope device|account] [--dir <path>] [--json]
  pol config list [--scope device|account] [--dir <path>] [--json]
  pol config unset <${CONFIG_KEYS.join("|")}> [--scope device|account] [--dir <path>] [--dry-run] [--json]

Account settings override device defaults. Sign in to use --scope account.
Reads show the combined defaults unless a scope is specified. Writes default to this device.
Read or update persistent user defaults in config.json (0600).`;

const CONFIG_SUB_USAGE: Readonly<Record<string, string>> = {
  set: `Usage: pol config set <${CONFIG_KEYS.join("|")}> <value> [--scope device|account] [--dir <path>] [--dry-run] [--json]

Persist a default CLI setting in config.json with 0600 permissions.
daemon true prefers a running process. Start it with pol daemon start.
readTimeoutMs ${READ_TIMEOUT_HINT}`,
  get: `Usage: pol config get <${CONFIG_KEYS.join("|")}> [--scope device|account] [--dir <path>] [--json]

Read a single CLI setting from config.json without modifying disk.`,
  list: `Usage: pol config list [--scope device|account] [--dir <path>] [--json]

List all persisted CLI settings from config.json without modifying disk.`,
  unset: `Usage: pol config unset <${CONFIG_KEYS.join("|")}> [--scope device|account] [--dir <path>] [--dry-run] [--json]

Remove a persisted CLI setting from config.json.`,
};

export class ConfigSecurityError extends Error {
  override name = "ConfigSecurityError";
}

export class ConfigValidationError extends Error {
  override name = "ConfigValidationError";
}

export class ConfigAccountChanged extends ConfigValidationError {}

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
    if (parsed.username || parsed.password) throw new ConfigValidationError("Enter a city URL without credentials.");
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
  if (parsed.username || parsed.password) throw new ConfigValidationError("Enter a host URL without credentials.");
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

type PreferenceFile = typeof CONFIG_FILE | typeof TERMINAL_PREFS | `cli-city-${string}.json`;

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
  const pending = join(dataDir, `.${file}.${randomUUID()}.tmp`);
  const fd = openSync(pending, constants.O_CREAT | constants.O_WRONLY | constants.O_EXCL | noFollow, 0o600);
  try {
    try {
      fchmodSync(fd, 0o600);
      writeFileSync(fd, content, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(pending, filePath);
  } catch (error) {
    unlinkSync(pending);
    throw error;
  }
}

export const readTerminalConfigText = (dataDir: string) => readPrivateConfigText(dataDir, TERMINAL_PREFS);
export const writeTerminalConfigText = (dataDir: string, content: string) => writePrivateConfigText(dataDir, content, TERMINAL_PREFS);

interface ConfigFile {
  readonly device: CliConfig;
  readonly accounts: Map<string, CliConfig>;
}

function decodeCborText(bytes: Uint8Array): string | undefined {
  if (bytes.length === 0) return undefined;
  const head = bytes[0] ?? 0;
  if ((head & 0xe0) !== 0x60) return undefined;
  const info = head & 0x1f;
  let offset = 1;
  let len = info;
  if (info === 24) {
    if (bytes.length < 2) return undefined;
    len = bytes[1] ?? 0;
    offset = 2;
  } else if (info === 25) {
    if (bytes.length < 3) return undefined;
    len = ((bytes[1] ?? 0) << 8) | (bytes[2] ?? 0);
    offset = 3;
  } else if (info > 25) {
    return undefined;
  }
  if (offset + len !== bytes.length) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(offset, offset + len));
  } catch {
    return undefined;
  }
}

export function readActiveDid(dir: string): string | undefined {
  const file = join(dir, "keys-pol-keys.sqlite");
  const st = lstatSync(file, { throwIfNoEntry: false });
  let did: string | undefined;
  if (st) {
    if (!st.isFile() || st.isSymbolicLink()) throw new ConfigSecurityError("Can’t read the account from this directory.");
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const raw = db.prepare("SELECT v FROM kv WHERE k = 'current'").get()?.v;
      if (raw instanceof Uint8Array) {
        const current = decodeCborText(raw);
        if (typeof current === "string" && current) did = current;
      }
    } finally {
      db.close();
    }
  }
  return did;
}

function storageDigest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function cacheCityResolution(dataDir: string, city: ResolvedCityInfo): ResolvedCityInfo {
  const { origin } = city;
  if (!origin) return city;
  const file: PreferenceFile = `cli-city-${storageDigest(origin)}.json`;
  const saved = readPrivateConfigText(dataDir, file);
  if (city.did) {
    const content = `${JSON.stringify(city)}\n`;
    if (content !== saved) writePrivateConfigText(dataDir, content, file);
    return city;
  }
  if (!saved) return city;
  try {
    const raw: unknown = JSON.parse(saved);
    if (isConfigMap(raw) && raw.origin === origin && typeof raw.did === "string" && raw.did.startsWith("did:")) {
      return { origin, did: raw.did, label: typeof raw.label === "string" ? raw.label : city.label };
    }
  } catch {}
  return city;
}

export function cliAppsFile(appsKey: string): string {
  return `cli-apps-${storageDigest(appsKey)}.json`;
}

function accountKey(dir: string, expectedDid?: string | null): string | undefined {
  const did = readActiveDid(dir);
  if (expectedDid !== undefined && expectedDid !== (did ?? null))
    throw new ConfigAccountChanged("Account changed. Reopen Settings and try again.");
  return did ? storageDigest(did) : undefined;
}

function currentAccount(dir: string, expectedDid?: string | null): string {
  const id = accountKey(dir, expectedDid);
  if (!id) throw new ConfigValidationError("Sign in to use account settings.");
  return id;
}

function isConfigMap(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readConfigFile(dataDir: string): ConfigFile {
  const rawText = readPrivateConfigText(dataDir);
  const accounts = new Map<string, CliConfig>();
  if (rawText === undefined) return { device: {}, accounts };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ConfigValidationError("Malformed JSON in config.json.");
  }
  if (!isConfigMap(parsed)) throw new ConfigValidationError("config.json must contain a JSON object.");
  if (parsed.accounts !== undefined) {
    if (!isConfigMap(parsed.accounts)) throw new ConfigValidationError("Invalid account defaults in config.json.");
    for (const [key, value] of Object.entries(parsed.accounts)) {
      if (!/^[0-9a-f]{64}$/.test(key) || !isConfigMap(value)) throw new ConfigValidationError("Invalid account defaults in config.json.");
      accounts.set(key, validateConfig(value));
    }
  }
  return { device: validateConfig(parsed), accounts };
}

export function readCliConfig(dataDir: string, scope?: ConfigScope, expectedDid?: string | null): CliConfig {
  const { device, accounts } = readConfigFile(dataDir);
  if (scope === "device") return device;
  if (scope === "account") return accounts.get(currentAccount(dataDir, expectedDid)) ?? {};
  const id = accounts.size ? accountKey(dataDir, expectedDid) : undefined;
  return id ? { ...device, ...accounts.get(id) } : device;
}

function validateConfig(rec: Record<string, unknown>): CliConfig {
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

interface ConfigTarget {
  readonly scope?: ConfigScope | undefined;
  readonly expectedDid?: string | null;
}

function parseCliConfigValue(key: CliConfigKey, rawValue: string): string | boolean | number {
  if (key === "city") return validateCityValue(rawValue);
  if (key === "host") return validateHostValue(rawValue);
  if (key === "readTimeoutMs") return validateReadTimeout(rawValue);
  return validateBooleanValue(key, rawValue);
}

export function configSetPositionals(tokens: readonly string[]) {
  if (tokens.some((token) => token.startsWith("--") && !/^--scope(?:=|$)/.test(token))) return;
  const { positionals, values } = parseArgs({
    args: [...tokens],
    options: { scope: { type: "string" } },
    allowPositionals: true,
  });
  const [key, value] = positionals;
  if (positionals.length !== 2 || !key || value === undefined) return;
  return { key, value, ...values };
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

function changeCliConfig(dataDir: string, target: ConfigTarget, key: CliConfigKey, value?: string | boolean | number): boolean {
  const file = readConfigFile(dataDir);
  const account = target.scope === "account" ? currentAccount(dataDir, target.expectedDid) : undefined;
  if (!account && target.expectedDid !== undefined) accountKey(dataDir, target.expectedDid);
  const current = account ? (file.accounts.get(account) ?? {}) : file.device;
  if (value === undefined && !Object.hasOwn(current, key)) return false;
  const next = validateConfig({ ...current, [key]: value });
  if (account) {
    if (Object.keys(next).length) file.accounts.set(account, next);
    else file.accounts.delete(account);
  }
  const document = {
    ...(account ? file.device : next),
    ...(file.accounts.size ? { accounts: Object.fromEntries(file.accounts) } : {}),
  };
  writePrivateConfigText(dataDir, `${JSON.stringify(document, null, 2)}\n`);
  return true;
}

export function setCliConfigValue(
  dataDir: string,
  key: CliConfigKey,
  rawValue: string,
  target: ConfigTarget = {},
): string | boolean | number {
  const parsedValue = parseCliConfigValue(key, rawValue);
  changeCliConfig(dataDir, target, key, parsedValue);
  return parsedValue;
}

export function unsetCliConfigValue(dataDir: string, key: CliConfigKey, target: ConfigTarget = {}): boolean {
  return changeCliConfig(dataDir, target, key);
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

  let values: { dir?: string; scope?: string; json?: boolean; help?: boolean };
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        dir: { type: "string" },
        scope: { type: "string" },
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
    const scope = values.scope;
    if (scope !== undefined && scope !== "device" && scope !== "account") {
      throw new ConfigValidationError("Choose --scope device or --scope account.");
    }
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
      const cfg = readCliConfig(dataDir, scope);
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
      const cfg = readCliConfig(dataDir, scope);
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
      unsetCliConfigValue(dataDir, rawKey, { scope });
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
    const saved = setCliConfigValue(dataDir, rawKey, rawValue, { scope });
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
