import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { readTimeoutValue } from "./flags.ts";
import { formatHumanData } from "./format.ts";
import { containsControlChar } from "./shaping.ts";

/** Line-oriented stdout/stderr sink for daemon management subcommands. */
export interface DaemonCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

export interface DaemonExecResult {
  readonly code: number;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
}

export interface DaemonMeta {
  readonly pid: number;
  readonly socket: string;
  readonly dataDir: string;
  readonly city: string;
  readonly cityInput?: string;
  readonly local: boolean;
  readonly idleMs: number;
  readonly startedAt: number;
}

export type DaemonRequest =
  | { readonly op: "ping" }
  | { readonly op: "stop"; readonly brokerToken?: string }
  | { readonly op: "exec"; readonly argv: readonly string[]; readonly stdin?: string; readonly brokerToken?: string }
  | { readonly op: "resume"; readonly argv: readonly string[]; readonly brokerToken?: string };

export interface PingResponse {
  readonly ok: true;
  readonly pid: number;
  readonly dataDir: string;
  readonly city: string;
  readonly local: boolean;
  readonly idleMs: number;
  readonly uptimeMs: number;
}

export interface StopResponse {
  readonly ok: true;
  readonly stopped: boolean;
}

export interface ActiveDaemonInfo {
  readonly ping: PingResponse;
  readonly socket: string;
  readonly meta?: DaemonMeta;
}

/** Options for starting a foreground daemon server from `handleDaemonStart`. */
export interface ForegroundDaemonOptions {
  readonly dataDir: string;
  readonly city?: string;
  readonly local: boolean;
  readonly idleMs: number;
}

export type DaemonStatusResult =
  | {
      readonly running: true;
      readonly pid: number;
      readonly socket: string;
      readonly dataDir: string;
      readonly city: string;
      readonly local: boolean;
      readonly idleMs: number;
      readonly uptimeMs: number;
    }
  | {
      readonly running: false;
      readonly dataDir: string;
    };

export interface DaemonStopResult {
  readonly stopped: boolean;
  readonly pid?: number;
  readonly dataDir: string;
}

export type SpawnDaemonResult =
  | {
      readonly ok: true;
      readonly data: {
        readonly status: "running";
        readonly pid: number;
        readonly socket: string;
        readonly dataDir: string;
        readonly city: string;
        readonly local: boolean;
        readonly idleMs: number;
      };
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly nextStep: string;
    };

/** Default stdio-backed IO sink for daemon management commands. */
export const DEFAULT_DAEMON_IO: DaemonCliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

export const META_FILE = "daemon.json";

export const SOCKET_FILE = "daemon.sock";

export const MAX_SUN_PATH_BYTES = 96;

export const DEFAULT_IDLE_MS = 600_000;

export const MIN_IDLE_MS = 500;

export const START_TIMEOUT_MS = 10_000;

export const STOP_TIMEOUT_MS = 5_000;

export const PING_TIMEOUT_MS = 1_500;

export const EXEC_TIMEOUT_MS = 120_000;

export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

export const DAEMON_USAGE = `Usage:
  pol daemon start [--dir <path>] [--city <did-or-url>] [--local] [--idle-ms <ms>] [--foreground] [--json]
  pol daemon status [--dir <path>] [--json]
  pol daemon stop [--dir <path>] [--json]

Keep a local process running to speed up repeated commands.

Try it offline
  pol daemon start --local
  pol daemon status
  pol notes list --local --daemon --json
  pol daemon stop

Run pol config set daemon true to prefer a running daemon for future commands.
Start the process explicitly. Match the directory, city and local mode.
Regular commands run directly when no daemon matches.`;

export const DAEMON_SUB_USAGE: Readonly<Record<"start" | "status" | "stop", string>> = {
  start: `Usage: pol daemon start [--dir <path>] [--city <did-or-url>] [--local] [--idle-ms <ms>] [--foreground] [--json]

Start a local warm CLI daemon for the target data directory.`,
  status: `Usage: pol daemon status [--dir <path>] [--json]

Check whether a local warm CLI daemon is running for the target data directory.`,
  stop: `Usage: pol daemon stop [--dir <path>] [--json]

Stop a running local warm CLI daemon and remove its socket metadata.`,
};

function defaultPolDataDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const xdg = env.XDG_DATA_HOME?.trim();
  const base = xdg && xdg !== "" ? xdg : join(homedir(), ".local", "share");
  return join(base, "pol");
}

export function resolveDaemonDataDir(rawDir: string | undefined): string {
  const trimmed = rawDir?.trim() ?? "";
  return resolve(trimmed !== "" ? trimmed : defaultPolDataDir());
}

export function deriveSocketPath(dataDir: string): string {
  const direct = join(dataDir, SOCKET_FILE);
  if (Buffer.byteLength(direct, "utf8") <= MAX_SUN_PATH_BYTES) {
    return direct;
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const hash = createHash("sha256").update(dataDir, "utf8").digest("hex").slice(0, 16);
  const candidate = join(tmpdir(), `pol-d-${uid}`, `${hash}.sock`);
  if (Buffer.byteLength(candidate, "utf8") <= MAX_SUN_PATH_BYTES) {
    return candidate;
  }
  return join("/tmp", `pol-d-${uid}`, `${hash}.sock`);
}

export function ensurePrivateDir(dir: string): void {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const created = lstatSync(dir);
    if (created.isSymbolicLink() || !created.isDirectory()) {
      throw new Error("refusing to use non-directory or symlink for daemon storage");
    }
    chmodSync(dir, 0o700);
  } else if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error("refusing to use non-directory or symlink for daemon storage");
  } else if ((st.mode & 0o777) !== 0o700) {
    chmodSync(dir, 0o700);
  }
}

export function writePrivateFile(path: string, content: string): void {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st && (st.isSymbolicLink() || !st.isFile())) {
    throw new Error("refusing to write symlink or non-regular file in daemon storage");
  }
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_TRUNC | noFollow, 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeFileSync(fd, content, "utf8");
  } finally {
    closeSync(fd);
  }
}

export function readPrivateFile(path: string): string | undefined {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return undefined;
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error("refusing to read symlink or non-regular file in daemon storage");
  }
  return readFileSync(path, "utf8");
}

export function safeUnlink(path: string, kind: "file" | "socket"): void {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isSymbolicLink()) {
    throw new Error("refusing to unlink symlink in daemon storage");
  }
  if (kind === "file" && !st.isFile()) {
    throw new Error("refusing to unlink non-regular file in daemon storage");
  }
  if (kind === "socket" && !st.isSocket()) {
    throw new Error("refusing to unlink non-socket file in daemon storage");
  }
  unlinkSync(path);
}

export function inspectSocketSafety(sockPath: string): "ok" | "missing" {
  const dirStat = lstatSync(dirname(sockPath), { throwIfNoEntry: false });
  if (!dirStat) return "missing";
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error("refusing to use non-directory or symlink for daemon socket directory");
  }
  if (typeof process.getuid === "function" && dirStat.uid !== process.getuid()) {
    throw new Error("refusing to use daemon socket directory owned by another user");
  }
  if ((dirStat.mode & 0o077) !== 0) {
    throw new Error("refusing to use daemon socket directory with non-private permissions");
  }
  const sockStat = lstatSync(sockPath, { throwIfNoEntry: false });
  if (!sockStat) return "missing";
  if (sockStat.isSymbolicLink() || !sockStat.isSocket()) {
    throw new Error("refusing to use non-socket or symlink daemon socket");
  }
  if (typeof process.getuid === "function" && sockStat.uid !== process.getuid()) {
    throw new Error("refusing to use daemon socket owned by another user");
  }
  if ((sockStat.mode & 0o077) !== 0) {
    throw new Error("refusing to use daemon socket with non-private permissions");
  }
  return "ok";
}

export function readDaemonMeta(dataDir: string): DaemonMeta | undefined {
  const dirStat = lstatSync(dataDir, { throwIfNoEntry: false });
  if (!dirStat) return undefined;
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error("refusing to use non-directory or symlink for daemon storage");
  }
  const raw = readPrivateFile(join(dataDir, META_FILE));
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const rec = parsed as Record<string, unknown>;
  if (
    typeof rec.pid !== "number" ||
    !Number.isInteger(rec.pid) ||
    rec.pid <= 0 ||
    typeof rec.socket !== "string" ||
    rec.socket === "" ||
    typeof rec.dataDir !== "string" ||
    resolve(rec.dataDir) !== dataDir ||
    typeof rec.city !== "string" ||
    typeof rec.local !== "boolean" ||
    typeof rec.idleMs !== "number" ||
    !Number.isFinite(rec.idleMs)
  ) {
    return undefined;
  }
  return {
    pid: rec.pid,
    socket: rec.socket,
    dataDir,
    city: rec.city,
    ...(typeof rec.cityInput === "string" && rec.cityInput !== "" ? { cityInput: rec.cityInput } : {}),
    local: rec.local,
    idleMs: rec.idleMs,
    startedAt: typeof rec.startedAt === "number" && Number.isFinite(rec.startedAt) ? rec.startedAt : 0,
  };
}

export function sendSocketRequest<T>(sockPath: string, payload: DaemonRequest, timeoutMs: number): Promise<T> {
  if (inspectSocketSafety(sockPath) !== "ok") {
    const err = new Error("Daemon socket does not exist.") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    return Promise.reject(err);
  }
  return new Promise<T>((resolveReq, rejectReq) => {
    const socket = connect(sockPath);
    let settled = false;
    let buffer = "";
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      const err = new Error("Timed out waiting for daemon response.") as NodeJS.ErrnoException;
      err.code = "ETIMEDOUT";
      rejectReq(err);
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    const finishError = (err: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      rejectReq(err);
    };

    const finishValue = (value: T): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.end();
      resolveReq(value);
    };

    socket.once("connect", () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });

    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (Buffer.byteLength(buffer, "utf8") > MAX_MESSAGE_BYTES) {
        finishError(new Error("Daemon response exceeded maximum size."));
        return;
      }
      const nl = buffer.indexOf("\n");
      if (nl < 0) return;
      const line = buffer.slice(0, nl).trim();
      try {
        finishValue(JSON.parse(line) as T);
      } catch (err) {
        finishError(err);
      }
    });

    socket.once("error", finishError);
    socket.once("end", () => {
      if (!settled) {
        const err = new Error("Daemon closed connection before replying.") as NodeJS.ErrnoException;
        err.code = "ECONNRESET";
        finishError(err);
      }
    });
  });
}

function isValidPingResponse(value: unknown, expectedDir: string): value is PingResponse {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.ok === true &&
    typeof rec.pid === "number" &&
    rec.pid > 0 &&
    typeof rec.dataDir === "string" &&
    resolve(rec.dataDir) === expectedDir &&
    typeof rec.city === "string" &&
    typeof rec.local === "boolean" &&
    typeof rec.idleMs === "number" &&
    typeof rec.uptimeMs === "number"
  );
}

export async function probeActiveDaemon(dataDir: string): Promise<ActiveDaemonInfo | undefined> {
  const meta = readDaemonMeta(dataDir);
  const candidates: string[] = [];
  if (meta) candidates.push(meta.socket);
  const derived = deriveSocketPath(dataDir);
  if (!candidates.includes(derived)) candidates.push(derived);

  for (const sockPath of candidates) {
    if (inspectSocketSafety(sockPath) !== "ok") continue;
    try {
      const res = await sendSocketRequest<unknown>(sockPath, { op: "ping" }, PING_TIMEOUT_MS);
      if (isValidPingResponse(res, dataDir)) {
        return { ping: res, socket: sockPath, ...(meta ? { meta } : {}) };
      }
    } catch {}
  }
  return undefined;
}

export function cleanupStaleDaemon(dataDir: string): void {
  const meta = readDaemonMeta(dataDir);
  if (meta) {
    try {
      if (inspectSocketSafety(meta.socket) === "ok") {
        safeUnlink(meta.socket, "socket");
      }
    } catch {}
  }
  const derived = deriveSocketPath(dataDir);
  try {
    if (inspectSocketSafety(derived) === "ok") {
      safeUnlink(derived, "socket");
    }
  } catch {}
  try {
    safeUnlink(join(dataDir, META_FILE), "file");
  } catch {}
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function matchesDaemonConfig(
  meta: { readonly local: boolean; readonly city: string; readonly cityInput?: string },
  requestedLocal: boolean,
  requestedCity: string | undefined,
  exactCityMode: boolean,
): boolean {
  if (meta.local !== requestedLocal) return false;
  if (requestedCity === undefined) {
    return exactCityMode ? meta.cityInput === undefined : true;
  }
  return meta.city === requestedCity || meta.cityInput === requestedCity;
}

export function stripDaemonFlag(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") {
      out.push(...argv.slice(i));
      break;
    }
    if (token === "--daemon") continue;
    out.push(token);
  }
  return out;
}

export function stripPassFlag(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") {
      out.push(...argv.slice(i));
      break;
    }
    if (token === "--pass") {
      i += 1;
      continue;
    }
    if (token.startsWith("--pass=")) continue;
    out.push(token);
  }
  return out;
}

export async function execViaDaemonBroker(options: {
  readonly brokerToken: string;
  readonly argv: readonly string[];
  readonly socket?: string;
  readonly dataDir: string;
  readonly stdin?: string;
  readonly jsonMode: boolean;
}): Promise<DaemonExecResult> {
  const candidates: string[] = [];
  if (options.socket && options.socket.trim() !== "") {
    candidates.push(options.socket.trim());
  }
  const resolvedDir = resolve(options.dataDir);
  try {
    const meta = readDaemonMeta(resolvedDir);
    if (meta && !candidates.includes(meta.socket)) candidates.push(meta.socket);
  } catch {}
  const derived = deriveSocketPath(resolvedDir);
  if (!candidates.includes(derived)) candidates.push(derived);

  for (const sock of candidates) {
    let safe = false;
    try {
      safe = inspectSocketSafety(sock) === "ok";
    } catch {
      safe = false;
    }
    if (!safe) continue;
    let response: unknown;
    try {
      response = await sendSocketRequest<unknown>(
        sock,
        {
          op: "exec",
          argv: options.argv,
          ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
          brokerToken: options.brokerToken,
        },
        EXEC_TIMEOUT_MS,
      );
    } catch {
      continue;
    }
    if (response === null || typeof response !== "object" || Array.isArray(response)) continue;
    const rec = response as Record<string, unknown>;
    if (
      typeof rec.code === "number" &&
      Array.isArray(rec.stdout) &&
      Array.isArray(rec.stderr) &&
      rec.stdout.every((item) => typeof item === "string") &&
      rec.stderr.every((item) => typeof item === "string")
    ) {
      return {
        code: rec.code,
        stdout: rec.stdout,
        stderr: rec.stderr,
      };
    }
  }

  const messageKey = "Local Pol daemon is not running for this broker credential.";
  const nextStep = 'Ask the account owner to start the daemon with "pol daemon start".';
  return {
    code: 1,
    stdout: options.jsonMode
      ? [
          JSON.stringify({
            ok: false,
            error: {
              code: "unavailable",
              retryable: true,
              messageKey,
              nextStep,
            },
          }),
        ]
      : [],
    stderr: options.jsonMode ? [] : [`Error (unavailable): ${messageKey}`, `Next: ${nextStep}`],
  };
}

export async function tryExecViaDaemon(options: {
  readonly dataDir: string;
  readonly argv: readonly string[];
  readonly local: boolean;
  readonly city?: string;
  readonly stdin?: string;
}): Promise<DaemonExecResult | undefined> {
  if (options.stdin !== undefined && Buffer.byteLength(options.stdin, "utf8") >= MAX_MESSAGE_BYTES / 2) {
    return undefined;
  }
  const dataDir = resolve(options.dataDir);
  let meta: DaemonMeta | undefined;
  try {
    meta = readDaemonMeta(dataDir);
  } catch {
    return undefined;
  }
  if (!meta) return undefined;

  const requestedCity = options.city?.trim() || process.env.POL_CITY?.trim() || undefined;
  if (!matchesDaemonConfig(meta, options.local, requestedCity, false)) {
    return undefined;
  }

  try {
    if (inspectSocketSafety(meta.socket) !== "ok") return undefined;
  } catch {
    return undefined;
  }

  let response: unknown;
  try {
    response = await sendSocketRequest<unknown>(
      meta.socket,
      {
        op: "exec",
        argv: options.argv,
        ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      },
      EXEC_TIMEOUT_MS,
    );
  } catch {
    return undefined;
  }

  if (response === null || typeof response !== "object" || Array.isArray(response)) {
    return undefined;
  }
  const rec = response as Record<string, unknown>;
  if (
    typeof rec.code !== "number" ||
    !Array.isArray(rec.stdout) ||
    !Array.isArray(rec.stderr) ||
    !rec.stdout.every((item) => typeof item === "string") ||
    !rec.stderr.every((item) => typeof item === "string")
  ) {
    return undefined;
  }
  return {
    code: rec.code,
    stdout: rec.stdout,
    stderr: rec.stderr,
  };
}

export async function tryResumeViaDaemon(options: {
  readonly dataDir: string;
  readonly argv: readonly string[];
  readonly local?: boolean;
  readonly city?: string;
}): Promise<DaemonExecResult | undefined> {
  const dataDir = resolve(options.dataDir);
  let meta: DaemonMeta | undefined;
  try {
    meta = readDaemonMeta(dataDir);
  } catch {
    return undefined;
  }
  if (!meta) return undefined;

  if (options.local === true && !meta.local) return undefined;
  const requestedCity = options.city?.trim() || process.env.POL_CITY?.trim() || undefined;
  if (requestedCity !== undefined && meta.city !== requestedCity && meta.cityInput !== requestedCity) {
    return undefined;
  }

  try {
    if (inspectSocketSafety(meta.socket) !== "ok") return undefined;
  } catch {
    return undefined;
  }

  let response: unknown;
  try {
    response = await sendSocketRequest<unknown>(
      meta.socket,
      {
        op: "resume",
        argv: options.argv,
      },
      EXEC_TIMEOUT_MS,
    );
  } catch {
    return undefined;
  }

  if (response === null || typeof response !== "object" || Array.isArray(response)) {
    return undefined;
  }
  const rec = response as Record<string, unknown>;
  if (
    typeof rec.code !== "number" ||
    !Array.isArray(rec.stdout) ||
    !Array.isArray(rec.stderr) ||
    !rec.stdout.every((item) => typeof item === "string") ||
    !rec.stderr.every((item) => typeof item === "string")
  ) {
    return undefined;
  }
  return {
    code: rec.code,
    stdout: rec.stdout,
    stderr: rec.stderr,
  };
}

function parseFastBool(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === "1" || norm === "true" || norm === "yes" || norm === "on") return true;
  if (norm === "0" || norm === "false" || norm === "no" || norm === "off") return false;
  return undefined;
}

function readFastSavedConfig(dataDir: string): { readonly city?: string; readonly local?: boolean; readonly daemon?: boolean } | null {
  const dirStat = lstatSync(dataDir, { throwIfNoEntry: false });
  if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) return null;
  const cfgPath = join(dataDir, "config.json");
  const st = lstatSync(cfgPath, { throwIfNoEntry: false });
  if (!st) return {};
  if (st.isSymbolicLink() || !st.isFile()) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(cfgPath, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    for (const [k, v] of Object.entries(rec)) {
      if (k === "host" || k === "city") {
        if (v !== undefined && (typeof v !== "string" || containsControlChar(v))) return null;
      } else if (k === "readTimeoutMs") {
        if (typeof v !== "number" || readTimeoutValue(v) === undefined) return null;
      } else if (k === "local" || k === "daemon") {
        if (v !== undefined && typeof v !== "boolean") return null;
      } else {
        return null;
      }
    }
    return {
      ...(typeof rec.city === "string" && rec.city.trim() !== "" ? { city: rec.city.trim() } : {}),
      ...(typeof rec.local === "boolean" ? { local: rec.local } : {}),
      ...(typeof rec.daemon === "boolean" ? { daemon: rec.daemon } : {}),
    };
  } catch {
    return null;
  }
}

export async function tryFastDaemonCli(argv: readonly string[]): Promise<number | undefined> {
  if (process.env.POL_DAEMON_BROKER?.trim() || process.env.POL_READ_TIMEOUT_MS?.trim()) return undefined;
  const nonInteractive = argv.includes("--json") || argv.includes("--yes") || process.stdout.isTTY !== true;
  if (!nonInteractive) return undefined;

  let daemonFlag: boolean | undefined;
  let localFlag: boolean | undefined;
  let dirFlag: string | undefined;
  let cityFlag: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") break;
    if (
      token === "--no-daemon" ||
      token === "--help" ||
      token === "-h" ||
      token === "--schema" ||
      token === "--list" ||
      token === "--dry-run" ||
      token === "--input" ||
      token === "--out" ||
      token === "--pass" ||
      token.startsWith("--input=") ||
      token.startsWith("--out=") ||
      token.startsWith("--pass=")
    ) {
      return undefined;
    }
    if (token === "--daemon") {
      daemonFlag = true;
      continue;
    }
    if (token === "--local") {
      localFlag = true;
      continue;
    }
    if (token === "--no-local") {
      localFlag = false;
      continue;
    }
    if (token === "--dir") {
      const next = argv[i + 1];
      if (next === undefined || containsControlChar(next)) return undefined;
      dirFlag = next;
      i += 1;
      continue;
    }
    if (token.startsWith("--dir=")) {
      const val = token.slice("--dir=".length);
      if (containsControlChar(val)) return undefined;
      dirFlag = val;
      continue;
    }
    if (token === "--city") {
      const next = argv[i + 1];
      if (next === undefined || containsControlChar(next)) return undefined;
      cityFlag = next;
      i += 1;
      continue;
    }
    if (token.startsWith("--city=")) {
      const val = token.slice("--city=".length);
      if (containsControlChar(val)) return undefined;
      cityFlag = val;
    }
  }

  const dataDir = resolveDaemonDataDir(dirFlag);
  const saved = readFastSavedConfig(dataDir);
  if (saved === null) return undefined;

  const effectiveDaemon = daemonFlag ?? parseFastBool(process.env.POL_DAEMON) ?? saved.daemon ?? false;
  if (!effectiveDaemon) return undefined;

  const effectiveLocal = localFlag ?? parseFastBool(process.env.POL_LOCAL) ?? saved.local ?? false;
  const envCity = process.env.POL_CITY?.trim();
  const effectiveCity =
    (cityFlag !== undefined && cityFlag.trim() !== "" ? cityFlag.trim() : undefined) ??
    (envCity && envCity !== "" ? envCity : undefined) ??
    saved.city;

  const remote = await tryExecViaDaemon({
    dataDir,
    argv: stripDaemonFlag(argv),
    local: effectiveLocal,
    ...(effectiveCity !== undefined ? { city: effectiveCity } : {}),
  });
  if (!remote) return undefined;
  for (const line of remote.stdout) process.stdout.write(`${line}\n`);
  for (const line of remote.stderr) process.stderr.write(`${line}\n`);
  return remote.code;
}

export async function daemonStatus(dataDir: string): Promise<DaemonStatusResult> {
  const resolved = resolve(dataDir);
  const active = await probeActiveDaemon(resolved);
  if (active) {
    return {
      running: true,
      pid: active.ping.pid,
      socket: active.socket,
      dataDir: active.ping.dataDir,
      city: active.ping.city,
      local: active.ping.local,
      idleMs: active.ping.idleMs,
      uptimeMs: active.ping.uptimeMs,
    };
  }
  cleanupStaleDaemon(resolved);
  return { running: false, dataDir: resolved };
}

export async function daemonStop(dataDir: string): Promise<DaemonStopResult> {
  const resolved = resolve(dataDir);
  const meta = readDaemonMeta(resolved);
  const active = await probeActiveDaemon(resolved);

  if (!active) {
    if (meta && meta.pid !== process.pid && isProcessAlive(meta.pid)) {
      try {
        process.kill(meta.pid, "SIGTERM");
      } catch {}
      const termDeadline = Date.now() + 2_000;
      while (Date.now() < termDeadline && isProcessAlive(meta.pid)) {
        await sleep(20);
      }
      cleanupStaleDaemon(resolved);
      return { stopped: true, pid: meta.pid, dataDir: resolved };
    }
    cleanupStaleDaemon(resolved);
    return { stopped: false, dataDir: resolved };
  }

  let stopSent = false;
  try {
    const res = await sendSocketRequest<StopResponse>(active.socket, { op: "stop" }, 2_000);
    stopSent = res.ok === true && res.stopped === true;
  } catch {
    stopSent = false;
  }

  if (!stopSent && active.ping.pid !== process.pid) {
    try {
      process.kill(active.ping.pid, "SIGTERM");
    } catch {}
  }

  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const stillSocket = inspectSocketSafety(active.socket) === "ok";
    const stillMeta = readDaemonMeta(resolved) !== undefined;
    const stillAlive = active.ping.pid !== process.pid && isProcessAlive(active.ping.pid);
    if (!stillSocket && !stillMeta && !stillAlive) {
      return { stopped: true, pid: active.ping.pid, dataDir: resolved };
    }
    if (Date.now() + 2_000 > deadline && active.ping.pid !== process.pid && isProcessAlive(active.ping.pid)) {
      try {
        process.kill(active.ping.pid, "SIGTERM");
      } catch {}
    }
    await sleep(20);
  }

  if (active.ping.pid !== process.pid && isProcessAlive(active.ping.pid)) {
    try {
      process.kill(active.ping.pid, "SIGTERM");
    } catch {}
  }
  cleanupStaleDaemon(resolved);
  return { stopped: true, pid: active.ping.pid, dataDir: resolved };
}

export async function spawnDaemon(options: {
  readonly entrypoint: string;
  readonly dataDir: string;
  readonly city?: string;
  readonly local: boolean;
  readonly idleMs: number;
}): Promise<SpawnDaemonResult> {
  const dataDir = resolve(options.dataDir);
  ensurePrivateDir(dataDir);
  cleanupStaleDaemon(dataDir);

  if (!existsSync(options.entrypoint)) {
    return {
      ok: false,
      code: "unavailable",
      message: `Daemon entrypoint not found: ${options.entrypoint}`,
      nextStep: "Verify Node runtime and CLI path.",
    };
  }

  const childArgs = [
    options.entrypoint,
    "daemon",
    "start",
    "--foreground",
    "--dir",
    dataDir,
    "--idle-ms",
    String(options.idleMs),
    ...(options.local ? ["--local"] : []),
    ...(options.city !== undefined ? ["--city", options.city] : []),
  ];
  const childEnv = { ...process.env };
  delete childEnv.POL_DAEMON;

  const child = spawn(process.execPath, childArgs, {
    detached: true,
    stdio: "ignore",
    env: childEnv,
  });

  let exited = false;
  let spawnError: Error | undefined;
  child.once("exit", () => {
    exited = true;
  });
  child.once("error", (err) => {
    spawnError = err;
    exited = true;
  });
  child.unref();

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (spawnError) {
      return {
        ok: false,
        code: "unavailable",
        message: spawnError.message,
        nextStep: "Verify Node runtime and CLI path.",
      };
    }
    const ready = await probeActiveDaemon(dataDir).catch(() => undefined);
    if (ready) {
      return {
        ok: true,
        data: {
          status: "running",
          pid: ready.ping.pid,
          socket: ready.socket,
          dataDir: ready.ping.dataDir,
          city: ready.ping.city,
          local: ready.ping.local,
          idleMs: ready.ping.idleMs,
        },
      };
    }
    if (exited) {
      return {
        ok: false,
        code: "unavailable",
        message: "Daemon process exited before socket became ready.",
        nextStep: 'Retry with "pol daemon start --foreground" to inspect startup failure.',
      };
    }
    await sleep(25);
  }

  if (child.pid && !exited) {
    try {
      process.kill(child.pid, "SIGTERM");
    } catch {}
  }
  return {
    ok: false,
    code: "unavailable",
    message: "Timed out waiting for daemon socket readiness.",
    nextStep: "Verify directory permissions and retry.",
  };
}

export function emitDaemonError(
  code: string,
  messageKey: string,
  nextStep: string,
  jsonMode: boolean,
  io: DaemonCliIo,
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
    io.stderr(`pol daemon: ${messageKey}`);
    if (nextStep !== "") io.stderr(`Next: ${nextStep}`);
  }
  return exitCode;
}

export function emitDaemonData(data: Record<string, unknown>, jsonMode: boolean, io: DaemonCliIo): number {
  if (jsonMode) {
    io.stdout(JSON.stringify({ ok: true, data }));
  } else {
    io.stdout(formatHumanData(data));
  }
  return 0;
}

/** Executes `pol daemon <start|status|stop>` using a caller-supplied entrypoint and foreground runner. */
export async function runDaemonClientCli(
  argv: readonly string[],
  options: {
    readonly io?: DaemonCliIo;
    readonly resolveEntrypoint: () => string;
    readonly runForeground: (opts: ForegroundDaemonOptions) => Promise<number>;
  },
): Promise<number> {
  const io = options.io ?? DEFAULT_DAEMON_IO;
  const [sub, ...rest] = argv;
  const jsonHint = argv.includes("--json");

  if (!sub) {
    if (jsonHint) {
      return emitDaemonError("invalid", "Missing daemon subcommand.", 'Run "pol daemon --help" for usage.', true, io, 2);
    }
    io.stderr(DAEMON_USAGE);
    return 2;
  }

  if (sub === "--help" || sub === "-h") {
    io.stdout(DAEMON_USAGE);
    return 0;
  }

  if (sub === "start") {
    return handleDaemonStart(rest, io, jsonHint, options.resolveEntrypoint, options.runForeground);
  }
  if (sub === "status") {
    return handleDaemonStatus(rest, io, jsonHint);
  }
  if (sub === "stop") {
    return handleDaemonStop(rest, io, jsonHint);
  }

  return emitDaemonError("invalid", `Unknown daemon subcommand "${sub}".`, 'Run "pol daemon --help" for usage.', jsonHint, io, 2);
}

async function handleDaemonStart(
  args: readonly string[],
  io: DaemonCliIo,
  jsonHint: boolean,
  resolveEntrypoint: () => string,
  runForeground: (opts: ForegroundDaemonOptions) => Promise<number>,
): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    io.stdout(DAEMON_SUB_USAGE.start);
    return 0;
  }

  let parsed: {
    readonly values: {
      readonly dir?: string;
      readonly city?: string;
      readonly local?: boolean;
      readonly "idle-ms"?: string;
      readonly foreground?: boolean;
      readonly json?: boolean;
      readonly help?: boolean;
    };
    readonly positionals: readonly string[];
  };
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        dir: { type: "string" },
        city: { type: "string" },
        local: { type: "boolean" },
        "idle-ms": { type: "string" },
        foreground: { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });
  } catch (err) {
    return emitDaemonError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      'Run "pol daemon start --help" for usage.',
      jsonHint,
      io,
      2,
    );
  }

  const jsonMode = parsed.values.json === true;
  if (parsed.values.help === true) {
    io.stdout(DAEMON_SUB_USAGE.start);
    return 0;
  }
  if (parsed.positionals.length > 0) {
    return emitDaemonError(
      "invalid",
      `Unexpected argument "${parsed.positionals[0] ?? ""}".`,
      'Run "pol daemon start --help" for usage.',
      jsonMode,
      io,
      2,
    );
  }

  if (parsed.values.dir !== undefined && containsControlChar(parsed.values.dir)) {
    return emitDaemonError("invalid", "--dir contains invalid control characters.", "Pass a valid directory path.", jsonMode, io, 2);
  }
  if ((process.env.POL_DAEMON_BROKER?.trim() ?? "") !== "") {
    return emitDaemonError(
      "forbidden",
      "Broker tokens cannot stop the daemon or approve resume tokens.",
      'Run "pol daemon stop" directly as the account owner without POL_DAEMON_BROKER.',
      jsonMode,
      io,
      1,
    );
  }
  if (parsed.values.city !== undefined && containsControlChar(parsed.values.city)) {
    return emitDaemonError("invalid", "--city contains invalid control characters.", "Pass a valid city DID or URL.", jsonMode, io, 2);
  }

  let idleMs = DEFAULT_IDLE_MS;
  const rawIdle = parsed.values["idle-ms"];
  if (rawIdle !== undefined) {
    const trimmed = rawIdle.trim();
    if (!/^\d+$/.test(trimmed)) {
      return emitDaemonError(
        "invalid",
        `--idle-ms must be an integer >= ${MIN_IDLE_MS}.`,
        'Run "pol daemon start --help" for usage.',
        jsonMode,
        io,
        2,
      );
    }
    const num = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(num) || num < MIN_IDLE_MS) {
      return emitDaemonError(
        "invalid",
        `--idle-ms must be an integer >= ${MIN_IDLE_MS}.`,
        'Run "pol daemon start --help" for usage.',
        jsonMode,
        io,
        2,
      );
    }
    idleMs = num;
  }

  const dataDir = resolveDaemonDataDir(parsed.values.dir);
  const local = parsed.values.local === true;
  const requestedCity = parsed.values.city?.trim() || process.env.POL_CITY?.trim() || undefined;

  let active: ActiveDaemonInfo | undefined;
  try {
    active = await probeActiveDaemon(dataDir);
  } catch (err) {
    return emitDaemonError(
      "forbidden",
      err instanceof Error ? err.message : String(err),
      "Verify directory permissions and ensure no symlinks exist.",
      jsonMode,
      io,
      1,
    );
  }

  if (active) {
    const matches = matchesDaemonConfig(
      {
        local: active.ping.local,
        city: active.ping.city,
        ...(active.meta?.cityInput !== undefined ? { cityInput: active.meta.cityInput } : {}),
      },
      local,
      requestedCity,
      true,
    );
    if (!matches) {
      return emitDaemonError(
        "conflict",
        `A daemon is already running for ${dataDir} with different --city or --local settings.`,
        `Run "pol daemon stop --dir ${dataDir}" before starting with new settings.`,
        jsonMode,
        io,
        1,
      );
    }
    return emitDaemonData(
      {
        status: "running",
        pid: active.ping.pid,
        socket: active.socket,
        dataDir: active.ping.dataDir,
        city: active.ping.city,
        local: active.ping.local,
        idleMs: active.ping.idleMs,
      },
      jsonMode,
      io,
    );
  }

  if (parsed.values.foreground === true) {
    try {
      return await runForeground({
        dataDir,
        ...(requestedCity !== undefined ? { city: requestedCity } : {}),
        local,
        idleMs,
      });
    } catch (err) {
      return emitDaemonError(
        "unavailable",
        err instanceof Error ? err.message : String(err),
        "Check directory permissions and city configuration.",
        jsonMode,
        io,
        1,
      );
    }
  }

  let result: SpawnDaemonResult;
  try {
    result = await spawnDaemon({
      entrypoint: resolveEntrypoint(),
      dataDir,
      ...(requestedCity !== undefined ? { city: requestedCity } : {}),
      local,
      idleMs,
    });
  } catch (err) {
    return emitDaemonError(
      "forbidden",
      err instanceof Error ? err.message : String(err),
      "Verify data directory permissions and ensure no symlinks exist.",
      jsonMode,
      io,
      1,
    );
  }

  if (!result.ok) {
    return emitDaemonError(result.code, result.message, result.nextStep, jsonMode, io, 1);
  }
  return emitDaemonData(result.data, jsonMode, io);
}

async function handleDaemonStatus(args: readonly string[], io: DaemonCliIo, jsonHint: boolean): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    io.stdout(DAEMON_SUB_USAGE.status);
    return 0;
  }

  let parsed: {
    readonly values: { readonly dir?: string; readonly json?: boolean; readonly help?: boolean };
    readonly positionals: readonly string[];
  };
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        dir: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });
  } catch (err) {
    return emitDaemonError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      'Run "pol daemon status --help" for usage.',
      jsonHint,
      io,
      2,
    );
  }

  const jsonMode = parsed.values.json === true;
  if (parsed.values.help === true) {
    io.stdout(DAEMON_SUB_USAGE.status);
    return 0;
  }
  if (parsed.positionals.length > 0) {
    return emitDaemonError(
      "invalid",
      `Unexpected argument "${parsed.positionals[0] ?? ""}".`,
      'Run "pol daemon status --help" for usage.',
      jsonMode,
      io,
      2,
    );
  }
  if (parsed.values.dir !== undefined && containsControlChar(parsed.values.dir)) {
    return emitDaemonError("invalid", "--dir contains invalid control characters.", "Pass a valid directory path.", jsonMode, io, 2);
  }
  if ((process.env.POL_DAEMON_BROKER?.trim() ?? "") !== "") {
    return emitDaemonError(
      "forbidden",
      "Broker tokens cannot stop the daemon or approve resume tokens.",
      'Run "pol daemon stop" directly as the account owner without POL_DAEMON_BROKER.',
      jsonMode,
      io,
      1,
    );
  }

  const dataDir = resolveDaemonDataDir(parsed.values.dir);
  try {
    const status = await daemonStatus(dataDir);
    const code = emitDaemonData({ ...status }, jsonMode, io);
    if (!jsonMode) {
      io.stdout(
        status.running
          ? "Use --daemon with the same directory, city and local mode."
          : "Run pol daemon start to start one. Add --local for offline use.",
      );
      if (parsed.values.dir) io.stdout("Use the same --dir for each command.");
    }
    return code;
  } catch (err) {
    return emitDaemonError(
      "forbidden",
      err instanceof Error ? err.message : String(err),
      "Verify daemon directory and socket permissions.",
      jsonMode,
      io,
      1,
    );
  }
}

async function handleDaemonStop(args: readonly string[], io: DaemonCliIo, jsonHint: boolean): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    io.stdout(DAEMON_SUB_USAGE.stop);
    return 0;
  }

  let parsed: {
    readonly values: { readonly dir?: string; readonly json?: boolean; readonly help?: boolean };
    readonly positionals: readonly string[];
  };
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        dir: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });
  } catch (err) {
    return emitDaemonError(
      "invalid",
      err instanceof Error ? err.message : String(err),
      'Run "pol daemon stop --help" for usage.',
      jsonHint,
      io,
      2,
    );
  }

  const jsonMode = parsed.values.json === true;
  if (parsed.values.help === true) {
    io.stdout(DAEMON_SUB_USAGE.stop);
    return 0;
  }
  if (parsed.positionals.length > 0) {
    return emitDaemonError(
      "invalid",
      `Unexpected argument "${parsed.positionals[0] ?? ""}".`,
      'Run "pol daemon stop --help" for usage.',
      jsonMode,
      io,
      2,
    );
  }
  if (parsed.values.dir !== undefined && containsControlChar(parsed.values.dir)) {
    return emitDaemonError("invalid", "--dir contains invalid control characters.", "Pass a valid directory path.", jsonMode, io, 2);
  }
  if ((process.env.POL_DAEMON_BROKER?.trim() ?? "") !== "") {
    return emitDaemonError(
      "forbidden",
      "Broker tokens cannot stop the daemon or approve resume tokens.",
      'Run "pol daemon stop" directly as the account owner without POL_DAEMON_BROKER.',
      jsonMode,
      io,
      1,
    );
  }

  const dataDir = resolveDaemonDataDir(parsed.values.dir);
  try {
    const stopped = await daemonStop(dataDir);
    return emitDaemonData({ ...stopped }, jsonMode, io);
  } catch (err) {
    return emitDaemonError(
      "forbidden",
      err instanceof Error ? err.message : String(err),
      "Verify daemon directory and socket permissions.",
      jsonMode,
      io,
      1,
    );
  }
}
